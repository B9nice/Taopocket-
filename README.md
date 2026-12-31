# TaoPocket

**Your miner, in your pocket.**

TaoPocket lets a Bittensor miner owner control their miner from WhatsApp and launch a test subnet in one click, without a laptop.

Built for the **2026 Bittensor Global Hackathon — Track 2: Tools and Infrastructure (Developer Tools)**.

- **Live prototype:** https://taopocket.vercel.app
- **Design identity:** Navy `#13203A` · Sky `#CFE2F3` · Tangerine `#FF8A3D`
- **License:** MIT

> **Honest status (30 December 2026):** real Miner UID 1 and Validator UID 2 agents run for TaoPocket's registered Bittensor testnet subnet (NetUID 824): Miner UID 1 heartbeats and answers challenges, Validator UID 2 scores correctness/latency/freshness, and dashboard health/uptime are measured from those heartbeats. The guided subnet-deployer UI flow remains a clearly labelled simulation, with live registration cost/balance/rate-limit/name-validation/dry-run checks in the deployer UI and at `/api/deployer` (no registration or spend without separate approval). WhatsApp sandbox messages are real through the Twilio polling fallback, but the Twilio trial template limits reply wording. A Meta WhatsApp Cloud API webhook is built and Meta verified the webhook; registering the public spare number is paused while Meta reviews the TaoPocket business portfolio (review requested 30 December 2026, typically 24–48 hours). A Telegram public judge fallback ([t.me/Taopocketbot](https://t.me/Taopocketbot), `/api/telegram`) is live (webhook registered server-side on 30 December 2026) so judges can test the same commands without registering a phone number. WhatsApp remains the main product. No wallet keys, seed phrases, real TAO, or mainnet actions are touched.

## The problem

Miners run on servers. Owners live on their phones.

When a miner stops, drops in score, or starts earning less, the owner often finds out late — after rewards are already lost. Checking usually means opening a laptop, SSH-ing into a server, and reading logs. Launching a test subnet has the same problem: many manual steps before a builder can even test an idea.

TaoPocket's answer is simple: **control from the chat app already in your pocket.**

## What it does

### 1. WhatsApp miner control

Message TaoPocket on WhatsApp and use allowlisted commands only — never shell access:

| Command | What it does |
| --- | --- |
| `STATUS` | Reports miner status, score, and uptime |
| `RESTART` | Restarts the miner and confirms it is running |
| `STOP` | Pauses the testnet miner agent work loop |
| `HELP` | Lists the commands |

Natural variants such as “send status please” are also understood.

Three delivery routes are implemented:

