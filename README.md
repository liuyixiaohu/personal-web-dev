# kunli.co

Personal site. _Who I am, not what I've done._

**Live:** [kunli.co](https://kunli.co)

## What this is

A hand-built personal site that doubles as a working portfolio of full-stack
shipping: front-end design (Astro + Svelte), a nightly Python event pipeline
dispatched into GitHub Actions, and a Cloudflare Pages deploy.

## Stack

| Layer               | Tech                                                                   |
| ------------------- | ---------------------------------------------------------------------- |
| Framework           | [Astro 6](https://astro.build) (static output)                         |
| Interactive islands | [Svelte 5](https://svelte.dev) runes (`$state`, `$derived`, `$effect`) |
| Pages               | Astro file-based routes; Sift changelog source is English and Chinese  |
| Data pipelines      | Python scripts; `fetch-events.yml` is `workflow_dispatch` only         |
| Hosting             | Cloudflare Pages (static site + Functions)                             |
| Runtime storage     | Cloudflare KV (`EVENTS_SYNC`) + D1 (email subscriptions)               |
| Transactional email | Resend with idempotency keys                                           |
| Analytics           | Google Analytics 4 via a direct gtag.js snippet (no Tag Manager)       |

## Data flow

```
workbench-jobs-cron (9:00 PM Pacific; retry at 10:00 PM Pacific)
        │ workflow_dispatch
        ▼
Luma API ──► fetch-events.yml ──► events.json ──► Cloudflare Pages ──► subscriber notification
                                              └────────────────────► /events (Svelte island)
```

`.github/workflows/fetch-events.yml` runs only on `workflow_dispatch`. The
`workbench-jobs-cron` Cloudflare Worker in `personal-web-console`
(`workers/jobs-cron`) dispatches it nightly at 9:00 PM Pacific and retries
once at 10:00 PM Pacific if that run did not succeed. There is no GitHub
Actions `schedule` on this workflow. It fetches Luma's current Bay Area Tech
and AI catalog, keeps `first_seen_at` for events it has already seen, and
publishes that full current catalog. Events Luma no longer lists are left
out — this is the live catalog, not a historical archive. The front-end reads
the final JSON.

Runtime APIs are Cloudflare Pages Functions.

`functions/api/events-sync/[action].ts` (handler in
`src/server/events-sync.ts`) syncs events-page filters and handled events
across devices after email confirmation. Until an email is confirmed, those
choices stay in that browser. Device tokens are stored only as SHA-256
hashes in the `EVENTS_SYNC` KV namespace. The mailbox key is the SHA-256 of
the address, and the record keeps the address. The first confirmed browser
unions exclude keywords and handled events with the mailbox; later syncs are
last-write. Confirmation mail reuses `RESEND_API_KEY`, `EMAIL_FROM`, and
`SITE_URL`.

- `POST /api/events-sync/request` — sends one confirmation email. The link
  expires in 24 hours, and the same address can be mailed again after 10
  minutes.
- `GET /api/events-sync/confirm` — the browser that opens the link receives a
  device token
- `POST /api/events-sync/pull`
- `POST /api/events-sync/push`
- `POST /api/events-sync/disconnect`

`functions/api/sync/` is the older sync-code API on the same KV namespace
(`POST /api/sync/create`, `pull`, `push`, and `rotate`). It stores only the
SHA-256 hash of the code. The events page no longer calls it.

`functions/api/subscriptions/` uses D1 and Resend for double-opt-in event
update emails. Notifications run only after the deployed `events.json`
matches the repository version; `updated_at` and Resend batch idempotency
keys prevent duplicate sends.

See [`docs/email-subscriptions.md`](docs/email-subscriptions.md) for operations,
configuration, migrations, and verification.

## McKinsey reading rules

[`public/mckinsey/rules.json`](public/mckinsey/rules.json) is served at
[`/mckinsey/rules.json`](https://kunli.co/mckinsey/rules.json). It is the
static selection rules for the McKinsey reading list: URL and keyword
excludes, interest bonuses, and scoring. It is separate from the RSS coverage
audit at `/projects/mckinsey-rss-audit/`.

## Event email subscription reference

The subscription feature uses these pieces:

| Piece                  | Resource or location                             | Purpose                                                                             |
| ---------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------- |
| Pages project          | `personal-web-dev` (`kunli.co`)                  | Hosts the static site and Functions                                                 |
| Pages Function         | `functions/api/subscriptions/[action].ts`        | Routes subscribe, confirm, unsubscribe, and notify requests                         |
| Shared server module   | `src/server/subscriptions.ts`                    | Validation, tokens, D1 state, deterministic email content, and Resend calls         |
| D1 database            | `personal-web-subscriptions`                     | Stores subscribers, notification runs, and deliveries                               |
| D1 binding             | `SUBSCRIPTIONS`                                  | Makes the database available to Pages Functions                                     |
| Migration              | `migrations/0001_email_subscriptions.sql`        | Creates the subscription schema                                                     |
| Email provider         | Resend, verified domain `kunli.co`               | Sends confirmation and update email                                                 |
| Sender                 | `Latest Luma Events <LatestLumaEvents@kunli.co>` | Visible From identity                                                               |
| Automation             | `.github/workflows/notify-subscribers.yml`       | Waits for the production JSON version, calls notify, and falls back on a daily cron |
| Event pipeline handoff | `.github/workflows/fetch-events.yml`             | Dispatches notification only after the event-data PR merges                         |
| Trigger script         | `scripts/notify-subscribers.mjs`                 | Compares deployed and repository `updated_at` before authenticating the notify call |

Pages configuration is versioned in `wrangler.toml`, including the existing KV
bindings, the D1 binding, `SITE_URL`, and `EMAIL_FROM`. Secrets stay in their
native platforms:

- Cloudflare Pages encrypted secrets: `RESEND_API_KEY`, `NOTIFY_SECRET`
- GitHub Actions encrypted secret: `EVENT_NOTIFY_SECRET` (same value as
  Cloudflare `NOTIFY_SECRET`)
- Resend API key: Sending access only, restricted to `kunli.co`

`RESEND_API_KEY` never enters GitHub. Events sync reuses that key, plus
`EMAIL_FROM`, `SITE_URL`, and the `EVENTS_SYNC` KV binding, and adds no
secrets of its own. `LUMA_API_URL`, `CLOUDFLARE_ACCOUNT_ID`, and
`CLOUDFLARE_API_TOKEN` (Workers AI event summaries, see
[`docs/event-intent-and-summaries.md`](docs/event-intent-and-summaries.md))
stay on the fetch pipeline. The production `FEEDBACK` KV binding is separate
from subscriptions and events sync.

The public subscription API is:

- `POST /api/subscriptions/subscribe`
- `GET /api/subscriptions/confirm`
- `GET` or `POST /api/subscriptions/unsubscribe`
- `POST /api/subscriptions/notify` (Bearer-authenticated automation only)

Notifications are unique by `events.json.updated_at`. D1 prevents a second run
for the same version, while stable Resend batch `Idempotency-Key` values protect
network retries. Each email includes the event count, `/events/`, and one-click
unsubscribe. No LLM participates in subscription or email generation.

## Structure

```
src/
  pages/            Astro file-based routes
  components/       Svelte islands + Astro components (events/ = events list)
  layouts/          BaseLayout with view transitions
  styles/           Global CSS with design tokens
  server/           Pages Function handlers (events sync, subscriptions)
  content/          Journey MDX
  data/             Typed content (Sift changelog, journey pins)
functions/          Cloudflare Pages Functions (events-sync, legacy sync, subscriptions)
public/
  data/             Published events.json and embeddings
  mckinsey/         Reading-list rules, served at /mckinsey/rules.json
scripts/            Nightly event pipeline, checks, and tests
.github/workflows/  Dispatched jobs, a daily notify fallback, and CI
docs/               Notes
```

## Dev

```bash
npm install
npm run dev       # localhost:4321
npm run build     # static output → ./dist/
```

For local subscription work, install Wrangler 4, apply the migration to a local
D1 instance, then run Pages locally:

```bash
npx wrangler d1 execute personal-web-subscriptions --local --file migrations/0001_email_subscriptions.sql
npm run build
npx wrangler pages dev dist
```

Use local-only test values through Wrangler's secret mechanisms; never commit a
`.dev.vars` or `.env` file. `npm run check:all` is the required repository gate.
Local tests prove routing, schema, and idempotency logic, but production delivery
is verified separately with a controlled mailbox: subscribe, confirm, receive
one update, replay the same `updated_at` without a second email, then unsubscribe.

## Design system

Tokens are defined in `src/styles/global.css`. The visual identity is described at
[kunli.co/making](https://kunli.co/making/).

## License

MIT (see [`LICENSE`](LICENSE)). Code is open; brand assets and content
remain ©Kun Li.
