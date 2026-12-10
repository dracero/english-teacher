import dotenv from 'dotenv';
dotenv.config({ override: true });
import express from 'express';
import http from 'http';
import path from 'path';
import { WebSocketServer, WebSocket } from 'ws';
import { Modality, LiveServerMessage } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import {
  extractErrorInfo,
  getClientForKey,
  getKeyPoolStatus,
  getOrderedCandidateKeys,
  isInvalidKeyError,
  isQuotaOrRateLimitError,
  isRotatableError,
  markKeyFailed,
  markKeyHealthy,
} from './lib/geminiKeyPool.js';
import { generateChatResponse } from './lib/chatService.js';
import { createLiveEphemeralToken } from './lib/liveTokenService.js';

// Ensure global WebSocket exists in Node runtime environment
if (!(globalThis as any).WebSocket) {
  (globalThis as any).WebSocket = WebSocket;
}

const LIVE_MODEL = process.env.GEMINI_LIVE_MODEL || 'gemini-4-live';
const ALLOWED_VOICES = ['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir'];

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '10mb' }));

  // Health check endpoint (reports key pool count without exposing any secret values)
  app.get('/api/health', (_req, res) => {
    const pool = getKeyPoolStatus();
    res.json({
      status: 'ok',
      hasKey: pool.hasKeys,
      totalKeys: pool.totalKeys,
      healthyKeys: pool.healthyKeys,
    });
  });

  // Server-side text chat endpoint with automatic multi-key rotation
  app.post('/api/chat', async (req, res) => {
    try {
      const { message, isSearchGrounded = true } = req.body ?? {};
      const result = await generateChatResponse({
        message,
        isSearchGrounded: Boolean(isSearchGrounded),
      });
      return res.json(result);
    } catch (error: unknown) {
      console.error('Error en /api/chat:', error);
      const { status, message } = extractErrorInfo(error);
      const httpStatus = status && status >= 400 && status < 600 ? status : 500;
      return res.status(httpStatus).json({
        error: message || 'Error interno del servidor.',
      });
    }
  });

  // Server-side ephemeral token endpoint for Vercel-compatible direct Gemini Live WebSockets
  app.post('/api/live-token', async (req, res) => {
    try {
      const { voice, failedKeyIndex, failureReason } = req.body ?? {};
      const payload = await createLiveEphemeralToken({
        voice: typeof voice === 'string' ? voice : undefined,
        failedKeyIndex: typeof failedKeyIndex === 'number' ? failedKeyIndex : undefined,
        failureReason: typeof failureReason === 'string' ? failureReason.slice(0, 200) : undefined,
      });
      res.setHeader('Cache-Control', 'no-store');
      return res.json(payload);
    } catch (error: unknown) {
      console.error('Error en /api/live-token:', error);
      const { status, message } = extractErrorInfo(error);
      const httpStatus = status && status >= 400 && status < 600 ? status : 500;
      return res.status(httpStatus).json({
        error: message || 'No se pudo generar el token de sesión en vivo.',
      });
    }
  });

  const server = http.createServer(app);

  // Use noServer mode to cleanly handle WebSocket upgrade requests at /live
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    try {
      const host = request.headers.host || 'localhost';
      const parsedUrl = new URL(request.url || '/', `http://${host}`);
      if (parsedUrl.pathname === '/live' || parsedUrl.pathname === '/live/') {
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, request);
        });
      }
    } catch (e) {
      console.error('Error en upgrade de WebSocket:', e);
      socket.destroy();
    }
  });

  wss.on('connection', async (clientWs: WebSocket, request: http.IncomingMessage) => {
    console.log('Cliente conectado a WebSocket /live');
    const initialCandidates = getOrderedCandidateKeys();

    if (initialCandidates.length === 0) {
      console.error('No hay ninguna GEMINI_API_KEY configurada.');
      clientWs.send(
        JSON.stringify({
          type: 'error',
          message: 'No hay ninguna GEMINI_API_KEY configurada en el servidor.',
        })
      );
      clientWs.close();
      return;
    }

    let selectedVoice = 'Zephyr';
    try {
      const host = request?.headers?.host || 'localhost';
      const parsedUrl = new URL(request?.url || '/', `http://${host}`);
      const voiceParam = parsedUrl.searchParams.get('voice');
      if (voiceParam && ALLOWED_VOICES.includes(voiceParam)) {
        selectedVoice = voiceParam;
      }
    } catch (err) {
      console.warn('Error al extraer parámetro voice:', err);
    }
    console.log(
      `Iniciando Gemini Live con voz seleccionada: ${selectedVoice} (${initialCandidates.length} clave(s) disponibles)`
    );

    let liveSession: any = null;
    let isConnected = false;
    let clientClosed = false;
    let sessionOpenedEmitted = false;
    const triedKeys = new Set<string>();
    const pendingQueue: any[] = [];

    const forwardInputToGemini = (payload: any) => {
      if (!liveSession || !isConnected) return;
      try {
        if (payload.type === 'audio' && payload.data) {
          liveSession.sendRealtimeInput({
            audio: {
              data: payload.data,
              mimeType: payload.mimeType || 'audio/pcm;rate=16000',
            },
          });
        } else if (payload.type === 'video' && payload.data) {
          liveSession.sendRealtimeInput({
            video: {
              data: payload.data,
              mimeType: payload.mimeType || 'image/jpeg',
            },
          });
        } else if (payload.audio) {
          liveSession.sendRealtimeInput({
            audio: {
              data: typeof payload.audio === 'string' ? payload.audio : payload.audio.data,
              mimeType: payload.audio?.mimeType || 'audio/pcm;rate=16000',
            },
          });
        } else if (payload.video) {
          liveSession.sendRealtimeInput({
            video: {
              data: typeof payload.video === 'string' ? payload.video : payload.video.data,
              mimeType: payload.video?.mimeType || 'image/jpeg',
            },
          });
        }
      } catch (err) {
        console.error('Error al enviar entrada a la sesión Gemini Live:', err);
      }
    };

    const flushPendingQueue = () => {
      if (!liveSession || !isConnected) return;
      while (pendingQueue.length > 0) {
        const item = pendingQueue.shift();
        forwardInputToGemini(item);
      }
    };

    const handleClientMessage = (data: WebSocket.RawData) => {
      try {
        const payload = JSON.parse(data.toString());
        if (!isConnected || !liveSession) {
          if (payload.type === 'video') {
            const existingVideoIdx = pendingQueue.findIndex((item) => item.type === 'video');
            if (existingVideoIdx !== -1) {
              pendingQueue[existingVideoIdx] = payload;
            } else {
              pendingQueue.push(payload);
            }
          } else if (payload.type === 'audio' || payload.audio) {
            if (pendingQueue.length < 30) {
              pendingQueue.push(payload);
            }
          }
          return;
        }
        forwardInputToGemini(payload);
      } catch (err) {
        console.error('Error al procesar mensaje WebSocket del cliente:', err);
      }
    };

    clientWs.on('message', handleClientMessage);

    clientWs.on('close', () => {
      clientClosed = true;
      console.log('Cliente desconectado de WebSocket');
      if (liveSession) {
        try {
          liveSession.close();
        } catch (_e) {}
        liveSession = null;
      }
    });

    const connectWithNextKey = async () => {
      if (clientClosed || clientWs.readyState !== WebSocket.OPEN) return;

      const candidates = getOrderedCandidateKeys().filter((c) => !triedKeys.has(c.apiKey));
      if (candidates.length === 0) {
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(
            JSON.stringify({
              type: 'session_closed',
              code: 1008,
              reason:
                'Todas las API keys configuradas fallaron o excedieron su cuota. Verifica tus claves en las variables de entorno.',
              isApiKeyError: true,
            })
          );
          clientWs.close();
        }
        return;
      }

      const candidate = candidates[0];
      triedKeys.add(candidate.apiKey);
      let rotatedFromThisSession = false;

      try {
        // Live API requires v1beta
        const liveAi = getClientForKey(candidate.apiKey, 'v1beta');
        console.log(
          `Conectando con Gemini Live API (${LIVE_MODEL}, Voz: ${selectedVoice}, Clave #${candidate.index + 1}/${candidate.total})...`
        );

        const session = await liveAi.live.connect({
          model: LIVE_MODEL,
          config: {
            responseModalities: [Modality.AUDIO],
            speechConfig: {
              voiceConfig: { prebuiltVoiceConfig: { voiceName: selectedVoice } },
            },
            systemInstruction:
              'Eres un asistente de voz y visión en vivo receptivo, dinámico y amable. Cuando el usuario te muestre su cámara o pantalla, observa con atención y responde en español con voz natural y de manera concisa.',
            inputAudioTranscription: {},
            outputAudioTranscription: {},
          },
          callbacks: {
            onopen: () => {
              if (clientClosed) {
                try {
                  session.close();
                } catch (_e) {}
                return;
              }
              console.log(
                `¡Sesión Gemini Live conectada con éxito (Clave #${candidate.index + 1}/${candidate.total})!`
              );
              isConnected = true;
              if (!sessionOpenedEmitted && clientWs.readyState === WebSocket.OPEN) {
                sessionOpenedEmitted = true;
                clientWs.send(JSON.stringify({ type: 'session_open' }));
              }
              flushPendingQueue();
            },
            onmessage: (msg: LiveServerMessage) => {
              if (clientWs.readyState !== WebSocket.OPEN) return;
              markKeyHealthy(candidate.apiKey, candidate.index);

              const inputTrans = msg.serverContent?.inputTranscription?.text;
              const interimInputTrans = (msg.serverContent as any)?.interimInputTranscription?.text;
              const outputTrans = msg.serverContent?.outputTranscription?.text;
              const isTurnComplete = msg.serverContent?.turnComplete;
              const isInterrupted = msg.serverContent?.interrupted;

              let audioData: string | undefined;
              let modelText = outputTrans || '';
              if (msg.serverContent?.modelTurn?.parts) {
                for (const part of msg.serverContent.modelTurn.parts) {
                  if (part.inlineData?.data) {
                    audioData = part.inlineData.data;
                  }
                  if (part.text && !modelText.includes(part.text)) {
                    modelText = (modelText ? modelText + ' ' : '') + part.text;
                  }
                }
              }

              clientWs.send(
                JSON.stringify({
                  type: 'server_content',
                  audio: audioData,
                  inputTranscription: inputTrans,
                  interimInputTranscription: interimInputTrans,
                  outputTranscription: modelText,
                  turnComplete: isTurnComplete,
                  interrupted: isInterrupted,
                })
              );
            },
            onerror: (err: any) => {
              console.error(`Error en Gemini Live (Clave #${candidate.index + 1}):`, err);
              const remaining = getOrderedCandidateKeys().filter((c) => !triedKeys.has(c.apiKey));
              if (!clientClosed && isRotatableError(err) && remaining.length > 0 && !rotatedFromThisSession) {
                rotatedFromThisSession = true;
                markKeyFailed(candidate.apiKey, err, candidate.index, candidate.total);
                isConnected = false;
                liveSession = null;
                try {
                  session.close();
                } catch (_e) {}
                void connectWithNextKey();
                return;
              }
              if (clientWs.readyState === WebSocket.OPEN && !rotatedFromThisSession) {
                clientWs.send(
                  JSON.stringify({ type: 'error', message: err?.message || String(err) })
                );
              }
            },
            onclose: (e: any) => {
              if (clientClosed || rotatedFromThisSession) return;
              const rawReason = e?.reason || e?.message || '';
              const code = e?.code;
              console.log(
                `Sesión Gemini Live cerrada (Clave #${candidate.index + 1}). Código:`,
                code,
                'Razón:',
                rawReason
              );

              const closeErr = { code, message: rawReason };
              const shouldRotate =
                isInvalidKeyError(closeErr) ||
                isQuotaOrRateLimitError(closeErr) ||
                isRotatableError(closeErr);
              const remaining = getOrderedCandidateKeys().filter((c) => !triedKeys.has(c.apiKey));

              if (shouldRotate && remaining.length > 0) {
                rotatedFromThisSession = true;
                markKeyFailed(candidate.apiKey, closeErr, candidate.index, candidate.total);
                isConnected = false;
                liveSession = null;
                void connectWithNextKey();
                return;
              }

              const isKeyErr = isInvalidKeyError(closeErr);
              const cleanReason = isKeyErr
                ? 'Las API keys configuradas no son válidas o han expirado. Verifica tus claves en las variables de entorno.'
                : rawReason || 'La conexión fue cerrada por el servidor de Gemini Live.';

              if (clientWs.readyState === WebSocket.OPEN) {
                clientWs.send(
                  JSON.stringify({
                    type: 'session_closed',
                    code,
                    reason: cleanReason,
                    isApiKeyError: isKeyErr,
                  })
                );
              }
            },
          },
        });

        liveSession = session;
        isConnected = true;
        flushPendingQueue();
      } catch (err: any) {
        console.error(
          `Fallo al conectar con Gemini Live API (Clave #${candidate.index + 1}/${candidate.total}):`,
          err
        );
        const remaining = getOrderedCandidateKeys().filter((c) => !triedKeys.has(c.apiKey));
        if (!clientClosed && isRotatableError(err) && remaining.length > 0) {
          markKeyFailed(candidate.apiKey, err, candidate.index, candidate.total);
          await connectWithNextKey();
          return;
        }
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(JSON.stringify({ type: 'error', message: err?.message || String(err) }));
          clientWs.close();
        }
      }
    };

    await connectWithNextKey();
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*all', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    const pool = getKeyPoolStatus();
    console.log(
      `Servidor full-stack escuchando en http://0.0.0.0:${PORT} (${pool.totalKeys} API key(s) cargadas)`
    );
  });
}

startServer();
