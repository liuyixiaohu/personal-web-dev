// Live candidate list for the McKinsey filter page. The browser applies each
// person's exclusions; this response is only the shared recent-article pool.
import { buildCandidatePool, POOL_WINDOW_DAYS, RSS_URL } from '../../../src/lib/mckinsey/articles';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': status === 200 ? 'public, max-age=300' : 'no-store',
    },
  });
}

export const onRequestGet: PagesFunction = async () => {
  try {
    const response = await fetch(RSS_URL, {
      headers: { Accept: 'application/rss+xml, application/xml, text/xml' },
    });
    if (!response.ok) return json({ error: 'Unable to load articles' }, 502);
    const xml = await response.text();
    const articles = buildCandidatePool(xml, new Date());
    return json({
      fetched_at: new Date().toISOString(),
      window_days: POOL_WINDOW_DAYS,
      articles,
    });
  } catch {
    return json({ error: 'Unable to load articles' }, 502);
  }
};
