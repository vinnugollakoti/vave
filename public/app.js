const $ = (id) => document.getElementById(id)
const video = document.querySelector('video'),
  dialog = document.querySelector('dialog')
const apk = location.protocol === 'file:'
let base = apk ? localStorage.server : location.origin
let sharingFrame = false,
  stopPending = false
let ws,
  retry,
  tries = 0,
  lastPong,
  offset = 0,
  intent,
  online = false,
  paired = false
let session = JSON.parse(sessionStorage.room || 'null'),
  media,
  preview,
  stream,
  pc,
  ice,
  timer,
  wake
const outbox = new Map()
function toast(message) {
  $('toast').textContent = message
  $('toast').hidden = false
  clearTimeout(timer)
  timer = setTimeout(() => ($('toast').hidden = true), 4800)
}
function modal(title, text, action, fn) {
  $('title').textContent = title
  $('details').replaceChildren()
  const p = document.createElement('p')
  p.textContent = text
  $('details').append(p)
  $('confirm').textContent = action
  $('confirm').onclick = () => {
    dialog.close()
    fn?.()
  }
  dialog.showModal()
}
$('dismiss').onclick = () => dialog.close()
function settings() {
  modal(
    'Connect to Vave',
    'Enter the address of your Vave server. Both people need the same server.',
    'Save',
    () => {
      try {
        const u = new URL(input.value)
        if (!['http:', 'https:'].includes(u.protocol)) throw Error()
        localStorage.server = base = u.origin
        if (intent) openSocket()
      } catch {
        settings()
      }
    },
  )
  const input = document.createElement('input')
  input.type = 'url'
  input.placeholder = 'https://vave.example.com'
  input.value = base || ''
  input.className = 'field'
  $('details').append(input)
}
$('helpBtn').onclick = () =>
  modal(
    'How it works',
    '1. Create a room and send your six-character code to one friend.\n\n2. Open Chrome in the room. Try the sample or paste a direct video link. Select Share video to watch together.\n\n3. On supported browsers, Share tab lets you choose a tab with audio. Some sites block embedding or capture.\n\nLeaving ends the room and clears the chat for both people.',
    apk ? 'Server settings' : 'Got it',
    apk ? settings : null,
  )
$('leave').onclick = () =>
  modal('End this room?', 'Both people will disconnect and the chat will be cleared.', 'End room', () => {
    send({ type: 'leave' })
    reset()
  })