- **Twilio sandbox polling fallback (working now):** keep the TaoPocket page open; it checks `/api/poll` about every 12 seconds, finds fresh commands sent to the sandbox number, and replies on real WhatsApp. Try it: keep the live page open, WhatsApp **+1 737 250 8034**, send `join twilio-trial` if asked, then send `STATUS`. Limit: replies work while the page is open, and the Twilio trial account forces replies through a pre-approved template, so the wording on the phone is template-limited.
- **Telegram public judge fallback ([t.me/Taopocketbot](https://t.me/Taopocketbot), live):** `/api/telegram` accepts Telegram webhook updates for `/start`, `STATUS`, `RESTART`, `STOP`, `HELP`, `/alerts`, `/alertsoff` and natural variants, replies with live testnet-miner status/restart/stop/help text plus tap buttons, checks the optional `X-Telegram-Bot-Api-Secret-Token` header, and deduplicates `update_id`s in a warm instance. Anyone can open the bot link and test — no phone-number registration. This is a fallback proof surface only; WhatsApp is the main product. Bot link: https://t.me/Taopocketbot.
- **Meta WhatsApp Cloud API webhook (built, pending Meta review):** `/api/meta-whatsapp` verifies Meta's webhook handshake, checks the `X-Hub-Signature-256` signature when an app secret is configured, deduplicates message IDs, and sends proper free-form replies inside Meta's 24-hour customer-service window. Meta verified the webhook on 30 December 2026. The remaining steps are registering a public spare number after Meta's portfolio review, adding the access token / phone-number ID / app secret to Vercel, publishing the app, and a phone `STATUS` test. This route needs no open webpage and no judge phone-number registration: anyone can message the public TaoPocket number first.

### 2. One-click subnet deployer (guided simulation) + real testnet subnet

**Real Bittensor testnet subnet:** TaoPocket is registered and started on testnet as **NetUID 824** (block 8,775,234, extrinsic `8775234-0006`, tx `0xa3c4e43067a7b1675fd036b0a721b3a20e7d3802c94d86fa7b11905751126999`). Owner coldkey `5CRvXCyHsoDaeay4p7QG9cjTLfUBSJUqcrJJbNyhPqki5hVB`; owner hotkey `5DF3xxfs7sVaporL4Z6jZNmXMWocC27jzXpCYG1paDReZJbZ`. Registration cost 1 test TAO + τ0.001731779 fee; start-call and subnet identity were then set on-chain. The installed Bittensor SDK reports no public explorer indexes testnet, so verification is by NetUID/extrinsic/owner on chain, not an invented explorer URL. Miner/validator agents (`miner/agent.py`, `validator/agent.py`) run as real processes against NetUID 824; the guided deployer rehearsal remains simulation, preceded by LIVE chain checks. No mainnet or real TAO was used.


**Live proof endpoint:** `GET /api/testnet-proof` reads Bittensor testnet RPC (`test.finney.opentensor.ai`) directly and returns NetUID 824 subnet state (Started), current block, registered block, owner coldkey/hotkey, owner test-TAO balance and on-chain identity. The website proof card refreshes it every 12 seconds; if RPC is unreachable it shows an honest unverified state instead of fabricated values.

Pick a template (Text / Image / Prediction / Data), name the subnet, and seven guided safety checks run before a simulated NetUID is issued in the UI. That UI flow is still a simulation of the launch process; TaoPocket NetUID 824 above was registered/started/identified on testnet with btcli. 

### 3. Miner management dashboard

Overview, Miners (fleet + health), Subnets, Deployments, Rewards, Analytics, WhatsApp controls with command log, Notifications, and Settings. Mobile bottom navigation; desktop sidebar. Operating modes are consistent across the product: **LIVE** means real chain data or a working channel, **DEMO** means the guided deployer simulation only, and **OFFLINE** means not connected yet. Health is the Validator UID 2 score, uptime is measured from agent heartbeats; Analytics charts use only recorded data: Validator UID 2 score/uptime/latency/correctness/heartbeat-age history (15m/1h/6h/all ranges, crosshair tooltips, toggleable series) plus the live NetUID 824 metagraph read from SubtensorModule storage via testnet RPC (tempo/step progress, per-neuron emission/incentive/consensus/dividends/validator-trust/weights/last-update). Emission is the on-chain testnet allocation vector — test TAO, no cash value, not a payout promise; zero incentive/dividends are shown as-is until the chain distributes at a tempo step.  when the miner is stopped/stale they are shown as last known values, never as live readings.

## How it works

```text
Owner's WhatsApp
      │  STATUS / RESTART / STOP / HELP
      ▼
Meta Cloud API webhook  ──►  /api/meta-whatsapp ─┐
Telegram judge fallback ──►  /api/telegram      ─┤
Twilio sandbox          ──►  /api/poll (12s)    ─┤
Dashboard buttons       ──►  POST /api/state    ─┘        │
      ▲                                                    ▼
      └────────────── reply on chat ◄── one authoritative CAS state document;
                                        dashboard polls /api/state every 5s
```

- `index.html` — the whole landing page + dashboard in one dependency-free file, with hand-drawn canvas charts. It also polls `/api/poll` for the Twilio fallback and shows the auto-check status.
- `api/poll.js` — Twilio polling route. Lists recent sandbox messages, answers fresh commands (10-minute window), guards against duplicates using Twilio outbound history, and falls back to the trial content template when Twilio rejects free-form sends (error 21654).
- `api/meta-whatsapp.js` — Meta Cloud API webhook: verification handshake, signature check, command parsing, free-form reply via the Graph API.
- `api/telegram.js` — Telegram Bot API webhook for the public judge fallback: `/start`/`STATUS`/`RESTART`/`STOP`/`HELP` plus opt-in `/alerts`/`/alertsoff`, secret-header check, duplicate `update_id` guard, inline command buttons. Alert subscribers live in the same authoritative state document as miner control/heartbeat (private Vercel Blob CAS, KV REST also supported), so subscriptions survive cold starts and serverless instance changes; dashboard/WhatsApp STOP or RESTART pings subscribers, Telegram-origin commands do not duplicate-alert.
- `api/telegram-setup.js` — idempotent server-side setup: `POST` calls Telegram `setWebhook` (hard-coded TaoPocket URL only) and sets bot name/description/short description/commands/profile photo (`assets/taopocket-logo.jpg`, Navy/Sky/Tangerine) using env secrets, returning sanitized webhook/profile info; `GET` is read-only webhook/profile info.
- `api/whatsapp.js` — small TwiML webhook endpoint kept for a future Twilio webhook configuration.
- `api/state.js` + `api/_miner.js` + `api/_store.js` + `api/_agent.js` + `api/_auth.js` — **authoritative testnet-miner state** (Phase 1 core fix). One CAS document holds desired control state, agent heartbeat/validator data and Telegram alert subscribers. Dashboard, Telegram, Meta WhatsApp and Twilio apply commands directly to that document after provider/session authentication — no HTTP hop to a central instance and no local fallback that can contradict it.

**Lifecycle (never inferred from one flag):** `enabled` = operator desired state; `heartbeatFresh` = agent heartbeat within 90s; `running` = enabled + fresh heartbeat + agent acknowledgement of the current command; `lifecycle` = `RUNNING` / `STARTING` / `STOPPING` / `STOPPED` / `OFFLINE` / `UNKNOWN`. RESTART is never reported as recovered while the agent process is offline. Health score is live only with fresh heartbeat + fresh validator score (otherwise last-known or unavailable); heartbeat uptime is reported only after 10 measured intervals in the current agent epoch (otherwise `collecting`/unavailable). No fabricated score/uptime defaults remain.

**Storage:** KV/Upstash Redis REST (`KV_REST_API_URL` + `KV_REST_API_TOKEN`, Lua CAS) is the recommended production store and takes priority when configured. Private Vercel Blob (`BLOB_READ_WRITE_TOKEN`, ETag `ifMatch` CAS + origin reads) is supported as a fallback, but **Hobby Blob is not suitable for heartbeat state**: its 2,000 advanced operations/month allowance is exhausted by heartbeat/validator writes within days, after which Vercel suspends Blob access account-wide (observed 31 Dec 2026: writes failing with "This store has been suspended", reads 403, warm-instance memory masking the failure). Install Upstash Redis from the Vercel Marketplace (free tier) or set the KV env vars before relying on miner control. Control writes are verified read-after-write. Preview/development deployments use a separate state namespace so they cannot write production miner state. With no durable store in a Vercel deployment, mutations fail closed. Legacy state/alert documents are seeded read-only and never deleted; the production document keeps legacy top-level agent fields for rollback.

**Control auth:** dashboard STOP/RESTART requires the signed HttpOnly demo-session cookie issued by `GET /api/state`, same-origin, a custom header, and per-actor/global rate limits (6 and 30 transitions per 10 minutes). This blocks direct unauthenticated API calls and cross-site abuse while keeping the judge demo account-free; it is not identity authentication. Telegram requires `TELEGRAM_WEBHOOK_SECRET`, Meta requires `META_APP_SECRET`, and Twilio TwiML requires a valid `X-Twilio-Signature`; missing provider secrets fail closed for commands.

**API contract changes (Phase 1):** `state.status` is now the lifecycle above; `state.score`/`state.uptime` are `null` when unavailable; public `alertAction` on `/api/state` was removed (use Telegram `/alerts`).

Production design: a small open-source agent on the miner server sends a heartbeat; if it stops, TaoPocket alerts the owner on WhatsApp; `RESTART` runs one allowlisted restart action on the server — never arbitrary commands, never wallet keys.

## Run it locally

No build step and no dependencies. Open `index.html` in a browser, or serve the folder:

```bash
npx serve .
```

The dashboard and deployer simulation work immediately. WhatsApp replies need the serverless routes deployed (for example on Vercel) with the environment variables below.

## Environment variables

Copy `.env.example` and fill values in your hosting provider's environment settings — never commit real values.

Twilio fallback:

- `TWILIO_ACCOUNT_SID`
- `TWILIO_AUTH_TOKEN`
- `TWILIO_WHATSAPP_FROM` — sandbox sender, e.g. `+17372508034`
- `TWILIO_CONTENT_SID` — pre-approved trial template used when free-form sends are rejected

Meta Cloud API route:

- `META_WHATSAPP_VERIFY_TOKEN` — a value you choose; enter the same value as Meta's Verify token
- `META_WHATSAPP_TOKEN` — Meta access token (use a system-user token for production)
- `META_WHATSAPP_PHONE_NUMBER_ID` — from Meta WhatsApp API Setup
- `META_APP_SECRET` — required for WhatsApp commands; enables webhook signature verification (commands fail closed without it)
- `META_GRAPH_API_VERSION` — optional, defaults to `v23.0`

Meta webhook callback URL for the live deployment:

```text
https://taopocket.vercel.app/api/meta-whatsapp
```

The previously configured long Vercel alias remains attached to the same deployment, so the existing Meta callback keeps working during Meta review; do not change it in Meta until review clears. Subscribe the webhook to the `messages` field.

Telegram fallback:

- `TELEGRAM_BOT_TOKEN` — from BotFather `/newbot` (never commit or paste in chat)
- `TELEGRAM_WEBHOOK_SECRET` — required for Telegram commands; choose a private value (webhook fails closed without it)

Telegram webhook URL for the live deployment:

```text
https://taopocket.vercel.app/api/telegram
```

After adding the token/secret to Vercel Production and redeploying, register the webhook server-side — no token-in-a-URL step needed:

```bash
curl -X POST https://taopocket.vercel.app/api/telegram-setup
```

`api/telegram-setup.js` calls Telegram `setWebhook` with the hard-coded TaoPocket webhook URL, `allowed_updates: ["message", "callback_query"]`, and the `TELEGRAM_WEBHOOK_SECRET` env value as `secret_token`, then sets the bot profile (name, descriptions, commands, logo photo) and returns a sanitized webhook/profile summary. It never returns or accepts the token/secret, and because the URL is hard-coded it can only (re)point the bot at TaoPocket's own route — repeated calls are idempotent. `GET /api/telegram-setup` returns the sanitized webhook info read-only.

Miner control / state:

- `AGENT_SECRET` — required; HMAC secret for signed miner/validator agent posts
- `TAOPOCKET_CONTROL_SECRET` — optional dedicated dashboard demo-session signing secret (otherwise derived from `AGENT_SECRET`)
- `BLOB_READ_WRITE_TOKEN` or `KV_REST_API_URL` + `KV_REST_API_TOKEN` — durable authoritative state store
- `TAOPOCKET_STATE_NAMESPACE` — optional; preview/development already default to isolated namespaces

## Safety

- Allowlisted commands only (`STATUS`, `RESTART`, `STOP`, `HELP`) — no shell, no arbitrary execution.
- TaoPocket never asks for wallet keys or seed phrases.
- Testnet only for NetUID 824 (1 test TAO registration cost). No real TAO, no mainnet. Mainnet is shown locked; the 1,000 TAO subnet lock is never touched.
- Simulation data is labelled as simulation everywhere; no fabricated live statistics and no profit promises. No tool can guarantee mining profit.
- Secrets live only in hosting environment variables, never in code or chat.
- Production requires owner authentication and a database-backed command audit log before any real miner is controlled.

## Roadmap

1. Phone-test Telegram `/start` + `STATUS` on t.me/Taopocketbot (webhook registered 30 December 2026); complete Meta number registration after portfolio review; publish the app; phone-test WhatsApp `STATUS` end to end.
2. Open-source miner-server agent: heartbeat, stop detection, safe restart allowlist, signed commands.
3. Command audit log and stronger transactional state on top of the current durable Blob-backed miner state.
4. Wire the guided deployer UI to Bittensor testnet SDK registration/hyperparameters; TaoPocket NetUID 824 is already registered, started, and identity-set on testnet.
5. Owner authentication, per-owner miner linking, and alert rules (score drop, earnings drop).
6. Mainnet only behind explicit cost display and owner confirmation.

## Go-to-market sketch

First users: independent Bittensor miner owners and small subnet teams who manage servers from their phones. Free tier for one miner with WhatsApp alerts; paid tier per additional miner/subnet with audit history and team access. Distribution through Bittensor community channels, subnet Discords, and hackathon/demo content showing a real phone controlling a miner.

## License

MIT — see [LICENSE](LICENSE).


## Real testnet agents

- `miner/agent.py` — polls `/api/agent`, heartbeats every 30s (HMAC-signed with `AGENT_SECRET`), answers validator challenges, pauses when STOP sets `enabled=false`.
- `validator/agent.py` — issues arithmetic challenges every ~60s (expected answer sent only as SHA-256 hash), scores correctness + latency + heartbeat freshness, posts the score that drives dashboard health.
- `GET /api/agent` — public live metrics; `GET /api/deployer` — live registration cost/balance/dry-run checks (signing stays offline with the owner wallet; registration POST requires explicit approval token).
- `POST /api/workspace` — lightweight per-user workspace + alert subscription, token shown once, only its hash stored.
- Run agents: `AGENT_SECRET=... MINER_HOTKEY=... MINER_UID=... python3 miner/agent.py` (same pattern for validator).
- Watchdog: `ensure-agents.sh` (idempotent; `run-agents.sh` delegates to it) is run every 10 minutes by the durable `taopocket-agent-watchdog` cron job.
- **Serverless agent tick (31 Dec 2026 root-cause fix):** the VM hosting the Python agents restarts without notice and kills both processes, which caused repeated OFFLINE/Checking dashboard states. `api/_serverless-agent.js` now runs the same miner heartbeat + control-ack + validator challenge/score round as a Vercel function, triggered by dashboard polls, Telegram/WhatsApp STATUS and STOP/RESTART, and a free GitHub Actions schedule (`.github/workflows/agent-tick.yml`, every 5 min) hitting the throttled public `/api/tick`. It only writes when the heartbeat is stale (>35s), an ack is pending, or a validator round is due (>75s), so a healthy VM agent is never raced. Gaps with no traffic still count as missed beats and show OFFLINE honestly; `agentHost` in `/api/agent` records whether the latest heartbeat came from `vm-process` or `vercel-serverless`.

## Real testnet mining flow (Mine tab)
Create coldkey+hotkey in the browser (sr25519, mnemonic shown once, never sent to the server; only public addresses are stored on-device), claim test TAO from the Taoswap testnet faucet, register the hotkey on NetUID 824 with your own wallet (btcli), then run a miner agent. `/api/wallet?coldkey=…&hotkey=…` reads live balance, registration UID, burn and emission allocation from testnet RPC. Registration alone does not mine; an agent must run and be scored. Test TAO has no cash value.

## Miner-agent installer for new UIDs (live)

Any registered hotkey on NetUID 824 can now mine for real: pair in the
Mine tab (registration verified on chain, one-time token, hash-only
storage), install the open-source agent on your own server
(`install-agent.sh` + `agent/taopocket-miner.py`, Python stdlib, no
wallet keys), heartbeat + answer validator challenges, get scored
~every 60s, and link Telegram alerts with `/link CODE` (`/myminer`
for status, offline/recovery pings). API: `/api/miners`. Full guide:
[MINER-AGENT.md](MINER-AGENT.md). Honest limit: score is TaoPocket's
validator score; on-chain emission depends on tempo steps + validator
weights (set in batches by Validator UID 2); test TAO has no cash value.
