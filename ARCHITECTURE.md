# Farfield architecture

Farfield is a 20-20-20 eye-rest and research-workflow timer. The timing core is platform-agnostic TypeScript. The React UI talks to that core through adapters. Delivery is designed for **$0 upfront cost**: no Apple Developer Program, no Windows code-signing certificate, and no paid push or sync service.

## Layers

```
React UI
  Focus · Workflows · Log · Background · /stats
        │
Platform adapters
  PWA / Web Push · Document Picture-in-Picture
        │
TypeScript core
  clock · session · horizon · lease · DND · idle · stats · persistence
        │
Relay
  GitHub Pages uses the Cloudflare Worker + Durable Object
  Local npm start uses the built-in relay on server/appServer.mjs
  per-room lease, VAPID Web Push, room auth
```

Usage stats are separate from the personal log. The browser sends anonymous visit, session, break, and install events to `/api/metrics`. `server/appServer.mjs` stores them in Postgres when `DATABASE_URL` is set, and in local PGlite otherwise. GitHub Pages is static, so those posts are ignored and the stats view reports that counts are unavailable.

The core never calls `Date.now()` internally for countdown math. Callers pass wall-clock timestamps. Remaining time is always `duration - elapsed(now)`. When the runtime wakes after a gap, `tickSession` advances from each clock's historical end time, records unacknowledged breaks as `missed`, and leaves the true remaining time in the current cycle.

## Cross-platform targets

| Surface | Role | Cost |
| --- | --- | --- |
| Installable PWA | Primary path for iOS 16.4+, Android, Windows, and macOS | $0 |
| Document Picture-in-Picture | Floating countdown on supporting desktop browsers | $0 |

Mobile background alerts use standards-based Web Push (VAPID + Service Worker). iOS requires 16.4+ and Add to Home Screen. Apple Developer membership is not required for Web Push.

## Bottleneck 1: mobile OS suspension

iOS and Android freeze JavaScript timers when a PWA is backgrounded or the screen locks. Farfield never treats `setInterval` as the source of truth.

1. The **Schedule Horizon Engine** (`src/core/horizon.ts`) projects upcoming micro and macro break timestamps from the current session.
2. The primary device uploads that horizon to its paired relay room.
3. The horizon is capped at a rolling window of at most 64 alerts. The default window is 48.
4. Pause, snooze, resume, profile change, and lease loss rebuild the horizon.
5. On wake, `tickSession` walks every elapsed cycle from wall-clock end times. Breaks that expired without confirmation are stored as `missed`.

The Node relay dispatches due alerts every second. The Cloudflare Worker stores each room in a Durable Object and uses `alarm()` to fire the next due push.

If the active desktop lease expires, the relay does not drop the room horizon. It falls back to registered mobile / PWA subscriptions so a paired phone can still receive the break alert. While a lease holder is online, only that holder is pushed.

## Bottleneck 2: desktop background execution

v1 is the verified web path: an installable PWA, Document Picture-in-Picture where the browser supports `window.documentPictureInPicture`, and the Presenting toggle that defers due breaks until presenting ends.

A native tray / menu-bar shell is outside this release. Browser PWAs cannot read true OS idle time, keep a process alive after the window closes, or show a menu-bar countdown. Idle handling in the web app uses page visibility and the configured idle policy.

## Bottleneck 3: notification permission and Focus / DND

The Background panel shows permission health and platform guidance. Default policy is **respect**: if Focus / DND is active, Farfield suppresses chimes and OS banners and keeps a quiet status.

Web apps cannot reliably read the current Focus / DND bit on every OS. The production UI therefore uses permission state and platform guidance. Reviewer DND simulation is available only with `?debug=1`.

## Bottleneck 4: duplicate alerts across devices

Each install has a `deviceId`, platform, and name. Pairing creates a `roomId` and room token. Relay endpoints require `Authorization: Bearer <token>` or `X-Room-Token`, plus the room id.

- Recent input wins over an idle peer.
- An actively used desktop takes precedence over an idle phone.
- **Take control on this device** is a manual override.
- Follower devices cancel pending local notifications and do not overwrite the room horizon.
- The relay pushes a due break only to the current lease holder, or to mobile fallbacks if that lease has expired.

Local multi-tab sync uses `BroadcastChannel` plus `localStorage`. Cross-device sync uses:

```
GET  /health
POST /v1/rooms
GET  /v1/lease
POST /v1/lease
POST /v1/heartbeat
GET  /v1/peers
POST /v1/subscribe
POST /v1/horizon
POST /v1/cancel
```

Request bodies are limited to 16 KB. CORS is restricted by `ALLOWED_ORIGIN`. Local Node relay allows localhost origins when `ALLOWED_ORIGIN` is unset.

## Timing and adherence

A break that reaches the end of its countdown without Complete is recorded as `missed`. Skip records `skipped`. Complete records `completed`. Snooze counts are stored separately. Presentation mode calls the deferral path so the rest curtain does not cover slides.

Local notifications use one path: the Service Worker when a controller is present, otherwise the page. Notifications reuse a stable tag and do not set `renotify`.

## Persistence and analytics

Profiles, settings, relay room credentials, session history, and the active session live in `localStorage`. The Log view shows today's workflow breakdown, a seven-day chart with a minute scale and value labels, and Completed / Snoozed / Skipped / Missed adherence.

## Packaging paths

- **PWA:** `npm run build`, serve `dist` over HTTPS.
- **Node relay:** `npm run relay`.
- **Cloudflare:** `wrangler deploy` using `wrangler.toml`, Durable Object `FarfieldRoom`, and VAPID secrets.

See `SETUP.md` for the exact $0 steps.
