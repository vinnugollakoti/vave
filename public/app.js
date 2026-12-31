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
let keepPlayer = false,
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
  if (apk && nativeUrl) {
    commands = commands.filter((c) => c[0] !== 'H')
    commands.push('H0')
    dialog.addEventListener('close', () => requestAnimationFrame(nativeResize), { once: true })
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
    'How it works · v3.0',
    '1. Create a room and send your six-character code to one friend.\n\n2. Tap Chrome. ' +
      (apk
        ? 'Browse right inside Vave. Play any video and tap Share video, or pick a detected stream from Videos.'
        : 'Enter a website or video address inside Vave, or search videos. Sites that block embedding can still be shared with Share tab on supported browsers.') +
      '\n\n3. Tap Voice in the chat bar to talk while watching together — video volume stays untouched, and you can mute anytime.\n\n4. For Netflix, invite your friend with a title link. Each viewer plays it in Netflix. Link a supported player or follow the shared timer. Both people can control the room.\n\nLeaving ends the room and clears the chat for both people.',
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
  resetVoice()
  const old = ws
  ws = null
  old?.close()
  pendingNetflix = pendingPage = handoffPage = handoffRequest = null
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
  clearChatLayout()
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
    send({ ...(session ? { type: 'resume', ...session } : intent), netflix: true })
    ping()
  }
  sock.onmessage = (e) => {
    if (sock === ws) receive(JSON.parse(e.data))
  }
  sock.onclose = (e) => {
    if (sock !== ws) return
    online = false
    refreshNetflix()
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
    case 'browser-link':
      return showAndroidLink(m)
    case 'ready':
      $('useAndroid').hidden =
        apk ||
        !m.browserTransfer ||
        !/Android/i.test(navigator.userAgent) ||
        location.origin !== defaultServer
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
      else if (m.media?.mode === 'netflix') updateNetflixState(m.media)
      if (voiceActive) send({ type: 'voice-state', active: true })
      if (Array.isArray(m.voice)) handleVoicePresence(m.voice)
      break
    case 'voice-presence':
      handleVoicePresence(m.peers)
      break
    case 'voice-signal':
      handleVoiceSignal(m.data)
      break
    case 'presence':
      paired = m.paired
      online = m.online === 2
      netflixAvailable = m.netflix === true
      refreshNetflix()
      $('home').hidden = paired
      $('room').hidden = !paired
      $('waiting').hidden = paired
      document.body.classList.toggle('inRoom', paired)
      updateChatViewport()
      $('status').textContent = paired ? (online ? '● Connected' : 'Friend reconnecting…') : ''
      $('people').textContent = online ? '2 in room' : '1 in room'
      if (stopPending && media) return stop()
      if (online) {
        if (handoffPage && !media) {
          const page = handoffPage
          handoffPage = null
          navigate(page)
        }
        if (pendingPage && !nativeUrl && !media && !dialog.open) reviewPage()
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
    case 'video-sources':
      offerSources(m.id, m.sources)
      break
    case 'media':
      changeMedia(m.media)
      break
    case 'netflix-state':
      updateNetflixState(m.media)
      break
    case 'sync':
      if (media?.session === m.media.session) follow(m.media)
      break
    case 'signal':
      if (media?.session === m.session)
        handleSignal(m.data).catch(() => toast('Connection interrupted. Trying again…'))
  }
}
// Android can resize the layout viewport. Other browsers pan a smaller
// visual viewport over the document. Measure before the keyboard opens.
const viewport = window.visualViewport
let restingLayout
function clearChatLayout() {
  restingLayout = null
  document.body.classList.remove('chat-keyboard')
  for (const prop of ['--room-height', '--room-top', '--header-height', '--stage-height'])
    document.body.style.removeProperty(prop)
}
function updateChatViewport() {
  const body = document.body
  if (!paired || body.classList.contains('browsing')) return
  const zoomed = viewport && Math.abs(viewport.scale - 1) > 0.01
  const height = !zoomed && viewport ? viewport.height : window.innerHeight
  const top = !zoomed && viewport ? viewport.offsetTop : 0
  const focused = document.activeElement === $('text')
  if (restingLayout && Math.abs(restingLayout.width - window.innerWidth) > 4) clearChatLayout()
  if (focused && !restingLayout) {
    restingLayout = { height, width: window.innerWidth }
    body.style.setProperty(
      '--header-height',
      document.querySelector('header').getBoundingClientRect().height + 'px',
    )
    body.style.setProperty('--stage-height', $('stage').getBoundingClientRect().height + 'px')
  }
  const keyboard = !!restingLayout && height < restingLayout.height - 1
  body.classList.toggle('chat-keyboard', keyboard)
  if (!focused && !keyboard) restingLayout = null
  body.style.setProperty('--room-height', height + 'px')
  body.style.setProperty('--room-top', top + 'px')
}
$('text').addEventListener('focus', updateChatViewport)
$('text').addEventListener('blur', updateChatViewport)
window.addEventListener('resize', updateChatViewport)
viewport?.addEventListener('resize', updateChatViewport)
viewport?.addEventListener('scroll', updateChatViewport)
new ResizeObserver(() => {
  if (document.body.classList.contains('chat-keyboard') || document.activeElement === $('text'))
    scrollChat()
}).observe($('messages'))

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
  const link = youtubeVideo(m.text)
  if (link) {
    const a = youtubeLink(link, link.start)
    a.textContent = a.href
    node.append(a)
  } else node.textContent = m.text
  node.className = 'bubble' + (mine ? ' mine' : '') + (pending ? ' pending' : '')
  box.append(node)
  while (box.children.length > 200) box.firstChild.remove()
  scrollChat()
}
$('compose').onsubmit = (e) => {
  e.preventDefault()
  if (!sendChat($('text').value.trim())) return
  $('text').value = ''
  $('text').focus({ preventScroll: true })
}
function sendChat(text) {
  if (!text) return false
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
  return true
}
function panel(name) {
  $('sources').hidden = name !== 'sources'
  $('player').hidden = name !== 'player'
  $('netflixWatch').hidden = name !== 'netflix'
}
function hint(text = '') {
  if ($('hint').textContent === text && $('hint').hidden === !text) return
  $('hint').textContent = text
  $('hint').hidden = !text
}
function browsing(active) {
  document.body.classList.toggle('browsing', active)
  if (active) clearChatLayout()
  else updateChatViewport()
  for (const id of ['browser', 'sample']) $(id).hidden = !active
  $('previous').hidden = !active || !apk
  $('pickFile').hidden = !active || apk || !captureElement
  $('capture').hidden = !active || apk || !navigator.mediaDevices?.getDisplayMedia
  $('stop').hidden = active
  if (!active) {
    $('startPage').hidden = true
    $('screen').hidden = false
  }
}
// This preference belongs to the current device. Changing the filter never
// reloads a playing video or changes the other room member's settings.
let filterAds = localStorage.getItem('vave.filterAds') !== 'off'
function updateAdFilter() {
  $('adFilter').setAttribute('aria-pressed', String(filterAds))
  if (apk) {
    if (nativeUrl && !youtube) commands.push(browserFilterCommand(currentPage?.url || nativeUrl))
  } else {
    navigator.serviceWorker?.controller?.postMessage({ type: 'vave-filter', enabled: filterAds })
    window.dispatchEvent(new Event('vave-filter'))
  }
}
$('adFilter').onclick = () => {
  filterAds = !filterAds
  localStorage.setItem('vave.filterAds', filterAds ? 'on' : 'off')
  updateAdFilter()
  const scope =
    apk || document.documentElement.dataset.vaveHelper === 'active'
      ? 'Known ad networks blocked.'
      : 'Known ad links blocked. Embedded sites control their own requests.'
  hint(
    filterAds
      ? scope + ' YouTube ads still play.'
      : 'Ad blocking off. Reload the site to restore blocked content.',
  )
}
window.addEventListener('storage', (e) => {
  if (e.key === 'vave.filterAds') {
    filterAds = e.newValue !== 'off'
    updateAdFilter()
  }
})
if (!apk) navigator.serviceWorker?.addEventListener('controllerchange', updateAdFilter)

