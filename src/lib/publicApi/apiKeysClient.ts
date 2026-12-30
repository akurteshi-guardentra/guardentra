/**
 * Browser side of the API keys card in Settings (#529).
 *
 * Talks to /api/org/api-keys. The server answers 404 while PUBLIC_API_ENABLED
 * is off; that is reported as `state: 'off'` so the card stays hidden instead
 * of showing an error.
 */
import { authHeaders } from '../authHeaders';

export interface ApiKeyRow {
  id: string;
  name: string;
  /** Last four characters of the key, to tell keys apart. */
  hint: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  lastUsedOn: string | null;
  mine: boolean;
  active: boolean;
  /** False when the person who created it is no longer an administrator: the key is refused. */
  creatorActive: boolean;
}

export type ApiKeyListResult =
  /** `canCreate` is false when the workspace's plan has no API access; existing keys can still be revoked. */
  | { state: 'ok'; keys: ApiKeyRow[]; maxActive: number; canCreate: boolean }
  /** The deployment has no API. */
  | { state: 'off' }
  | { state: 'not_admin' };

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Reads the server answer defensively: a missing or odd field never breaks the screen. */
export function parseApiKeyRows(raw: unknown): ApiKeyRow[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object' && Boolean(text((x as Record<string, unknown>).id)))
    .map((k) => ({
      id: text(k.id),
      name: text(k.name) || 'API key',
      hint: text(k.hint),
      createdAt: text(k.createdAt),
      expiresAt: text(k.expiresAt),
      revokedAt: text(k.revokedAt) || null,
      lastUsedOn: text(k.lastUsedOn) || null,
      mine: k.mine === true,
      // Only an exact true counts: an odd answer never shows a closed key as working.
      active: k.active === true,
      // Anything but an exact false is shown as usual; the server decides on every request.
      creatorActive: k.creatorActive !== false,
    }));
}

async function failure(res: Response, fallback: string): Promise<{ message: string; code: string }> {
  try {
    const body = (await res.json()) as { error?: unknown; code?: unknown };
    return { message: text(body.error).trim() || fallback, code: text(body.code) };
  } catch {
    return { message: fallback, code: '' };
  }
}

export async function fetchApiKeys(fetcher: typeof fetch = fetch): Promise<ApiKeyListResult> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('API keys could not be loaded.');
  const res = await fetcher('/api/org/api-keys', { headers });
  if (res.status === 404) return { state: 'off' };
  if (res.status === 403) {
    const { code, message } = await failure(res, 'API keys could not be loaded.');
    if (code === 'not_admin') return { state: 'not_admin' };
    throw new Error(message);
  }
  if (!res.ok) throw new Error((await failure(res, 'API keys could not be loaded.')).message);
  const body = (await res.json()) as { keys?: unknown; maxActive?: unknown; canCreate?: unknown };
  return {
    state: 'ok',
    keys: parseApiKeyRows(body.keys),
    maxActive: typeof body.maxActive === 'number' && body.maxActive > 0 ? body.maxActive : 5,
    canCreate: body.canCreate === true,
  };
}

async function post(path: string, body: Record<string, string>, fallback: string, fetcher: typeof fetch): Promise<unknown> {
  const res = await fetcher(`/api/org/api-keys${path}`, {
    method: 'POST',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error((await failure(res, fallback)).message);
  return res.json();
}

/** Creates a key and returns it. This is the only time the key can be read. */
export async function createApiKey(name: string, fetcher: typeof fetch = fetch): Promise<string> {
  const body = (await post('', { name }, 'The key could not be created.', fetcher)) as { key?: unknown };
  const key = text(body.key);
  if (!key) throw new Error('The key could not be created.');
  return key;
}

export async function revokeApiKey(keyId: string, fetcher: typeof fetch = fetch): Promise<void> {
  await post('/revoke', { keyId }, 'The key could not be revoked.', fetcher);
}

/** A stored date as a short day for the list; '' when it is not a date. */
export function apiKeyDay(value: string | null, locale?: string): string {
  if (!value) return '';
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return '';
  return new Date(ms).toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
}
