// Cloudflare Pages Function for email-confirmed McKinsey filter sync.
// Request handling lives in src/server/mckinsey-sync.ts so tests can call it
// with a KV fixture. This does not replace the legacy sync-code function.
import { handleMckinseySyncRequest, type MckinseySyncEnv } from '../../../src/server/mckinsey-sync';

export const onRequest: PagesFunction<MckinseySyncEnv> = async ({ request, env, params }) =>
  handleMckinseySyncRequest(String(params.action || ''), request, env);
