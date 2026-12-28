# Farfield

A calm 20-20-20 eye-rest timer for academic and scientific work.

## Download Farfield

**Free for macOS, Windows and the web.**

| Platform | Download |
| --- | --- |
| macOS (Apple Silicon: M-series) | [Download for Apple Silicon (.zip)](https://github.com/Qwecitq/farfield/releases/latest/download/Farfield-macOS-arm64.zip) |
| macOS (Intel) | [Download for Intel Mac (.zip)](https://github.com/Qwecitq/farfield/releases/latest/download/Farfield-macOS-x86_64.zip) |
| Windows (64-bit, x64) | [Download for Windows (.zip)](https://github.com/Qwecitq/farfield/releases/latest/download/Farfield-Windows-AMD64.zip) |
| Web (computer, phone or tablet) | [Open Farfield in your browser](https://qwecitq.github.io/farfield/) |

Desktop links download the latest published release. See the [release page and SHA-256 checksums](https://github.com/Qwecitq/farfield/releases/latest) for release notes, source code, and verification files.

**Run the desktop app:** Extract the ZIP, then open Farfield.app (Mac) or Farfield.exe (Windows) from the extracted folder. Keep the Windows app files together. Mac builds are ad-hoc signed, not Apple-notarized; Windows builds are unsigned, so your operating system may warn about unrecognized software. Review the source and verify the checksum before opening. If your device's security policy blocks the desktop app, use the browser version instead. See [desktop installation and verification instructions](desktop/README.md).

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
- Installable PWA, service worker, and a built-in per-room Web Push relay, with an optional custom relay URL
- Cross-device pairing with a QR code, with a confirmation step that shows the relay address before connecting

## Install the web app (PWA)

In addition to the desktop downloads above, Farfield is available as a progressive web app. No app store account is required.

**macOS.** Open Farfield in Chrome or Edge, then use the install icon in the address bar, or File → Add to Dock in Safari. After install, open Farfield from the Dock.

**Windows.** Open Farfield in Chrome or Edge and choose Install Farfield. Pin the installed app if you want it on the taskbar.

**iPhone and iPad.** Use Safari, iOS 16.4 or later. Tap Share → Add to Home Screen, then open Farfield from that icon. A Safari tab cannot receive Web Push. Notifications work from the Home Screen app.

**Android.** Open Farfield in Chrome and choose Install app or Add to Home screen. Open it from the home-screen icon before enabling notifications.

## Architecture and cost

Farfield is designed to run at $0:

| Piece | Role | Cost |
| --- | --- | --- |
| Vite + React PWA | Timer, profiles, and local log | $0 |
| GitHub Pages | Static app at the demo URL | Free |
| Cloudflare Worker | Pairing, room sync, and Web Push with a Durable Object per room | Free tier |
| Local Node server | Built-in relay and usage counts for `npm start` | $0 |

The personal timer log never leaves the device. Cross-user counts are the only shared records, and they contain no names, emails, IP addresses, or cookies.

See [ARCHITECTURE.md](ARCHITECTURE.md) and [SETUP.md](SETUP.md) for platform limits and the Cloudflare relay.

## Usage stats

The usage stats view is available at either address:

- `/stats`
- `/?stats=1`

On GitHub Pages the stats page can open at [https://qwecitq.github.io/farfield/?stats=1](https://qwecitq.github.io/farfield/?stats=1), and it reports that counts are unavailable because the static host does not store them. Local `npm start` still serves `/stats` and `/?stats=1`. The Focus screen does not link to this view. Set `STATS_TOKEN` to require a matching `Authorization: Bearer` token before the summary API responds. When `STATS_TOKEN` is unset, local `/stats` stays open.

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

- **GitHub Pages.** The static site does not store usage counts. Metric posts are ignored, and the stats view says the counts are unavailable.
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

`npm run dev` serves the app UI. The built-in pairing relay runs with `npm start` after `npm run build`. A separate local relay remains available:

```bash
ALLOWED_ORIGIN=http://127.0.0.1:5173 npm run relay
```

Leave the Background tab Relay URL empty to use the built-in relay. Save a custom URL only when pointing at a separate relay.

```bash
npm run typecheck
npm test
npm run build
```

## GitHub Pages and Cloudflare relay

Pushes to `main` build the app with `VITE_BASE_PATH=/farfield/` and deploy `dist/` to GitHub Pages. Set the repository variable `FARFIELD_RELAY_URL` to the Worker URL so the Pages build ships with that relay already selected. Users can still override it in Background → Relay. Clearing the field and saving returns to the default relay.

`npm start` keeps a same-origin built-in relay for local use.

`wrangler.toml` deploys `server/worker.mjs` with Durable Object `FarfieldRoom`.

1. Generate VAPID keys with `npx web-push generate-vapid-keys`.
2. Keep `ALLOWED_ORIGIN` in `wrangler.toml` as `https://qwecitq.github.io`.
3. Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT`.
4. Deploy with Wrangler, then set `FARFIELD_RELAY_URL` to the Worker URL.

For local use, `npm run relay` stores a generated key pair under `server/.data/`, which is gitignored.

## License

MIT. Copyright 2026 Kwesi T. Quagraine. See [LICENSE](LICENSE).

### Shared room timers

Paired devices using the updated relay share the active timer, its selected
preset, and explicit start, pause, resume, reset, snooze and break-completion
actions. The relay assigns a revision and server timestamp to every accepted
change; foreground clients poll for revisions and calculate their countdown
locally, rather than sending a timer write every second. A late-joining or
reconnected device catches up to the current room state. An offline or stale
timer command is not automatically replayed. Unpaired devices remain local.
Private task labels, history, preset descriptions and notification preferences
are not part of the shared timer. Older relays still support their original
alert-only pairing behavior. When upgrading, deploy the relay before the
Pages application and refresh or reopen installed PWAs on each device.

The updated relay coordinates the notification device lease and reserves shared
alert events before attempting foreground or push delivery. This avoids
duplicate attempts for the same event; it does not guarantee that an operating
system or push service will deliver a notification. A sleeping PWA catches up
when it runs again. Changing a paired device's relay address requires confirming
a new room rather than sending the old room credentials to another host.

## Optional desktop edition

See [Farfield desktop](desktop/README.md) for free portable macOS and Windows
builds, the optional device-local Break Shield, checksums and installation
limitations. The browser app remains available with no native installation.

### Optional break shield and alert volume

Open **Background → Focus and idle** and turn on **Use optional break shield on this device**. It is off by default; your existing workflow's normal reminders still work when it is off. While an active Look Away (micro break) or Walk Away (macro break) is running, the optional shield covers Farfield's own page. A regular web/PWA page cannot cover other tabs/apps or lock the operating system. When using the desktop companion, the same device-local option requests a full-display native overlay, including normal Dock/taskbar bars where the OS permits. This is a visual overlay only; protected system screens and recovery controls remain available. Upgrading from a previous native work-area shield requires explicitly re-enabling it once for the new full-display coverage; your other settings and room pairing are unchanged.

The shield releases automatically or immediately with **Ctrl+Delete** (Ctrl+Backspace on keyboards reporting Backspace), **Esc**, or **Dismiss shield now**. Dismissing never completes, pauses or resets the shared break. A manual override remains effective for the current break. A paused, stale/offline paired room, presentation, device sleep, invalid remaining time or closed/reloaded shield fails open. A shield cannot extend a previously issued local deadline; Look Away is limited to 60 seconds and Walk Away to 15 minutes. A paired device needs a recent verified shared break before activating it. Native companion heartbeats are local and never write the room timer. The desktop app waits for trusted focus/idle before arming a new episode after startup/reconnect, unless you explicitly re-enable it locally; retired episode identities persist in the isolated desktop profile. If its local safety ledger cannot be persisted, shielding fails open.

The same settings include **Alert volume** (0–100%, default 100% of Farfield's normalized app-level chime ceiling), **Mute Farfield chimes**, and an audible preview. The system volume and operating-system notification sound settings are not changed. Existing profile-level chime and notification preferences are respected; mute and zero volume silence app chimes. This does not bypass OS DND or browser audio permissions.

The native companion uses the built-in public HTTPS relay only; custom relay rooms may still be used in the web app. The optional native bridge exposes only the validated shield request and override event, not arbitrary commands or relay secrets.