function reset(message) {
  clearTimeout(retry)
  const old = ws
  ws = null
  old?.close()
  session = media = intent = null
  paired = online = false
  tries = 0
  delete sessionStorage.room
  cleanup()
  outbox.clear()
  $('messages').replaceChildren()
  $('text').value = $('url').value = $('status').textContent = ''
  $('room').hidden = $('leave').hidden = $('waiting').hidden = true
  $('home').hidden = $('helpBtn').hidden = $('lobby').hidden = false
  document.body.classList.remove('inRoom')
  dialog.close()
  if (message) toast(message)
}
function send(msg) {
  if (ws?.readyState !== 1) return false
  ws.send(JSON.stringify(msg))
  return true
}
function ping() {
  send({ type: 'ping', time: Date.now() })
}
function openSocket() {
  if (!base) return settings()
  clearTimeout(retry)
  const prev = ws
  $('status').textContent = session ? 'Reconnecting…' : 'Connecting…'
  const sock = (ws = new WebSocket(base.replace(/^http/, 'ws') + '/socket'))
  prev?.close()
  lastPong = Date.now()
  sock.onopen = () => {
    if (sock !== ws) return
    send(session ? { type: 'resume', ...session } : intent)
    ping()
  }
  sock.onmessage = (e) => {
    if (sock === ws) receive(JSON.parse(e.data))
  }
  sock.onclose = (e) => {
    if (sock !== ws) return
    online = false
    if (e.code === 4001) return reset('Room opened in another window.')
    $('status').textContent = 'Reconnecting…'
    if (!session && tries >= 3) return reset('Cannot reach the server. Check your connection.')
    retry = setTimeout(openSocket, Math.min(6000, 500 * 2 ** tries++))
  }
}
function begin(action) {
  intent = action
  tries = 0
  openSocket()
}
$('create').onclick = () => begin({ type: 'create' })
$('join').onsubmit = (e) => {
  e.preventDefault()
  const code = $('code').value.toUpperCase().replace(/[\s-]/g, '')
  if (!/^[A-Z2-9]{6}$/.test(code)) return toast('Enter the six-character room code.')
  begin({ type: 'join', code })
}
async function copy() {
  try {
    await navigator.clipboard.writeText(session.code)
    toast('Room code copied')
  } catch {
    const el = document.createElement('textarea')
    el.value = session.code
    document.body.append(el)
    el.select()
    const ok = document.execCommand('copy')
    el.remove()
    toast(ok ? 'Room code copied' : 'Your code is ' + session.code)
  }
}
$('copyBtn').onclick = copy
$('invite').onclick = async () => {
  if (!navigator.share) return copy()
  try {
    await navigator.share({
      text: 'Join me on Vave with code ' + session.code,
      url: base + '/#' + session.code,
    })
  } catch (e) {
    if (e.name !== 'AbortError') copy()
  }
}
function receive(m) {
  switch (m.type) {
    case 'pong':
      lastPong = Date.now()
      offset = m.now - (lastPong + m.time) / 2
      break
    case 'ended':
      return reset('Room ended.')
    case 'error':
      return reset(m.message)
    case 'ready':
      tries = 0
      intent = null
      session = { code: m.code, token: m.token, id: m.id }
      sessionStorage.room = JSON.stringify(session)
      offset = m.now - Date.now()
      ice = m.ice
      $('roomCode').textContent = m.code
      $('lobby').hidden = $('helpBtn').hidden = true
      $('leave').hidden = false
      $('messages').replaceChildren()
      m.chat.forEach((item) => showMessage(item))
      for (const item of outbox.values()) {
        showMessage(item, true)
        send(item)
      }
      if (media?.session !== m.media?.session) changeMedia(m.media)
      else if (m.media?.mode === 'url' && !mine()) follow(m.media)
      break
    case 'presence':
      paired = m.paired
      online = m.online === 2
      $('home').hidden = paired
      $('room').hidden = !paired
      $('waiting').hidden = paired
      document.body.classList.toggle('inRoom', paired)
      $('status').textContent = paired ? (online ? '● Connected' : 'Friend reconnecting…') : ''
      $('people').textContent = online ? '2 in room' : '1 in room'
      if (stopPending && media) return stop()
      if (online) {
        if (media?.mode === 'live' && !mine() && !['connected', 'connecting'].includes(pc?.connectionState))
          signal({ ready: true })
        sync()
        keepAwake()
      }
      scrollChat()
      break
    case 'chat':
      showMessage(m)
      break
    case 'media':
      changeMedia(m.media)
      break
    case 'sync':
      if (media?.session === m.media.session) follow(m.media)
      break
    case 'signal':
      if (media?.session === m.session)
        handleSignal(m.data).catch(() => toast('Connection interrupted. Trying again…'))
  }
}
function scrollChat() {
  requestAnimationFrame(() => ($('messages').scrollTop = $('messages').scrollHeight))
}
function showMessage(m, pending = false) {
  const mine = m.from === session.id,
    box = $('messages')
  if (mine && !pending) {
    outbox.delete(m.key)
    document.getElementById('msg-' + m.key)?.remove()
  }
  const node = document.createElement('div')
  if (mine) node.id = 'msg-' + m.key
  node.textContent = m.text
  node.className = 'bubble' + (mine ? ' mine' : '') + (pending ? ' pending' : '')
  box.append(node)
  while (box.children.length > 200) box.firstChild.remove()
  scrollChat()
}
$('compose').onsubmit = (e) => {
  e.preventDefault()
  const text = $('text').value.trim()
  if (!text) return
  if (outbox.size >= 30) return toast('Waiting for messages to reconnect.')
  const item = {
    type: 'chat',
    text,
    from: session.id,
    key: Array.from(crypto.getRandomValues(new Uint32Array(3))).join('-'),
  }
  outbox.set(item.key, item)
  showMessage(item, true)
  send(item)
  $('text').value = ''
  $('text').focus()
}
function panel(name) {
  for (const id of ['sources', 'browser', 'player']) $(id).hidden = id !== name
}
$('chrome').onclick = () => panel('browser')
$('back').onclick = () => panel('sources')
$('capture').hidden = !navigator.mediaDevices?.getDisplayMedia
$('sample').onclick = () => loadVideo('/sample.mp4')
$('navigate').onsubmit = (e) => {
  e.preventDefault()
  try {
    const value = $('url').value.trim()
    const u = new URL(value.includes('://') ? value : 'https://' + value)
    if (u.protocol !== 'https:' || u.username || u.password) throw Error()
    if (/\.(mp4|webm|m4v|ogg|mov|m3u8)$/i.test(u.pathname)) loadVideo(u.href)
    else browse(u.href)
  } catch {
    toast('Enter a valid HTTPS address.')
  }
}
function player() {
  panel('player')
  $('stop').textContent = media ? 'Stop' : 'Close'
  $('share').hidden = !!media
  $('sound').hidden = !media || mine()
  $('sound').textContent = 'Mute'
  $('label').hidden = !media
  $('label').textContent = mine() ? 'Sharing' : 'Watching together'
}
function loadVideo(url) {
  preview = url
  player()
  video.src = url === '/sample.mp4' && apk ? 'sample.mp4' : url
  video.play().catch(playError)
}
function browse(url) {
  player()
  video.hidden = true
  if (apk) {
    nativeOpen(url)
    return
  }
  const frame = document.createElement('iframe')
  frame.sandbox = 'allow-scripts allow-forms allow-same-origin allow-presentation'
  frame.allow = 'autoplay'
  frame.src = url
  frame.title = 'In-app browser'
  $('screen').append(frame)
  toast('If the site blocks playback, try a direct video link.')
}
function playError(e) {
  if (e.name === 'NotAllowedError') {
    $('play').hidden = false
    $('sound').hidden = true
  } else if (e.name !== 'AbortError') toast('This video could not play. Try a public MP4 or WebM link.')
}
$('sound').onclick = () => {
  video.muted = !video.muted
  $('sound').textContent = video.muted ? 'Unmute' : 'Mute'
}
$('play').onclick = () => {
  video.muted = false
  video.play().catch(playError)
}
video.onplaying = () => {
  $('play').hidden = true
  $('sound').hidden = !media || mine()
  sync()
}
video.onerror = () => {
  if (video.hasAttribute('src')) toast('Unable to play this source. Try another link.')
}
function cleanup() {
  preview = null
  sharingFrame = stopPending = false
  closePeer()
  stream?.getTracks().forEach((t) => t.stop())
  stream = null
  nativeClose()
  $('screen').querySelector('iframe')?.remove()
  video.pause()
  video.srcObject = null
  video.removeAttribute('src')
  video.load()
  video.hidden = false
  video.muted = false
  video.controls = true
  video.playbackRate = 1
  $('play').hidden = true
  wake?.release()
  wake = null
  panel('sources')
}
function stop() {
  if (media) {
    stopPending = true
    stream?.getTracks().forEach((t) => t.stop())
    nativeClose()
    closePeer()
    if (!send({ type: 'stop', session: media.session })) {
      toast('Waiting for the server to reconnect.')
    }
  } else {
    cleanup()
    panel('browser')
  }
}
$('stop').onclick = stop
function mine() {
  return media && media.owner === session.id
}
async function keepAwake() {
  if (!media || wake || document.hidden) return
  try {
    wake = await navigator.wakeLock.request('screen')
    wake.onrelease = () => (wake = null)
  } catch {}
}
$('share').onclick = () => {
  if (!online) return toast('Wait for your friend to reconnect.')
  if (preview) return send({ type: 'share', mode: 'url', url: preview })
  if (apk) return nativeShare()
  capture(true)
}
$('capture').onclick = () => capture()
async function capture(embedded = false) {
  if (!online) return toast('Wait for your friend to reconnect.')
  if (!navigator.mediaDevices?.getDisplayMedia)
    return toast('Tab capture is unavailable. Try a direct video link or the Android app.')
  try {
    if (embedded && !window.CropTarget)
      return toast('In-page sharing needs region capture. Try a direct video link or Share tab.')
    const source = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 30, max: 30 } },
      audio: { suppressLocalAudioPlayback: false },
      selfBrowserSurface: embedded ? 'include' : 'exclude',
      preferCurrentTab: embedded,
      surfaceSwitching: 'exclude',
    })
    if (embedded) {
      try {
        const crop = await CropTarget.fromElement($('screen'))
        await source.getVideoTracks()[0].cropTo(crop)
      } catch {
        source.getTracks().forEach((t) => t.stop())
        return toast('Choose this Vave tab and include tab audio to share the player.')
      }
    }
    if (
      media ||
      !online ||
      !source.getAudioTracks().length ||
      source.getVideoTracks()[0]?.getSettings().displaySurface !== 'browser'
    ) {
      source.getTracks().forEach((t) => t.stop())
      return toast('Choose a video tab with “Share tab audio” enabled.')
    }
    sharingFrame = embedded
    stream = source
    stream.getTracks().forEach((t) => (t.onended = stop))
    send({ type: 'share', mode: 'live' })
  } catch (e) {
    if (e.name !== 'NotAllowedError') toast('Tab capture failed. Try a direct video link.')
  }
}
function changeMedia(next) {
  if (!next || next.owner !== session.id) cleanup()
  media = next
  if (!media) return
  player()
  keepAwake()
  if (media.mode === 'url') {
    if (mine()) {
      if (!preview) {
        loadVideo(media.url)
        video.currentTime = media.at
        if (!media.playing) video.pause()
      }
      sync()
    } else {
      video.controls = false
      video.src = apk && media.url === '/sample.mp4' ? 'sample.mp4' : media.url
      follow(media)
    }
  } else if (mine()) {
    if (nativeUrl || sharingFrame) return
    if (!stream) return stop()
    $('screen').querySelector('iframe')?.remove()
    video.hidden = false
    video.muted = true
    video.srcObject = stream
    video.controls = false
    video.play().catch(playError)
  } else {
    video.controls = false
    $('label').textContent = 'Connecting video…'
    signal({ ready: true })
  }
}
function sync() {
  if (mine() && !stopPending && media.mode === 'url' && video.readyState >= 1)
    send({
      type: 'sync',
      session: media.session,
      at: video.currentTime,
      playing: !video.paused && !video.ended && video.readyState >= 3,
    })
}
for (const name of ['pause', 'seeked', 'waiting', 'ended']) video.addEventListener(name, sync)
function follow(state) {
  media = state
  if (video.readyState < 1) return
  const target = state.at + (state.playing ? Math.max(0, Date.now() + offset - state.now) / 1000 : 0)
  const diff = target - video.currentTime
  if (Math.abs(diff) > 0.7 || (!state.playing && Math.abs(diff) > 0.05)) video.currentTime = target
  video.playbackRate = Math.abs(diff) < 0.09 || Math.abs(diff) > 0.7 ? 1 : 1 + Math.sign(diff) * 0.04
  if (!state.playing) video.pause()
  else if (video.paused && $('play').hidden) video.play().catch(playError)
}
video.onloadedmetadata = () => {
  if (media?.mode === 'url' && !mine()) follow(media)
}
function signal(data) {
  send({ type: 'signal', session: media?.session, data })
}
function closePeer() {
  pc?.close()
  pc = null
}
async function handleSignal(data) {
  if (!data || typeof data !== 'object' || stopPending) return
  if (mine() && nativeUrl) {
    nativeSignal(data)
    return
  }
  if ((data.ready && mine()) || (data.offer && !mine())) {
    closePeer()
    const peer = (pc = new RTCPeerConnection({ iceServers: ice }))
    peer.onicecandidate = (e) => {
      if (e.candidate && peer === pc) signal({ candidate: e.candidate })
    }
    peer.onconnectionstatechange = () => {
      if (pc !== peer) return
      if (peer.connectionState === 'connected')
        $('label').textContent = mine() ? 'Sharing' : 'Watching together'
      if (['disconnected', 'failed'].includes(peer.connectionState))
        $('label').textContent = 'Retrying video…'
    }
    peer.ontrack = (e) => {
      video.srcObject = e.streams[0]
      video.play().catch(playError)
    }
    if (mine()) {
      if (!stream) return stop()
      for (const track of stream.getTracks()) peer.addTrack(track, stream)
      await peer.setLocalDescription(await peer.createOffer())
      signal({ offer: peer.localDescription })
    } else {
      await peer.setRemoteDescription(data.offer)
      await peer.setLocalDescription(await peer.createAnswer())
      signal({ answer: peer.localDescription })
    }
  } else if (data.answer && mine()) await pc?.setRemoteDescription(data.answer)
  else if (data.candidate) await pc?.addIceCandidate(data.candidate)
}
setInterval(() => {
  sync()
  if (ws && ws.readyState < 2 && Date.now() - lastPong > 23000) openSocket()
}, 1500)
setInterval(ping, 8000)
setInterval(() => {
  if (
    online &&
    !stopPending &&
    media?.mode === 'live' &&
    !mine() &&
    (!pc || ['failed', 'disconnected'].includes(pc.connectionState))
  )
    signal({ ready: true })
}, 6000)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    keepAwake()
    ping()
    sync()
  }
})
// The Android host polls only the bundled shell. No privileged API is installed in websites.
let nativeUrl = '',
  commands = []
