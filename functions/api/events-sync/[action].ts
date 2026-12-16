// Cloudflare Pages Function entry point for the email-confirmed events
// sync feature. The request handling lives in
// src/server/events-sync.ts so it can be unit tested with a KV fixture.
import { handleEventsSyncRequest, type EventsSyncEnv } from '../../../src/server/events-sync';

export const onRequest: PagesFunction<EventsSyncEnv> = async ({ request, env, params }) =>
  handleEventsSyncRequest(String(params.action || ''), request, env);
