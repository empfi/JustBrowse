# JustBrowse

A real Chrome runs on this computer; you use it from any browser. Each session has its own cookies, logins and tabs.

## Start

    npm ci
    node start.js

Open http://localhost:3000 and choose a password. From another device, the first start also asks for the setup code printed in the server window. Needs Node 22.12 or newer.

**The password encrypts your saved sessions.** If you forget it, the only way back in is to delete the `data` folder, sessions included.

## Pelican Panel

1. Import [egg-justbrowse.yaml](https://raw.githubusercontent.com/empfi/JustBrowse/main/egg-justbrowse.yaml) in the admin panel. Create a Linux x86-64 or ARM64 server with the included Node.js 24 image and a primary TCP allocation. Start with 4 GB of RAM and 5 GB of disk for a small instance.
2. Start the server with `node start.js`. First boot downloads Chrome and any missing Debian libraries into local caches. It needs outbound access to npm, Chrome for Testing and Debian repositories. No root privileges are needed at runtime.
3. Put the allocation behind HTTPS with WebSocket forwarding. Preserve the Host header and forward the original protocol and client address. Restrict direct access to the allocation. Use the one-time setup code from the panel console and choose a strong password. Keep `data/` persistent and back it up before reinstalling.
4. Open a session. If Chrome reports **No usable sandbox** or a namespace permission error, prefer enabling sandbox support on the host. The egg exposes `NO_SANDBOX=1` for dedicated isolated containers only. This removes an important protection when visiting untrusted sites.

Already using the [generic Node.js egg](https://pelican.dev/eggs/nodejs-generic)? Choose `ghcr.io/pelican-eggs/yolks:nodejs_24`, repo `https://github.com/empfi/JustBrowse.git`, branch `main`, and main file `start.js`. Set the startup detection string to `Private Browser running on`. If the startup probe reports a sandbox or namespace error, enable Chrome sandbox support on the host. For a dedicated isolated container where that is unavailable, enter `--no-sandbox` in **Additional Arguments** (`NODE_ARGS`) and restart. This disables Chrome's sandbox for both browsing and encoding. Leave the field empty otherwise.

The same entry point also works through `npm start`.

With `SERVER_PORT` present the server listens on all IPv4 interfaces on that allocation, defaults to two active sessions per browser and three total, and skips the warm browser. Set `CHROME_PATH` to use an existing Linux installation with its own dependencies. Run `node scripts/smoke.js` to test an isolated login and Chrome session on port 18371.

## Settings (environment variables)

| Name | Default | What it does |
| --- | --- | --- |
| `PORT` | 3000 | Port to listen on |
| `PASSWORD` | | Sets the password here instead of in the browser |
| `OLD_PASSWORD` | | To change the password, start once with this and the new `PASSWORD` |
| `TRUST_PROXY` | | Set to `1` behind a reverse proxy or tunnel, so failed logins are counted per visitor |
| `MAX_SESSIONS` | 8 | Running sessions per browser; past that the least recently used one is paused |
| `MAX_TOTAL` | 40 | Running sessions on the whole server |
| `IDLE_MINUTES` | 30 | After this long unwatched, unsaved sessions are deleted and saved ones paused |
| `WARM_BROWSER` | | `0` stops keeping one unused Chrome ready. Saves memory, but sessions take about two seconds longer to start |
| `MAX_DOWNLOAD_MB` / `MAX_UPLOAD_MB` | 2048 / 1024 | Size limits per file |
| `DATA_DIR` | `./data` | Where encrypted data is stored |
| `ALLOW_LOCAL_NETWORK` | | `1` lets sessions open this machine and the local network |
| `NO_SANDBOX` | | `1` turns off Chrome's sandbox. Only for containers that can't run it |
| `GPU` | | `0` turns off GPU rendering |
| `CHROME_PATH` | | Use a different Chrome |

If people outside your home can reach it, put it behind HTTPS.

## Streaming over a network

Open a session and use the three-dot menu. Both options are off by default and saved on this device.

- **WebRTC video** sends sustained motion as video. The first pictures, occasional small changes, sharp stills, audio, input and guest views keep using the existing WebSocket connection. A separate Chrome process converts the browser's JPEG captures to video. This costs extra server resources and can be slower on a LAN. Chrome prefers H.264 High when available and can fall back to software. Set GPU=0 to disable hardware encoding.
- **Predict scrolling** moves the picture by up to 20 pixels while waiting for the next frame. The server still handles all actual scrolling. Fixed headers and nested scrollers may briefly shift. Reduced motion disables prediction.
- The system pointer stays local. Recently seen cursor regions help predict its shape while Chrome sends updates.

WebRTC is negotiated over the authenticated owner socket. The encoder runs separately from the site's proxied Chrome context. Direct connections may disclose network addresses to the viewer and server. No external ICE service is configured by default. If direct connectivity fails, the viewer returns to JPEG. To configure server-side ICE gathering behind NAT, set RTC_ICE_SERVERS to a JSON array of RTCIceServer objects for your own STUN or TURN service. Keep any credentials in the server environment. A WebSocket reverse proxy alone does not carry the WebRTC media.

Run `node --test test/stream.test.js` for the motion, cursor, scroll and stalled-video recovery test. On NVIDIA hosts with nvidia-smi, set RTC_DIAGNOSTICS=1 to print encoder activity during the test.

## Watch together, X-ray, ambient glow

- **Picking up where you left off**: a restored tab returns to its scroll position, and its main video to the same time, volume and speed. Livestreams, looping videos and the first 5 seconds are skipped.
- **Watch together** (the people icon): creates a link to one session. Guests need no password, but see nothing until you let them in, and only while you have the session open yourself. They can point at things and ask for control. Sharing ends when you stop it or the session is paused or deleted.
- **X-ray** (hold `Alt` + `X`, or the cube icon): lifts the page apart and shows who the ad blocker stopped. With the blocker off it shows who got through.
- **Ambient glow**: the frame takes on the colours of the page. Turn it off in the More menu.

## Mobile gestures

- Swipe right from the left edge to go back, or left from the right edge to go forward. Release when the arrow lights up. Drag back to cancel. Start about 30 pixels inside the page to leave room for system gestures.
- Swipe left or right across the bottom toolbar to switch tabs. Swipe up from the toolbar to open the tab list.
- Pinch to zoom. While zoomed, edge drags pan the page. Long-press for the context menu.

## Shortcuts

`Ctrl` + `L` address, `R` reload, `F` find, `+` `-` `0` zoom. `Alt` + `T` new tab, `W` close tab, `1`-`9` go to tab, arrows back and forward. In full screen `Ctrl+T`, `Ctrl+W` and `Ctrl+Tab` work too (in Chrome and Edge).

## Ad blocking

Run `npm run install:ubol` on a fresh install to download the pinned official Chromium build of [uBlock Origin Lite](https://github.com/uBlockOrigin/uBOL-home). The installer checks the archive SHA-256. Updates require a new version and checksum in the installer and matching version in lib/ubol.js.

Each running session uses its own Chrome process so the extension can switch between Complete and disabled independently. Pause unused sessions to free memory. Saved sessions retain their blocker setting. Hover over the shield to check the engine. If extension setup fails, the server tries Ghostery. X-ray counts observable failed requests and popup blocks. Cosmetic filtering and redirected requests can be missing from the count.
