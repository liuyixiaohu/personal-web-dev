import { type EventDecision } from './eventUtils';
import { compactSettings } from './syncPayload';
import type { SyncSettings } from './syncUtils';

// Email-confirmed sync is off until a device token lands in localStorage.
// The confirmation page served by /api/events-sync/confirm writes these two
// keys on the browser that opens the confirmation link.
export const EMAIL_SYNC_EMAIL_KEY = 'events.sync.email';
export const EMAIL_SYNC_DEVICE_TOKEN_KEY = 'events.sync.deviceToken';
export const EMAIL_SYNC_TIME_KEY = 'events.sync.emailSyncedAt';

// Keep this in step with MAX_BODY_BYTES in src/server/events-sync.ts.
const MAX_BODY_BYTES = 4 * 1024 * 1024;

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
  const resp = await fetch(`/api/events-sync/${action}`, {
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
  return call<{ settings: SyncSettings | null; updated_at: string | null }>('pull', {
    email,
    deviceToken,
  });
}

export function pushEmailSync(email: string, deviceToken: string, settings: SyncSettings) {
  return call<{ updated_at: string }>('push', {
    email,
    deviceToken,
    settings: compactSettings(settings),
  });
}

export function disconnectEmailSync(email: string, deviceToken: string) {
  return call<{ ok: boolean }>('disconnect', { email, deviceToken });
}

/**
 * Joining a mailbox from a device that already has local choices: keep
 * keywords and handled decisions from both sides and prefer remote filter
 * values, which are the shared state across devices. Mirrors the legacy
 * sync-code join merge in src/components/events/syncUtils.ts.
 */
export function mergeOnJoin(local: SyncSettings, remote: SyncSettings): SyncSettings {
  const excludeKeywords = [...new Set([...remote.excludeKeywords, ...local.excludeKeywords])];
  const decisions: Record<string, EventDecision> = { ...local.decisions };
  for (const [id, incoming] of Object.entries(remote.decisions)) {
    const current = decisions[id];
    if (!current || Date.parse(incoming.at) > Date.parse(current.at)) {
      decisions[id] = incoming;
    }
  }
  return {
    excludeKeywords,
    selectedLocations: remote.selectedLocations,
    selectedDays: remote.selectedDays,
    newOnly: remote.newOnly,
    decisions,
  };
}

/** Light client-side email shape check. Server rechecks and normalises. */
export function looksLikeEmail(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length < 3 || trimmed.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}
