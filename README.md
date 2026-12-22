# Vave

Vave connects exactly two people with a six-character code. The PWA and Android debug app use the same room server. No accounts or database are needed.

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

## Android

Install the self-signed **output/Vave.apk** on a test phone running Android 8 or later with an up-to-date Android System WebView. Android defaults to https://13.234.144.150 and keeps previously saved HTTPS server overrides. Use **? → Server settings** to change it. The PWA connects to its hosting origin. Open https://13.234.144.150/ to use the same server.

The Android SDK and a device were unavailable during development. The offline debug build uses Python to emit a binary manifest and a small Dalvik activity, then signs it with JDK tools. Run `npm run apk` to rebuild. Version 0.4 targets Android 16 (API 36), requires HTTPS and uses APK Signature Scheme v2. The build prefers Android SDK apksigner on PATH and otherwise uses the JDK offline signer. Verification requires OpenSSL. The local debug key is in output/debug.p12. Keep it out of distribution. The included checks inspect package structure, target API, signed contents and APK v2 signature. Installation, native runtime behavior, keyboard resizing, audio, and browser compatibility still need verification on hardware. Use a current SDK build and production signing before store distribution.

### Finding and sharing videos

1. Tap **Chrome** in the connected room. On Android the in-app Chromium WebView opens Google Search with no Vave or Chrome account prompt. Search for a site or enter an HTTPS address. The PWA can search public Wikimedia Commons videos and open supported links. It cannot run the native Chrome app or inspect arbitrary cross-origin pages.
2. Play a video. The share icon activates for detected playing videos in Android. Tap **Share video** to return to the room. Browser controls disappear and the chat is available again. For live website capture the source document remains active behind the player because closing it ends its media tracks.
3. For YouTube, paste a watch, youtu.be, Shorts, live or embed URL. Both participants use YouTube's embedded player and the room synchronizes playback. YouTube can require a tap to play, require an account, or disable embedding. The Android player identifies the app with an HTTPS base URL per the [YouTube player requirements](https://developers.google.com/youtube/terms/required-minimum-functionality). The app does not extract or rebroadcast YouTube video files.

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
- For live video, the Android page captures the playing element and the browser uses consent-based tab capture. An independent WebSocket keeps chat usable during media negotiation. The native activity exchanges commands with the bundled app and evaluates capture code in the other WebView. No JavaScript interface is installed on remote pages.
- A room holds the last 100 messages in RAM. Clients queue up to 30 pending messages in memory and retry with deduplication. A temporary token in session storage reserves the seat for two minutes after a disconnect. Closing a room or restarting the server clears state. A page reload can require starting live capture again. Background suspension, server outages and network changes can interrupt playback.

## Verification

```sh
npm test
npx playwright install chromium
npm run smoke
npm run apk
```

The YouTube tests simulate the remote player API and exercise URL parsing, player selection, pause, seek, and embedding errors. Real YouTube playback requires network and device testing. The browser test uses Playwright request routing into the real HTTP handler and room logic. It covers two clients, a rejected third, sample playback and seeking, reconnect and queued chat, capture script negotiation of audio and video tracks, room closure, and pairing the Android HTML shell with the PWA using the configured AWS URL through local test routing. It saves screenshots in output/playwright. It does not test a listening network port, real ICE connectivity, the Android runtime, OS capture prompts, or installation. Test two physical phones on Wi-Fi and cellular with TURN before relying on the app for a long session.
