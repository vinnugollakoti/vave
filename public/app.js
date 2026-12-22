const $ = (id) => document.getElementById(id)
const video = document.querySelector('video'),
  dialog = document.querySelector('dialog')
const apk = location.protocol === 'file:'
const defaultServer = 'https://13.234.144.150'
let base = apk
  ? localStorage.server?.startsWith('https://')
    ? localStorage.server
    : defaultServer
  : location.origin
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
    'Enter the HTTPS address of your Vave server. Both people need the same server.',
    'Save',
    () => {
      try {
        const u = new URL(input.value)
        if (u.protocol !== 'https:' || u.username || u.password) throw Error()
        localStorage.server = base = u.origin
        if (intent) openSocket()
      } catch {
        settings()
      }
    },
  )
  const input = document.createElement('input')
  input.type = 'url'
  input.placeholder = defaultServer
  input.value = base || ''
  input.className = 'field'
  $('details').append(input)
}
$('helpBtn').onclick = () =>
  modal(
    'How it works',
    '1. Create a room and send your six-character code to one friend.\n\n2. Open Chrome in the room. Play a video, then select Share video to watch together. You can also paste a YouTube link.\n\n3. On supported browsers, Share tab lets you choose a tab with audio. Some sites block embedding or capture.\n\nLeaving ends the room and clears the chat for both people.',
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
  $('sources').hidden = name !== 'sources'
  $('player').hidden = name !== 'player'
}
function hint(text = '') {
  if ($('hint').textContent === text && $('hint').hidden === !text) return
  $('hint').textContent = text
  $('hint').hidden = !text
}
function browsing(active) {
  document.body.classList.toggle('browsing', active)
  for (const id of ['browser', 'sample']) $(id).hidden = !active
  $('previous').hidden = !active || !apk
  $('capture').hidden = !active || apk || !navigator.mediaDevices?.getDisplayMedia
  $('stop').hidden = active
  if (!active) {
    $('startPage').hidden = true
    $('screen').hidden = false
  }
}
function newTab() {
  cleanup()
  browsing(true)
  player()
  $('share').disabled = true
  $('url').value = ''
  if (apk) browse('https://www.google.com/')
  else {
    $('screen').hidden = true
    $('startPage').hidden = false
    $('url').placeholder = 'Search videos or enter URL'
    $('results').replaceChildren()
    $('url').focus()
  }
}
$('chrome').onclick = newTab
$('url').onfocus = () => $('url').select()
$('back').onclick = cleanup
$('previous').onclick = () => {
  if (!nativeUrl || youtube) return newTab()
  $('share').disabled = true
  commands.push('B-')
}
$('sample').onclick = () => navigate('/sample.mp4')
$('navigate').onsubmit = (e) => {
  e.preventDefault()
  const value = $('url').value.trim()
  if (!value) return
  $('url').blur()
  if (
    !/^[\w+.-]+:\/\//.test(value) &&
    (!value.split('/')[0].includes('.') || /\s/.test(value.split('/')[0]))
  ) {
    if (apk) return navigate('https://www.google.com/search?q=' + encodeURIComponent(value))
    return searchVideos(value)
  }
  try {
    const u = new URL(value.includes('://') ? value : 'https://' + value)
    if (u.protocol !== 'https:' || u.username || u.password) throw Error()
    navigate(u.href)
  } catch {
    hint('Enter an HTTPS website or a search term.')
  }
}
// Cross-origin search-engine result pages cannot be reliably framed in PWAs.
// Search public videos directly through the Commons API instead.
async function searchVideos(query) {
  newTab()
  $('url').value = query
  $('url').blur()
  hint('Searching Wikimedia Commons…')
  const params = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrsearch: query + ' filetype:video',
    gsrnamespace: '6',
    gsrlimit: '10',
    prop: 'imageinfo',
    iiprop: 'url|mime',
    format: 'json',
    origin: '*',
  })
  try {
    const res = await fetch('https://commons.wikimedia.org/w/api.php?' + params)
    const data = await res.json()
    if ($('url').value !== query || $('startPage').hidden) return
    for (const item of Object.values(data.query?.pages || {})) {
      const info = item.imageinfo?.[0]
      if (!info?.mime.startsWith('video/') || !info.url.startsWith('https://upload.wikimedia.org/'))
        continue
      const button = document.createElement('button')
      button.textContent = item.title.replace(/^File:/, '')
      button.onclick = () => navigate(info.url)
      $('results').append(button)
    }
    hint(
      $('results').children.length
        ? 'Wikimedia Commons videos'
        : 'No public videos found. Try another search or a YouTube link.',
    )
  } catch {
    if (!$('startPage').hidden) hint('Video search unavailable. Try a YouTube link or website address.')
  }
}
function navigate(url) {
  cleanup()
  browsing(true)
  player()
  $('share').disabled = true
  $('url').value = url === '/sample.mp4' ? '' : url
  const yt = youtubeVideo(url)
  if (yt) return openYoutube(yt)
  if (/\.(mp4|webm|m4v|ogv|ogg|mov|m3u8)(?:$|[?#])/i.test(url)) return loadVideo(url)
  browse(url)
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
  video.hidden = true
  if (apk) return nativeOpen(url)
  const frame = document.createElement('iframe')
  frame.sandbox = 'allow-scripts allow-forms allow-same-origin allow-presentation'
  frame.allow = 'autoplay'
  frame.src = url
  frame.title = 'In-app browser'
  $('screen').append(frame)
  $('share').disabled = !navigator.mediaDevices?.getDisplayMedia || !window.CropTarget
  if ($('share').disabled)
    hint('For website sharing use the Android app. YouTube links and direct videos work here.')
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
  if (preview && !media && !youtube) $('share').disabled = false
  $('play').hidden = true
  $('sound').hidden = !media || mine()
  sync()
}
video.onerror = () => {
  if (video.hasAttribute('src')) toast('Unable to play this source. Try another link.')
}
function cleanup() {
  youtube = null
  currentPage = null
  $('stage').classList.remove('youtube')
  browsing(false)
  hint()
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
    newTab()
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
  if (preview) {
    const url = youtube ? preview + '&t=' + Math.floor(youtube.at) : preview
    return send({ type: 'share', mode: 'url', url })
  }
  if (apk) {
    const yt = youtubeVideo(currentPage?.url)
    if (yt) {
      const at = Number.isFinite(currentPage.at) ? Math.max(0, currentPage.at) : 0
      nativeClose()
      openYoutube(yt, at)
      return send({ type: 'share', mode: 'url', url: yt.url + '&t=' + Math.floor(at) })
    }
    return nativeShare()
  }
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
  browsing(false)
  player()
  keepAwake()
  if (media.mode === 'url') {
    const yt = youtubeVideo(media.url)
    if (yt) {
      if (!youtube) openYoutube(yt, media.at || yt.start)
      $('sound').hidden = true
      if (mine()) sync()
      else follow(media)
      return
    }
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
  if (youtube) {
    if (mine() && youtube.ready && !stopPending)
      send({ type: 'sync', session: media.session, at: youtube.at, playing: youtube.playing })
    return
  }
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
  const target = state.at + (state.playing ? Math.max(0, Date.now() + offset - state.now) / 1000 : 0)
  if (youtube) return followYoutube(target, state.playing)
  if (video.readyState < 1) return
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
  // Replace the current document directly so Back skips intermediate blank pages.
  commands = commands.filter((command) => command !== 'Uabout:blank' && command !== 'H0')
  nativeUrl = url
  lastCheck = 0
  nativeResize()
  commands.push('U' + url)
}
function nativeResize() {
  if (!nativeUrl) return
  const r = $('screen').getBoundingClientRect()
  commands.push('T' + Math.round(r.top * devicePixelRatio), 'H' + Math.round(r.height * devicePixelRatio))
}
function nativeClose() {
  if (nativeUrl) commands = ['H0', 'Uabout:blank']
  nativeUrl = ''
}
function nativeSignal(data) {
  commands.push('Jwindow.__vave?.signal(' + JSON.stringify(data) + ')')
}
// Both the indicator and Share must select the same visible video. Only
// inspect frames that the browser allows this page to access.
function playingVideo() {
  const candidates = []
  function inspect(root, depth) {
    if (!root || depth > 5) return
    for (const v of root.querySelectorAll('video')) {
      if (v.paused || v.ended || v.readyState < 2) continue
      const rect = v.getBoundingClientRect()
      const win = v.ownerDocument.defaultView
      const width = Math.min(win.innerWidth, rect.right) - Math.max(0, rect.left)
      const height = Math.min(win.innerHeight, rect.bottom) - Math.max(0, rect.top)
      if (width > 0 && height > 0) candidates.push({ v, area: width * height })
    }
    for (const frame of root.querySelectorAll('iframe')) {
      if (frame.clientWidth && frame.clientHeight) inspect(frame.contentDocument, depth + 1)
    }
    for (const el of root.querySelectorAll(
      'video-player,media-player,media-controller,amp-video,mux-player,video-js',
    )) {
      if (el.shadowRoot) inspect(el.shadowRoot, depth + 1)
    }
  }
  inspect(document, 0)
  return candidates.sort((a, b) => b.area - a.area)[0]?.v
}
function nativeShare() {
  // Runs inside the selected page. Only its playing video element is captured.
  function start(servers, v) {
    if (!v) return 'play'
    try {
      if (v.mediaKeys) return 'blocked'
      const s = v.captureStream()
      if (!s.getAudioTracks().length || !s.getVideoTracks().length) {
        s.getTracks().forEach((t) => t.stop())
        return 'blocked'
      }
      // Keep the stream's source alive in the player after dismissing browser navigation.
      const focus =
        ';position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;background:black!important;z-index:2147483647!important'
      for (
        let frame = v.ownerDocument.defaultView.frameElement;
        frame;
        frame = frame.ownerDocument.defaultView.frameElement
      )
        frame.style.cssText += focus
      v.controls = true
      v.style.cssText += focus + ';object-fit:contain!important'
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
  $('share').disabled = true
  commands.push(
    'J(' + start.toString() + ')(' + JSON.stringify(ice) + ',(' + playingVideo.toString() + ')())',
  )
}
// The browser tab is private until the sharer presses Share. Poll only for
// navigation and a playing, visible video. Never copy signed media URLs.
function inspectPage(v) {
  return {
    kind: 'page',
    url: location.href,
    playing: !!v,
    protected: !!v?.mediaKeys,
    at: v?.currentTime || 0,
  }
}
let currentPage = null,
  lastCheck = 0
window.hostPoll = () => {
  if (commands.length) return commands.shift()
  if (!nativeUrl) return ''
  if (youtube) return 'Jwindow.vaveYT?.read()'
  if (mine()) return 'Jwindow.__vave?JSON.stringify(window.__vave.q.splice(0)):"gone"'
  if (Date.now() - lastCheck < 400) return ''
  lastCheck = Date.now()
  return 'J(' + inspectPage.toString() + ')((' + playingVideo.toString() + ')())'
}
window.hostReply = (value) => {
  if (!nativeUrl) return
  if (youtube) {
    readYoutube(value)
    return
  }
  if (value?.kind === 'page' && !media) {
    if (typeof value.url !== 'string' || !value.url.startsWith('https://')) {
      currentPage = null
      $('share').disabled = true
      return
    }
    if (
      currentPage?.url !== value.url ||
      currentPage?.playing !== value.playing ||
      currentPage?.protected !== value.protected
    )
      hint()
    currentPage = value
    if (document.activeElement !== $('url')) $('url').value = value.url
    const blocked = value.protected && !youtubeVideo(value.url)
    $('share').disabled = !value.playing || blocked
    if (blocked) hint('This player uses protected media and cannot be shared.')
    return
  }
  if (value === 'live' && !media) {
    hint()
    send({ type: 'share', mode: 'live' })
  }
  if (value === 'play') hint('Start a video on this page first. Embedded frames may block capture.')
  if (value === 'blocked') hint('This player does not allow video and audio capture.')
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
if (!apk && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {})
