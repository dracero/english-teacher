import { generateChatResponse } from '../lib/chatService.js';
import { extractErrorInfo } from '../lib/geminiKeyPool.js';

interface VercelRequest {
  method?: string;
  body?: unknown;
}

interface VercelResponse {
  status: (code: number) => VercelResponse;
  json: (body: unknown) => void;
  setHeader: (name: string, value: string) => void;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const { message, isSearchGrounded = true } = body as {
      message?: unknown;
      isSearchGrounded?: unknown;
    };

    if (typeof message !== 'string') {
      return res.status(400).json({ error: 'El mensaje es obligatorio.' });
    }

    const result = await generateChatResponse({
      message,
      isSearchGrounded: Boolean(isSearchGrounded),
    });

    return res.status(200).json(result);
  } catch (error: unknown) {
    console.error('Error en /api/chat (Vercel):', error);
    const { status, message } = extractErrorInfo(error);
    const httpStatus = status && status >= 400 && status < 600 ? status : 500;
    return res.status(httpStatus).json({
      error: message || 'Error interno del servidor.',
    });
  }
}
