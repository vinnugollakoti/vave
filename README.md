# Vave

Vave connects exactly two people with a six-character code. The PWA and Android debug app use the same room server. No accounts or database are needed.

## Deploy the backend and PWA to AWS

One Docker container serves both at [https://13.234.144.150](https://13.234.144.150/). This guide updates the existing Ubuntu instance with Docker, Nginx and HTTPS already configured. Copy each block separately. Stop if a block reports an error.

**The container switch ends active rooms and clears their chat.** Run it when nobody is watching. The Android APK is distributed separately.

### 1. Mac — publish your changes

Run this from your Mac. Review the changed files before committing. Keep credentials, signing keys and the `output` folder out of Git.

```bash
cd ~/Documents/projects/vave
git status --short --branch
git diff --stat
```

If the changes are already on GitHub's `main` branch, skip to step 2. Otherwise, run this block on `main`. It includes the browser files, backend, Android source, tests and deployment instructions.

```bash
(
  set -e
  cd ~/Documents/projects/vave
  test "$(git branch --show-current)" = main
  npm ci
  npm test
  git add -- public android browser-helper ad-filter.test.js media-discovery.js media-discovery.test.js server.js package.json package-lock.json Dockerfile .dockerignore README.md check-live.js smoke.js rooms.test.js youtube.test.js
  if ! git diff --cached --quiet; then
    git commit -m "Add website video discovery and live sharing to Vave"
  fi
  git push origin main
  git rev-parse --short HEAD
)
```

### 2. AWS Ubuntu — pull and build

Open your existing SSH session or connect through the EC2 console. Run this on the server. Check that the printed commit matches the one on your Mac. The current container stays running during the build.

```bash
(
  set -e
  cd ~/vave
  git switch main
  git pull --ff-only origin main
  git rev-parse --short HEAD
  test -f public/youtube.js
  sudo nginx -t
  sudo docker ps --filter name=vave-backend
  sudo docker build -t "vave-backend:$(git rev-parse --short HEAD)" .
)
```

### 3. AWS Ubuntu — switch to the new version

This assumes the running container is named `vave-backend` and Nginx forwards requests to `127.0.0.1:3000`. The block saves the previous container for rollback and preserves existing TURN and Android access settings. It leaves the Nginx configuration and certificates unchanged.

```bash
(
  set -e
  cd ~/vave
  image="vave-backend:$(git rev-parse --short HEAD)"
  previous="vave-backend-backup-$(date -u +%Y%m%d-%H%M%S)"
  sudo docker image inspect "$image" >/dev/null
  envfile=$(mktemp)
  trap 'rm -f "$envfile"' EXIT
  sudo docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' vave-backend > "$envfile"
  sed -i -n -E '/^(TURN_URL|TURN_SECRET|ALLOW_APK)=/p' "$envfile"
  sudo docker rename vave-backend "$previous"
  printf '%s\n' "$previous" > "$HOME/.vave-previous"
  sudo docker update --restart=no "$previous"
  sudo docker stop "$previous"
  sudo docker run -d --name vave-backend \
    --restart unless-stopped \
    -p 127.0.0.1:3000:3000 \
    --env-file "$envfile" \
    -e NODE_ENV=production \
    "$image"
  curl -fsS --retry 5 --retry-connrefused --retry-delay 2 -o /dev/null http://127.0.0.1:3000/
  sudo docker logs --tail 20 vave-backend
  sudo systemctl is-active nginx
)
```

### 4. Mac — verify the public deployment

Run this back on your Mac. The two requests should return HTTP 200. The live test checks the website player assets, then creates a temporary room and checks pairing, the video lookup protocol, chat, playback updates, WebSocket signaling and room cleanup. It requires Node.js and the project dependencies.

```bash
(
  set -e
  cd ~/Documents/projects/vave
  test -d node_modules/ws || npm ci
  curl -fsSI https://13.234.144.150/
  curl -fsSI https://13.234.144.150/youtube.js
  node check-live.js https://13.234.144.150
)
```

Close all open Vave tabs and installed PWA windows, then reopen [Vave](https://13.234.144.150/). Use two devices to check actual video and audio playback.

### AWS Ubuntu — troubleshoot or roll back

If verification fails, check the container, local server and Nginx first.

```bash
sudo docker ps -a --filter name=vave-backend
sudo docker logs --tail 80 vave-backend
curl -I --max-time 5 http://127.0.0.1:3000/
sudo nginx -t
sudo systemctl is-active nginx
```

Use this block only to undo the most recent switch. It keeps the failed container for inspection and restarts the saved version. It cannot recover previous rooms.

```bash
(
  set -e
  previous=$(cat "$HOME/.vave-previous")
  sudo docker container inspect "$previous" >/dev/null
  if sudo docker container inspect vave-backend >/dev/null 2>&1; then
    sudo docker update --restart=no vave-backend
    sudo docker stop vave-backend
    sudo docker rename vave-backend "vave-backend-failed-$(date -u +%Y%m%d-%H%M%S)"
  fi
  sudo docker rename "$previous" vave-backend
  sudo docker update --restart unless-stopped vave-backend
  sudo docker start vave-backend
  curl -fsSI --retry 5 --retry-connrefused --retry-delay 2 http://127.0.0.1:3000/
)
```

## Run a room

Use Node 22 or 24. From the project directory, run the following commands. The workspace already has dependencies installed.

```sh
npm ci
npm start
```

Open http://localhost:3000 in two separate tabs. On two phones on the same trusted Wi-Fi, use the computer's LAN address instead, for example http://192.168.1.20:3000. Allow network access to the configured port. HTTP is suitable only for a trusted local test. Use HTTPS for PWA installation, tab capture and internet use.

1. Choose **Create room**. Send the code to your friend, who enters it and taps the arrow.
2. Choose **Chrome → Sample → Share video**. The sample is a 15-second animated fractal with stereo-compatible synthesized sound. The person sharing controls playback. Tap **Enable audio** if prompted.
3. Try pausing and seeking, exchanging messages, and briefly disconnecting one phone. **Stop** returns both users to source selection. Leaving ends the room when the server receives the exit message.
4. For your own content, use public direct HTTPS video links or compatible websites. Direct links are sent in full to the other person and held by the server during playback. Avoid private links or URLs containing access credentials. Only share content you have permission to share.

## Watch a website video in the PWA

Deploy the backend and web files together using [the AWS guide](#deploy-the-backend-and-pwa-to-aws). Close all Vave windows and reopen the PWA after deployment.

1. Once both people have joined, select **Chrome**, paste the HTTPS address of the video page and press Go. Vave checks for videos on your device. If a list appears, select a source and play it to confirm it works.
2. If you see only a thumbnail, select **Find video**. Use **Try address as video instead** for a direct media link, including one with no file extension. **Check public page** sends the page address, including its query string, to the Vave server. Use it only for public pages without private tokens. The server returns candidates only to you.
3. Tap **Share video** once playback starts. On supported devices, **Stream live** sends the playing audio and video over WebRTC without sending the media link to the room. Keep the app open. **Share link** sends the full media URL to your friend and the room server. Both devices must be able to load that link. The host controls playback.
4. If a site needs its own player, use **Open site** in a browser that supports tab capture. Start playback there, return to Vave, select **Share tab**, choose the original tab and enable tab audio. This shares the entire selected tab, including any other visible content. For a working embedded player, **Share video** can capture just the player area when the browser supports region capture. Select the current Vave tab with audio for that option.
5. On devices without tab capture, try **Local file** for a saved video you have permission to share. This requires browser support for capturing a playing video element with audio. The file name and file address stay on your device.

**Why the thumbnail can work while playback fails** — a poster is a separate image. The site can prevent framing, restrict the stream to its own player or require a signed-in session. Vave can read published video tags, metadata and common JSON player settings. The public lookup reads up to 512 KiB from each requested HTTPS page, follows up to three validated redirects and returns at most six sources. It sends no login cookies, runs no page scripts and does not proxy media. Private network destinations and nonstandard ports are excluded from server lookups.

The PWA uses native HLS playback when available and loads [hls.js](https://github.com/video-dev/hls.js) from the Vave server otherwise. Browser access to the playlist and its media segments is required. A site may permit direct playback while denying live capture. Protected media, expired URLs, sites with no accessible stream and browsers without a suitable sharing API can still prevent sharing. No Android installation is needed for the supported PWA paths.

## Ad blocking

Tap the **shield** beside the browser address bar to toggle filtering. It starts enabled and remembers the choice on the device. If a site breaks, turn it off and reopen the page. The filter checks a local list of 25 ad network domains and their subdomains. It does not send browsing history to a filtering provider.

- **Android** checks WebView website requests before loading matching resources. Install `output/Vave-0.8.apk` to get the native filter.
- **PWA** checks URLs opened by Vave and requests that pass through its service worker. Deploy the updated PWA using the AWS instructions above. A PWA cannot generally filter requests made inside a third-party frame. The optional Chrome helper extends filtering into embedded sites on desktop.
- **YouTube** ads remain in the official player, as required by the [YouTube API developer policies](https://developers.google.com/youtube/terms/developer-policies). Ads delivered from the same host as normal site content, ads stitched into a stream and unlisted services can still appear.

### Optional desktop Chrome helper

1. Use desktop Chrome 145 or newer. Extract `output/Vave-Web-Filter.zip` to a folder you will keep.
2. Open `chrome://extensions`, enable Developer mode, click **Load unpacked** and select the extracted folder with its manifest.
3. Reload [Vave](https://13.234.144.150/). The same shield controls the extension. Rules apply only in Vave tabs on this host and exclude requests initiated by YouTube. Remove the extension from the extensions page if you no longer need it.

To update the list, edit `public/ad-filter.js`, run the tests, rebuild the APK and helper, and redeploy the PWA. The helper build bundles the shared list.

```sh
npm test
npm run smoke
npm run apk
python3 browser-helper/build.py
```

The test suite exercises the PWA filter, simulated Chrome extension rule updates and the browser controls. Verify installation and live request blocking on Android and in desktop Chrome separately.

## Android

Install the self-signed **output/Vave-0.8.apk** on a test phone running Android 8 or later with an up-to-date Android System WebView. A fresh local build writes **output/Vave.apk**. Android defaults to https://13.234.144.150 and keeps previously saved HTTPS server overrides. Use **? → Server settings** to change it. The PWA connects to its hosting origin. Open https://13.234.144.150/ to use the same server.

The Android SDK and a device were unavailable during development. The offline debug build uses Python to emit a binary manifest and a small Dalvik activity, then signs it with JDK tools. Run `npm run apk` to rebuild. Version 0.8 targets Android 16 (API 36), requires HTTPS and uses APK Signature Scheme v2. The build prefers Android SDK apksigner on PATH and otherwise uses the JDK offline signer. Verification requires OpenSSL. The local debug key is in output/debug.p12. Keep it out of distribution. The included checks inspect package structure, target API, signed contents and APK v2 signature. Installation, native runtime behavior, keyboard resizing, audio, and browser compatibility still need verification on hardware. Use a current SDK build and production signing before store distribution.

### Android branding

The launcher uses the PWA waveform and dark violet background. The APK includes the 192px PWA icon as a fallback, adaptive artwork, a monochrome layer for themed launchers, and a dark launch theme. Android selects the launcher shape and themed colors. The packaged resources are generated in `android/branding.py` and verified by `android/check_branding.py` during the APK build.

### Finding and sharing videos

1. Tap **Chrome** in the connected room. On Android the in-app Chromium WebView opens Google Search with no Vave or Chrome account prompt. Search for a site or enter an HTTPS address. The PWA can search public Wikimedia Commons videos and open supported links. It cannot run the native Chrome app or inspect arbitrary cross-origin pages.
2. Play a video. The share icon activates for detected playing videos in Android. Tap **Share video** to return to the room. Browser controls disappear and the chat is available again. For live website capture the source document remains active behind the player because closing it ends its media tracks.
3. For YouTube, paste a watch, youtu.be, Shorts, live or embed URL. Both participants use YouTube's embedded player and the room synchronizes playback. YouTube can require a tap to play, require an account, or disable embedding. The Android player identifies the app with an HTTPS base URL per the [YouTube player requirements](https://developers.google.com/youtube/terms/required-minimum-functionality). The app does not extract or rebroadcast YouTube video files.

In the Android Google Search preview, Vave checks the visible YouTube frame, the selected result ID and the Visit link. If one video is identified, Share opens the YouTube player from the beginning and waits for playback before sharing. If the preview is ambiguous, tap Visit or paste the video link. For owner-disabled embeds, send the link in chat to watch separately.

Websites control their colors, sign-in requirements and permissions. Protected media, unsupported codecs, cross-origin frames and browser restrictions can prevent detection or capture. Only share content you have permission to share. Use a current client on both sides. Old clients treat YouTube watch URLs as ordinary video files.

## Host the PWA

Deploy the supplied Dockerfile or run `npm start` on a Node host. Use a single always-on instance. The server listens on HOST (default 0.0.0.0) and PORT (default 3000). Terminate TLS in front of it, preserve the original Host header, and forward WebSocket upgrades for /socket. For example, place Caddy on the same machine, substitute your domain and point its DNS at the host.

```caddyfile
watch.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Open the HTTPS address and use **Install app** or **Add to Home Screen** in the browser. The service worker caches the interface. Pairing, chat and remote playback require connectivity. The PWA uses an embedded frame for sites that permit it. On browsers supporting region capture, choose the current Vave tab with audio when sharing an embedded player. **Share tab** can share a separate video tab with audio on supported desktop browsers. Mobile browsers often restrict capture. Use direct video links or the sample as the portable option. Netflix and Prime Video are disabled.

For live sharing across different networks, configure a TURN service with shared-secret authentication. Provide its settings only to the server through environment variables. Example values follow.

```sh
TURN_URL='turn:relay.example.com:3478?transport=udp,turns:relay.example.com:5349?transport=tcp'
TURN_SECRET='replace-with-the-relay-shared-secret'
export TURN_URL TURN_SECRET
npm start
```

The server issues temporary relay credentials. Without TURN, direct WebRTC connections can fail behind restrictive routers or mobile carriers. Direct link playback and chat work independently of TURN. For public deployments, apply connection and request rate limits at the reverse proxy. By default the server accepts file and null origins for Android. Set ALLOW_APK=0 for a PWA-only deployment. Anyone with the room code can claim the second seat. The server can see chat and signaling data.

## Architecture and recovery

- The Node HTTP server serves the web app and supports byte-range video requests. WebSockets carry presence, chat, playback timing, and WebRTC signaling. Media bytes from live sessions travel through WebRTC directly or through TURN.
- For direct links, each device downloads the original video with audio. The host sends playback events and a timing update every 1.5 seconds. The viewer estimates the server clock, adjusts playback speed for small differences, and seeks for larger drift. Playback depends on bandwidth, codec support and buffering on both devices.
- For live video, Android captures the playing element. The PWA captures a permitted playing element, a local video or a user-selected tab with audio. An independent WebSocket keeps chat usable during media negotiation. The native activity exchanges commands with the bundled app and evaluates capture code in the other WebView. No JavaScript interface is installed on remote pages.
- A room holds the last 100 messages in RAM. Clients queue up to 30 pending messages in memory and retry with deduplication. A temporary token in session storage reserves the seat for two minutes after a disconnect. Closing a room or restarting the server clears state. A page reload can require starting live capture again. Background suspension, server outages and network changes can interrupt playback.

## Verification

```sh
npm test
npx playwright install chromium
npm run smoke
npm run apk
```

The YouTube tests simulate the remote player API and exercise URL parsing, player selection, pause, seek, and embedding errors. Real YouTube playback requires network and device testing. The browser test uses Playwright request routing into the real HTTP handler and room logic. It covers two clients, a rejected third, sample playback and seeking, reconnect and queued chat, capture script negotiation of audio and video tracks, room closure, and pairing the Android HTML shell with the PWA using the configured AWS URL through local test routing. It also checks website discovery, explicit server consent, extensionless video playback, live audio/video track negotiation, local files and a simulated tab picker. When FFmpeg is installed, the test remuxes the sample into an HLS fixture for two-player playback. It saves screenshots in output/playwright. It does not test a listening network port, real ICE connectivity, the Android runtime, OS capture prompts, or installation. Test two physical phones on Wi-Fi and cellular with TURN before relying on the app for a long session.
