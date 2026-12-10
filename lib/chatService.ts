import { executeWithKeyRotation, isQuotaOrRateLimitError, extractErrorInfo } from './geminiKeyPool.js';

export interface ChatRequestInput {
  message: string;
  isSearchGrounded?: boolean;
}

export interface ChatResult {
  text: string;
  sources: any[];
  searchQueries: string[];
}

const MAX_MESSAGE_LENGTH = 32_000;
const PRIMARY_CHAT_MODEL = process.env.GEMINI_CHAT_MODEL || 'gemini-4-hydrogen';
const FALLBACK_CHAT_MODEL = process.env.GEMINI_CHAT_FALLBACK_MODEL || 'gemini-3.5-flash-lite';

const SYSTEM_INSTRUCTION =
  'Eres un asistente inteligente, amable y servicial. Responde siempre en español de manera clara, fluida y concisa. Si el usuario te envía un enlace (URL) o información reciente, analízalo con precisión. Si una página web tiene muro de pago (paywall) o bloqueo anti-bot, explícaselo claramente.';

export async function generateChatResponse(input: ChatRequestInput): Promise<ChatResult> {
  const { message, isSearchGrounded = true } = input;

  if (!message || typeof message !== 'string' || !message.trim()) {
    const err = new Error('El mensaje es obligatorio.');
    (err as any).status = 400;
    throw err;
  }

  if (message.length > MAX_MESSAGE_LENGTH) {
    const err = new Error(`El mensaje excede el límite máximo permitido (${MAX_MESSAGE_LENGTH} caracteres).`);
    (err as any).status = 400;
    throw err;
  }

  const config: Record<string, any> = {
    systemInstruction: SYSTEM_INSTRUCTION,
    tools: [],
  };

  if (isSearchGrounded) {
    config.tools.push({ googleSearch: {} });
  }

  if (/https?:\/\/[^\s]+/.test(message)) {
    config.tools.push({ urlContext: {} });
  }

  if (config.tools.length === 0) {
    delete config.tools;
  }

  let response: any;

  try {
    const { result } = await executeWithKeyRotation(async (ai) => {
      return ai.models.generateContent({
        model: PRIMARY_CHAT_MODEL,
        contents: message,
        config,
      });
    });
    response = result;
  } catch (primaryError) {
    const { status, message: errMsg } = extractErrorInfo(primaryError);
    const shouldTryLiteFallback =
      isQuotaOrRateLimitError(primaryError) ||
      status === 503 ||
      status === 404 ||
      errMsg.toLowerCase().includes('high demand');

    if (!shouldTryLiteFallback) {
      throw primaryError;
    }

    console.warn(
      `[ChatService] Fallo con ${PRIMARY_CHAT_MODEL} en el pool de claves. Reintentando con modelo de respaldo ${FALLBACK_CHAT_MODEL}...`
    );

    const fallbackConfig = { ...config };
    if (isQuotaOrRateLimitError(primaryError) && fallbackConfig.tools) {
      delete fallbackConfig.tools;
    }

    const { result } = await executeWithKeyRotation(async (ai) => {
      return ai.models.generateContent({
        model: FALLBACK_CHAT_MODEL,
        contents: message,
        config: fallbackConfig,
      });
    });
    response = result;
  }

  const text = response?.text || '';
  const groundingMetadata = response?.candidates?.[0]?.groundingMetadata;
  const sources = groundingMetadata?.groundingChunks || [];
  const searchQueries = groundingMetadata?.webSearchQueries || [];

  return {
    text,
    sources,
    searchQueries,
  };
}
