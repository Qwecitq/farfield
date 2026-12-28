# Farfield desktop (macOS and Windows)

Farfield is free, open-source (MIT), and can run locally without any paid
developer account, license or hosting. The browser edition remains at
https://qwecitq.github.io/farfield/. The desktop edition bundles the same
application and uses the existing public relay for optional phone pairing.
It has its own local profile and settings; it does not access Chrome or other
browsers' data. Desktop currently supports **only the default public Farfield
relay**, not custom relay URLs. The website retains custom relay support.

## Download and run

Public releases contain the portable zipped Mac app (Apple Silicon/Intel)
and Windows x64 app, plus SHA-256 files. Compare the SHA-256 of your download
with the corresponding checksum before extracting:

- macOS Terminal: `shasum -a 256 Farfield-macOS-arm64.zip`
  (use the x86_64 file for Intel Macs).
- Windows PowerShell: `Get-FileHash Farfield-Windows-AMD64.zip -Algorithm SHA256`.

Extract the archive. Open Farfield.app on macOS or Farfield.exe inside the
extracted Windows folder. Do not move the Windows executable by itself.
The Mac build is ad-hoc signed locally, not Apple Developer ID signed or
notarized; Windows is unsigned. macOS Gatekeeper and Windows SmartScreen may
warn about unrecognized software. Review the source, verify the published
checksum, and use the OS's normal approval flow if you trust the build.
Do not disable system-wide security protections or remove quarantine metadata.
If organization-managed policy blocks execution, use the browser edition or
build locally through the approved process.

## Floating timer

In the desktop app's **Focus** view, select **Float timer**. A small, movable
native window stays above ordinary application windows and shows the main
timer's current countdown and phase, including a notice if room sync is
uncertain. It keeps mirroring the primary client while you visit other
Farfield views or minimize its main window. Use Start, Pause or Resume in the floating timer to control the same primary timer, including paired rooms. The controls are unavailable during breaks or uncertain sync; reset and pairing remain in the primary app.
Close the floating timer using its close button, Escape, or the regular
window close control. It does not start another timer or join a room.

The native timer hides while the optional Break Shield is active and returns
without taking focus afterward, if it was previously visible. If its primary
timer stops reporting, it displays **Timer unavailable** instead of a stale
countdown. It closes when the primary renderer is lost or the app quits.
Web/PWA users continue to use their browser's Document Picture-in-Picture
feature where supported.

## Optional Break Shield

Enable Break Shield on the desktop device in Farfield settings. The setting
defaults off and is not shared with paired devices. On upgrading from a prior
work-area shield, the previous native shield setting is turned off once so
you can review the new full-display coverage and explicitly re-enable it.
All other timer settings and room pairing remain unchanged. During a trusted active
look-away or walk-away break, Farfield can visually cover each connected
display's full bounds, including the ordinary menu bar, Dock or taskbar where
supported on macOS and Windows.
If that full-display coverage is unavailable, Farfield safely falls back to
the work-area overlay or releases it. This is **not an operating-system lock
or freeze**: task switching, secure OS controls, and force-quit remain
available. Protected system surfaces may stay visible.
There is no administrator/accessibility permission or global keyboard hook.
Only one desktop companion instance can own the local profile at a time; a
second launch dismisses the existing overlay rather than leaving a second one.

Press **Ctrl+Delete** (often Ctrl+Backspace on Mac) or **Escape** while the
Farfield overlay has focus, or click **End screen overlay now** on any display,
to dismiss all overlays without changing a shared timer. An active trusted
break automatically releases when its remaining time reaches zero. The
native safety limit is 60 seconds for look-away and 15 minutes for walk-away
even if a longer custom break is configured. Ordinary app switching, main-window minimization and Dock/taskbar work-area
changes no longer cancel an otherwise healthy active break or shrink its
accepted full-display coverage. Pause, renderer
loss, missing heartbeats for five seconds, genuine display topology changes,
sleep, close, or room uncertainty release the overlay. A longer configured
break continues on the primary timer after the native safety cap releases
the optional overlay. It cannot extend its native deadline from
later room updates. Once released for any reason, a break episode cannot
reactivate, even if a delayed active request arrives or the renderer reloads.
After a fault/override, new requests also cannot reopen it within the former
bounded local deadline. OS-specific fullscreen spaces
may behave differently; normal OS recovery controls remain active.

Farfield uses a more noticeable pulsing chime at maximum *app-level* volume
without clipping. Very low system volume, muted audio or small speakers may
still make it difficult to hear; OS volume, mute and DND remain under the
user's control. Farfield does not run automatically on startup or
remain permanently active after quit. A desktop window must remain open for
the native overlay and continued timer operation.

## Build and test without paid tools

With Node.js 22.12+ on the target operating system, from the repository root:

```sh
npm ci
npm test
VITE_BASE_PATH=/farfield/ VITE_DEFAULT_RELAY_URL=https://farfield-relay.qwecitq.workers.dev npm run build
npm ci --prefix desktop
npm test --prefix desktop
npm run package --prefix desktop
```

In Windows PowerShell, set the two build environment variables before invoking
`npm run build`:

```powershell
$env:VITE_BASE_PATH='/farfield/'
$env:VITE_DEFAULT_RELAY_URL='https://farfield-relay.qwecitq.workers.dev'
npm run build
```

Artifacts appear under `desktop/out/`. The packaged source includes only the
frontend bundle and desktop entry points, not a user's data or dependencies
used purely to develop/build the app. Mac packaging applies and verifies a
free ad-hoc code signature; there is no paid signing or notarization.

The native unit suite exercises strict IPC input schema, allowed navigation
and relay paths, automatic deadline, monotonic shortening, interrupted
heartbeat, override, invalid input, pause and break-type change. To test the
real renderer protocol in an isolated **hidden** window after building:

```sh
npm run smoke --prefix desktop
npm run smoke:instance --prefix desktop
```

The test uses a temporary user profile and does not create a room, display a
shield or floating timer, modify system settings, read the user's browser, or
upload any data. It checks the packaged-app origin and secure bridge, verifies
the hidden real mini window's authoritative display, single-window behavior,
stale state and close control, exercises full-display geometry and unchanged-display refit on a hidden
window, verifies no Node.js in the renderer, and performs a read-only relay
health request. Unit tests verify a full simulated healthy 20-second break
across ordinary visibility changes; legitimate pause, emergency override and
loss of a trusted heartbeat still release. Real multi-display,
window-manager behavior and physical keyboard shortcuts must be verified by a
user who opts in; this test cannot establish their behavior on all platforms.

The GitHub Actions workflow uses free standard public-repository runners.
Manual builds generate temporary verified archives without deploying.
Artifacts expire after one day to minimize storage. Only an explicit reviewed `desktop-v*` tag can publish release downloads.
The desktop build is distinct from GitHub Pages deployment; it does not create
new servers, change Cloudflare configuration, or charge users. Standard GitHub
public runner/release availability is subject to the service's terms.
