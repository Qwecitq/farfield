# Farfield

A calm 20-20-20 eye-rest timer for academic and scientific work.

Live demo: [https://farfield.apps.grok.bot](https://farfield.apps.grok.bot)

Every twenty minutes of screen time, Farfield asks you to look about twenty feet away for twenty seconds. The timer is built for reading, writing, coding, and analysis: quiet enough to leave open, strict enough to keep the habit.

## Design

Farfield keeps the Focus screen spare. The countdown, the current task, and a few controls are enough. Workflows, the session log, and background setup live on their own tabs. Themes are light, dark, and sepia.

Research presets cover classic 20-20-20, deep reading, coding, manuscript writing, and data analysis. Profiles, settings, and the personal session log stay on the device. The countdown is timestamp-based, so a sleeping tab or a locked phone does not invent extra focus time.

## Features

- Timestamp-based 20-20-20 engine with a tab-title countdown
- Modifiable research workflow profiles
- Local screen-time and adherence log with JSON and CSV export
- Presenting mode, which holds a due break until the talk is over
- Document Picture-in-Picture mini-timer on supporting desktop browsers
- Installable PWA, service worker, and optional per-room Web Push relay
- Cross-device pairing with a QR code, with a confirmation step that shows the relay address before connecting

## Install

Farfield is a progressive web app. No app store account is required.

**macOS.** Open Farfield in Chrome or Edge, then use the install icon in the address bar, or File → Add to Dock in Safari. After install, open Farfield from the Dock.

**Windows.** Open Farfield in Chrome or Edge and choose Install Farfield. Pin the installed app if you want it on the taskbar.

**iPhone and iPad.** Use Safari, iOS 16.4 or later. Tap Share → Add to Home Screen, then open Farfield from that icon. A Safari tab cannot receive Web Push. Notifications work from the Home Screen app.

**Android.** Open Farfield in Chrome and choose Install app or Add to Home screen. Open it from the home-screen icon before enabling notifications.

## Architecture and cost

Farfield is designed to run at $0:

| Piece | Role | Cost |
| --- | --- | --- |
| Vite + React PWA | Timer, profiles, and local log | $0 |
| Grok Build hosting | Live app at the demo URL | Included with the published app |
| App Postgres | Cross-user visit, usage, and install counts | Included when the published app declares a database |
| Optional Cloudflare Worker | Web Push relay with a Durable Object per room | Free tier |

The personal timer log never leaves the device. Cross-user counts are the only shared records, and they contain no names, emails, IP addresses, or cookies.

See [ARCHITECTURE.md](ARCHITECTURE.md) and [SETUP.md](SETUP.md) for platform limits and the optional relay.

## Usage stats

The usage stats view is available at either address:

- `/stats`
- `/?stats=1`

On the live app that is [https://farfield.apps.grok.bot/stats](https://farfield.apps.grok.bot/stats) or [https://farfield.apps.grok.bot/?stats=1](https://farfield.apps.grok.bot/?stats=1). The Focus screen does not link to this view. The page shows aggregate counts and does not require a separate login. Set `STATS_TOKEN` to require a matching `Authorization: Bearer` token before the summary API responds. When `STATS_TOKEN` is unset, `/stats` stays open to anyone who can open the app.

### What each number counts

| Metric | Counts |
| --- | --- |
| Visits | One per anonymous device per UTC day. A reload on the same day does not add another visit. |
| Active users | Distinct anonymous devices that sent any accepted event. |
| Sessions started | Each time a focus session leaves idle and starts. Resume and practice cues are not counted. |
| Breaks completed | Eye-rest breaks marked completed. Skipped and missed breaks are not counted. |
| Installs | Distinct devices that accepted the browser install prompt, fired the `appinstalled` event, or launched as an installed app. Safari on iPhone, iPad, and macOS does not fire the first two events, so a standalone launch counts as an install. The page also shows prompt accepted, `appinstalled`, and standalone-installed devices separately. |
| Standalone launches | One launch per browser session when Farfield is opened as an installed app, including iOS Home Screen, Android, and desktop standalone windows. |

The page also shows a 14-day trend and splits by platform (iOS, Android, macOS, Windows, Linux, other) and by browser tab versus installed app.

### Privacy and persistence

The browser keeps a random anonymous key in `localStorage` and a session key in `sessionStorage`. Those keys are not names or account ids. The server stores only a SHA-256 hash of the visitor key, the event type, a coarse platform, and whether the launch was a browser tab or an installed app. Obvious crawlers and headless browsers are ignored from the User-Agent. Each visitor is rate-limited, and a short in-memory burst limit also applies per client address so rotating visitor keys cannot inflate the totals. The client address is never written to the database or logs. Oversized or malformed payloads are rejected.

Counts are shared across users only when a server stores them. Browser storage alone cannot do that.

- **Published Grok Build app.** `cursor-app.json` declares Postgres. On publish, Grok Build provisions that database and sets `DATABASE_URL` for the build and the running server. Rows survive process restarts and later deploys of the same app. The host disk, including `/tmp`, does not: a JSON or SQLite file written there is lost when the server restarts.
- **Local development.** With no `DATABASE_URL`, the server uses PGlite in `.pglite/`. That folder is gitignored. It is for local runs only.

Local stats need the Node server, because `vite preview` serves static files only:

```bash
npm run build
npm start
```

Then open `http://127.0.0.1:4173/stats`.

## Development

```bash
npm install
npm run dev
```

`npm run dev` serves the app and the metrics API together. Optional background relay:

```bash
ALLOWED_ORIGIN=http://127.0.0.1:5173 npm run relay
```

Set the relay URL in the Background tab. It is not hardcoded.

```bash
npm run typecheck
npm test
npm run build
```

## Optional Web Push relay

Background alerts can use a free Cloudflare Worker. `wrangler.toml` deploys `server/worker.mjs` with Durable Object `FarfieldRoom`.

1. Generate VAPID keys with `npx web-push generate-vapid-keys`.
2. Set `ALLOWED_ORIGIN` in `wrangler.toml` to the real app origin, for example `https://farfield.apps.grok.bot`. The placeholder `https://farfield.example` rejects browser requests.
3. Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT`.
4. Deploy with Wrangler, then paste the Worker URL into Farfield’s Background tab.

For local use, `npm run relay` stores a generated key pair under `server/.data/`, which is gitignored.

## License

MIT. Copyright 2026 Kwesi T. Quagraine. See [LICENSE](LICENSE).