function newTab(initialUrl = null) {
  cleanup()
  browsing(true)
  player()
  $('share').disabled = true
  $('url').value = ''
  if (apk && initialUrl) browse(initialUrl)
  else {
    $('screen').hidden = true
    $('startPage').hidden = false
    $('url').placeholder = 'Search or enter website'
    $('webStart').hidden = false
    $('share').hidden = true
    $('previous').hidden = true
    $('results').replaceChildren()
  }
}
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
    searchVideos(value)
    return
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
  $('webStart').hidden = true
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
  if (isNetflixSite(url)) {
    cleanup()
    return setupNetflix(url)
  }
  if (filterAds && url !== '/sample.mp4' && VaveAds.matches(new URL(url))) {
    hint('Ad network blocked. Tap the shield to turn off filtering for this device.')
    return
  }
  cleanup()
  browsing(true)
  player()
  $('share').disabled = true
  $('url').value = url === '/sample.mp4' ? '' : url
  const yt = youtubeVideo(url)
  if (yt) return openYoutube(yt)
  const vm = vimeoLink(url)
  if (vm) return openVimeo(vm)
  if (url === '/sample.mp4') return loadVideo(url)
  if (
    extraFormat(url) ||
    /\.(mp4|webm|m4v|ogv|ogg|mov|m3u8|mkv|3gp|3g2|avi|mpg|mpeg|f4v)$/i.test(new URL(url).pathname)
  )
    return loadVideo(url)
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
function loadVideo(url, format) {
  if (apk && nativeUrl) {
    nativeClose()
    video.hidden = false
  }
  preview = url
  player()
  setVideoSource(url === '/sample.mp4' && apk ? 'sample.mp4' : url, format, true)
}
function browse(url) {
  video.hidden = true
  if (apk) return nativeOpen(url)
  const frame = document.createElement('iframe')
  frame.sandbox = 'allow-scripts allow-forms allow-same-origin allow-presentation'
  frame.allow = 'autoplay; fullscreen; picture-in-picture; encrypted-media'
  frame.referrerPolicy = 'strict-origin-when-cross-origin'
  frame.src = url
  frame.title = 'In-app browser'
  $('screen').append(frame)
  websiteTools(url)
}
function playError(e) {
  if (e.name === 'NotAllowedError') {
    $('play').hidden = false
    $('sound').hidden = true
  } else if (e.name !== 'AbortError') {
    const msg = 'Playback failed: ' + (e?.message || e?.name || 'check the address or try another source') + '.'
    hint(msg)
    toast(msg)
  }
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
  acceptPreview()
  if (preview && !media && !youtube) {
    $('share').disabled = !video.videoWidth
    if (!video.videoWidth) hint('No video track was found. Choose another source.')
  }
  $('play').hidden = true
  $('sound').hidden = !media || mine()
  sync()
}
video.onerror = () => {
  if (!media && !youtube && preview) $('share').disabled = true
  if (
    canStreamSource &&
    !hlsPlayer &&
    !extraPlayer &&
    preview &&
    (!media || (mine() && media.mode === 'url'))
  ) {
    // Ordinary playback may be allowed even when capture is denied.
    canStreamSource = false
    video.removeAttribute('crossorigin')
    video.src = preview
    video.play().catch(playError)
    return
  }
  if (!youtube && !vimeo && (preview || media?.mode === 'url')) {
    sourceFailure(mediaErrorText(video.error) || 'Could not play this video.')
  } else if (video.hasAttribute('src')) {
    const msg = mediaErrorText(video.error) || 'Unable to play this source. Try another link.'
    hint(msg)
    toast(msg)
  }
}
function cleanup() {
  $('openPlayer').hidden = true
  closeVimeo()
  clearNetflix()
  clearSite()
  youtube = null
  currentPage = null
  $('stage').classList.remove('youtube')
  browsing(false)
  hint()
  preview = null
  keepPlayer = stopPending = false
  closePeer()
  stream?.getTracks().forEach((t) => t.stop())
  stream = null
  nativeClose()
  $('screen').querySelector('iframe')?.remove()
  $('youtubeFallback')?.remove()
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
  if (vimeo) {
    if (vimeo.ready && !media) send({ type: 'share', mode: 'url', url: vimeo.url })
    return
  }
  if (fileURL) return streamElement()
  if (!apk && !youtube && preview?.startsWith('https://')) return chooseSharing()
  if (preview) {
    const url = youtube ? preview + '&t=' + Math.floor(youtube.at) : preview
    return send({
      type: 'share',
      mode: 'url',
      url,
      ...(youtube ? {} : { hls: hlsSource, format: sourceFormat || undefined }),
    })
  }
  if (apk) {
    const selected = youtubeVideo(currentPage?.selected)
    if (selected) {
      // An iframe may be playing an ad. Wait for the official player to
      // confirm playback of the requested video before starting a session.
      navigate(selected.url)
      youtube.shareWhenPlaying = true
      return
    }
    const yt = youtubeVideo(currentPage?.url)
    if (yt) {
      const at = Number.isFinite(currentPage.at) ? Math.max(0, currentPage.at) : 0
      nativeClose()
      openYoutube(yt, at)
      return send({ type: 'share', mode: 'url', url: yt.url + '&t=' + Math.floor(at) })
    }
    return nativeShare()
  }
  if (!apk && sitePage && !preview) {
    const frame = $('screen').querySelector('iframe')
    if (frame && captureElement) {
      try {
        const inner = frame.contentDocument?.querySelector('video')
        if (inner && !inner.paused && !inner.ended && !inner.mediaKeys) {
          const captured = captureElement.call(inner)
          if (captured.getVideoTracks().length && captured.getAudioTracks().length)
            return startLive(captured, true)
          captured.getTracks().forEach((t) => t.stop())
        }
      } catch {}
    }
    if (pageSources.length) {
      modal(
        'Share only the video?',
        'Vave found direct video source(s) on this page. Pick one to stream just the video instead of capturing the whole website.',
        'Choose video',
        () => {
          if (!$('sourceList').children.length) offerSources(siteRequest, pageSources)
          $('sourceList').scrollIntoView?.({ block: 'nearest' })
        },
      )
      alternative('Share website area', () => capture(true))
      return
    }
    modal(
      'This site hides its video player',
      'Cross-origin websites don’t expose their inner video element to a web page, so screen capture shares the entire visible website area instead of just the video.\n\nTry Find video first to look for a direct video-only stream.',
      'Find video',
      () => showVideoOptions(),
    )
    alternative('Share website area', () => capture(true))
    return
  }
  capture(true)
}
$('capture').onclick = () => capture()
async function capture(embedded = false) {
  if (!online) return toast('Wait for your friend to reconnect.')
  if (!navigator.mediaDevices?.getDisplayMedia)
    return toast('This browser cannot capture tabs. Try a direct video link.')
  const generation = sourceGeneration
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
    if (generation !== sourceGeneration || media || stream) {
      source.getTracks().forEach((t) => t.stop())
      return
    }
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
      stream ||
      generation !== sourceGeneration ||
      !online ||
      !source.getAudioTracks().length ||
      source.getVideoTracks()[0]?.getSettings().displaySurface !== 'browser'
    ) {
      source.getTracks().forEach((t) => t.stop())
      return toast('Choose a video tab with “Share tab audio” enabled.')
    }
    startLive(source, embedded)
  } catch (e) {
    if (e.name !== 'NotAllowedError') toast('Tab capture failed. Try a direct video link.')
  }
}
function startLive(source, keepCurrentPlayer) {
  if (stream || media || !online || !send({ type: 'share', mode: 'live' })) {
    source.getTracks().forEach((t) => t.stop())
    return toast('Wait for your friend to reconnect.')
  }
  keepPlayer = keepCurrentPlayer
  stream = source
  stream.getTracks().forEach(
    (track) =>
      (track.onended = () => {
        if (stream === source && !stopPending) stop()
      }),
  )
  $('share').disabled = true
}
function changeMedia(next) {
  if (!next || next.owner !== session.id || next.mode === 'netflix') cleanup()
  media = next
  if (!media) return
  if (!youtube || media.mode === 'live') hint()
  if (dialog.open && !mine()) dialog.close()
  $('siteTools').hidden = true
  placeShareButton()
  cancelDiscovery()
  browsing(false)
  keepAwake()
  if (media.mode === 'netflix') return showNetflix()
  player()
  if (media.mode === 'url') {
    if (filterAds && media.url !== '/sample.mp4' && VaveAds.matches(new URL(media.url))) {
      hint('This shared link is on a blocked ad network. Stop sharing to choose another source.')
      return
    }
    const vm = vimeoLink(media.url)
    if (vm) {
      $('sound').hidden = true
      if (!vimeo) openVimeo(vm)
      else if (mine()) sync()
      else follow(media)
      return
    }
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
        loadVideo(media.url, media.format || (media.hls && 'hls'))
        video.currentTime = media.at
        if (!media.playing) video.pause()
      }
      sync()
    } else {
      video.controls = false
      setVideoSource(
        apk && media.url === '/sample.mp4' ? 'sample.mp4' : media.url,
        media.format || (media.hls && 'hls'),
        false,
      )
      follow(media)
    }
  } else if (mine()) {
    if (nativeUrl || keepPlayer) return
    if (!stream) return stop()
    $('screen').querySelector('iframe')?.remove()
    releaseSource()
    preview = youtube = null
    $('stage').classList.remove('youtube')
    video.removeAttribute('src')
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
  if (vimeo) {
    if (mine() && vimeo.ready && !stopPending)
      send({ type: 'sync', session: media.session, at: vimeo.at, playing: vimeo.playing })
    return
  }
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
  if (vimeo) return followVimeo(target, state.playing)
  if (youtube) return followYoutube(target, state.playing)
  if (video.readyState < 1) return
  const diff = target - video.currentTime
  if (Math.abs(diff) > 0.7 || (!state.playing && Math.abs(diff) > 0.05)) video.currentTime = target
  video.playbackRate = Math.abs(diff) < 0.09 || Math.abs(diff) > 0.7 ? 1 : 1 + Math.sign(diff) * 0.04
  if (!state.playing) video.pause()
  else if (video.paused && $('play').hidden) video.play().catch(playError)
}
video.onloadeddata = acceptPreview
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
    if (media?.mode === 'netflix' && session && Date.now() - lastPong > 23000) return openSocket()
    ping()
    sync()
  }
})
// The Android host polls only the bundled shell. No privileged API is installed in websites.
let nativeUrl = '',
  commands = [],
  nativeNetSources = [],
  nativeDomSources = [],
  lastMediaCheck = 0
