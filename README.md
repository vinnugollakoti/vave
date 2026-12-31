# Vave

Vave connects exactly two people with a six-character code. The PWA and Android debug app use the same room server. No accounts or database are needed.

## Deploy the backend and PWA to AWS

**Update Chrome browsing and website playback on the existing server.** These instructions include the low-memory build for Docker exit 137. Run step 1 on the Mac, then step 2 on Ubuntu. Copy one line at a time. Stop on errors. The old container stays up during the build. A successful switch closes active rooms and clears chat.

### 1. Mac · Publish the fix

Skip this section when GitHub’s `main` branch already contains the Chrome and video playback changes. If you use a pull request, merge these changes into `main` before continuing.

```bash
cd ~/Documents/projects/vave
```

```bash
git status --short --branch
```

Check that you are on `main` and only the intended files are staged.

```bash
git add -- README.md android public check-live.js deploy.sh media-discovery.js media-discovery.test.js netflix.test.js package.json package-lock.json rooms.test.js server.js smoke.js
```

```bash
git commit -m "Integrate Chrome browsing and improve website video playback"
```

```bash
git push origin main
```

### 2. Existing Ubuntu server · Deploy the backend and PWA

Run each line in the **same Bash session** as `ubuntu` on **13.234.144.150**. Stop on errors. These commands keep Nginx and HTTPS unchanged. Switching containers disconnects both viewers and clears active rooms.

#### A. Pull and check

```bash
cd /home/ubuntu/vave
```

```bash
git switch main
```

```bash
git pull --ff-only origin main
```

```bash
sudo nginx -t
```

```bash
sudo systemctl is-active nginx
```

```bash
sudo docker inspect -f '{{.State.Status}}' vave-backend
```

```bash
free -h
```

```bash
df -h /var
```

Expect `active` and `running`. If the container is missing, stop here. This update uses its settings and keeps it for rollback.

#### B. Temporary swap for exit 137

Skip B if the **free** column on the Swap row already shows at least 1 GiB. Otherwise check that `/var` has at least 2 GiB available before proceeding. Only the new temporary file is used.

```bash
swapfile=$(sudo mktemp /var/vave-build-swap.XXXXXXXX)
```

```bash
sudo dd if=/dev/zero of="$swapfile" bs=1M count=1024 status=progress
```

```bash
sudo mkswap "$swapfile"
```

```bash
sudo swapon "$swapfile"
```

```bash
sudo swapon --show
```

#### C. Build while the current app keeps running

```bash
stamp=$(date -u +%Y%m%d-%H%M%S)
```

```bash
image="vave-backend:$(git rev-parse --short HEAD)"
```

```bash
sudo docker build -t "$image" .
```

If you ran B, run these two cleanup commands even if the build failed. If `swapoff` fails, leave the file in place and retry when enough memory is free.

```bash
sudo swapoff "$swapfile"
```

```bash
sudo rm -- "$swapfile"
```

**Only continue after a successful build.** If exit 137 repeats, leave the old container running and check kernel logs with `sudo journalctl -k -b --no-pager --grep='[Oo]ut of memory|[Kk]illed process|oom-kill' -n 15`.

#### D. Prepare the replacement

Copy the existing TURN and Android settings into a private temporary file. The new container stays stopped until E. Remove the temporary file once Docker has read it.

```bash
set -o pipefail
```

```bash
envfile=$(mktemp)
```

```bash
sudo docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' vave-backend | sed -nE '/^(TURN_URL|TURN_SECRET|ALLOW_APK)=/p' > "$envfile"
```

```bash
sudo docker create --name "vave-next-$stamp" --restart unless-stopped -p 127.0.0.1:3000:3000 --env-file "$envfile" -e NODE_ENV=production "$image"
```

```bash
rm -- "$envfile"
```

#### E. Switch containers

The old container remains available as a stopped backup. Run these lines together in sequence to minimize downtime.

```bash
backup="vave-backend-backup-$stamp"
```

```bash
sudo docker rename vave-backend "$backup"
```

```bash
sudo docker update --restart=no "$backup"
```

```bash
sudo docker stop "$backup"
```

```bash
sudo docker rename "vave-next-$stamp" vave-backend
```

```bash
sudo docker start vave-backend
```

#### F. Verify

The local check retries while Node starts. Expect the container to show `Up` and both HTTPS checks to return HTTP 200.

```bash
curl -fsS --retry 15 --retry-all-errors --retry-delay 1 --max-time 5 -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/browser.js
```

