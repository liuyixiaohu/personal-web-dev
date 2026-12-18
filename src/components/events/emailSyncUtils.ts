import { type EventDecision } from './eventUtils';
import { compactSettings } from './syncPayload';
import { canonicalJSON, type SyncSettings } from './syncUtils';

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
 * Joining a mailbox from a browser that already has local choices: keep
 * keywords and handled decisions from both sides and prefer remote filter
 * values, which are the shared state across devices. Mirrors the legacy
 * sync-code join merge in src/components/events/syncUtils.ts.
 * Does not prune decisions — the caller applies the page's prune so a
 * decision kept by the live catalog is not dropped here.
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

export interface EmailPullSnapshot {
  settings: SyncSettings | null;
  updated_at: string | null;
}

export type EmailPullPlan =
  | { type: 'seed' }
  | { type: 'merge'; settings: SyncSettings }
  | { type: 'apply'; settings: SyncSettings; updatedAt: string }
  | { type: 'noop' };

/**
 * First connection (this browser has no sync time): union keywords and
 * handled decisions with the mailbox, then the caller writes that union back.
 * An empty mailbox is seeded from this browser. Later syncs stay last-write:
 * apply the mailbox only when it is newer than this browser's last sync.
 */
export function planEmailPull(
  localSyncedAt: string,
  remote: EmailPullSnapshot,
  local: SyncSettings,
): EmailPullPlan {
  if (!remote.settings || !remote.updated_at) return { type: 'seed' };
  if (!localSyncedAt) return { type: 'merge', settings: mergeOnJoin(local, remote.settings) };
  if (remote.updated_at > localSyncedAt) {
    return { type: 'apply', settings: remote.settings, updatedAt: remote.updated_at };
  }
  return { type: 'noop' };
}

export interface DelayedPush {
  json: string;
  generation: number;
}

export interface EmailSyncControllerOptions {
  currentSettings: () => SyncSettings;
  /** Apply settings locally and return the canonical JSON that was stored. */
  applySettings: (settings: SyncSettings) => string;
  pullRemote: (email: string, deviceToken: string) => Promise<EmailPullSnapshot>;
  pushRemote: (
    email: string,
    deviceToken: string,
    settings: SyncSettings,
  ) => Promise<{ updated_at: string }>;
}

export interface EmailSyncSnapshot {
  email: string;
  deviceToken: string;
  syncedAt: string;
  autoPushEnabled: boolean;
  lastSyncedJSON: string;
  generation: number;
}

/**
 * Owns join-vs-last-write sequencing. Auto-push stays off until the opening
 * pull finishes. A first connection merges keywords and handled decisions
 * into the mailbox; the opening pull also invalidates any delayed-push ticket
 * issued before it, so a local snapshot cannot replace the mailbox first.
 * After that pull, later syncs stay last-write.
 */
export function createEmailSyncController(options: EmailSyncControllerOptions) {
  let email = '';
  let deviceToken = '';
  let syncedAt = '';
  let lastSyncedJSON = '';
  let generation = 0;
  let autoPushEnabled = false;
  /** True until the first pull for this connection has settled. */
  let awaitingOpeningPull = false;

  function snapshot(): EmailSyncSnapshot {
    return { email, deviceToken, syncedAt, autoPushEnabled, lastSyncedJSON, generation };
  }

  function connectFromStorage(nextEmail: string, nextToken: string, nextSyncedAt: string) {
    if (nextEmail === email && nextToken === deviceToken && nextSyncedAt === syncedAt) return;
    generation += 1;
    email = nextEmail;
    deviceToken = nextToken;
    syncedAt = nextSyncedAt;
    lastSyncedJSON = '';
    awaitingOpeningPull = Boolean(nextEmail && nextToken);
    autoPushEnabled = false;
  }

  function disconnect() {
    generation += 1;
    email = '';
    deviceToken = '';
    syncedAt = '';
    lastSyncedJSON = '';
    awaitingOpeningPull = false;
    autoPushEnabled = false;
  }

  function acceptDelayedPush(json: string): DelayedPush | null {
    if (!email || !deviceToken || !autoPushEnabled || json === lastSyncedJSON) return null;
    return { json, generation };
  }

  function delayedPushCurrent(ticket: DelayedPush): boolean {
    return Boolean(email && deviceToken && autoPushEnabled && ticket.generation === generation);
  }

  async function runDelayedPush(ticket: DelayedPush): Promise<boolean> {
    if (!delayedPushCurrent(ticket)) return false;
    const currentEmail = email;
    const currentToken = deviceToken;
    const { updated_at } = await options.pushRemote(
      currentEmail,
      currentToken,
      JSON.parse(ticket.json) as SyncSettings,
    );
    if (!delayedPushCurrent(ticket) || email !== currentEmail || deviceToken !== currentToken) {
      return false;
    }
    lastSyncedJSON = ticket.json;
    syncedAt = updated_at;
    return true;
  }

  async function runPull(): Promise<{ status: 'synced' | 'superseded' }> {
    const currentEmail = email;
    const currentToken = deviceToken;
    if (!currentEmail || !currentToken) return { status: 'superseded' };
    const joining = syncedAt.length === 0;
    // Hold auto-push for the opening pull of a connection, and for every
    // first join. A ticket from before that pull must not write the mailbox.
    if (joining || awaitingOpeningPull) {
      generation += 1;
      autoPushEnabled = false;
    }
    const pullGeneration = generation;

    const stillThisPull = () =>
      email === currentEmail && deviceToken === currentToken && generation === pullGeneration;

    try {
      const remote = await options.pullRemote(currentEmail, currentToken);
      if (!stillThisPull()) return { status: 'superseded' };
      const local = options.currentSettings();
      const plan = planEmailPull(joining ? '' : syncedAt, remote, local);
      if (plan.type === 'seed') {
        const json = canonicalJSON(local);
        const { updated_at } = await options.pushRemote(currentEmail, currentToken, local);
        if (!stillThisPull()) return { status: 'superseded' };
        lastSyncedJSON = json;
        syncedAt = updated_at;
      } else if (plan.type === 'merge') {
        // applySettings may prune expired decisions. Push that result so the
        // mailbox keeps the same handled events the page kept.
        const applied = options.applySettings(plan.settings);
        const { updated_at } = await options.pushRemote(
          currentEmail,
          currentToken,
          JSON.parse(applied) as SyncSettings,
        );
        if (!stillThisPull()) return { status: 'superseded' };
        lastSyncedJSON = applied;
        syncedAt = updated_at;
      } else if (plan.type === 'apply') {
        lastSyncedJSON = options.applySettings(plan.settings);
        if (!stillThisPull()) return { status: 'superseded' };
        syncedAt = plan.updatedAt;
      }
      if (!stillThisPull()) return { status: 'superseded' };
      awaitingOpeningPull = false;
      autoPushEnabled = true;
      return { status: 'synced' };
    } catch (error) {
      if (!stillThisPull()) return { status: 'superseded' };
      // A failed first pull must not start pushing this browser's settings
      // over the mailbox. A later pull retries the merge. An already-connected
      // browser can still push local edits when the pull itself fails.
      if (!joining) {
        awaitingOpeningPull = false;
        autoPushEnabled = true;
      }
      throw error;
    }
  }

  return {
    snapshot,
    connectFromStorage,
    disconnect,
    acceptDelayedPush,
    delayedPushCurrent,
    runDelayedPush,
    runPull,
  };
}

/** Light client-side email shape check. Server rechecks and normalises. */
export function looksLikeEmail(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length < 3 || trimmed.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}
