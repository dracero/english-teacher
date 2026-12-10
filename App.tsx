import React, { useState, useRef, useCallback, useEffect } from 'react';
import { CameraIcon, MicIcon, MicOffIcon, ScreenShareIcon, ScreenShareOffIcon, SendIcon, StopCircleIcon, VideoIcon, VideoOffIcon } from './components/icons';
import { ChatMessage } from './components/ChatMessage';
import type { ChatMessageType, ActiveTab } from './types';
import { decode, decodeAudioData, createPcmChunk } from './utils/audioUtils';

export interface PrebuiltVoice {
    id: string;
    name: string;
    tone: string;
    description: string;
}

export const PREBUILT_VOICES: PrebuiltVoice[] = [
    { id: 'Zephyr', name: 'Zephyr', tone: 'Cálida y clara', description: 'Tono amigable y natural (Predeterminada)' },
    { id: 'Puck', name: 'Puck', tone: 'Juvenil y dinámica', description: 'Tono alegre, rápido y enérgico' },
    { id: 'Charon', name: 'Charon', tone: 'Grave y formal', description: 'Tono profundo, serio y pausado' },
    { id: 'Kore', name: 'Kore', tone: 'Suave y tranquila', description: 'Tono sereno, empático y calmado' },
    { id: 'Fenrir', name: 'Fenrir', tone: 'Firme y enérgica', description: 'Tono fuerte, decidido y resonante' },
];

interface LiveTranscriptionItem {
    id: string;
    speaker: 'user' | 'model';
    text: string;
    timestamp: Date;
}

