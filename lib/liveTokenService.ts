import { Modality } from '@google/genai';
import { executeWithKeyRotation, markKeyIndexFailed } from './geminiKeyPool.js';

export const ALLOWED_LIVE_VOICES = ['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir'] as const;

export const LIVE_SYSTEM_INSTRUCTION =
  'Eres un asistente de voz y visión en vivo receptivo, dinámico y amable. Cuando el usuario te muestre su cámara o pantalla, observa con atención y responde en español con voz natural y de manera concisa.';

const LIVE_WS_ENDPOINT =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained';

export interface LiveTokenRequest {
  voice?: string;
  failedKeyIndex?: number;
  failureReason?: string;
}

export interface LiveTokenResponse {
  token: string;
  wsUrl: string;
  model: string;
  voice: string;
  systemInstruction: string;
  keyIndex: number;
  totalKeys: number;
}

export async function createLiveEphemeralToken(
  input: LiveTokenRequest = {}
): Promise<LiveTokenResponse> {
  if (typeof input.failedKeyIndex === 'number' && Number.isInteger(input.failedKeyIndex)) {
    markKeyIndexFailed(input.failedKeyIndex, input.failureReason || 'live_ws_error');
  }

  const selectedVoice =
    input.voice && (ALLOWED_LIVE_VOICES as readonly string[]).includes(input.voice)
      ? input.voice
      : 'Zephyr';

  const liveModel = (process.env.GEMINI_LIVE_MODEL || 'gemini-4-live').replace(/^models\//, '');
  const now = Date.now();
  const expireTime = new Date(now + 30 * 60_000).toISOString();
  const newSessionExpireTime = new Date(now + 60_000).toISOString();

  const { result: authToken, keyIndex, totalKeys } = await executeWithKeyRotation(
    async (ai) => {
      return ai.authTokens.create({
        config: {
          uses: 1,
          expireTime,
          newSessionExpireTime,
          liveConnectConstraints: {
            model: liveModel,
            config: {
              responseModalities: [Modality.AUDIO],
              speechConfig: {
                voiceConfig: { prebuiltVoiceConfig: { voiceName: selectedVoice } },
              },
              systemInstruction: LIVE_SYSTEM_INSTRUCTION,
              inputAudioTranscription: {},
              outputAudioTranscription: {},
            },
          },
          httpOptions: { apiVersion: 'v1alpha' },
        },
      });
    },
    { apiVersion: 'v1alpha' }
  );

  if (!authToken?.name) {
    throw new Error('No se pudo generar un token efímero válido para Gemini Live.');
  }

  return {
    token: authToken.name,
    wsUrl: LIVE_WS_ENDPOINT,
    model: `models/${liveModel}`,
    voice: selectedVoice,
    systemInstruction: LIVE_SYSTEM_INSTRUCTION,
    keyIndex,
    totalKeys,
  };
}
