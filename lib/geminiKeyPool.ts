import { GoogleGenAI } from '@google/genai';

export type GeminiApiVersion = 'v1alpha' | 'v1beta';

export interface KeyCandidate {
  apiKey: string;
  index: number;
  total: number;
}

export interface KeyPoolStatus {
  hasKeys: boolean;
  totalKeys: number;
  activeKeyIndex: number;
  healthyKeys: number;
}

const RATE_LIMIT_COOLDOWN_MS = 60_000; // 1 minute for 429 / quota
const INVALID_KEY_COOLDOWN_MS = 5 * 60_000; // 5 minutes for invalid/unauthorized key
const TRANSIENT_COOLDOWN_MS = 15_000; // 15 seconds for 5xx / transient failures

let currentIndex = 0;
const cooldownUntil = new Map<string, number>();
const clientCache = new Map<string, GoogleGenAI>();

function splitKeyList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[\s,;]+/)
    .map((k) => k.trim())
    .filter(Boolean);
}

/**
 * Loads all Gemini API keys configured via server environment variables.
 * Supported formats:
 * - GEMINI_API_KEYS=key1,key2,key3
 * - GEMINI_API_KEY=key1
 * - GEMINI_API_KEY_1=key1, GEMINI_API_KEY_2=key2, ...
 * - API_KEYS / API_KEY (fallback compatibility)
 */
export function getConfiguredApiKeys(): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (key: string) => {
    const trimmed = key.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      keys.push(trimmed);
    }
  };

  for (const k of splitKeyList(process.env.GEMINI_API_KEYS)) {
    pushUnique(k);
  }

  if (process.env.GEMINI_API_KEY) {
    for (const k of splitKeyList(process.env.GEMINI_API_KEY)) {
      pushUnique(k);
    }
  }

  // Support numbered keys: GEMINI_API_KEY_1, GEMINI_API_KEY_2, ...
  const numberedEnvKeys = Object.keys(process.env)
    .filter((name) => /^GEMINI_API_KEY_\d+$/.test(name))
    .sort((a, b) => {
      const numA = parseInt(a.replace('GEMINI_API_KEY_', ''), 10);
      const numB = parseInt(b.replace('GEMINI_API_KEY_', ''), 10);
      return numA - numB;
    });

  for (const envName of numberedEnvKeys) {
    const val = process.env[envName];
    if (val) pushUnique(val);
  }

  for (const k of splitKeyList(process.env.API_KEYS)) {
    pushUnique(k);
  }

  if (process.env.API_KEY) {
    for (const k of splitKeyList(process.env.API_KEY)) {
      pushUnique(k);
    }
  }

  return keys;
}

export function getKeyPoolStatus(): KeyPoolStatus {
  const keys = getConfiguredApiKeys();
  const now = Date.now();
  const healthyKeys = keys.filter((k) => (cooldownUntil.get(k) ?? 0) <= now).length;
  return {
    hasKeys: keys.length > 0,
    totalKeys: keys.length,
    activeKeyIndex: keys.length > 0 ? currentIndex % keys.length : 0,
    healthyKeys,
  };
}

