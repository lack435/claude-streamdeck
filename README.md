# Claude Code Stream Deck plugin

An Elgato Stream Deck plugin that shows AI coding-plan usage per account:

- **Session usage %** — your rolling 5-hour limit (from `/api/oauth/usage`)
- **Weekly usage %** — your weekly limit

Usage is fetched live from Anthropic's OAuth usage API, so it reflects all your machines automatically. Each account logs in once via the plugin (OAuth PKCE); tokens are stored and refreshed by the plugin.

**OpenAI Codex accounts** are supported for the usage metrics too: *Add Codex account* signs into your ChatGPT account (same OAuth client as the Codex CLI, callback on `localhost:1455` — the login finishes automatically, no code to paste) and usage comes from `chatgpt.com/backend-api/wham/usage`. The weekly tile maps to Codex's weekly window and the session tile to its 5-hour window when the plan has one (otherwise it shows "—").

**Google Antigravity** usage comes from the locally installed `agy` CLI (`agy usage --json`), so sign in with `agy` first — the plugin stores no Antigravity credentials. *Add Antigravity (agy)* adds one account per model group agy reports (e.g. *AG Gemini*, *AG Claude* for Claude/GPT models), each with a weekly and a 5-hour window. It reflects whichever account agy is signed into on the Stream Deck machine.

## Actions

One action, **Claude Metric** — drop it on any key and configure `{account, metric}` in the Property Inspector. Add as many keys as you like.

## Setup

1. Add a **Claude Metric** key, open its Property Inspector, click **Add Claude account** (or **Add Codex account** / **Add Antigravity (agy)**), and complete the browser login. Repeat for each account (personal, work).
2. Pick a **metric** and **account** per key.
> Usage %: the plugin polls the usage API every ~3 min per account with exponential backoff on rate limits — keep an eye out if you run multiple plugin instances against the same account.

## Develop

Requires Node and the [Elgato CLI](https://docs.elgato.com/streamdeck/cli/intro) (`npm i -g @elgato/cli`).

```bash
npm install
npm run build                 # bundle to com.lack435.claude-code.sdPlugin/bin/plugin.js
streamdeck link com.lack435.claude-code.sdPlugin
streamdeck restart com.lack435.claude-code
# or: npm run watch            # rebuild + restart on change
```

The Stream Deck app must be v7.1+ (bundles Node 20). See [docs/spike-findings.md](docs/spike-findings.md) for how the data sources were reverse-engineered.

## Layout

- `src/` — TypeScript source (bundled by Rollup)
  - `oauth.ts` / `accounts.ts` — PKCE login + rotation-safe token store
  - `codex.ts` — OpenAI Codex OAuth + token identity (usage fetch lives in `usage.ts`)
  - `antigravity.ts` — Antigravity usage via the `agy` CLI
  - `usage.ts` — usage API client + poller
  - `render.ts` — SVG key images
  - `actions/metric.ts` — the Claude Metric action
- `com.lack435.claude-code.sdPlugin/` — plugin bundle (manifest, UI, images; `bin/` is built)