function browserFilterCommand(url) {
  const youtubeSite = /(^|\.)youtube(?:-nocookie)?\.com$|(^|\.)youtu\.be$/.test(new URL(url).hostname)
  return filterAds && !youtubeSite ? 'F1' : 'F0'
}
function nativeOpen(url) {
  // Replace the current document directly so Back skips intermediate blank pages.
  commands = commands.filter((command) => command !== 'Uabout:blank' && command !== 'H0')
  nativeUrl = url
  sitePage = url
  nativeNetSources = []
  nativeDomSources = []
  pageSources = []
  lastCheck = 0
  lastMediaCheck = Date.now()
  $('openSite').hidden = true
  $('siteTools').hidden = false
  $('siteHome').hidden = false
  $('findVideo').textContent = 'Find video'
  $('share').hidden = false
  $('share').disabled = true
  placeShareButton()
  nativeResize()
  commands.push(browserFilterCommand(url), 'U' + url)
}
function refreshNativeSources() {
  if (!apk || !nativeUrl || media) return
  const seen = new Map()
  for (const item of [...nativeNetSources, ...nativeDomSources]) {
    const clean = usableSource(item?.url)
    if (!clean || clean === nativeUrl || isNetflixSite(clean) || failedSources.has(clean)) continue
    const fmt = item.format || extraFormat(clean)
    if (!seen.has(clean) || (fmt && !seen.get(clean))) seen.set(clean, fmt)
    if (seen.size >= 8) break
  }
  const merged = [...seen.entries()].map(([url, format]) => ({ url, format }))
  if (merged.length === pageSources.length && merged.every((m, i) => m.url === pageSources[i]?.url)) return
  pageSources = merged
  $('siteTools').hidden = false
  $('openSite').hidden = true
  $('siteHome').hidden = false
  $('share').hidden = false
  placeShareButton()
  if (!merged.length) {
    $('findVideo').textContent = 'Find video'
    $('sourceList').replaceChildren()
    return
  }
  $('findVideo').textContent = 'Videos (' + merged.length + ')'
}
window.vaveNativeMedia = (items) => {
  if (!apk || !nativeUrl || media || !Array.isArray(items)) return
  nativeNetSources = items.filter((item) => item && typeof item.url === 'string')
  refreshNativeSources()
}
function nativeResize() {
  if (!nativeUrl || dialog.open) return
  const r = $('screen').getBoundingClientRect()
  // The overlay is a sibling of the shell WebView. Discard stale keyboard
  // animation frames so its position cannot lag behind the HTML layout.
  commands = commands.filter((c) => c[0] !== 'T' && c[0] !== 'H')
  const top = r.top - (viewport?.offsetTop || 0)
  commands.push('T' + Math.round(top * devicePixelRatio), 'H' + Math.round(r.height * devicePixelRatio))
}
function nativeClose() {
  if (nativeUrl) commands = ['H0', 'Uabout:blank']
  else if (apk) commands = commands.filter((command) => !command.startsWith('C'))
  nativeUrl = ''
  nativeNetSources = []
  nativeDomSources = []
}
function nativeSignal(data) {
  commands.push('Jwindow.__vave?.signal(' + JSON.stringify(data) + ')')
}
// Both the indicator and Share must select the same visible video. Only
// inspect frames and open shadow roots that the browser allows this page to access.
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
      if (frame.clientWidth && frame.clientHeight) {
        try {
          if (frame.contentDocument) inspect(frame.contentDocument, depth + 1)
        } catch {}
      }
    }
    let checked = 0
    for (const el of root.querySelectorAll('*')) {
      if (checked > 250) break
      if (el.shadowRoot) {
        checked++
        inspect(el.shadowRoot, depth + 1)
      }
    }
  }
  inspect(document, 0)
  return candidates.sort((a, b) => b.area - a.area)[0]?.v
}
function nativeShare() {
  // Runs inside the selected page. Only its playing video element is captured.
  function start(servers, v) {
    if (!v) return 'play'
    const direct =
      typeof v.currentSrc === 'string' && v.currentSrc.startsWith('https://') && !v.mediaKeys
        ? v.currentSrc
        : ''
    try {
      if (v.mediaKeys) return 'blocked'
      const captureFn = v.captureStream || v.mozCaptureStream
      if (!captureFn) return direct ? 'link:' + direct : 'blocked'
      const s = captureFn.call(v)
      const hasVideo = s.getVideoTracks().length > 0
      const hasAudio = s.getAudioTracks().length > 0
      if (!hasVideo) {
        s.getTracks().forEach((t) => t.stop())
        return direct ? 'link:' + direct : 'blocked'
      }
      // Keep the stream's source alive in the player after dismissing browser navigation.
      const focus =
        ';position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;background:black!important;z-index:2147483647!important'
      try {
        for (
          let frame = v.ownerDocument.defaultView.frameElement;
          frame;
          frame = frame.ownerDocument.defaultView.frameElement
        )
          frame.style.cssText += focus
      } catch {}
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
      return hasAudio ? 'live' : 'live-muted'
    } catch {
      return direct ? 'link:' + direct : 'blocked'
    }
  }
  $('share').disabled = true
  commands.push(
    'J(' + start.toString() + ')(' + JSON.stringify(ice) + ',(' + playingVideo.toString() + ')())',
  )
}
// This runs inside the site. Only inspect public frame URLs, declared video
// sources and the selected Google result. Cross-origin frames stay inaccessible.
function inspectPage(v, parseYoutube) {
  const google =
    /(^|\.)google\.(com|co\.in|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/.test(location.hostname) &&
    location.pathname === '/search'
  const direct = parseYoutube(location.href)
  const candidates = new Map()
  const players = []
  const media = new Map()
  function add(value) {
    const yt = parseYoutube(value)
    if (yt) candidates.set(yt.id, yt.url)
  }
  function addMedia(raw, base = location.href) {
    if (typeof raw !== 'string' || !raw.trim() || media.size >= 8) return
    try {
      const u = new URL(raw, base)
      if (u.protocol === 'https:' && !u.username && !u.password && u.href !== location.href) {
        const p = u.pathname.toLowerCase()
        const format = /\.m3u8$/.test(p)
          ? 'hls'
          : /\.mpd$/.test(p)
            ? 'dash'
            : /\.flv$/.test(p)
              ? 'flv'
              : /\.(?:m2ts|mts)$/.test(p)
                ? 'mpegts'
                : ''
        media.set(u.href, { url: u.href, format })
      }
    } catch {}
  }
  function vimeoEmbed(raw) {
    try {
      const u = new URL(raw, location.href)
      if (u.protocol !== 'https:' || u.searchParams.has('h')) return null
      const m =
        u.hostname === 'player.vimeo.com'
          ? /^\/video\/(\d{1,13})\/?$/.exec(u.pathname)
          : /^(?:www\.)?vimeo\.com$/.test(u.hostname) && /^\/(\d{1,13})\/?$/.exec(u.pathname)
      return m ? 'https://player.vimeo.com/video/' + m[1] : null
    } catch {
      return null
    }
  }
  function visible(el) {
    const r = el.getBoundingClientRect()
    const w = Math.min(innerWidth, r.right) - Math.max(0, r.left)
    const h = Math.min(innerHeight, r.bottom) - Math.max(0, r.top)
    if (w < 20 || h < 12) return false
    const styles = getComputedStyle(el)
    if (styles.visibility === 'hidden' || styles.opacity === '0') return false
    const hit = document.elementFromPoint(Math.max(0, r.left) + w / 2, Math.max(0, r.top) + h / 2)
    return hit && el.contains(hit)
  }
  if (!direct && !google) {
    for (const el of document.querySelectorAll(
      'video[src],video[data-src],video source[src],video source[data-src],[data-hls],[data-dash],[data-video-src],[data-video-url]',
    )) {
      addMedia(
        el.currentSrc ||
          el.getAttribute('src') ||
          el.dataset.src ||
          el.dataset.hls ||
          el.dataset.dash ||
          el.dataset.videoSrc ||
          el.dataset.videoUrl,
      )
    }
    for (const el of document.querySelectorAll('meta[property^="og:video"],meta[name="twitter:player:stream"]')) {
      addMedia(el.getAttribute('content'))
    }
  }
  if (v?.currentSrc) addMedia(v.currentSrc)
  if (!direct) {
    for (const frame of document.querySelectorAll('iframe[src]')) {
      if (frame.clientWidth < 160 || frame.clientHeight < 90 || !visible(frame)) continue
      add(frame.src)
      const vm = vimeoEmbed(frame.src)
      if (vm) addMedia(vm)
      let sameOrigin = false
      try {
        sameOrigin = !!frame.contentDocument
      } catch {}
      if (
        !v &&
        !google &&
        !sameOrigin &&
        frame.src.startsWith('https://') &&
        !/doubleclick|googlesyndication|adservice|amazon-adsystem|recaptcha|hcaptcha|turnstile/i.test(
          frame.src,
        ) &&
        (frame.allowFullscreen ||
          vm ||
          /player|video|embed|picture-in-picture|stream|watch/i.test(
            [frame.src, frame.title, frame.allow].join(' '),
          ))
      ) {
        const r = frame.getBoundingClientRect()
        players.push({ url: vm || frame.src, area: r.width * r.height })
      }
    }
  }
  players.sort((a, b) => b.area - a.area)
  let preview = false
  if (google) {
    const hash = new URLSearchParams(location.hash.slice(1))
    const query = new URLSearchParams(location.search)
    for (const params of [hash, query]) {
      const descriptor = params.get('vld') || ''
      const id = /(?:^|,)vid:([\w-]{11})(?:,|$)/.exec(descriptor)?.[1]
      if (id || params.get('fpstate') === 'ive') preview = true
      if (
        id &&
        (document.querySelector('a[href*="youtube.com/"],a[href*="youtu.be/"]') ||
          /youtube/i.test(document.body?.innerText.slice(0, 3000) || ''))
      ) {
        add('https://www.youtube.com/watch?v=' + id)
      }
    }
    for (const link of document.querySelectorAll('a[href],button,[role=button]')) {
      if (
        !/^visit(?: site)?$/i.test((link.getAttribute('aria-label') || link.textContent).trim()) ||
        !visible(link)
      )
        continue
      preview = true
      if (!link.href) continue
      const dest = new URL(link.href, location.href)
      if (dest.origin === location.origin && dest.pathname === '/url')
        add(dest.searchParams.get('url') || dest.searchParams.get('q'))
      else add(dest.href)
    }
  }
  const ad = !!document.querySelector('.html5-video-player.ad-showing,.html5-video-player.ad-interrupting')
  const directUrl =
    v && !ad && !v.mediaKeys && typeof v.currentSrc === 'string' && v.currentSrc.startsWith('https://')
      ? v.currentSrc
      : null
  return {
    kind: 'page',
    url: location.href,
    playing: !!v && !ad,
    protected: !!v?.mediaKeys,
    at: ad ? 0 : v?.currentTime || 0,
    directUrl,
    selected: candidates.size === 1 ? candidates.values().next().value : null,
    playerFrame: players[0]?.url || null,
    searchPreview: google && (preview || candidates.size > 0 || !!v),
    ad,
    media: [...media.values()],
  }
}
let currentPage = null,
  lastCheck = 0
$('openPlayer').onclick = () => {
  const url = currentPage?.playerFrame
  if (apk && nativeUrl && !media && url && !$('openPlayer').hidden) navigate(url)
}
window.hostPoll = () => {
  if (commands.length) return commands.shift()
  if (apk && media?.mode === 'netflix') return nativePartyPoll()
  if (!nativeUrl) return ''
  if (youtube) return 'Jwindow.vaveYT?.read()'
  if (mine()) return 'Jwindow.__vave?JSON.stringify(window.__vave.q.splice(0)):"gone"'
  if (Date.now() - lastMediaCheck > 1200) {
    lastMediaCheck = Date.now()
    return 'S1'
  }
  if (Date.now() - lastCheck < 400) return ''
  lastCheck = Date.now()
  return (
    'J(' + inspectPage.toString() + ')((' + playingVideo.toString() + ')(),' + youtubeVideo.toString() + ')'
  )
}
window.hostReply = (value) => {
  if (!nativeUrl) return
  if (youtube) {
    readYoutube(value)
    return
  }
  if (value?.kind === 'page' && !media) {
    $('openPlayer').hidden = true
    $('share').hidden = false
    if (typeof value.url !== 'string' || !value.url.startsWith('https://')) {
      currentPage = null
      $('share').disabled = true
      return
    }
    const playerFrame = usableSource(value.playerFrame)
    if (Array.isArray(value.media)) {
      nativeDomSources = value.media.filter((item) => item && typeof item.url === 'string')
      refreshNativeSources()
    }
    if (
      currentPage?.selected !== value.selected ||
      currentPage?.playerFrame !== playerFrame ||
      currentPage?.searchPreview !== value.searchPreview ||
      currentPage?.ad !== value.ad ||
      currentPage?.url !== value.url ||
      currentPage?.playing !== value.playing ||
      currentPage?.protected !== value.protected
    )
      hint()
    currentPage = { ...value, playerFrame }
    if (document.activeElement !== $('url')) $('url').value = value.url
    if (youtubeVideo(value.selected)) {
      $('share').disabled = false
      hint('Share the selected YouTube video from the beginning.')
      return
    }
    if (value.searchPreview || value.ad) {
      $('share').disabled = true
      hint(
        value.ad
          ? 'Wait for the video to start after the ad.'
          : 'Tap Visit to open the video, or paste its YouTube link above.',
      )
      return
    }
    const blocked = value.protected && !youtubeVideo(value.url)
    $('share').hidden = false
    $('share').disabled = !value.playing || blocked
    placeShareButton()
    if (blocked) hint('This player uses protected media and cannot be shared.')
    else if (!value.playing && currentPage.playerFrame && !isNetflixSite(currentPage.playerFrame)) {
      $('openPlayer').hidden = false
      hint(
        'Open the player from ' +
          new URL(currentPage.playerFrame).hostname +
          ' to play it here before sharing.',
      )
    } else if (!value.playing && pageSources.length) {
      hint('Play the video or tap Videos to pick a detected stream.')
    }
    return
  }
  if ((value === 'live' || value === 'live-muted') && !media) {
    hint(value === 'live-muted' ? 'Sharing video (no audio track detected).' : '')
    send({ type: 'share', mode: 'live' })
  }
  if (typeof value === 'string' && value.startsWith('link:') && !media) {
    const clean = usableSource(value.slice(5))
    if (clean) {
      const fmt = extraFormat(clean)
      $('share').disabled = false
      modal(
        'Share this video link?',
        'Direct capture was blocked by the site, so Vave can share the synchronized video link instead. Both devices need access to it.',
        'Share link',
        () => {
          if (media) return
          send({ type: 'share', mode: 'url', url: clean, hls: fmt === 'hls', format: fmt || undefined })
        },
      )
      return
    }
    hint('This player does not allow video and audio capture.')
  }
  if (value === 'play') hint('Start a video on this page first, or tap Videos if one was detected.')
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
initSiteVideo()
initNetflix()
initBrowser()
initVoice()
updateAdFilter()
draw()
if (session) openSocket()
else if (location.hash.length === 7) $('code').value = location.hash.slice(1)
if (!apk && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {})
