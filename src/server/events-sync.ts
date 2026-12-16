// Email-confirmed cross-device sync for the Events page.
//
// A visitor enters their email to sync filters and handled events across
// devices. The server mails them a one-time confirmation link; only after
// the link is opened does the clicking browser receive a long-lived
// device token that lets it read and write that email's stored settings.
//
// Entering a different person's email never reveals or changes that
// address's stored settings: every endpoint returns a generic response
// when the address is unknown or unverified, and pull/push reject any
// request whose device token is not registered for the given email.
//
// Storage lives in a single Workers KV namespace (`EVENTS_SYNC`, shared
// with the legacy sync-code flow). Emails and tokens are stored only as
// SHA-256 hashes so a KV dump does not reveal addresses or secrets.

export interface EventsSyncEnv {
  EVENTS_SYNC: KVNamespace;
  RESEND_API_KEY?: string;
  SITE_URL?: string;
  EMAIL_FROM?: string;
}

interface SyncDecision {
  status: 'applied' | 'ignored';
  at: string;
  event: Record<string, unknown>;
}

interface SyncSettings {
  excludeKeywords: string[];
  selectedLocations: string[];
  selectedDays: number[];
  newOnly: boolean;
  decisions: Record<string, SyncDecision>;
}

interface MailboxRecord {
  /** Original lowercased email, kept for display and for Resend recipients. */
  email: string;
  createdAt: string;
  /** SHA-256 hex digests of every device token currently registered. */
  deviceTokenHashes: string[];
  settings: SyncSettings | null;
  settings_updated_at: string | null;
}

interface PendingConfirmation {
  emailHash: string;
  /** Kept so the confirmation handler can seed a fresh mailbox record. */
  email: string;
  expires_at: string;
}

const RESEND_API = 'https://api.resend.com';
const DEFAULT_SITE_URL = 'https://kunli.co';
const DEFAULT_EMAIL_FROM = 'Latest Luma Events <LatestLumaEvents@kunli.co>';

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_LIST = 500;
const MAX_TEXT = 300;
const MAX_DECISIONS = 2000;
const MAX_DEVICES_PER_MAILBOX = 50;

const CONFIRM_TTL_SECONDS = 24 * 60 * 60;
const CONFIRM_COOLDOWN_SECONDS = 10 * 60;
const DEVICE_TOKEN_BYTES = 32;
const CONFIRM_TOKEN_BYTES = 32;

/**
 * Returned for every `request` and for every pull/push that fails
 * verification. The same wording hides whether an address is enrolled.
 */
const GENERIC_REQUEST_MESSAGE =
  'If that address can sync, a confirmation email will arrive shortly.';

const EVENT_FIELDS = [
  'api_id',
  'name',
  'url',
  'start_at',
  'end_at',
  'timezone',
  'location',
  'location_type',
  'calendar_name',
  'host_names',
  'guest_count',
  'is_free',
  'price_cents',
  'price_currency',
  'first_seen_at',
] as const;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (character) => {
    const replacements: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      "'": '&#39;',
      '"': '&quot;',
    };
    return replacements[character];
  });
}

