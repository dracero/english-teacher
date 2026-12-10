import { getKeyPoolStatus } from '../lib/geminiKeyPool.js';

interface VercelRequest {
  method?: string;
}

interface VercelResponse {
  status: (code: number) => VercelResponse;
  json: (body: unknown) => void;
  setHeader: (name: string, value: string) => void;
}

export default function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method && req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const pool = getKeyPoolStatus();
  return res.status(200).json({
    status: 'ok',
    hasKey: pool.hasKeys,
    totalKeys: pool.totalKeys,
    healthyKeys: pool.healthyKeys,
  });
}