```bash
sudo docker ps --filter name=vave-backend
```

```bash
curl -fsSI https://13.234.144.150/
```

```bash
curl -fsSI https://13.234.144.150/browser.js
```

Close all Vave windows, reopen [Vave](https://13.234.144.150/) and test a room with a second device. If the local check succeeds but HTTPS fails, check Nginx and the certificate first.

<details>
<summary>Optional · Check the live app from your Mac</summary>

```bash
cd ~/Documents/projects/vave
```

```bash
npm ci
```

```bash
node check-live.js https://13.234.144.150
```

Look for `PASS` on each check. The test creates and closes a temporary room.

</details>

<details>
<summary>Only if something goes wrong · AWS Ubuntu</summary>

Manual deployment requires manual rollback. First check the container names and logs.

```bash
sudo docker ps -a --filter name=vave
```

```bash
sudo docker logs --tail 80 vave-backend
```

Only run the following after E renamed the replacement to `vave-backend` and it failed. Use the same shell and verify that the printed backup name matches the stopped original. If the replacement rename failed and there is no container named `vave-backend`, skip the three commands that update, stop and rename the failed replacement.

```bash
echo "$backup"
```

```bash
sudo docker update --restart=no vave-backend
```

```bash
sudo docker stop vave-backend
```

```bash
sudo docker rename vave-backend "vave-backend-failed-$stamp"
```

```bash
sudo docker rename "$backup" vave-backend
```

```bash
sudo docker update --restart=unless-stopped vave-backend
```

```bash
sudo docker start vave-backend
```

```bash
curl -fsSI --retry 15 --retry-all-errors --retry-delay 1 https://13.234.144.150/
```

</details>

<details>
<summary>New instance only · Fresh Ubuntu installation</summary>

### New Ubuntu instance

1. In the original AWS region, open **EC2 → Elastic IPs**. Select **13.234.144.150 → Actions → Associate Elastic IP address → Instance**. Choose the new instance and its primary private IP. Confirm the association. If already attached to the new instance, skip this step. Check the instance ID before moving an address serving another machine. [AWS Elastic IP guide](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/elastic-ip-addresses-eip.html)
2. Use a public subnet with a route to an internet gateway. Allow inbound TCP **80** and **443** from anywhere over IPv4. For direct SSH, restrict TCP **22** to your IP. Keep port **3000** private. Leave instance metadata enabled. Connect using the new instance’s key or the AWS console. If SSH warns about a changed host key, verify the new fingerprint in the EC2 system log before updating the saved key.
3. Publish the local project in step 1 above first. The new instance needs the version containing `setup-aws.sh`. Then follow the fresh server instructions below once. Use **2** for future updates.

### Fresh Ubuntu server · Run once

Use a dedicated Ubuntu instance with a sudo-enabled user. Run one command at a time as `ubuntu`.

```bash
sudo apt-get update
```

```bash
sudo apt-get install -y git curl
```

```bash
git clone https://github.com/vinnugollakoti/vave.git ~/vave
```

```bash
cd ~/vave
```

```bash
bash setup-aws.sh
```

If you already cloned the repository, skip the clone, enter the folder and pull the latest main branch before running setup. Answer Certbot’s prompts. Setup checks the Elastic IP, installs Docker, Nginx and Certbot, requests a new certificate and starts the backend and PWA together. Keep port 80 open for renewals. New installs use an isolated Python environment and a systemd timer that checks renewal twice daily. Existing Certbot snaps keep their scheduler. The renewal hook reloads Nginx. If an older installation stopped during a core24 download, update this repository and rerun setup on the same machine. [Let’s Encrypt IP certificate guide](https://letsencrypt.org/2026/03/11/shorter-certs-certbot)

**Check renewal on Ubuntu.**

```bash
sudo /opt/vave-certbot/bin/certbot renew --dry-run
```

If you already had the Certbot snap, substitute `/snap/bin/certbot` in the renewal check.

Open [Vave](https://13.234.144.150/) from your phone. Test joining a room and exchanging messages. Run the optional Mac check above for WebSocket and API verification. You can skip step 2 today.

The previous machine’s rooms and chat were in memory. If you used a TURN relay, restore its configuration separately for live sharing across restrictive networks. A fresh install starts without relay credentials. Keep secrets out of GitHub.

</details>

## Run a room

Use Node 22 or 24. From the project directory, run the following commands. The workspace already has dependencies installed.

```sh
npm ci
npm start
```

Open http://localhost:3000 in two separate tabs. On two phones on the same trusted Wi-Fi, use the computer's LAN address instead, for example http://192.168.1.20:3000. Allow network access to the configured port. HTTP is suitable only for a trusted local test. Use HTTPS for PWA installation, tab capture and internet use.

1. Choose **Create room**. Send the code to your friend, who enters it and taps the arrow.
2. Choose **Chrome**. If a browser tab opens, close that tab to return to Vave. Choose **Sample → Share video**. The sample is a 15-second animated fractal with stereo-compatible synthesized sound. The person sharing controls playback. Tap **Enable audio** if prompted.
3. Try pausing and seeking, exchanging messages, and briefly disconnecting one phone. **Stop** returns both users to source selection. Leaving ends the room when the server receives the exit message.
4. For your own content, use public direct HTTPS video links or compatible websites. Direct links are sent in full to the other person and held by the server during playback. Avoid private links or URLs containing access credentials. Only share content you have permission to share.

## Netflix watch parties

**Both people need access to the same title on Netflix.** A phone with Netflix and the Vave PWA can invite a friend using Vave for Android. Each device gets its own video and audio from [Netflix](https://help.netflix.com/en/node/14361). Vave sends a clean title link, optional label, readiness and timer updates. It cannot forward one viewer’s protected stream, sign someone into Netflix or play a Netflix movie inside the Vave screen.

1. Deploy the backend and PWA above. Close and reopen all Vave windows. Install the new `output/Vave.apk` on the Android receiver. Join the same room.
2. In the Netflix app, [share a title](https://help.netflix.com/en/node/464). Choose Vave if the installed PWA appears in your share sheet, or copy the link. Return to the connected room, tap **Netflix**, check or paste the link, and tap **Invite to watch**. A series link can open the show page. Agree on the episode in chat or use the exact episode’s watch link.
3. Both viewers tap **Open Netflix** and start the title. On Android choose the Netflix app when prompted. On phones that support [Netflix picture-in-picture](https://help.netflix.com/en/node/588724338955364), switch back to Vave while the video plays. Move the floating window above chat and pause using Netflix’s controls.
4. Set the room time. In the Android APK, **Link player** can follow the active Netflix app through [Android media sessions](https://developer.android.com/reference/android/media/session/MediaSessionManager). This experimental option requires broad notification access. Vave does not read notifications. If you choose to enable it, return to the room and tap **Link player** again. Check the correct episode yourself. **Unlink** stops control. Revoke the permission separately in Android settings. If Android or Netflix declines access, use manual playback.
5. Both tap **I’m ready**. After the five-second countdown, start unlinked players manually. The mobile PWA controls the room but cannot control the Netflix app directly. Use **PiP space** to leave room for the floating player. Tap **Controls** to return.
6. Either viewer can pause, resume or jump ten seconds. Linked players try to follow when Vave is active and the player supports the operation. **Sync now** retries the room position after buffering. Ads, player restrictions and app suspension may interrupt sync. **End party** keeps chat open. Stop Netflix separately.

The timer can survive an app switch. A disconnected viewer can return for up to three hours during playback if the original Vave session and server are still running. Fully closing the app or restarting the server can end the session.

### Optional desktop Chrome controls

On each desktop, extract `output/Vave-Watch-Controls.zip` or use the `netflix-helper` directory. In `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select the folder containing the manifest. Refresh [Vave](https://13.234.144.150/) after installing.

Use the exact `https://www.netflix.com/watch/…` link from the playing episode in one Vave party. Open that same episode on Netflix in the same Chrome profile. Click **Vave Watch Controls** on the Netflix tab to link it. The helper uses standard browser player controls to follow Vave's timer, including pause and seek requests. After the countdown and initial sync, player changes can update the room too. Click the extension again to unlink.

The badge shows **ON** when linked, **?** when no matching timer is available and **!** when playback needs attention. A different episode or a new room requires linking again. If Netflix rejects a control, follow the timer manually. The helper is independent of the ad filter. It requests temporary access to the selected player tab and reads the timer on the configured Vave origin. It does not capture media or collect login information.

## Watch a website video in the PWA

Use steps 1 and 2 of the [AWS guide](#deploy-the-backend-and-pwa-to-aws) to update the server and PWA together. Close all Vave windows and reopen the app. Update Android viewers to APK 0.12 for the new players.

1. Tap **Chrome** in a connected room. On an installed Android PWA, Vave requests a [browser tab](https://web.dev/articles/add-manifest) for Google Search. Find the page, then use **Share → Vave** in Chrome. If Vave opens a second window, return to your original room and tap **Open page**. Other browsers control how external tabs open. You can also close the search tab and enter an HTTPS address in Vave, or use **Search videos** to search Wikimedia Commons.
2. Choose a video from the list to preview it. Vave looks for video tags, lazy-loaded sources, public YouTube and Vimeo embeds, structured metadata and common player settings. For an address with no extension and a generic content type, Vave checks up to 512 bytes for a recognizable video or playlist header. A thumbnail alone does not establish that playback or capture is allowed.
3. If you only see the page, tap **Find video → Check public page**. This sends the address including query parameters to your Vave server. Only check public pages without private tokens. The server checks up to two embedded player pages and returns up to six choices to you. It reads up to 512 KiB per HTTPS page, runs no site scripts, sends no login cookies and excludes private network destinations. A failed media preview keeps the website open.
4. Once playback starts, tap **Share video**. **Stream live** sends the playing audio and video using WebRTC where supported. Keep Vave open. **Share link** sends the full media address to your friend and the server. Both devices need access to the video. For YouTube and Vimeo, both viewers use the provider’s player and follow the host’s controls.
5. If the site needs its own player, choose a method below.

| Device | How to share a playing website |
| --- | --- |
| Android with Vave APK 0.12 installed | Tap **Use APK → Open Vave Android**. Check the room code and website, then tap **Move room** in the APK. Start playback and choose **Share video**. This moves your seat and chat, closes your web session and leaves your friend connected. Use the default server on both clients. The link works once for 60 seconds. |
| Desktop browser with tab capture | Choose **Open site**. Start playback there, return to Vave and choose **Share tab**. Select the original tab with audio. Everything visible in that tab is shared. For a working in-app embed, **Share video** on browsers with region capture lets you select the current Vave tab and crop to the player. |
| Mobile browser without tab capture | Use a public link from the site’s player, a compatible saved video via **Local file**, or start sharing from a supported desktop browser. |

Vave uses native HLS when available and hls.js otherwise. It uses dash.js for DASH, mpegts.js for MPEG transport streams and FLV, and the device player for formats such as MP4, WebM and MOV. Actual codec support varies. Both the playlist and media segments must be accessible. A [cross-origin iframe](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe) can display a video without exposing it to the PWA. A site can also block framing, require a login or restrict playback to its player. Protected streams cannot be rebroadcast.

## Ad blocking

Tap the **shield** beside the browser address bar to toggle filtering. It starts enabled and remembers the choice on the device. If a site breaks, turn it off and reopen the page. The filter checks a local list of 25 ad network domains and their subdomains. It does not send browsing history to a filtering provider.

- **Android** checks WebView website requests before loading matching resources. Install `output/Vave.apk` to get the native filter. Chrome handles its own requests while its tab is open.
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

Install the self-signed **output/Vave.apk** on a test phone running Android 8 or later with an up-to-date Android System WebView. Android defaults to https://13.234.144.150 and keeps previously saved HTTPS server overrides. Use **? → Server settings** to change it. The PWA connects to its hosting origin. Open https://13.234.144.150/ to use the same server.

The debug build uses Python for the manifest and activity, plus Java for the Android media adapter. Its first build downloads checksum-pinned Android API 36 and D8 tools from Google. It requires a JDK, curl, unzip and shasum. Run `npm ci` before `npm run apk` to include the pinned video libraries. After signing and verification, the build replaces `output/Vave.apk` and removes older `output/Vave-*.apk` files. A failed verification leaves the previous APK in place. Version 0.12 targets Android 16 (API 36), requires HTTPS and uses APK Signature Scheme v2. The build prefers Android SDK apksigner on PATH and otherwise uses the JDK offline signer. Verification requires OpenSSL. The local debug key is in output/debug.p12. Keep it out of distribution. The included checks inspect package structure, target API, signed contents and APK v2 signature. Installation, native runtime behavior, keyboard resizing, audio, and browser compatibility still need verification on hardware. Use a current SDK build and production signing before store distribution.

### Android branding

The launcher uses the PWA waveform and dark violet background. The APK includes the 192px PWA icon as a fallback, adaptive artwork, a monochrome layer for themed launchers, and a dark launch theme. Android selects the launcher shape and themed colors. The packaged resources are generated in `android/branding.py` and verified by `android/check_branding.py` during the APK build.

### Finding and sharing videos

1. Tap **Chrome** in the connected room. The APK opens Google Search in a [Chrome Custom Tab](https://developer.chrome.com/docs/android/custom-tabs/overview) when Chrome is installed. Search for a video page. Tap the video icon or choose **Play in Vave** from Chrome’s menu.
2. Check the address and tap **Open page**. Chrome passes the page address. Vave reopens it in its own WebView, so playback position, cookies and sign-in may differ. The built-in browser also works when Chrome is unavailable. To enter an address directly, close the Chrome tab and use Vave’s address bar.
3. Start playback inside Vave. For a single visible embedded player, **Open player** may appear. Check the displayed host and tap the button to load that player separately. Tap **Share video** when the video is playing. The browser controls disappear and chat returns. Live capture keeps the source page running behind the player until you stop sharing.
4. For public Vimeo videos both viewers use Vimeo’s player. For YouTube, paste a watch, youtu.be, Shorts, live or embed URL. Both participants use YouTube's embedded player and the room synchronizes playback. YouTube can require a tap to play, require an account, or disable embedding. The Android player identifies the app with an HTTPS base URL per the [YouTube player requirements](https://developers.google.com/youtube/terms/required-minimum-functionality). The app does not extract or rebroadcast YouTube video files.

In the Android Google Search preview, Vave checks the visible YouTube frame, the selected result ID and the Visit link. If one video is identified, Share opens the YouTube player from the beginning and waits for playback before sharing. If the preview is ambiguous, tap Visit or paste the video link. For owner-disabled embeds, send the link in chat to watch separately.

Websites control their colors, sign-in requirements and permissions. Protected media, unsupported codecs, cross-origin frames and browser restrictions can prevent detection or capture. Only share content you have permission to share. Use a current client on both sides. Old clients treat YouTube watch URLs as ordinary video files.

## Host the PWA

Deploy the supplied Dockerfile or run `npm start` on a Node host. Use a single always-on instance. The server listens on HOST (default 0.0.0.0) and PORT (default 3000). Terminate TLS in front of it, preserve the original Host header, and forward WebSocket upgrades for /socket. For example, place Caddy on the same machine, substitute your domain and point its DNS at the host.

```caddyfile
watch.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Open the HTTPS address and use **Install app** or **Add to Home Screen** in the browser. The service worker caches the interface. Pairing, chat and remote playback require connectivity. The PWA uses an embedded frame for sites that permit it. On browsers supporting region capture, choose the current Vave tab with audio when sharing an embedded player. **Share tab** can share a separate video tab with audio on supported desktop browsers. Mobile browsers often restrict capture. Use direct video links or the sample as the portable option. Netflix uses a separate [watch party](#netflix-watch-parties). Prime Video remains disabled.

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
- A room holds the last 100 messages in RAM. Clients queue up to 30 pending messages in memory and retry with deduplication. A temporary token in session storage reserves the seat for two minutes after a disconnect. During a running Netflix timer, the server keeps the room, title and chat in memory for up to three hours after disconnection so you can switch apps. Select **End room** to clear the room immediately. Closing a room or restarting the server clears state. A page reload can require starting live capture again. Background suspension, server outages and network changes can interrupt playback.

## Verification

The Netflix checks use simulated title links and a sample video. Run `node netflix-smoke.js` with the full Playwright Chromium browser installed to exercise the desktop helper. This uses an isolated test copy with simulated toolbar activation and local media. Test real signed-in Netflix playback, Android intent handling, the mobile share sheet and picture-in-picture on physical devices separately.

```sh
npm test
npx playwright install chromium
npm run smoke
npm run apk
```

The Vimeo test exercises the packaged SDK against a simulated player. The YouTube tests simulate the remote player API and exercise URL parsing, player selection, pause, seek, and embedding errors. Real YouTube playback requires network and device testing. The browser test uses Playwright request routing into the real HTTP handler and room logic. It covers two clients, a rejected third, sample playback and seeking, reconnect and queued chat, capture script negotiation of audio and video tracks, room closure, and pairing the Android HTML shell with the PWA using the configured AWS URL through local test routing. It also checks website discovery, explicit server consent, extensionless video playback, live audio/video track negotiation, local files and a simulated tab picker. When FFmpeg is installed, the test remuxes the sample into HLS, DASH, MPEG-TS and FLV fixtures for two-player playback. The test also covers failed website previews, share-target review and moving a room to the Android shell. It saves screenshots in output/playwright. It does not test a listening network port, real ICE connectivity, the Android runtime, OS capture prompts, or installation. Test two physical phones on Wi-Fi and cellular with TURN before relying on the app for a long session.
