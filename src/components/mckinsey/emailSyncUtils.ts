import {
  canonicalFilterJSON,
  parseFilterSettings,
  type MckinseyFilterSettings,
} from '../../lib/mckinsey/filters';

// Written by /api/mckinsey-sync/confirm on the browser that opens the link.
export const EMAIL_SYNC_EMAIL_KEY = 'mckinsey.sync.email';
export const EMAIL_SYNC_DEVICE_TOKEN_KEY = 'mckinsey.sync.deviceToken';
export const EMAIL_SYNC_TIME_KEY = 'mckinsey.sync.syncedAt';
export const FILTERS_STORAGE_KEY = 'mckinsey.filters';

// Keep this in step with MAX_BODY_BYTES in src/server/mckinsey-sync.ts.
// A mailbox can hold the filter lists plus a snapshot of each marked article.
const MAX_BODY_BYTES = 256 * 1024;

export class EmailSyncError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function call<T>(action: string, body: Record<string, unknown>): Promise<T> {
  const payload = JSON.stringify(body);
  if (new TextEncoder().encode(payload).byteLength > MAX_BODY_BYTES) {
    throw new EmailSyncError(
      413,
      'Too much data to sync. Your choices are still saved on this device.',
    );
  }
  const resp = await fetch(`/api/mckinsey-sync/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
  });
  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    const message =
      typeof data.error === 'string' && data.error.length > 0 ? data.error : `HTTP ${resp.status}`;
    throw new EmailSyncError(resp.status, message);
  }
  return data as T;
}

export function requestConfirmation(email: string) {
  return call<{ message: string }>('request', { email });
}

export function pullEmailSync(email: string, deviceToken: string) {
  return call<{ settings: MckinseyFilterSettings | null; updated_at: string | null }>('pull', {
    email,
    deviceToken,
  });
}

export function pushEmailSync(
  email: string,
  deviceToken: string,
  settings: MckinseyFilterSettings,
) {
  const parsed = parseFilterSettings(JSON.parse(canonicalFilterJSON(settings)));
  return call<{ updated_at: string }>('push', {
    email,
    deviceToken,
    settings: parsed,
  });
}

export function disconnectEmailSync(email: string, deviceToken: string) {
  return call<{ ok: boolean }>('disconnect', { email, deviceToken });
}

export function looksLikeEmail(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length < 3 || trimmed.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}