function nativeOpen(url) {
  nativeUrl = url
  nativeResize()
  commands.push('U' + url)
}
function nativeResize() {
  if (!nativeUrl) return
  const r = $('screen').getBoundingClientRect()
  commands.push('T' + Math.round(r.top * devicePixelRatio), 'H' + Math.round(r.height * devicePixelRatio))
}
function nativeClose() {
  if (nativeUrl) commands = ['Uabout:blank', 'H0']
  nativeUrl = ''
}
function nativeSignal(data) {
  commands.push('Jwindow.__vave?.signal(' + JSON.stringify(data) + ')')
}
function nativeShare() {
  // Runs inside the selected page. Only its playing video element is captured.
  function start(servers) {
    const v = [...document.querySelectorAll('video')].find((v) => !v.paused && !v.ended)
    if (!v) return 'play'
    try {
      const s = v.captureStream()
      if (!s.getAudioTracks().length || !s.getVideoTracks().length) {
        s.getTracks().forEach((t) => t.stop())
        return 'blocked'
      }
      const q = []
      let peer
      s.getTracks().forEach((t) => (t.onended = () => q.push({ ended: true })))
      window.__vave = {
        q,
        async signal(data) {
          try {
            if (data.ready) {
              peer?.close()
              peer = new RTCPeerConnection({ iceServers: servers })
              peer.onicecandidate = (e) => {
                if (e.candidate) q.push({ candidate: e.candidate })
              }
              s.getTracks().forEach((t) => peer.addTrack(t, s))
              await peer.setLocalDescription(await peer.createOffer())
              q.push({ offer: peer.localDescription })
            } else if (data.answer) await peer.setRemoteDescription(data.answer)
            else if (data.candidate) await peer.addIceCandidate(data.candidate)
          } catch {
            q.push({ ended: true })
          }
        },
      }
      return 'live'
    } catch {
      return 'blocked'
    }
  }
  commands.push('J(' + start.toString() + ')(' + JSON.stringify(ice) + ')')
}
window.hostPoll = () =>
  commands.shift() ||
  (nativeUrl && mine() ? 'Jwindow.__vave?JSON.stringify(window.__vave.q.splice(0)):"gone"' : '')
