# Farfield setup ($0)

Farfield is designed to run without paid accounts or paid infrastructure.

## Cost breakdown

| Item | Cost |
| --- | --- |
| Apple Developer Program | Not required |
| Google Play developer account | Not required |
| Windows code-signing certificate | Not required |
| Paid push provider | Not required |
| Paid server | Not required |
| VAPID keys | Free, generated locally |
| Hosting | Free tier or localhost |

## Local setup

```bash
npm install
ALLOWED_ORIGIN=http://127.0.0.1:4173 npm run relay
npm run build
npm start
```

`npm start` serves the production build and the metrics API on port 4173. `vite preview` does not run that API. Usage stats are at `/stats` or `/?stats=1`.

In the Background tab, set the relay URL to `http://127.0.0.1:8787`, save it, and check the connection. Then create a pairing code. Opening that pairing link on another device shows the relay origin and URL, and Farfield connects only after you choose Confirm.

## VAPID keys

```bash
npx web-push generate-vapid-keys
```

Set `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` for a hosted relay. For local use, `npm run relay` generates and stores a key pair under `server/.data/` (gitignored). Also set `ALLOWED_ORIGIN` to the web app origin.

## Phone install

1. Serve the production build over HTTPS.
2. **iPhone / iPad (iOS 16.4+):** Safari → Share → Add to Home Screen → open Farfield from the Home Screen icon → Enable notifications.
3. **Android:** Chrome → Install app / Add to Home screen → Enable notifications.
4. Pair the phone to the same relay room as the desktop.

A Safari tab on iOS cannot receive Web Push. The Home Screen web app can.

## Desktop install

Chrome or Edge → Install Farfield. Use Float timer where Document Picture-in-Picture is available. This release does not ship a native tray or menu-bar installer.

## Cloudflare Workers

`wrangler.toml` deploys `server/worker.mjs` with Durable Object `FarfieldRoom`. Before deploy, update `ALLOWED_ORIGIN` in `wrangler.toml` to the actual deployed app origin, for example `https://your-app.example`. The checked-in placeholder `https://farfield.example` will reject browser requests from the real app.

Also set:

- `ALLOWED_ORIGIN`
- `VAPID_PUBLIC_KEY`
- `VAPID_PRIVATE_KEY`
- `VAPID_SUBJECT`

The Worker signs VAPID JWTs with Web Crypto ES256, encrypts Web Push payloads, stores each room in a Durable Object, and uses `alarm()` to dispatch due alerts.

## Real OS limitations

- iOS Web Push requires 16.4+ and a Home Screen web app.
- Safari drops push permission if a push event does not show a notification.
- Focus / DND may hide banners even when Farfield is allowed to notify.
- A fully killed PWA cannot run countdown JavaScript; suspended alerts depend on Web Push.
- Browser PWAs cannot read true OS idle time, stay alive after the window is closed, or show a menu-bar countdown.
- Document Picture-in-Picture is available only in supporting desktop browsers.
- Notification actions such as Snooze are not available on every mobile OS; Open still works.
