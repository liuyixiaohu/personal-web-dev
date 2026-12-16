// Email-confirmed cross-device sync for McKinsey article filters.
//
// Same approach as the events page: a visitor may enter an email, the server
// mails a one-time confirmation link, and only the browser that opens the
// link receives a device token. Typing an email is not identity. Pull and
// push reject any token that is not registered for that address.
//
// Records live in the existing EVENTS_SYNC KV namespace under mckinsey-*
// keys, separate from events mailboxes (`events-mailbox:`) and from the
// legacy sync-code records (`sync:`). This module does not read or write
// those keys, and it does not send recommendation email.

import { parseFilterSettings, type MckinseyFilterSettings } from '../lib/mckinsey/filters.ts';

export interface MckinseySyncEnv {
  EVENTS_SYNC: KVNamespace;
  RESEND_API_KEY?: string;
  SITE_URL?: string;
  EMAIL_FROM?: string;
}

interface MailboxRecord {
  email: string;
  createdAt: string;
  deviceTokenHashes: string[];
  settings: MckinseyFilterSettings | null;
  settings_updated_at: string | null;
}

interface PendingConfirmation {
  emailHash: string;
  email: string;
  expires_at: string;
}

const RESEND_API = 'https://api.resend.com';
const DEFAULT_SITE_URL = 'https://kunli.co';
const DEFAULT_EMAIL_FROM = 'Latest Luma Events <LatestLumaEvents@kunli.co>';

// Keep this in step with MAX_BODY_BYTES in src/components/mckinsey/emailSyncUtils.ts.
const MAX_BODY_BYTES = 256 * 1024;
const MAX_DEVICES_PER_MAILBOX = 50;
const CONFIRM_TTL_SECONDS = 24 * 60 * 60;
const CONFIRM_COOLDOWN_SECONDS = 10 * 60;
const DEVICE_TOKEN_BYTES = 32;
const CONFIRM_TOKEN_BYTES = 32;

const GENERIC_REQUEST_MESSAGE =
  'If that address can sync, a confirmation email will arrive shortly.';

const EMAIL_STORAGE_KEY = 'mckinsey.sync.email';
const DEVICE_TOKEN_STORAGE_KEY = 'mckinsey.sync.deviceToken';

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

function siteUrl(env: MckinseySyncEnv): string {
  return (env.SITE_URL || DEFAULT_SITE_URL).replace(/\/$/, '');
}

function emailFrom(env: MckinseySyncEnv): string {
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
  return `mckinsey-mailbox:${emailHash}`;
}

function confirmKey(confirmTokenHash: string): string {
  return `mckinsey-sync-confirm:${confirmTokenHash}`;
}

function cooldownKey(emailHash: string): string {
  return `mckinsey-sync-cooldown:${emailHash}`;
}

async function loadVerifiedMailbox(
  env: MckinseySyncEnv,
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
  sendResendEmail?: (
    env: MckinseySyncEnv,
    payload: unknown,
    idempotencyKey: string,
  ) => Promise<void>;
}

async function defaultSendResendEmail(
  env: MckinseySyncEnv,
  payload: unknown,
  idempotencyKey: string,
): Promise<void> {
  if (!env.RESEND_API_KEY) {
    console.warn('RESEND_API_KEY is not configured; skipping mckinsey-sync confirmation email.');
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
  if (!resp.ok) throw new Error(`Resend request failed with HTTP ${resp.status}`);
}

export function buildConfirmEmail(confirmUrl: string) {
  const subject = 'Confirm cross-device sync for McKinsey article filters';
  const text = `Confirm this address to let the browser that opens this link sync your McKinsey article filters across devices.\n\nConfirm within 24 hours: ${confirmUrl}\n\nIf you did not request this, you can ignore this email. This message does not subscribe you to article recommendations.`;
  const html = `<p>Confirm this address to let the browser that opens this link sync your McKinsey article filters across devices.</p><p><a href="${escapeHtml(confirmUrl)}">Confirm sync</a> within 24 hours.</p><p>If you did not request this, you can ignore this email. This message does not subscribe you to article recommendations.</p>`;
  return { subject, text, html };
}

async function handleRequest(
  request: Request,
  env: MckinseySyncEnv,
  deps: SendEmailDependencies,
): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body) return json({ message: GENERIC_REQUEST_MESSAGE });
  const email = normalizeEmail(body.email);
  if (!email) return json({ message: GENERIC_REQUEST_MESSAGE });

  const emailHash = await sha256Hex(email);
  if (await env.EVENTS_SYNC.get(cooldownKey(emailHash))) {
    return json({ message: GENERIC_REQUEST_MESSAGE });
  }

  const confirmToken = randomHex(CONFIRM_TOKEN_BYTES);
  const confirmTokenHash = await sha256Hex(confirmToken);
  const pending: PendingConfirmation = {
    emailHash,
    email,
    expires_at: new Date(Date.now() + CONFIRM_TTL_SECONDS * 1000).toISOString(),
  };
  await env.EVENTS_SYNC.put(confirmKey(confirmTokenHash), JSON.stringify(pending), {
    expirationTtl: CONFIRM_TTL_SECONDS,
  });
  await env.EVENTS_SYNC.put(cooldownKey(emailHash), '1', {
    expirationTtl: CONFIRM_COOLDOWN_SECONDS,
  });

  const confirmUrl = `${siteUrl(env)}/api/mckinsey-sync/confirm?token=${confirmToken}`;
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
      `mckinsey-sync-confirm/${confirmTokenHash.slice(0, 32)}`,
    );
  } catch (error) {
    console.error('mckinsey-sync confirmation email failed', {
      error: error instanceof Error ? error.message.slice(0, 200) : 'unknown',
    });
  }
  return json({ message: GENERIC_REQUEST_MESSAGE });
}

