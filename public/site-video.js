// Only the original site is contacted during automatic discovery. Access
// through the Vave server is a separate, explicit choice for public URLs.
let sitePage, fileURL, localCheck, sourceTimer
let siteRequest = 0
let pageSources = []
let hlsPlayer,
  hlsLibrary,
  hlsSource = false,
  canStreamSource = false
let sourceGeneration = 0
const captureElement =
  HTMLVideoElement.prototype.captureStream || HTMLVideoElement.prototype.mozCaptureStream

function cancelDiscovery() {
  siteRequest++
  clearTimeout(sourceTimer)
  localCheck?.abort()
  $('findVideo').disabled = false
  $('sourceList').replaceChildren()
}
function releaseSource() {
  sourceGeneration++
  const active = hlsPlayer
  hlsPlayer = null
  active?.destroy()
  hlsSource = canStreamSource = false
  video.removeAttribute('crossorigin')
}
function clearSite() {
  cancelDiscovery()
  releaseSource()
  sitePage = null
  pageSources = []
  if (fileURL) URL.revokeObjectURL(fileURL)
  fileURL = null
  $('siteTools').hidden = true
  $('openSite').removeAttribute('href')
  $('fileInput').value = ''
}

function websiteTools(url) {
  sitePage = url
  $('siteTools').hidden = false
  $('findVideo').textContent = 'Find video'
  $('openSite').href = url
  $('sample').hidden = true
  const crop = !!navigator.mediaDevices?.getDisplayMedia && !!window.CropTarget
  $('share').hidden = !crop
  $('share').disabled = !crop
  findVideo()
}
function usableSource(raw, base) {
  if (!raw || typeof raw !== 'string' || !raw.trim()) return
  try {
    const u = new URL(raw, base)
    if (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      u.href.length <= 8192 &&
      (!filterAds || !VaveAds.matches(u))
    )
      return u.href
  } catch {}
}