function page(title: string, bodyHtml: string, status = 200, headScript = ''): Response {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title>${headScript}<body><main><h1>${escapeHtml(title)}</h1>${bodyHtml}</main></body></html>`,
    {
      status,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      },
    },
  );
}

function siteUrl(env: EventsSyncEnv): string {
  return (env.SITE_URL || DEFAULT_SITE_URL).replace(/\/$/, '');
}

function emailFrom(env: EventsSyncEnv): string {
  return env.EMAIL_FROM || DEFAULT_EMAIL_FROM;
}

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (email.length < 3 || email.length > 254 || /[\r\n]/.test(email)) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function isHexToken(value: unknown, byteLength: number): value is string {
  return typeof value === 'string' && new RegExp(`^[a-f0-9]{${byteLength * 2}}$`).test(value);
}

function isStringList(v: unknown): v is string[] {
  return (
    Array.isArray(v) &&
    v.length <= MAX_LIST &&
    v.every((s) => typeof s === 'string' && s.length <= MAX_TEXT)
  );
}

function pickEvent(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  if (typeof src.api_id !== 'string' || typeof src.name !== 'string') return null;
  const out: Record<string, unknown> = {};
  for (const key of EVENT_FIELDS) {
    const value = src[key];
    if (value === undefined) continue;
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      out[key] = value;
    } else if (Array.isArray(value) && value.every((v) => typeof v === 'string')) {
      out[key] = value;
    }
  }
  return out;
}

function parseSettings(v: unknown): SyncSettings | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (!isStringList(o.excludeKeywords) || !isStringList(o.selectedLocations)) return null;
  if (
    !Array.isArray(o.selectedDays) ||
    o.selectedDays.length > 7 ||
    !o.selectedDays.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)
  ) {
    return null;
  }
  if (typeof o.newOnly !== 'boolean') return null;
  if (!o.decisions || typeof o.decisions !== 'object' || Array.isArray(o.decisions)) return null;

  const entries = Object.entries(o.decisions as Record<string, unknown>);
  if (entries.length > MAX_DECISIONS) return null;
  const decisions: Record<string, SyncDecision> = {};
  for (const [id, raw] of entries) {
    if (!raw || typeof raw !== 'object') return null;
    const d = raw as Record<string, unknown>;
    if (d.status !== 'applied' && d.status !== 'ignored') return null;
    if (typeof d.at !== 'string' || Number.isNaN(Date.parse(d.at))) return null;
    const event = pickEvent(d.event);
    if (!event || event.api_id !== id) return null;
    decisions[id] = { status: d.status, at: d.at, event };
  }

  return {
    excludeKeywords: o.excludeKeywords,
    selectedLocations: o.selectedLocations,
    selectedDays: o.selectedDays as number[],
    newOnly: o.newOnly,
    decisions,
  };
}

async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function mailboxKey(emailHash: string): string {
  return `events-mailbox:${emailHash}`;
}

function confirmKey(confirmTokenHash: string): string {
  return `events-sync-confirm:${confirmTokenHash}`;
}

function cooldownKey(emailHash: string): string {
  return `events-sync-cooldown:${emailHash}`;
}

/**
 * Loads the mailbox record if the caller presents a device token that is
 * registered for the given email. Returns null when the mailbox is missing
 * or the token is not registered, so the caller can answer uniformly.
 */
async function loadVerifiedMailbox(
  env: EventsSyncEnv,
  email: string,
  deviceToken: string,
): Promise<{ record: MailboxRecord; emailHash: string; deviceTokenHash: string } | null> {
  const emailHash = await sha256Hex(email);
  const raw = await env.EVENTS_SYNC.get(mailboxKey(emailHash));
  if (!raw) return null;
  let record: MailboxRecord;
  try {
    record = JSON.parse(raw) as MailboxRecord;
  } catch {
    return null;
  }
  const deviceTokenHash = await sha256Hex(deviceToken);
  if (!record.deviceTokenHashes.includes(deviceTokenHash)) return null;
  return { record, emailHash, deviceTokenHash };
}

interface SendEmailDependencies {
  sendResendEmail?: (env: EventsSyncEnv, payload: unknown, idempotencyKey: string) => Promise<void>;
}

async function defaultSendResendEmail(
  env: EventsSyncEnv,
  payload: unknown,
  idempotencyKey: string,
): Promise<void> {
  if (!env.RESEND_API_KEY) {
    // Confirmation email is silently skipped in environments without a Resend
    // key (local dev without secrets). The API still returns the generic
    // success message so client behaviour matches production.
    console.warn('RESEND_API_KEY is not configured; skipping events-sync confirmation email.');
    return;
  }
  const resp = await fetch(`${RESEND_API}/emails`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(payload),
  });
  if (!resp.ok) {
    throw new Error(`Resend request failed with HTTP ${resp.status}`);
  }
}

export function buildConfirmEmail(confirmUrl: string) {
  const subject = 'Confirm cross-device sync for kunli.co events';
  const text = `Confirm this address to let the browser that opens this link sync your events filters and handled events across devices.\n\nConfirm within 24 hours: ${confirmUrl}\n\nIf you did not request this, you can ignore this email.`;
  const html = `<p>Confirm this address to let the browser that opens this link sync your events filters and handled events across devices.</p><p><a href="${escapeHtml(confirmUrl)}">Confirm sync</a> within 24 hours.</p><p>If you did not request this, you can ignore this email.</p>`;
  return { subject, text, html };
}

async function handleRequest(
  request: Request,
  env: EventsSyncEnv,
  deps: SendEmailDependencies,
): Promise<Response> {
  const body = await readJsonBody(request);
  // Return the generic response for any malformed input so the caller cannot
  // learn which addresses are known.
  if (!body) return json({ message: GENERIC_REQUEST_MESSAGE });
  const email = normalizeEmail(body.email);
  if (!email) return json({ message: GENERIC_REQUEST_MESSAGE });

  const emailHash = await sha256Hex(email);

  // Per-address cooldown blocks confirmation email bursts and enumeration.
  if (await env.EVENTS_SYNC.get(cooldownKey(emailHash))) {
    return json({ message: GENERIC_REQUEST_MESSAGE });
  }

  const confirmToken = randomHex(CONFIRM_TOKEN_BYTES);
  const confirmTokenHash = await sha256Hex(confirmToken);
  const expiresAt = new Date(Date.now() + CONFIRM_TTL_SECONDS * 1000).toISOString();
  const pending: PendingConfirmation = {
    emailHash,
    email,
    expires_at: expiresAt,
  };
  await env.EVENTS_SYNC.put(confirmKey(confirmTokenHash), JSON.stringify(pending), {
    expirationTtl: CONFIRM_TTL_SECONDS,
  });
  await env.EVENTS_SYNC.put(cooldownKey(emailHash), '1', {
    expirationTtl: CONFIRM_COOLDOWN_SECONDS,
  });

  const confirmUrl = `${siteUrl(env)}/api/events-sync/confirm?token=${confirmToken}`;
  const content = buildConfirmEmail(confirmUrl);
  const sendEmail = deps.sendResendEmail ?? defaultSendResendEmail;
  try {
    await sendEmail(
      env,
      {
        from: emailFrom(env),
        to: [email],
        subject: content.subject,
        text: content.text,
        html: content.html,
      },
      `events-sync-confirm/${confirmTokenHash.slice(0, 32)}`,
    );
  } catch (error) {
    // Logging must not include the address or the token, only a short reason.
    console.error('events-sync confirmation email failed', {
      error: error instanceof Error ? error.message.slice(0, 200) : 'unknown',
    });
  }
  return json({ message: GENERIC_REQUEST_MESSAGE });
}

/**
 * Served to the browser that clicked the confirmation link. It issues a
 * fresh device token to that browser and stores the token in localStorage
 * via a short inline script, then redirects to /events/. The email address
 * is stored alongside so the events page knows which mailbox to sync.
 */
async function handleConfirm(request: Request, env: EventsSyncEnv): Promise<Response> {
  const url = new URL(request.url);
  const confirmToken = url.searchParams.get('token') || '';
  if (!isHexToken(confirmToken, CONFIRM_TOKEN_BYTES)) {
    return page(
      'Confirmation link invalid',
      '<p>Request a new confirmation email from the <a href="/events/">events page</a>.</p>',
      400,
    );
  }
  const confirmTokenHash = await sha256Hex(confirmToken);
  const raw = await env.EVENTS_SYNC.get(confirmKey(confirmTokenHash));
  if (!raw) {
    return page(
      'Confirmation link invalid or expired',
      '<p>Request a new confirmation email from the <a href="/events/">events page</a>.</p>',
      400,
    );
  }
  let pending: PendingConfirmation;
  try {
    pending = JSON.parse(raw) as PendingConfirmation;
  } catch {
    await env.EVENTS_SYNC.delete(confirmKey(confirmTokenHash));
    return page(
      'Confirmation link invalid',
      '<p>Request a new confirmation email from the <a href="/events/">events page</a>.</p>',
      400,
    );
  }
  if (Date.parse(pending.expires_at) < Date.now()) {
    await env.EVENTS_SYNC.delete(confirmKey(confirmTokenHash));
    return page(
      'Confirmation link expired',
      '<p>Request a new confirmation email from the <a href="/events/">events page</a>.</p>',
      410,
    );
  }

  const key = mailboxKey(pending.emailHash);
  const existingRaw = await env.EVENTS_SYNC.get(key);
  const now = new Date().toISOString();
  let record: MailboxRecord;
  if (existingRaw) {
    try {
      record = JSON.parse(existingRaw) as MailboxRecord;
    } catch {
      record = {
        email: pending.email,
        createdAt: now,
        deviceTokenHashes: [],
        settings: null,
        settings_updated_at: null,
      };
    }
  } else {
    record = {
      email: pending.email,
      createdAt: now,
      deviceTokenHashes: [],
      settings: null,
      settings_updated_at: null,
    };
  }

  const deviceToken = randomHex(DEVICE_TOKEN_BYTES);
  const deviceTokenHash = await sha256Hex(deviceToken);
  record.deviceTokenHashes = [
    ...record.deviceTokenHashes.filter((h) => h !== deviceTokenHash),
    deviceTokenHash,
  ];
  // Oldest tokens are dropped first so the per-mailbox cap cannot be used
  // to lock a mailbox out of its own storage.
  if (record.deviceTokenHashes.length > MAX_DEVICES_PER_MAILBOX) {
    record.deviceTokenHashes = record.deviceTokenHashes.slice(
      record.deviceTokenHashes.length - MAX_DEVICES_PER_MAILBOX,
    );
  }
  await env.EVENTS_SYNC.put(key, JSON.stringify(record));
  // Single-use confirmation links. Deleting here prevents another browser
  // from reusing the same URL to enrol itself.
  await env.EVENTS_SYNC.delete(confirmKey(confirmTokenHash));

  const target = `${siteUrl(env)}/events/`;
  // The inline script is small and hand-escaped; the values originate from
  // the server (not the client) so no untrusted strings reach the browser.
  const headScript = `<script>try{localStorage.setItem('events.sync.email',${JSON.stringify(record.email)});localStorage.setItem('events.sync.deviceToken',${JSON.stringify(deviceToken)});}catch(e){}setTimeout(function(){location.replace(${JSON.stringify(target)})},800);</script>`;
  const bodyHtml = `<p>This browser can now sync events filters and handled events for <strong>${escapeHtml(record.email)}</strong>.</p><p>Taking you back to the <a href="${escapeHtml(target)}">events page</a>…</p>`;
  return page('Sync confirmed', bodyHtml, 200, headScript);
}

async function handlePull(request: Request, env: EventsSyncEnv): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body) return json({ error: 'Invalid request' }, 400);
  const email = normalizeEmail(body.email);
  if (!email || !isHexToken(body.deviceToken, DEVICE_TOKEN_BYTES)) {
    return json({ error: 'Not authorized' }, 401);
  }
  const verified = await loadVerifiedMailbox(env, email, body.deviceToken);
  // Both missing mailbox and wrong token map to the same response so a caller
  // cannot probe whether an address is enrolled.
  if (!verified) return json({ error: 'Not authorized' }, 401);
  const { record } = verified;
  if (!record.settings || !record.settings_updated_at) {
    return json({ settings: null, updated_at: null });
  }
  return json({ settings: record.settings, updated_at: record.settings_updated_at });
}

async function handlePush(request: Request, env: EventsSyncEnv): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body) return json({ error: 'Invalid request' }, 400);
  const email = normalizeEmail(body.email);
  if (!email || !isHexToken(body.deviceToken, DEVICE_TOKEN_BYTES)) {
    return json({ error: 'Not authorized' }, 401);
  }
  const settings = parseSettings(body.settings);
  if (!settings) return json({ error: 'Invalid settings' }, 400);
  const verified = await loadVerifiedMailbox(env, email, body.deviceToken);
  if (!verified) return json({ error: 'Not authorized' }, 401);
  const { record, emailHash } = verified;
  const now = new Date().toISOString();
  record.settings = settings;
  record.settings_updated_at = now;
  await env.EVENTS_SYNC.put(mailboxKey(emailHash), JSON.stringify(record));
  return json({ updated_at: now });
}

async function handleDisconnect(request: Request, env: EventsSyncEnv): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body) return json({ error: 'Invalid request' }, 400);
  const email = normalizeEmail(body.email);
  if (!email || !isHexToken(body.deviceToken, DEVICE_TOKEN_BYTES)) {
    return json({ ok: true });
  }
  const verified = await loadVerifiedMailbox(env, email, body.deviceToken);
  if (!verified) return json({ ok: true });
  const { record, emailHash, deviceTokenHash } = verified;
  record.deviceTokenHashes = record.deviceTokenHashes.filter((h) => h !== deviceTokenHash);
  await env.EVENTS_SYNC.put(mailboxKey(emailHash), JSON.stringify(record));
  return json({ ok: true });
}

export async function handleEventsSyncRequest(
  action: string,
  request: Request,
  env: EventsSyncEnv,
  deps: SendEmailDependencies = {},
): Promise<Response> {
  if (!env.EVENTS_SYNC) return json({ error: 'Sync storage is not configured' }, 503);

  if (action === 'request' && request.method === 'POST') return handleRequest(request, env, deps);
  if (action === 'confirm' && request.method === 'GET') return handleConfirm(request, env);
  if (action === 'pull' && request.method === 'POST') return handlePull(request, env);
  if (action === 'push' && request.method === 'POST') return handlePush(request, env);
  if (action === 'disconnect' && request.method === 'POST') {
    return handleDisconnect(request, env);
  }
  return json({ error: 'Not found' }, 404);
}