async function handleConfirm(request: Request, env: MckinseySyncEnv): Promise<Response> {
  const url = new URL(request.url);
  const confirmToken = url.searchParams.get('token') || '';
  const invalid = (title: string, status: number) =>
    page(
      title,
      '<p>Request a new confirmation email from the <a href="/mckinsey/">McKinsey article page</a>.</p>',
      status,
    );
  if (!isHexToken(confirmToken, CONFIRM_TOKEN_BYTES)) {
    return invalid('Confirmation link invalid', 400);
  }
  const confirmTokenHash = await sha256Hex(confirmToken);
  const raw = await env.EVENTS_SYNC.get(confirmKey(confirmTokenHash));
  if (!raw) return invalid('Confirmation link invalid or expired', 400);
  let pending: PendingConfirmation;
  try {
    pending = JSON.parse(raw) as PendingConfirmation;
  } catch {
    await env.EVENTS_SYNC.delete(confirmKey(confirmTokenHash));
    return invalid('Confirmation link invalid', 400);
  }
  if (Date.parse(pending.expires_at) < Date.now()) {
    await env.EVENTS_SYNC.delete(confirmKey(confirmTokenHash));
    return invalid('Confirmation link expired', 410);
  }

  const key = mailboxKey(pending.emailHash);
  const existingRaw = await env.EVENTS_SYNC.get(key);
  const now = new Date().toISOString();
  let record: MailboxRecord;
  if (existingRaw) {
    try {
      record = JSON.parse(existingRaw) as MailboxRecord;
      if (!Array.isArray(record.deviceTokenHashes)) record.deviceTokenHashes = [];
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
    ...record.deviceTokenHashes.filter((hash) => hash !== deviceTokenHash),
    deviceTokenHash,
  ];
  if (record.deviceTokenHashes.length > MAX_DEVICES_PER_MAILBOX) {
    record.deviceTokenHashes = record.deviceTokenHashes.slice(
      record.deviceTokenHashes.length - MAX_DEVICES_PER_MAILBOX,
    );
  }
  await env.EVENTS_SYNC.put(key, JSON.stringify(record));
  await env.EVENTS_SYNC.delete(confirmKey(confirmTokenHash));

  const target = `${siteUrl(env)}/mckinsey/`;
  const headScript = `<script>try{localStorage.setItem(${JSON.stringify(EMAIL_STORAGE_KEY)},${JSON.stringify(record.email)});localStorage.setItem(${JSON.stringify(DEVICE_TOKEN_STORAGE_KEY)},${JSON.stringify(deviceToken)});}catch(e){}setTimeout(function(){location.replace(${JSON.stringify(target)})},800);</script>`;
  const bodyHtml = `<p>This browser can now sync McKinsey article filters for <strong>${escapeHtml(record.email)}</strong>.</p><p>Taking you back to the <a href="${escapeHtml(target)}">article filters</a>…</p>`;
  return page('Sync confirmed', bodyHtml, 200, headScript);
}

async function handlePull(request: Request, env: MckinseySyncEnv): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body) return json({ error: 'Invalid request' }, 400);
  const email = normalizeEmail(body.email);
  if (!email || !isHexToken(body.deviceToken, DEVICE_TOKEN_BYTES)) {
    return json({ error: 'Not authorized' }, 401);
  }
  const verified = await loadVerifiedMailbox(env, email, body.deviceToken);
  if (!verified) return json({ error: 'Not authorized' }, 401);
  const { record } = verified;
  if (!record.settings || !record.settings_updated_at) {
    return json({ settings: null, updated_at: null });
  }
  return json({ settings: record.settings, updated_at: record.settings_updated_at });
}

async function handlePush(request: Request, env: MckinseySyncEnv): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body) return json({ error: 'Invalid request' }, 400);
  const email = normalizeEmail(body.email);
  if (!email || !isHexToken(body.deviceToken, DEVICE_TOKEN_BYTES)) {
    return json({ error: 'Not authorized' }, 401);
  }
  const settings = parseFilterSettings(body.settings);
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

async function handleDisconnect(request: Request, env: MckinseySyncEnv): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body) return json({ error: 'Invalid request' }, 400);
  const email = normalizeEmail(body.email);
  if (!email || !isHexToken(body.deviceToken, DEVICE_TOKEN_BYTES)) {
    return json({ ok: true });
  }
  const verified = await loadVerifiedMailbox(env, email, body.deviceToken);
  if (!verified) return json({ ok: true });
  const { record, emailHash, deviceTokenHash } = verified;
  record.deviceTokenHashes = record.deviceTokenHashes.filter((hash) => hash !== deviceTokenHash);
  await env.EVENTS_SYNC.put(mailboxKey(emailHash), JSON.stringify(record));
  return json({ ok: true });
}

export async function handleMckinseySyncRequest(
  action: string,
  request: Request,
  env: MckinseySyncEnv,
  deps: SendEmailDependencies = {},
): Promise<Response> {
  if (!env.EVENTS_SYNC) return json({ error: 'Sync storage is not configured' }, 503);
  if (action === 'request' && request.method === 'POST') return handleRequest(request, env, deps);
  if (action === 'confirm' && request.method === 'GET') return handleConfirm(request, env);
  if (action === 'pull' && request.method === 'POST') return handlePull(request, env);
  if (action === 'push' && request.method === 'POST') return handlePush(request, env);
  if (action === 'disconnect' && request.method === 'POST') return handleDisconnect(request, env);
  return json({ error: 'Not found' }, 404);
}
