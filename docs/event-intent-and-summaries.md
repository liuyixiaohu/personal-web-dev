# Event summaries and Current intent

The daily Fetch Events action keeps the public catalog. After merging Luma's
list data, it requests the detail for new events and for summaries last checked
at least seven days ago. Cloudflare Workers AI writes one factual English
sentence from the detail description, running the open-source
[`@cf/meta/llama-3.3-70b-instruct-fp8-fast`](https://developers.cloudflare.com/workers-ai/models/llama-3.3-70b-instruct-fp8-fast/)
model in Workers AI JSON Mode so the response is schema-validated by the
platform. If the detail has no concrete content, the event has no summary.
Unchanged descriptions reuse the cached sentence. A failed detail request
keeps any prior sentence and retries on the next run.

## Setup

Add two **GitHub Actions repository secrets** so the Summarize step can reach
Workers AI:

- `CLOUDFLARE_ACCOUNT_ID` — the account that owns Workers AI usage. Find it on
  the right-hand side of any Cloudflare dashboard page, or run
  `wrangler whoami`.
- `CLOUDFLARE_API_TOKEN` — a token with the **Workers AI → Read** and
  **Workers AI → Edit** permissions. The "Workers AI" template under
  **My Profile → API Tokens → Create Token** sets both automatically. The
  token needs account-level scope only.

Then run **Fetch Events** manually once to let the first scheduled run start
with fresh summaries. The job still updates normal event data when either
secret is absent — the Summarize step prints a notice and leaves existing
summaries in place.

`WORKERS_AI_SUMMARY_MODEL` can override the default model in the job
environment (for example to try another JSON-Mode-capable instruct model from
the [Workers AI catalog](https://developers.cloudflare.com/workers-ai/models/)).
Workers AI JSON Mode is supported on, among others, Llama 3.3 70B Fast,
Llama 3 8B, Llama 3.1 8B, Hermes 2 Pro Mistral 7B, and DeepSeek-R1 distill
variants.

The token stays in GitHub Actions. Neither the token nor the account id is
included in the public JSON or browser bundle. Summary requests are grouped
in batches of eight events so one Workers AI call covers a whole batch; a
retry falls back to a single-event call per missing id.

### Quota and cost

Workers AI has a **free allocation of 10,000 Neurons per day** on both the
Workers Free and Workers Paid plans, reset at 00:00 UTC
([pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)).
Above that, Workers Paid costs `$0.011 / 1,000 Neurons`. The daily refresh
runs well inside the free tier:

- ~572 events × weekly refresh = ~82 events due per day.
- Batch size 8 ⇒ ~10 Workers AI requests per day.
- Each request: ~3,500 input tokens + ~400 output tokens for 8 JSON summaries.
- Llama 3.3 70B fp8-fast = `26,668` input neurons/M + `204,805` output
  neurons/M (see the Workers AI pricing page).
- **Estimated daily usage ≈ 1,750 Neurons (≈17% of the free tier)** with
  comfortable headroom for new-event spikes and occasional single-event
  retries.

A full initial backfill of all 572 events (one-off, ~72 batches) would use
roughly 12,500 Neurons — just over the single-day free allocation. That
backfill has already been completed, so this is not a concern for ongoing
daily runs; a re-backfill just needs to be spread across two days or run once
on a Workers Paid plan (~$0.03 at the $0.011/1K rate).

## Matching

The daily job embeds each published summary using
`Xenova/all-MiniLM-L6-v2` and publishes normalized vectors. Only changed
summaries are re-embedded. When someone types a Current intent, their browser
downloads the same model and computes a query vector locally. Their text is
never stored or sent to the site, Workers AI, or Hugging Face.

Within each Pacific date, the score is 75% summary cosine similarity, 20%
summary word coverage, and 5% title word coverage. Title wording therefore
cannot dominate a factual summary. Events without summaries can receive only
the small title word score. If vectors or the model are unavailable, word
coverage still works. With a blank intent, start-time ordering is unchanged.
Dates and existing filters always retain their current behavior.
