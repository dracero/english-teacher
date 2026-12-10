import { createLiveEphemeralToken } from '../lib/liveTokenService.js';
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
    const { voice, failedKeyIndex, failureReason } = body as {
      voice?: unknown;
      failedKeyIndex?: unknown;
      failureReason?: unknown;
    };

    const payload = await createLiveEphemeralToken({
      voice: typeof voice === 'string' ? voice : undefined,
      failedKeyIndex: typeof failedKeyIndex === 'number' ? failedKeyIndex : undefined,
      failureReason: typeof failureReason === 'string' ? failureReason.slice(0, 200) : undefined,
    });

    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json(payload);
  } catch (error: unknown) {
    console.error('Error en /api/live-token (Vercel):', error);
    const { status, message } = extractErrorInfo(error);
    const httpStatus = status && status >= 400 && status < 600 ? status : 500;
    return res.status(httpStatus).json({
      error: message || 'No se pudo generar el token de sesión en vivo.',
    });
  }
}