export function getClientForKey(apiKey: string, apiVersion?: GeminiApiVersion): GoogleGenAI {
  const cacheKey = `${apiVersion ?? 'default'}:${apiKey}`;
  let client = clientCache.get(cacheKey);
  if (!client) {
    client = new GoogleGenAI({
      apiKey,
      ...(apiVersion ? { apiVersion } : {}),
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    clientCache.set(cacheKey, client);
  }
  return client;
}

export function extractErrorInfo(error: unknown): { status?: number; message: string; code?: number } {
  if (!error) return { message: 'Unknown error' };
  const errObj = error as any;
  const status = typeof errObj?.status === 'number'
    ? errObj.status
    : (typeof errObj?.statusCode === 'number' ? errObj.statusCode : undefined);
  const code = typeof errObj?.code === 'number' ? errObj.code : undefined;
  const message = typeof errObj?.message === 'string'
    ? errObj.message
    : (typeof errObj?.reason === 'string' ? errObj.reason : String(error));
  return { status, message, code };
}

export function isInvalidKeyError(error: unknown): boolean {
  const { status, message, code } = extractErrorInfo(error);
  const lower = message.toLowerCase();
  return (
    status === 401 ||
    status === 403 ||
    code === 1007 ||
    code === 1008 ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('api key expired') ||
    lower.includes('invalid api key') ||
    lower.includes('permission_denied') ||
    lower.includes('unauthenticated')
  );
}

export function isQuotaOrRateLimitError(error: unknown): boolean {
  const { status, message } = extractErrorInfo(error);
  const lower = message.toLowerCase();
  return (
    status === 429 ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests')
  );
}

export function isRotatableError(error: unknown): boolean {
  if (isInvalidKeyError(error) || isQuotaOrRateLimitError(error)) {
    return true;
  }
  const { status, message, code } = extractErrorInfo(error);
  const lower = message.toLowerCase();
  if (status && [408, 429, 500, 502, 503, 504].includes(status)) {
    return true;
  }
  if (code && [1007, 1008, 1011, 1013].includes(code)) {
    return true;
  }
  return (
    lower.includes('unavailable') ||
    lower.includes('overloaded') ||
    lower.includes('high demand') ||
    lower.includes('internal error') ||
    lower.includes('timeout') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('fetch failed') ||
    lower.includes('network')
  );
}

export function markKeyFailed(apiKey: string, error: unknown, keyIndex?: number, totalKeys?: number): void {
  const now = Date.now();
  let duration = TRANSIENT_COOLDOWN_MS;
  let reasonLabel = 'error transitorio';

  if (isInvalidKeyError(error)) {
    duration = INVALID_KEY_COOLDOWN_MS;
    reasonLabel = 'clave inválida o sin permisos';
  } else if (isQuotaOrRateLimitError(error)) {
    duration = RATE_LIMIT_COOLDOWN_MS;
    reasonLabel = 'cuota agotada / rate limit (429)';
  }

  cooldownUntil.set(apiKey, now + duration);

  const keys = getConfiguredApiKeys();
  const idx = keyIndex ?? keys.indexOf(apiKey);
  if (keys.length > 1 && idx >= 0) {
    currentIndex = (idx + 1) % keys.length;
    console.warn(
      `[GeminiKeyPool] Clave #${idx + 1}/${totalKeys ?? keys.length} marcada en espera (${reasonLabel}). Rotando a clave #${currentIndex + 1}.`
    );
  } else if (idx >= 0) {
    console.warn(
      `[GeminiKeyPool] Clave #${idx + 1}/${totalKeys ?? keys.length} falló (${reasonLabel}). No hay claves adicionales configuradas.`
    );
  }
}

export function markKeyIndexFailed(keyIndex: number, reason: string): void {
  const keys = getConfiguredApiKeys();
  if (!Number.isInteger(keyIndex) || keyIndex < 0 || keyIndex >= keys.length) {
    return;
  }
  markKeyFailed(keys[keyIndex], { message: reason }, keyIndex, keys.length);
}

export function markKeyHealthy(apiKey: string, keyIndex: number): void {
  cooldownUntil.delete(apiKey);
  currentIndex = keyIndex;
}

/**
 * Returns keys ordered starting from currentIndex, prioritizing healthy keys first,
 * and appending keys still in cooldown at the end as a last-resort fallback.
 */
export function getOrderedCandidateKeys(): KeyCandidate[] {
  const keys = getConfiguredApiKeys();
  const total = keys.length;
  if (total === 0) return [];

  const start = currentIndex % total;
  const now = Date.now();
  const healthy: KeyCandidate[] = [];
  const cooling: Array<KeyCandidate & { until: number }> = [];

  for (let offset = 0; offset < total; offset++) {
    const idx = (start + offset) % total;
    const apiKey = keys[idx];
    const until = cooldownUntil.get(apiKey) ?? 0;
    if (until <= now) {
      healthy.push({ apiKey, index: idx, total });
    } else {
      cooling.push({ apiKey, index: idx, total, until });
    }
  }

  cooling.sort((a, b) => a.until - b.until);
  return [
    ...healthy,
    ...cooling.map(({ apiKey, index, total: t }) => ({ apiKey, index, total: t })),
  ];
}

export async function executeWithKeyRotation<T>(
  operation: (ai: GoogleGenAI, candidate: KeyCandidate) => Promise<T>,
  options?: { apiVersion?: GeminiApiVersion }
): Promise<{ result: T; keyIndex: number; totalKeys: number }> {
  const candidates = getOrderedCandidateKeys();
  if (candidates.length === 0) {
    const err = new Error(
      'No hay ninguna GEMINI_API_KEY configurada. Configura GEMINI_API_KEYS o GEMINI_API_KEY en las variables de entorno.'
    );
    (err as any).status = 500;
    throw err;
  }

  let lastError: unknown;

  for (let attempt = 0; attempt < candidates.length; attempt++) {
    const candidate = candidates[attempt];
    const ai = getClientForKey(candidate.apiKey, options?.apiVersion);

    try {
      const result = await operation(ai, candidate);
      markKeyHealthy(candidate.apiKey, candidate.index);
      return {
        result,
        keyIndex: candidate.index,
        totalKeys: candidate.total,
      };
    } catch (error) {
      lastError = error;
      const canRotate = isRotatableError(error);
      const hasMoreKeys = attempt < candidates.length - 1;

      if (canRotate) {
        markKeyFailed(candidate.apiKey, error, candidate.index, candidate.total);
        if (hasMoreKeys) {
          continue;
        }
      }

      throw error;
    }
  }

  throw lastError;
}