async function localSources(url, signal) {
  const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal })
  const type = response.headers.get('content-type')?.toLowerCase() || ''
  if (!response.ok || !/^(text\/html|application\/xhtml\+xml)/.test(type)) {
    response.body?.cancel().catch(() => {})
    if (response.ok && /^(video\/|application\/(vnd\.apple\.mpegurl|x-mpegurl))/.test(type))
      return [{ url: response.url, hls: type.includes('mpegurl') }]
    return []
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let html = '',
    left = 512 * 1024
  try {
    while (left > 0) {
      const { value, done } = await reader.read()
      if (done) break
      html += decoder.decode(value.subarray(0, left), { stream: true })
      left -= value.byteLength
    }
  } finally {
    reader.cancel().catch(() => {})
  }
  // Template content remains inert. Never attach site markup to Vave.
  const template = document.createElement('template')
  template.innerHTML = html + decoder.decode()
  const root = template.content
  const base =
    usableSource(root.querySelector('base[href]')?.getAttribute('href'), response.url) || response.url
  const candidates = []
  function add(raw, mime = '') {
    if (typeof mime !== 'string') mime = ''
    const source = usableSource(raw, base)
    if (source && !/^audio\//i.test(mime)) candidates.push({ url: source, hls: /mpegurl/i.test(mime) })
  }
  for (const el of root.querySelectorAll(
    'video[src],video[data-src],video source[src],video source[data-src],meta[property^="og:video"],meta[name="twitter:player:stream"],meta[itemprop="contentUrl"],link[as="video"]',
  )) {
    if (
      el.matches('meta[property]') &&
      !/^og:video(?::secure_url|:url)?$/.test(el.getAttribute('property'))
    )
      continue
    add(
      el.getAttribute('src') || el.dataset.src || el.getAttribute('content') || el.getAttribute('href'),
      el.type,
    )
  }
  const scripts = root.querySelectorAll(
    'script[type="application/ld+json"],script[type="application/json"]',
  )
  if (scripts.length) {
    const { readVideoData } = await import('./video-data.js')
    for (const script of scripts) readVideoData(script.textContent, add)
  }
  return candidates
}
function offerSources(id, sources) {
  if (id !== siteRequest || !sitePage || media) return
  cancelDiscovery()
  const links = new Map()
  for (const source of sources) {
    const url = usableSource(source.url)
    if (url) links.set(url, !!source.hls || !!links.get(url))
    if (links.size === 6) break
  }
  if (!links.size) {
    pageSources = []
    $('findVideo').textContent = 'Find video'
    hint(
      navigator.mediaDevices?.getDisplayMedia
        ? 'No public video found. Open the site, play it there, then return and use Share tab with audio.'
        : captureElement
          ? 'No public video found. Try a direct video link or choose a saved video with Local file.'
          : 'No public video found. Try a direct MP4 link or use Share tab in desktop Chrome.',
    )
    return
  }
  pageSources = sources
  $('findVideo').textContent = 'Videos (' + links.size + ')'
  hint('Choose a video to preview before sharing.')
  let index = 0
  for (const [url, hls] of links) {
    const source = new URL(url)
    const button = document.createElement('button')
    button.textContent =
      ++index + '. ' + source.hostname + ' / ' + (source.pathname.split('/').pop() || 'Video')
    button.onclick = () => previewSource(url, hls)
    $('sourceList').append(button)
  }
}
function previewSource(url, hls = false) {
  cancelDiscovery()
  $('screen').querySelector('iframe')?.remove()
  video.hidden = false
  $('share').hidden = false
  $('share').disabled = true
  $('sample').hidden = true
  $('play').hidden = true
  const yt = youtubeVideo(url)
  if (yt) {
    clearSite()
    video.pause()
    video.removeAttribute('src')
    video.load()
    openYoutube(yt)
    return
  }
  hint('Play the video, then tap Share video to choose how to share.')
  loadVideo(url, hls)
}
function alternative(label, fn) {
  const button = document.createElement('button')
  button.className = 'secondary'
  button.textContent = label
  button.onclick = () => {
    dialog.close()
    fn()
  }
  $('details').append(button)
}
async function findVideo() {
  if (!sitePage || media) return
  cancelDiscovery()
  const id = siteRequest
  const url = sitePage
  $('findVideo').disabled = true
  hint('Checking for video on this device…')
  const controller = (localCheck = new AbortController())
  const cancel = setTimeout(() => controller.abort(), 4500)
  let sources = []
  try {
    sources = await localSources(url, controller.signal)
  } catch {}
  clearTimeout(cancel)
  if (id !== siteRequest) return
  if (sources.length) return offerSources(id, sources)
  $('findVideo').disabled = false
  hint(
    $('share').hidden
      ? 'Only seeing a thumbnail? Tap Find video to check a public page or try the address as a video.'
      : 'Play the video and share this tab with audio. If playback fails, tap Find video.',
  )
}
function showVideoOptions() {
  if (!sitePage || media) return
  const url = sitePage
  const id = siteRequest
  if (pageSources.length) {
    if ($('sourceList').children.length) {
      $('sourceList').replaceChildren()
      hint('Tap Videos to choose a source.')
    } else offerSources(id, pageSources)
    return
  }
  modal(
    'Check a public page?',
    'Vave can send this page address to your room server to look for video links. Only use this for public pages without private tokens. No login cookies are sent.',
    'Check public page',
    () => {
      if (id !== siteRequest || media) return
      const page = new URL(url)
      page.hash = ''
      if (!send({ type: 'find-video', url: page.href, id }))
        return hint('Reconnect to your room and try again.')
      $('findVideo').disabled = true
      hint('Looking for video links published by the site…')
      sourceTimer = setTimeout(() => offerSources(id, []), 9000)
    },
  )
  alternative('Try address as video instead', () => {
    if (id === siteRequest) previewSource(url)
  })
}

function initSiteVideo() {
  $('findVideo').onclick = showVideoOptions
  $('pickFile').onclick = () => $('fileInput').click()
  $('fileInput').onchange = () => {
    const file = $('fileInput').files[0]
    if (!file || media) return
    cleanup()
    browsing(true)
    player()
    $('sample').hidden = true
    $('share').disabled = true
    $('url').value = ''
    fileURL = URL.createObjectURL(file)
    hint('Preview your video, then share. Only the playing audio and video are streamed.')
    loadVideo(fileURL)
  }
}

// Prefer native HLS. Only load the self-hosted decoder on browsers that need it.
function loadHlsLibrary() {
  if (!hlsLibrary)
    hlsLibrary = new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = '/hls.js'
      script.onload = () => resolve(window.Hls)
      script.onerror = () => {
        hlsLibrary = null
        reject(Error('Cannot load HLS player'))
      }
      document.head.append(script)
    })
  return hlsLibrary
}
async function setVideoSource(url, hls, play) {
  releaseSource()
  const generation = sourceGeneration
  hlsSource = hls || /\.m3u8(?:$|[?#])/i.test(url)
  // Request CORS permission for WebRTC capture on the sharing device.
  canStreamSource = !!(captureElement && play && !apk && /^https:/.test(url))
  if (canStreamSource) video.crossOrigin = 'anonymous'
  if (hlsSource && !apk && !video.canPlayType('application/vnd.apple.mpegurl')) {
    video.pause()
    video.removeAttribute('src')
    video.load()
    try {
      const Hls = await loadHlsLibrary()
      if (generation !== sourceGeneration) return
      if (!Hls.isSupported()) throw Error()
      const player = (hlsPlayer = new Hls({ maxBufferLength: 20 }))
      player.on(Hls.Events.ERROR, (_, error) => {
        if (!error.fatal || player !== hlsPlayer) return
        releaseSource()
        $('share').disabled = true
        hint(
          'This stream stopped or the site blocked playback. Try another source or share the original tab.',
        )
      })
      player.on(Hls.Events.MANIFEST_PARSED, () => {
        if (player === hlsPlayer && play) video.play().catch(playError)
      })
      player.loadSource(url)
      player.attachMedia(video)
      return
    } catch {
      if (generation !== sourceGeneration) return
      hint('HLS playback is unavailable. Try a direct MP4 link or share the original tab.')
      return
    }
  }
  // The error event can start the playback-only retry before the original
  // play promise rejects. Suppress that stale error during the retry.
  const requestedCapture = canStreamSource
  video.src = url
  if (play)
    video.play().catch((e) => {
      if (generation === sourceGeneration && (!requestedCapture || e.name === 'NotAllowedError'))
        playError(e)
    })
}
function chooseSharing() {
  const url = preview,
    generation = sourceGeneration
  const shareLink = () => {
    if (media || generation !== sourceGeneration) return
    if (!online || !send({ type: 'share', mode: 'url', url, hls: hlsSource }))
      toast('Reconnect to share your video.')
  }
  const notice =
    'Share link sends the full media address to your friend and room server. Use it only for public videos.'
  if (video.mediaKeys) return hint('This player uses protected media and cannot be shared.')
  if (!canStreamSource) return modal('Share a synchronized link?', notice, 'Share link', shareLink)
  modal(
    'Share this video?',
    'Stream live sends the playing video and audio without sending its address. Keep Vave open.\n\n' +
      notice,
    'Stream live',
    () => {
      if (!media && generation === sourceGeneration) streamElement()
    },
  )
  alternative('Share link', shareLink)
}
function streamElement() {
  if (video.paused || video.ended || video.mediaKeys)
    return hint('Start an unprotected video with audio before sharing.')
  try {
    const source = captureElement.call(video)
    if (!source.getVideoTracks().length || !source.getAudioTracks().length) {
      source.getTracks().forEach((t) => t.stop())
      return hint('Start a video with an audio track before sharing.')
    }
    startLive(source, true)
  } catch {
    hint('Live capture is unavailable for this video. Try a public link or Share tab.')
  }
}