window.hostReply = (value) => {
  if (!nativeUrl) return
  if (value === 'live' && !media) send({ type: 'share', mode: 'live' })
  if (value === 'play') toast('Start a video on this page first. Embedded frames may block capture.')
  if (value === 'blocked') toast('This player does not allow video and audio capture.')
  if (value === 'gone' && mine()) stop()
  if (mine() && typeof value === 'string' && value.startsWith('[')) {
    try {
      for (const data of JSON.parse(value)) data.ended ? stop() : signal(data)
    } catch {}
  }
}
function draw() {
  const c = $('ribbon'),
    x = c.getContext('2d'),
    w = c.clientWidth,
    h = c.clientHeight
  if (!w || !h) return
  const d = Math.min(devicePixelRatio, 2)
  c.width = w * d
  c.height = h * d
  x.scale(d, d)
  const g = x.createLinearGradient(0, 0, w, 0)
  for (const [pos, color] of [
    [0, '#7852ff00'],
    [0.13, '#7452ff'],
    [0.34, '#b28aff'],
    [0.56, '#ac76ff'],
    [0.78, '#f784d2'],
    [1, '#de5fa900'],
  ])
    g.addColorStop(pos, color)
  x.strokeStyle = g
  x.fillStyle = g
  for (let n = 0; n < 45; n++) {
    const f = n / 44
    x.globalAlpha = 0.09 + 0.35 * (1 - f) ** 2
    x.lineWidth = n % 6 === 0 ? 1 : 0.6
    x.beginPath()
    for (let i = 0; i <= w; i += 2) {
      const t = i / w
      const y =
        0.55 +
        0.11 * Math.sin(11 * t + f * 2.4 - 2.45) +
        0.045 * Math.sin(19 * t + f * 1.3) +
        0.12 * (f - 0.5)
      x.lineTo(i, y * h)
    }
    x.stroke()
  }
  for (let n = 1; n < 160; n++) {
    x.globalAlpha = 0.22 + 0.55 * Math.abs(Math.cos(n))
    x.beginPath()
    x.arc(
      w * ((n * 0.61803) % 1),
      h * (0.5 + 0.33 * Math.sin(n * 435.3) * Math.sin(n * 0.87)),
      0.35 + (n % 4) * 0.24,
      0,
      Math.PI * 2,
    )
    x.fill()
  }
}
new ResizeObserver(() => {
  draw()
  nativeResize()
}).observe(document.body)
if (apk) new ResizeObserver(nativeResize).observe($('screen'))
draw()
if (session) openSocket()
else if (location.hash.length === 7) $('code').value = location.hash.slice(1)
if (apk) $('hint').textContent = 'Open an HTTPS site and play a video, or paste a direct video link.'
else if (window.CropTarget)
  $('hint').textContent = 'For embedded video, share this Vave tab with audio. Some sites block embedding.'
else
  $('hint').textContent =
    'Use a direct MP4 or WebM link for shared playback. Websites can block embedding and capture.'
if (!apk && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {})