const App: React.FC = () => {
    const [activeTab, setActiveTab] = useState<ActiveTab>('live');
    const [selectedVoice, setSelectedVoice] = useState<string>('Zephyr');
    const [isLiveSessionActive, setIsLiveSessionActive] = useState(false);
    const [isConnecting, setIsConnecting] = useState(false);
    const [isCameraOn, setIsCameraOn] = useState(false);
    const [isMicOn, setIsMicOn] = useState(false);
    const [isScreenSharing, setIsScreenSharing] = useState(false);
    const [permissionError, setPermissionError] = useState<string | null>(null);
    const [statusMessage, setStatusMessage] = useState('Haz clic en "Iniciar Sesión en Vivo" para comenzar');
    
    // Audio volume & speech detection states
    const [micVolume, setMicVolume] = useState<number>(0);
    const [isUserSpeaking, setIsUserSpeaking] = useState(false);
    const [isModelSpeaking, setIsModelSpeaking] = useState(false);

    // Live session transcription state
    const [liveTranscriptions, setLiveTranscriptions] = useState<LiveTranscriptionItem[]>([]);
    const [currentInterimUserText, setCurrentInterimUserText] = useState<string>('');
    const [currentInterimModelText, setCurrentInterimModelText] = useState<string>('');
    
    // Text chat state
    const [chatMessages, setChatMessages] = useState<ChatMessageType[]>([]);
    const [textInput, setTextInput] = useState('');
    const [isChatLoading, setIsChatLoading] = useState(false);
    const [isSearchGrounded, setIsSearchGrounded] = useState(true);

    // Refs for streams and connections
    const videoRef = useRef<HTMLVideoElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    
    const audioStreamRef = useRef<MediaStream | null>(null);
    const videoStreamRef = useRef<MediaStream | null>(null);
    
    const wsRef = useRef<WebSocket | null>(null);
    const frameIntervalRef = useRef<number | null>(null);
    const inputAudioContextRef = useRef<AudioContext | null>(null);
    const outputAudioContextRef = useRef<AudioContext | null>(null);
    const scriptProcessorRef = useRef<ScriptProcessorNode | null>(null);
    const mediaStreamSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
    const muteGainRef = useRef<GainNode | null>(null);

    const nextAudioStartTimeRef = useRef<number>(0);
    const activeAudioSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
    const liveReadyRef = useRef<boolean>(false);
    const manualCloseRef = useRef<boolean>(false);
    const currentInputTransRef = useRef<string>('');
    const currentOutputTransRef = useRef<string>('');
    const currentInterimUserRef = useRef<string>('');
    const currentInterimModelRef = useRef<string>('');
    const speechRecognitionRef = useRef<any>(null);
    const lastVolumeUpdateRef = useRef<number>(0);
    const chatScrollRef = useRef<HTMLDivElement>(null);

    // Auto-scroll transcription panel when updated
    useEffect(() => {
        if (chatScrollRef.current) {
            chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
        }
    }, [liveTranscriptions, currentInterimUserText, currentInterimModelText]);

    // Setup Web Speech API as fallback/instant visual transcription helper
    const setupSpeechRecognition = useCallback(() => {
        const SpeechRecognitionClass = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
        if (!SpeechRecognitionClass) {
            console.log('Web Speech API no disponible en este navegador, usando transcripción de Gemini Live');
            return null;
        }

        try {
            const recognition = new SpeechRecognitionClass();
            recognition.continuous = true;
            recognition.interimResults = true;
            recognition.lang = 'es-ES';

            recognition.onresult = (event: any) => {
                let interim = '';
                for (let i = event.resultIndex; i < event.results.length; ++i) {
                    const transcriptPart = event.results[i][0].transcript;
                    if (event.results[i].isFinal) {
                        currentInputTransRef.current = (currentInputTransRef.current + ' ' + transcriptPart).trim();
                        setCurrentInterimUserText(currentInputTransRef.current);
                    } else {
                        interim += transcriptPart;
                    }
                }
                if (interim) {
                    setCurrentInterimUserText((currentInputTransRef.current + ' ' + interim).trim());
                }
            };

            recognition.onerror = (e: any) => {
                if (e.error !== 'no-speech') {
                    console.warn('SpeechRecognition info:', e.error);
                }
            };

            return recognition;
        } catch (e) {
            console.warn('No se pudo inicializar SpeechRecognition:', e);
            return null;
        }
    }, []);

    // Set up microphone capture and 16kHz PCM streaming to WebSocket
    const setupMicrophone = useCallback(async (stream: MediaStream) => {
        if (!stream) return;

        // Ensure AudioContext is initialized and resumed
        if (!inputAudioContextRef.current || inputAudioContextRef.current.state === 'closed') {
            try {
                inputAudioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
            } catch (e) {
                inputAudioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
            }
        }
        
        const ctx = inputAudioContextRef.current;
        if (ctx.state === 'suspended') {
            await ctx.resume();
        }

        // Clean up previous nodes if any
        if (scriptProcessorRef.current) {
            try { scriptProcessorRef.current.disconnect(); } catch (e) {}
            scriptProcessorRef.current = null;
        }
        if (mediaStreamSourceRef.current) {
            try { mediaStreamSourceRef.current.disconnect(); } catch (e) {}
            mediaStreamSourceRef.current = null;
        }
        if (muteGainRef.current) {
            try { muteGainRef.current.disconnect(); } catch (e) {}
            muteGainRef.current = null;
        }

        // Create audio graph
        mediaStreamSourceRef.current = ctx.createMediaStreamSource(stream);
        // Using bufferSize 4096 gives ~85-256ms audio slices (standard for 16-48kHz)
        scriptProcessorRef.current = ctx.createScriptProcessor(4096, 1, 1);
        
        // Zero gain node connects to destination to ensure scriptProcessor keeps firing
        // without routing microphone audio directly back into the user's speakers (no acoustic feedback!)
        muteGainRef.current = ctx.createGain();
        muteGainRef.current.gain.value = 0;

        scriptProcessorRef.current.onaudioprocess = (audioProcessingEvent) => {
            const inputData = audioProcessingEvent.inputBuffer.getChannelData(0);
            
            // Calculate audio volume (RMS) to update visual mic indicator
            let sum = 0;
            for (let i = 0; i < inputData.length; i++) {
                sum += inputData[i] * inputData[i];
            }
            const rms = Math.sqrt(sum / inputData.length);
            const level = Math.min(100, Math.round(rms * 450));
            
            const now = Date.now();
            if (now - lastVolumeUpdateRef.current > 70) {
                lastVolumeUpdateRef.current = now;
                setMicVolume(level);
                setIsUserSpeaking(level > 8);
            }

            // Convert Float32Array to 16kHz 16-bit PCM Base64 chunk
            const base64Pcm = createPcmChunk(inputData, ctx.sampleRate, 16000);
            
            if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN && liveReadyRef.current) {
                wsRef.current.send(JSON.stringify({
                    realtimeInput: {
                        audio: {
                            data: base64Pcm,
                            mimeType: 'audio/pcm;rate=16000',
                        },
                    },
                }));
            }
        };

        mediaStreamSourceRef.current.connect(scriptProcessorRef.current);
        scriptProcessorRef.current.connect(muteGainRef.current);
        muteGainRef.current.connect(ctx.destination);

        // Start Web Speech API recognition in parallel for instant client feedback
        if (!speechRecognitionRef.current) {
            speechRecognitionRef.current = setupSpeechRecognition();
        }
        if (speechRecognitionRef.current) {
            try {
                speechRecognitionRef.current.start();
            } catch (e) {
                // Already started or unsupported
            }
        }
    }, [setupSpeechRecognition]);

    const stopVideo = useCallback(() => {
        if (frameIntervalRef.current) {
            clearInterval(frameIntervalRef.current);
            frameIntervalRef.current = null;
        }
        if (videoStreamRef.current) {
            videoStreamRef.current.getTracks().forEach(track => track.stop());
            videoStreamRef.current = null;
        }
        if (videoRef.current) {
            videoRef.current.srcObject = null;
        }
        setIsCameraOn(false);
        setIsScreenSharing(false);
    }, []);

    const stopAudio = useCallback(() => {
        if (speechRecognitionRef.current) {
            try { speechRecognitionRef.current.stop(); } catch (e) {}
            speechRecognitionRef.current = null;
        }
        if (audioStreamRef.current) {
            audioStreamRef.current.getTracks().forEach(track => track.stop());
            audioStreamRef.current = null;
        }
        if (scriptProcessorRef.current) {
            try { scriptProcessorRef.current.disconnect(); } catch (e) {}
            scriptProcessorRef.current = null;
        }
        if (mediaStreamSourceRef.current) {
            try { mediaStreamSourceRef.current.disconnect(); } catch (e) {}
            mediaStreamSourceRef.current = null;
        }
        if (muteGainRef.current) {
            try { muteGainRef.current.disconnect(); } catch (e) {}
            muteGainRef.current = null;
        }
        if (inputAudioContextRef.current && inputAudioContextRef.current.state !== 'closed') {
            try { inputAudioContextRef.current.close(); } catch (e) {}
            inputAudioContextRef.current = null;
        }
        setIsMicOn(false);
        setMicVolume(0);
        setIsUserSpeaking(false);
    }, []);

    const cleanupMedia = useCallback(() => {
        stopVideo();
        stopAudio();
    }, [stopVideo, stopAudio]);

    const stopLiveSession = useCallback(() => {
        manualCloseRef.current = true;
        liveReadyRef.current = false;
        setStatusMessage('Deteniendo sesión...');
        if (wsRef.current) {
            try { wsRef.current.close(1000, 'user_stopped'); } catch (e) {}
            wsRef.current = null;
        }
        activeAudioSourcesRef.current.forEach((src) => {
            try { src.stop(); } catch (e) {}
        });
        activeAudioSourcesRef.current.clear();
        nextAudioStartTimeRef.current = 0;
        cleanupMedia();
        if (outputAudioContextRef.current && outputAudioContextRef.current.state !== 'closed') {
            try { outputAudioContextRef.current.close(); } catch (e) {}
            outputAudioContextRef.current = null;
        }
        setIsLiveSessionActive(false);
        setIsConnecting(false);
        setIsModelSpeaking(false);
        setCurrentInterimUserText('');
        setCurrentInterimModelText('');
        currentInterimUserRef.current = '';
        currentInterimModelRef.current = '';
        setStatusMessage('Sesión finalizada. Haz clic en "Iniciar Sesión en Vivo" para reconectar.');
    }, [cleanupMedia]);

    const startLiveSession = useCallback(async (voiceOverride?: string) => {
        const voiceToUse = voiceOverride || selectedVoice;
        setPermissionError(null);
        setIsConnecting(true);
        setStatusMessage(`Solicitando acceso al micrófono y conectando (Voz: ${voiceToUse})...`);

        // Step 1: Request Microphone in direct user gesture context
        let audioStream: MediaStream | null = null;
        try {
            if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
                throw new Error('Tu navegador no admite la captura de audio o no se encuentra en un entorno seguro (HTTPS/localhost).');
            }

            audioStream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: true,
                    channelCount: 1,
                }
            });
            audioStreamRef.current = audioStream;
            setIsMicOn(true);
        } catch (err: any) {
            console.error('Error al solicitar permiso de micrófono:', err);
            setIsConnecting(false);
            if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
                setPermissionError('Permiso de micrófono denegado. Permite el acceso al micrófono en el ícono del candado/cámara de la barra de direcciones de tu navegador.');
            } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
                setPermissionError('No se encontró ningún micrófono conectado en tu equipo. Conecta un micrófono y vuelve a intentar.');
            } else {
                setPermissionError(`Error de micrófono: ${err.message || 'No se pudo acceder al micrófono'}`);
            }
            setStatusMessage('No se pudo iniciar la sesión por falta de acceso al micrófono.');
            return;
        }

        // Step 2: Initialize Web Audio Contexts during user click
        try {
            outputAudioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
            if (outputAudioContextRef.current.state === 'suspended') {
                await outputAudioContextRef.current.resume();
            }
            const outputGainNode = outputAudioContextRef.current.createGain();
            outputGainNode.connect(outputAudioContextRef.current.destination);
            nextAudioStartTimeRef.current = 0;

            // Setup input microphone audio graph
            await setupMicrophone(audioStream);

            // Step 3: Mint short-lived ephemeral token via /api/live-token (Vercel Serverless compatible)
            // and connect directly to Gemini Live WebSocket with automatic key rotation on failure
            manualCloseRef.current = false;
            liveReadyRef.current = false;

            const connectDirectLive = async (
                attempt: number,
                failedKeyIndex?: number,
                failureReason?: string
            ): Promise<void> => {
                if (manualCloseRef.current) return;

                setStatusMessage(
                    attempt === 0
                        ? `Solicitando token seguro de sesión (Voz: ${voiceToUse})...`
                        : `Rotando API Key y reconectando sesión (intento ${attempt + 1})...`
                );

                const tokenRes = await fetch('/api/live-token', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        voice: voiceToUse,
                        ...(typeof failedKeyIndex === 'number' ? { failedKeyIndex, failureReason } : {}),
                    }),
                });

                const tokenData = await tokenRes.json().catch(() => ({}));
                if (!tokenRes.ok || !tokenData?.token || !tokenData?.wsUrl) {
                    throw new Error(tokenData?.error || 'No se pudo obtener el token de sesión en vivo.');
                }

                if (
                    typeof tokenData.wsUrl !== 'string' ||
                    !tokenData.wsUrl.startsWith('wss://generativelanguage.googleapis.com/')
                ) {
                    throw new Error('URL de WebSocket inválida recibida del servidor.');
                }

                const wsUrl = `${tokenData.wsUrl}?access_token=${encodeURIComponent(tokenData.token)}`;
                const ws = new WebSocket(wsUrl);
                wsRef.current = ws;
                let didSetupComplete = false;
                let isRotating = false;

                ws.onopen = () => {
                    if (manualCloseRef.current) {
                        try { ws.close(1000); } catch (e) {}
                        return;
                    }
                    setStatusMessage('Conectado. Sincronizando sesión de audio con Gemini Live...');
                    ws.send(JSON.stringify({
                        setup: {
                            model: tokenData.model,
                            generationConfig: {
                                responseModalities: ['AUDIO'],
                                speechConfig: {
                                    voiceConfig: {
                                        prebuiltVoiceConfig: { voiceName: tokenData.voice || voiceToUse },
                                    },
                                },
                            },
                            systemInstruction: {
                                parts: [{ text: tokenData.systemInstruction }],
                            },
                            inputAudioTranscription: {},
                            outputAudioTranscription: {},
                        },
                    }));
                };

                ws.onmessage = async (event) => {
                    try {
                        const rawText =
                            typeof event.data === 'string'
                                ? event.data
                                : event.data instanceof Blob
                                    ? await event.data.text()
                                    : new TextDecoder().decode(event.data);

                        const msg = JSON.parse(rawText);

                        if (msg.setupComplete) {
                            didSetupComplete = true;
                            liveReadyRef.current = true;
                            setIsLiveSessionActive(true);
                            setIsConnecting(false);
                            setStatusMessage(`¡Sesión activa con voz ${tokenData.voice || voiceToUse}! Puedes hablar directamente.`);
                            return;
                        }

                        if (msg.serverContent) {
                            const sc = msg.serverContent;

                            if (sc.interrupted) {
                                activeAudioSourcesRef.current.forEach((src) => {
                                    try { src.stop(); } catch (e) {}
                                });
                                activeAudioSourcesRef.current.clear();
                                nextAudioStartTimeRef.current = 0;
                                setIsModelSpeaking(false);
                            }

                            const inputTrans = sc.inputTranscription?.text;
                            const interimInputTrans = sc.interimInputTranscription?.text;
                            const outputTrans = sc.outputTranscription?.text;

                            if (inputTrans) {
                                currentInputTransRef.current += inputTrans;
                                currentInterimUserRef.current = currentInputTransRef.current;
                                setCurrentInterimUserText(currentInputTransRef.current);
                            } else if (interimInputTrans) {
                                const combined = (currentInputTransRef.current + ' ' + interimInputTrans).trim();
                                currentInterimUserRef.current = combined;
                                setCurrentInterimUserText(combined);
                            }

                            const audioChunks: string[] = [];
                            let modelText = outputTrans || '';
                            if (Array.isArray(sc.modelTurn?.parts)) {
                                for (const part of sc.modelTurn.parts) {
                                    if (part?.inlineData?.data) {
                                        audioChunks.push(part.inlineData.data);
                                    }
                                    if (part?.text && !modelText.includes(part.text)) {
                                        modelText = (modelText ? modelText + ' ' : '') + part.text;
                                    }
                                }
                            }

                            if (modelText) {
                                currentOutputTransRef.current += modelText;
                                currentInterimModelRef.current = currentOutputTransRef.current;
                                setCurrentInterimModelText(currentOutputTransRef.current);
                            }

                            if (audioChunks.length > 0 && outputAudioContextRef.current) {
                                setIsModelSpeaking(true);
                                const audioContext = outputAudioContextRef.current;
                                if (audioContext.state === 'suspended') {
                                    await audioContext.resume();
                                }
                                for (const chunkBase64 of audioChunks) {
                                    nextAudioStartTimeRef.current = Math.max(
                                        nextAudioStartTimeRef.current,
                                        audioContext.currentTime
                                    );
                                    const audioBuffer = await decodeAudioData(
                                        decode(chunkBase64),
                                        audioContext,
                                        24000,
                                        1
                                    );
                                    const source = audioContext.createBufferSource();
                                    source.buffer = audioBuffer;
                                    source.connect(outputGainNode);
                                    activeAudioSourcesRef.current.add(source);
                                    source.start(nextAudioStartTimeRef.current);
                                    nextAudioStartTimeRef.current += audioBuffer.duration;

                                    source.onended = () => {
                                        activeAudioSourcesRef.current.delete(source);
                                        if (
                                            activeAudioSourcesRef.current.size === 0 &&
                                            audioContext.currentTime >= nextAudioStartTimeRef.current - 0.1
                                        ) {
                                            setIsModelSpeaking(false);
                                        }
                                    };
                                }
                            }

                            if (sc.turnComplete) {
                                const uText = (currentInputTransRef.current || currentInterimUserRef.current).trim();
                                const mText = (currentOutputTransRef.current || currentInterimModelRef.current).trim();

                                const newEntries: LiveTranscriptionItem[] = [];
                                if (uText) {
                                    newEntries.push({
                                        id: `user-${Date.now()}-${Math.random()}`,
                                        speaker: 'user',
                                        text: uText,
                                        timestamp: new Date(),
                                    });
                                }
                                if (mText) {
                                    newEntries.push({
                                        id: `model-${Date.now()}-${Math.random()}`,
                                        speaker: 'model',
                                        text: mText,
                                        timestamp: new Date(),
                                    });
                                }

                                if (newEntries.length > 0) {
                                    setLiveTranscriptions((prev) => [...prev, ...newEntries]);
                                }

                                currentInputTransRef.current = '';
                                currentOutputTransRef.current = '';
                                currentInterimUserRef.current = '';
                                currentInterimModelRef.current = '';
                                setCurrentInterimUserText('');
                                setCurrentInterimModelText('');
                                if (activeAudioSourcesRef.current.size === 0) {
                                    setIsModelSpeaking(false);
                                }
                            }
                        }
                    } catch (e) {
                        console.error('Error al procesar mensaje de Gemini Live:', e);
                    }
                };

                ws.onerror = (err) => {
                    console.error('Error de WebSocket directo con Gemini Live:', err);
                };

                ws.onclose = (ev) => {
                    liveReadyRef.current = false;
                    if (manualCloseRef.current || isRotating) return;

                    const reason = ev.reason || '';
                    const totalKeys = typeof tokenData.totalKeys === 'number' ? tokenData.totalKeys : 1;
                    const looksRotatable =
                        !didSetupComplete ||
                        [1007, 1008, 1011, 1013].includes(ev.code) ||
                        /quota|resource_exhausted|api key|rate limit|unavailable|overloaded/i.test(reason);

                    if (looksRotatable && attempt + 1 < totalKeys) {
                        isRotating = true;
                        void connectDirectLive(
                            attempt + 1,
                            tokenData.keyIndex,
                            reason || `ws_close_${ev.code}`
                        ).catch((retryErr: any) => {
                            setIsLiveSessionActive(false);
                            setIsConnecting(false);
                            const errMsg = retryErr?.message || 'No se pudo reconectar con otra API Key.';
                            setStatusMessage(`Sesión cerrada: ${errMsg}`);
                            setPermissionError(errMsg);
                            cleanupMedia();
                        });
                        return;
                    }

                    setIsLiveSessionActive(false);
                    setIsConnecting(false);
                    if (ev.code !== 1000) {
                        const closeMsg = reason || `Conexión cerrada por Gemini Live (código ${ev.code}).`;
                        setStatusMessage(`Sesión cerrada: ${closeMsg}`);
                        setPermissionError(closeMsg);
                    } else {
                        setStatusMessage('Conexión con Gemini Live finalizada.');
                    }
                    cleanupMedia();
                };
            };

            await connectDirectLive(0);

        } catch (error: any) {
            console.error('Error general al iniciar sesión en vivo:', error);
            liveReadyRef.current = false;
            setIsConnecting(false);
            setStatusMessage('No se pudo completar la conexión.');
            setPermissionError(error.message || String(error));
            cleanupMedia();
        }
    }, [cleanupMedia, setupMicrophone, selectedVoice]);

    const handleVoiceChange = useCallback((newVoice: string) => {
        setSelectedVoice(newVoice);
        if (isLiveSessionActive) {
            setStatusMessage(`Cambiando a la voz ${newVoice}...`);
            stopLiveSession();
            setTimeout(() => {
                startLiveSession(newVoice);
            }, 300);
        }
    }, [isLiveSessionActive, stopLiveSession, startLiveSession]);

    const startFrameCapture = useCallback(() => {
        if (frameIntervalRef.current) {
            clearInterval(frameIntervalRef.current);
        }

        frameIntervalRef.current = window.setInterval(() => {
            const video = videoRef.current;
            const canvas = canvasRef.current;
            if (!video || !canvas || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
                return;
            }

            // Downscale image to max 640px for small payload and fast transfer
            const MAX_DIM = 640;
            let width = video.videoWidth;
            let height = video.videoHeight;
            if (width > MAX_DIM || height > MAX_DIM) {
                if (width > height) {
                    height = Math.round((height * MAX_DIM) / width);
                    width = MAX_DIM;
                } else {
                    width = Math.round((width * MAX_DIM) / height);
                    height = MAX_DIM;
                }
            }

            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            if (!ctx) return;

            ctx.drawImage(video, 0, 0, width, height);
            canvas.toBlob((blob) => {
                if (blob && wsRef.current && wsRef.current.readyState === WebSocket.OPEN && liveReadyRef.current) {
                    const reader = new FileReader();
                    reader.onload = () => {
                        const result = reader.result as string;
                        if (result && result.includes(',')) {
                            const base64Data = result.split(',')[1];
                            if (base64Data) {
                                wsRef.current?.send(JSON.stringify({
                                    realtimeInput: {
                                        video: {
                                            data: base64Data,
                                            mimeType: 'image/jpeg',
                                        },
                                    },
                                }));
                            }
                        }
                    };
                    reader.readAsDataURL(blob);
                }
            }, 'image/jpeg', 0.6);
        }, 1000);
    }, []);

    const toggleMedia = useCallback(async (type: 'camera' | 'screen' | 'mic') => {
        if (!isLiveSessionActive) return;

        if (type === 'mic') {
            if (isMicOn) {
                audioStreamRef.current?.getAudioTracks().forEach(track => { track.enabled = false; });
                setIsMicOn(false);
                setMicVolume(0);
                setIsUserSpeaking(false);
            } else {
                const audioTrack = audioStreamRef.current?.getAudioTracks()[0];
                if (audioTrack && audioTrack.readyState === 'live') {
                    audioTrack.enabled = true;
                    setIsMicOn(true);
                } else {
                    try {
                        const audioStream = await navigator.mediaDevices.getUserMedia({
                            audio: {
                                echoCancellation: true,
                                noiseSuppression: true,
                                autoGainControl: true,
                            }
                        });
                        audioStreamRef.current = audioStream;
                        await setupMicrophone(audioStream);
                        setIsMicOn(true);
                        setPermissionError(null);
                    } catch (err: any) {
                        console.error('Error al reactivar micrófono:', err);
                        setPermissionError('No se pudo acceder al micrófono.');
                    }
                }
            }
            return;
        }

        if (type === 'camera') {
            if (isCameraOn) {
                stopVideo();
                return;
            }

            stopVideo(); // Clear any existing screen share or camera stream

            try {
                const stream = await navigator.mediaDevices.getUserMedia({
                    video: { width: { ideal: 640 }, height: { ideal: 480 } }
                });
                videoStreamRef.current = stream;
                if (videoRef.current) {
                    videoRef.current.srcObject = stream;
                    videoRef.current.play().catch(console.error);
                }
                setIsCameraOn(true);
                setIsScreenSharing(false);

                stream.getVideoTracks()[0].onended = () => {
                    stopVideo();
                };

                startFrameCapture();
            } catch (err) {
                console.error('Error al acceder a la cámara:', err);
                setPermissionError('No se pudo acceder a la cámara.');
            }
            return;
        }

        if (type === 'screen') {
            if (isScreenSharing) {
                stopVideo();
                return;
            }

            stopVideo(); // Clear any existing camera or screen share stream

            if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
                setPermissionError('Tu navegador o el entorno actual no admite la API de compartir pantalla.');
                return;
            }

            try {
                const stream = await navigator.mediaDevices.getDisplayMedia({
                    video: {
                        displaySurface: 'monitor',
                    } as any
                });
                videoStreamRef.current = stream;
                if (videoRef.current) {
                    videoRef.current.srcObject = stream;
                    videoRef.current.play().catch(console.error);
                }
                setIsScreenSharing(true);
                setIsCameraOn(false);
                setPermissionError(null);

                stream.getVideoTracks()[0].onended = () => {
                    stopVideo();
                };

                startFrameCapture();
            } catch (err: any) {
                console.error('Error al compartir pantalla:', err);
                const isIframe = window.self !== window.top;
                if (err.name === 'NotAllowedError' || err.name === 'SecurityError' || isIframe) {
                    setPermissionError('El navegador o iframe restringió compartir pantalla. Haz clic abajo para abrir en una nueva pestaña.');
                } else {
                    setPermissionError(`No se pudo compartir la pantalla: ${err.message || 'Permiso denegado'}`);
                }
            }
            return;
        }
    }, [isLiveSessionActive, isCameraOn, isScreenSharing, isMicOn, stopVideo, setupMicrophone, startFrameCapture]);
    
    useEffect(() => {
        return () => {
            stopLiveSession();
        };
    }, [stopLiveSession]);

    const handleSendTextMessage = useCallback(async () => {
        if (!textInput.trim() || isChatLoading) return;
        
        const userMessage: ChatMessageType = { sender: 'user', text: textInput };
        setChatMessages(prev => [...prev, userMessage]);
        const prompt = textInput;
        setTextInput('');
        setIsChatLoading(true);

        try {
            const response = await fetch('/api/chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ message: prompt, isSearchGrounded })
            });

            if (!response.ok) {
                const errData = await response.json().catch(() => ({}));
                throw new Error(errData.error || 'Fallo en la solicitud al servidor');
            }

            const data = await response.json();
            const assistantMessage: ChatMessageType = {
                sender: 'assistant',
                text: data.text || 'Sin respuesta',
                sources: data.sources,
                searchQueries: data.searchQueries
            };
            setChatMessages(prev => [...prev, assistantMessage]);

        } catch (error: any) {
            console.error('Error en chat de texto:', error);
            const errorMessage: ChatMessageType = {
                sender: 'assistant',
                text: `Error: ${error.message || 'No se pudo obtener respuesta del servidor'}`
            };
            setChatMessages(prev => [...prev, errorMessage]);
        } finally {
            setIsChatLoading(false);
        }
    }, [textInput, isChatLoading, isSearchGrounded]);

    return (
        <div className="flex h-screen bg-gray-900 text-gray-100 font-sans">
            {/* Main Stage: Video / Camera / Screen & Control Toolbar */}
            <main className="flex-1 flex flex-col p-4 gap-3">
                <div className="flex-1 bg-black rounded-xl relative flex items-center justify-center overflow-hidden border border-gray-800 shadow-2xl">
                    <video ref={videoRef} className="h-full w-full object-contain" autoPlay playsInline muted />
                    
                    {!isCameraOn && !isScreenSharing && (
                        <div className="absolute text-center text-gray-400 p-6 max-w-lg">
                            <div className="relative inline-block mb-3">
                                <div className={`w-20 h-20 rounded-full flex items-center justify-center mx-auto transition-all ${
                                    isLiveSessionActive 
                                        ? (isUserSpeaking ? 'bg-emerald-500/20 text-emerald-400 ring-4 ring-emerald-500/40 animate-pulse' : 'bg-blue-500/20 text-blue-400') 
                                        : 'bg-gray-800 text-gray-500'
                                }`}>
                                    {isLiveSessionActive ? (
                                        <MicIcon className="w-10 h-10" />
                                    ) : (
                                        <CameraIcon className="w-10 h-10" />
                                    )}
                                </div>
                                {isLiveSessionActive && (
                                    <span className="absolute bottom-0 right-0 w-5 h-5 bg-emerald-500 border-2 border-black rounded-full flex items-center justify-center">
                                        <span className="w-2 h-2 bg-white rounded-full animate-ping"></span>
                                    </span>
                                )}
                            </div>

                            <h2 className="text-xl font-bold text-white mb-1">
                                {isLiveSessionActive 
                                    ? (isUserSpeaking ? '¡Te estamos escuchando!' : 'Sesión en Vivo Conectada') 
                                    : 'Asistente Multimodal en Vivo'}
                            </h2>
                            <p className="text-sm text-gray-400 mt-1 max-w-sm mx-auto">{statusMessage}</p>

                            {/* Live Audio Visualizer Bar when session is active */}
                            {isLiveSessionActive && (
                                <div className="mt-4 p-3 bg-gray-900/90 rounded-xl border border-gray-700/80 shadow-lg">
                                    <div className="flex items-center justify-between text-xs mb-1.5 font-medium">
                                        <span className="flex items-center gap-1.5 text-gray-300">
                                            <span className={`w-2.5 h-2.5 rounded-full ${isMicOn ? (isUserSpeaking ? 'bg-emerald-400 animate-ping' : 'bg-emerald-500') : 'bg-red-500'}`}></span>
                                            {isMicOn ? (isUserSpeaking ? 'Micrófono: Detectando voz' : 'Micrófono: Escuchando') : 'Micrófono: Silenciado'}
                                        </span>
                                        <span className="text-[11px] text-gray-400 font-mono">{micVolume}%</span>
                                    </div>
                                    <div className="w-full bg-gray-800 h-2.5 rounded-full overflow-hidden p-0.5 border border-gray-700">
                                        <div 
                                            className={`h-full rounded-full transition-all duration-75 ${
                                                micVolume > 40 ? 'bg-emerald-400' : (micVolume > 10 ? 'bg-blue-400' : 'bg-gray-600')
                                            }`} 
                                            style={{ width: `${Math.max(5, micVolume)}%` }}
                                        />
                                    </div>
                                </div>
                            )}

                            {permissionError && (
                                <div className="mt-4 p-3 bg-red-950/80 border border-red-700/70 rounded-xl flex flex-col items-center gap-2">
                                    <p className="text-xs text-red-300 font-medium leading-relaxed">{permissionError}</p>
                                    <div className="flex flex-wrap gap-2 justify-center">
                                        <button
                                            onClick={() => startLiveSession()}
                                            className="px-3 py-1 bg-red-700 hover:bg-red-600 text-white text-xs font-semibold rounded-lg shadow transition-all"
                                        >
                                            Reintentar Acceso
                                        </button>
                                        <button
                                            onClick={() => window.open(window.location.href, '_blank')}
                                            className="px-3 py-1 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-lg shadow inline-flex items-center gap-1.5 transition-all"
                                        >
                                            <svg xmlns="http://www.w3.org/2000/svg" className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                                            </svg>
                                            Abrir app en nueva pestaña
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}
                    <canvas ref={canvasRef} className="hidden"></canvas>
                </div>

                {/* Control Bar */}
                <div className="bg-gray-800 rounded-xl p-3 flex flex-wrap items-center justify-between gap-3 border border-gray-700 shadow-md">
                    {/* Voice Selection */}
                    <div className="flex items-center gap-2 bg-gray-900/90 border border-gray-700 rounded-lg px-3 py-1.5 shadow-inner">
                        <label htmlFor="voice-select" className="flex items-center gap-1.5 text-xs text-gray-400 font-medium cursor-pointer">
                            <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4 text-blue-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 100-6 3 3 0 000 6z" />
                            </svg>
                            <span className="hidden sm:inline">Voz del Asistente:</span>
                            <span className="sm:hidden">Voz:</span>
                        </label>
                        <select
                            id="voice-select"
                            value={selectedVoice}
                            onChange={(e) => handleVoiceChange(e.target.value)}
                            className="bg-gray-900 text-xs font-semibold text-white focus:outline-none cursor-pointer pr-1 py-0.5 rounded border-0"
                            title="Selecciona la voz predefinida para la respuesta de audio"
                        >
                            {PREBUILT_VOICES.map((v) => (
                                <option key={v.id} value={v.id} className="bg-gray-850 text-gray-100">
                                    {v.name} ({v.tone})
                                </option>
                            ))}
                        </select>
                        {isLiveSessionActive && (
                            <span className="text-[10px] text-emerald-400 bg-emerald-950/90 border border-emerald-600/40 px-1.5 py-0.5 rounded font-mono flex items-center gap-1 shrink-0" title="Voz activa en la transmisión actual">
                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                                En vivo
                            </span>
                        )}
                    </div>

                    {/* Microphone Volume Mini Gauge */}
                    {isLiveSessionActive && (
                        <div className="hidden md:flex items-center gap-2 px-3 py-1.5 bg-gray-900/80 rounded-lg border border-gray-700/80 text-xs text-gray-300">
                            <span className={`w-2 h-2 rounded-full ${isUserSpeaking ? 'bg-emerald-400 animate-ping' : (isMicOn ? 'bg-emerald-500' : 'bg-gray-500')}`} />
                            <span className="text-gray-400">Micrófono:</span>
                            <div className="flex items-center gap-0.5 h-3">
                                {[1, 2, 3, 4, 5].map((bar) => (
                                    <div 
                                        key={bar} 
                                        className={`w-1 rounded-full transition-all duration-75 ${
                                            micVolume >= bar * 18 
                                                ? (bar > 3 ? 'bg-emerald-400 h-3.5' : 'bg-blue-400 h-2.5') 
                                                : 'bg-gray-700 h-1'
                                        }`} 
                                    />
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Session Controls */}
                    <div className="flex items-center gap-3">
                        {!isLiveSessionActive ? (
                            <button 
                                onClick={() => startLiveSession()} 
                                disabled={isConnecting}
                                className="bg-blue-600 hover:bg-blue-500 disabled:bg-blue-800 text-white font-semibold py-2 px-5 rounded-full flex items-center gap-2 transition-all shadow-lg active:scale-95 text-sm"
                            >
                                {isConnecting ? (
                                    <>
                                        <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                                        <span>Conectando...</span>
                                    </>
                                ) : (
                                    <>
                                        <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" />
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                                        </svg>
                                        <span>Iniciar Sesión en Vivo</span>
                                    </>
                                )}
                            </button>
                        ) : (
                            <>
                                <button onClick={stopLiveSession} className="bg-red-600 hover:bg-red-500 text-white font-medium py-2 px-4 rounded-full flex items-center gap-2 transition-all active:scale-95 text-sm shadow">
                                    <StopCircleIcon className="w-4 h-4" />
                                    <span>Detener Sesión</span>
                                </button>
                                <div className="h-6 border-l border-gray-600"></div>
                                <button 
                                    onClick={() => toggleMedia('mic')} 
                                    className={`p-2.5 rounded-full transition-all ${isMicOn ? 'bg-emerald-600 text-white shadow-md' : 'bg-red-800/80 hover:bg-red-700 text-white ring-2 ring-red-500'}`} 
                                    title={isMicOn ? "Silenciar Micrófono" : "Activar Micrófono"}
                                >
                                    {isMicOn ? <MicIcon className="w-4 h-4" /> : <MicOffIcon className="w-4 h-4" />}
                                </button>
                                <button 
                                    onClick={() => toggleMedia('camera')} 
                                    className={`p-2.5 rounded-full transition-all ${isCameraOn ? 'bg-blue-600 text-white shadow-md' : 'bg-gray-700 hover:bg-gray-600 text-gray-300'}`} 
                                    title="Cámara"
                                >
                                    {isCameraOn ? <VideoIcon className="w-4 h-4" /> : <VideoOffIcon className="w-4 h-4" />}
                                </button>
                                <button 
                                    onClick={() => toggleMedia('screen')} 
                                    className={`p-2.5 rounded-full transition-all ${isScreenSharing ? 'bg-blue-600 text-white shadow-md' : 'bg-gray-700 hover:bg-gray-600 text-gray-300'}`} 
                                    title="Compartir Pantalla"
                                >
                                    {isScreenSharing ? <ScreenShareOffIcon className="w-4 h-4" /> : <ScreenShareIcon className="w-4 h-4" />}
                                </button>
                            </>
                        )}
                    </div>
                </div>
            </main>

            {/* Right Panel: Live Transcriptions & Text Chat */}
            <aside className="w-[38%] max-w-md bg-gray-800 flex flex-col border-l border-gray-700">
                <div className="p-3 border-b border-gray-700">
                    <div className="flex bg-gray-900 rounded-lg p-1 gap-1">
                        <button 
                            onClick={() => setActiveTab('live')} 
                            className={`flex-1 py-2 text-xs sm:text-sm font-semibold rounded-md transition-all flex items-center justify-center gap-1.5 ${
                                activeTab === 'live' ? 'bg-blue-600 text-white shadow' : 'text-gray-400 hover:text-gray-200'
                            }`}
                        >
                            <span>Conversación en Vivo</span>
                            {isLiveSessionActive && (
                                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                            )}
                        </button>
                        <button 
                            onClick={() => setActiveTab('text')} 
                            className={`flex-1 py-2 text-xs sm:text-sm font-semibold rounded-md transition-all ${
                                activeTab === 'text' ? 'bg-blue-600 text-white shadow' : 'text-gray-400 hover:text-gray-200'
                            }`}
                        >
                            Chat de Texto y Web
                        </button>
                    </div>
                </div>
                
                {activeTab === 'live' ? (
                    <div className="flex-1 flex flex-col min-h-0">
                        {/* Live Header Status */}
                        <div className="px-3.5 py-2.5 bg-gray-850 border-b border-gray-700 flex items-center justify-between text-xs text-gray-300">
                            <span className="flex items-center gap-2 font-medium">
                                <span className={`w-2.5 h-2.5 rounded-full ${isLiveSessionActive ? 'bg-emerald-400 animate-pulse' : 'bg-gray-500'}`}></span>
                                <span>Voz: <strong className="text-blue-400">{selectedVoice}</strong></span>
                            </span>
                            <div className="flex items-center gap-2">
                                {isModelSpeaking && (
                                    <span className="text-[11px] text-blue-300 bg-blue-950/80 border border-blue-600/40 px-2 py-0.5 rounded-full flex items-center gap-1 animate-pulse">
                                        🔊 Gemini hablando...
                                    </span>
                                )}
                                {isUserSpeaking && (
                                    <span className="text-[11px] text-emerald-300 bg-emerald-950/80 border border-emerald-600/40 px-2 py-0.5 rounded-full flex items-center gap-1 animate-pulse">
                                        🎤 Voz detectada
                                    </span>
                                )}
                            </div>
                        </div>

                        {/* Dialogue transcript container */}
                        <div ref={chatScrollRef} className="flex-1 p-4 overflow-y-auto space-y-4">
                            {liveTranscriptions.length === 0 && !currentInterimUserText && !currentInterimModelText && (
                                <div className="text-center text-gray-400 my-auto py-12 px-4 space-y-3">
                                    <div className="w-12 h-12 rounded-full bg-gray-700 flex items-center justify-center mx-auto text-gray-400">
                                        <MicIcon className="w-6 h-6" />
                                    </div>
                                    <h3 className="font-semibold text-gray-300 text-sm">Transcripción en tiempo real</h3>
                                    <p className="text-xs text-gray-500 leading-relaxed max-w-xs mx-auto">
                                        Habla por el micrófono y tus palabras aparecerán transcritas al instante. Gemini responderá en audio y texto simultáneamente.
                                    </p>
                                    {!isLiveSessionActive && (
                                        <button
                                            onClick={() => startLiveSession()}
                                            className="px-4 py-1.5 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-lg shadow transition-all"
                                        >
                                            Iniciar Sesión para Hablar
                                        </button>
                                    )}
                                </div>
                            )}

                            {/* Finished Dialogue Turns */}
                            {liveTranscriptions.map((item) => (
                                <div key={item.id} className={`flex ${item.speaker === 'user' ? 'justify-end' : 'justify-start'}`}>
                                    <div className={`p-3.5 rounded-2xl max-w-[85%] shadow-md ${
                                        item.speaker === 'user' 
                                            ? 'bg-blue-600 text-white rounded-br-sm' 
                                            : 'bg-gray-700/90 text-gray-100 rounded-bl-sm border border-gray-600/60'
                                    }`}>
                                        <div className="flex items-center justify-between gap-2 mb-1">
                                            <span className="text-[10px] font-bold tracking-wider uppercase opacity-80">
                                                {item.speaker === 'user' ? 'Tú' : `Asistente Gemini (${selectedVoice})`}
                                            </span>
                                            <span className="text-[9px] opacity-60 font-mono">
                                                {item.timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                                            </span>
                                        </div>
                                        <p className="text-sm leading-relaxed whitespace-pre-wrap">{item.text}</p>
                                    </div>
                                </div>
                            ))}

                            {/* Active Interim User Speech (Real-time while speaking) */}
                            {currentInterimUserText && (
                                <div className="flex justify-end">
                                    <div className="p-3.5 rounded-2xl max-w-[85%] bg-blue-600/75 border border-blue-400/50 text-white rounded-br-sm shadow-md animate-pulse">
                                        <div className="flex items-center gap-1.5 mb-1 text-[10px] font-bold tracking-wider uppercase text-blue-200">
                                            <span className="w-2 h-2 rounded-full bg-white animate-ping"></span>
                                            <span>Tú (escuchando...)</span>
                                        </div>
                                        <p className="text-sm leading-relaxed">{currentInterimUserText}</p>
                                    </div>
                                </div>
                            )}

                            {/* Active Interim Model Speech (Real-time while responding) */}
                            {currentInterimModelText && (
                                <div className="flex justify-start">
                                    <div className="p-3.5 rounded-2xl max-w-[85%] bg-gray-700/80 border border-blue-500/50 text-gray-100 rounded-bl-sm shadow-md">
                                        <div className="flex items-center gap-1.5 mb-1 text-[10px] font-bold tracking-wider uppercase text-blue-400">
                                            <span className="w-2 h-2 rounded-full bg-blue-400 animate-ping"></span>
                                            <span>Gemini respondiendo...</span>
                                        </div>
                                        <p className="text-sm leading-relaxed">{currentInterimModelText}</p>
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Live Micro Status Footer */}
                        {isLiveSessionActive && (
                            <div className="p-3 bg-gray-850 border-t border-gray-700/80 flex items-center justify-between text-xs">
                                <div className="flex items-center gap-2">
                                    <span className={`w-2.5 h-2.5 rounded-full ${isMicOn ? 'bg-emerald-400' : 'bg-red-500'}`} />
                                    <span className="text-gray-300 font-medium">
                                        {isMicOn ? 'Micrófono activo y transmitiendo' : 'Micrófono en silencio'}
                                    </span>
                                </div>
                                <button
                                    onClick={() => toggleMedia('mic')}
                                    className="text-xs text-blue-400 hover:text-blue-300 underline font-medium"
                                >
                                    {isMicOn ? 'Silenciar' : 'Activar micrófono'}
                                </button>
                            </div>
                        )}
                    </div>
                ) : (
                    /* Text Chat Tab with Google Search Grounding */
                    <div className="flex-1 flex flex-col min-h-0">
                        <div className="flex-1 p-4 overflow-y-auto space-y-4">
                            {chatMessages.length === 0 && (
                                <p className="text-center text-gray-500 py-8 text-sm">
                                    Escribe un mensaje para chatear con Gemini con búsqueda en Google en tiempo real.
                                </p>
                            )}
                            {chatMessages.map((msg, index) => <ChatMessage key={index} message={msg} />)}
                            {isChatLoading && <ChatMessage message={{ sender: 'assistant', text: '...', isLoading: true }} />}
                        </div>
                        <div className="p-4 border-t border-gray-700 bg-gray-850 space-y-2">
                            <div className="flex items-center justify-between text-xs">
                                <button
                                    onClick={() => setIsSearchGrounded(prev => !prev)}
                                    className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full transition-all font-medium border ${
                                        isSearchGrounded 
                                            ? 'bg-blue-900/60 text-blue-300 border-blue-500/50 hover:bg-blue-800/60' 
                                            : 'bg-gray-800 text-gray-400 border-gray-700 hover:bg-gray-750'
                                    }`}
                                    title="Activa o desactiva la búsqueda web de Google en tiempo real"
                                >
                                    <span className="text-sm">🌐</span>
                                    <span>Búsqueda Google (Grounding): {isSearchGrounded ? 'Activada' : 'Desactivada'}</span>
                                </button>
                            </div>
                            <div className="flex items-center bg-gray-900 rounded-xl border border-gray-700 focus-within:border-blue-500 transition-all">
                                <input
                                    type="text"
                                    value={textInput}
                                    onChange={(e) => setTextInput(e.target.value)}
                                    onKeyDown={(e) => e.key === 'Enter' && handleSendTextMessage()}
                                    placeholder="Escribe un mensaje o pregunta..."
                                    className="flex-1 bg-transparent p-3 text-sm focus:outline-none placeholder-gray-500"
                                />
                                <button onClick={handleSendTextMessage} disabled={isChatLoading || !textInput.trim()} className="p-3 text-blue-500 hover:text-blue-400 disabled:text-gray-600 transition-colors">
                                    <SendIcon className="w-5 h-5" />
                                </button>
                            </div>
                        </div>
                    </div>
                )}
            </aside>
        </div>
    );
};

export default App;
