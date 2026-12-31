// Only the original site is contacted during automatic discovery. Access
// through the Vave server is a separate, explicit choice for public URLs.
let sitePage, fileURL, localCheck, sourceTimer
let siteRequest = 0
let pageSources = []
let hlsPlayer,
  hlsSource = false,
  canStreamSource = false
let extraPlayer, sourceFormat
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
  const previous = extraPlayer
  extraPlayer = sourceFormat = null
  previous?.destroy()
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
  const { readVideoData, mediaInfo } = await import('./video-data.js')
  const type = response.headers.get('content-type')?.toLowerCase() || ''
  if (!response.ok || !/^(text\/html|application\/xhtml\+xml)/.test(type)) {
    response.body?.cancel().catch(() => {})
    const direct = mediaInfo(response.url, type)
    if (response.ok && (/^video\//.test(type) || direct.format || direct.hls)) return [direct]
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
    const item = mediaInfo(source, mime)
    if (source && (!/^audio\//i.test(mime) || item.hls)) candidates.push(item)
  }
  for (const el of root.querySelectorAll(
    'video[src],video[data-src],video[data-lazy-src],video source[src],video source[data-src],video source[data-lazy-src],meta[property^="og:video"],meta[name="twitter:player:stream"],meta[itemprop="contentUrl"],link[as="video"]',
  )) {
    if (
      el.matches('meta[property]') &&
      !/^og:video(?::secure_url|:url)?$/.test(el.getAttribute('property'))
    )
      continue
    add(
      el.getAttribute('src') ||
        el.dataset.src ||
        el.dataset.lazySrc ||
        el.getAttribute('content') ||
        el.getAttribute('href'),
      el.type,
    )
  }
  for (const el of root.querySelectorAll(
    '[data-setup],[data-sources],[data-video-src],[data-video-url],[data-hls],[data-dash]',
  )) {
    const data = el.dataset
    if (data.setup) readVideoData(data.setup, add)
    if (data.sources) readVideoData('{"sources":' + data.sources + '}', add)
    add(data.hls, 'hls')
    add(data.dash, 'dash')
    add(data.videoSrc || data.videoUrl)
  }
  const scripts = root.querySelectorAll(
    'script[type="application/ld+json"],script[type="application/json"]',
  )
  if (scripts.length) {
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
    if (url) links.set(url, source.format || (source.hls && 'hls') || links.get(url) || extraFormat(url))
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
  for (const [url, format] of links) {
    const source = new URL(url)
    const button = document.createElement('button')
    button.textContent =
      ++index +
      '. ' +
      (format ? format.toUpperCase() + ' · ' : '') +
      source.hostname +
      ' / ' +
      (source.pathname.split('/').pop() || 'Video')
    button.onclick = () => previewSource(url, format)
    $('sourceList').append(button)
  }
}
async function previewSource(url, format) {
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
  // A page can publish a bare link with no type. Inspect the selected
  // resource only and cancel the response body before loading the player.
  if (!format && !extraFormat(url) && !/\.[a-z0-9]{2,5}$/i.test(new URL(url).pathname)) {
    const id = siteRequest
    const controller = (localCheck = new AbortController())
    const timer = setTimeout(() => controller.abort(), 3000)
    try {
      const { mediaInfo } = await import('./video-data.js')
      const response = await fetch(url, {
        signal: controller.signal,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      })
      response.body?.cancel().catch(() => {})
      if (response.ok) {
        const info = mediaInfo(response.url, response.headers.get('content-type'))
        format = info.format || (info.hls && 'hls') || extraFormat(response.url)
      }
    } catch {
    } finally {
      clearTimeout(timer)
    }
    if (id !== siteRequest || media) return
  }
  hint('Play the video, then tap Share video to choose how to share.')
  loadVideo(url, format)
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
    loadVideo(fileURL, extraFormat(file.name))
  }
}

function extraFormat(url) {
  const path = url.split(/[?#]/)[0]
  if (/\.m3u8$/i.test(path)) return 'hls'
  if (/\.mpd$/i.test(path)) return 'dash'
  if (/\.(ts|m2ts|mts)$/i.test(path)) return 'mpegts'
  if (/\.flv$/i.test(path)) return 'flv'
}
const playerLibraries = new Map()
function loadPlayerLibrary(name) {
  if (!playerLibraries.has(name))
    playerLibraries.set(
      name,
      new Promise((resolve, reject) => {
        const script = document.createElement('script')
        script.src = '/' + name + '.js'
        script.onload = () =>
          resolve(name === 'dash' ? window.dashjs : name === 'hls' ? window.Hls : window.mpegts)
        script.onerror = () => {
          playerLibraries.delete(name)
          reject(Error('Player unavailable'))
        }
        document.head.append(script)
      }),
    )
  return playerLibraries.get(name)
}

function sourceFailure() {
  $('share').disabled = true
  $('play').hidden = true
  const next =
    pageSources.length > 1
      ? 'Tap Videos for another source.'
      : navigator.mediaDevices?.getDisplayMedia
        ? 'Play it on the original site and use Share tab with audio.'
        : 'Try a public MP4 or use Share tab in desktop Chrome.'
  hint('The site may restrict access or this device may lack the codec. ' + next)
}

async function playExtra(url, format, play, generation) {
  video.pause()
  video.removeAttribute('src')
  video.load()
  const fail = () => {
    if (generation !== sourceGeneration) return
    releaseSource()
    sourceFailure()
  }
  try {
    const library = await loadPlayerLibrary(format === 'dash' ? 'dash' : 'mpegts')
    if (generation !== sourceGeneration) return
    if (format === 'dash') {
      const player = library.MediaPlayer().create()
      extraPlayer = { destroy: () => player.destroy() }
      player.on(library.MediaPlayer.events.ERROR, fail)
      player.on(library.MediaPlayer.events.STREAM_INITIALIZED, () => {
        if (generation === sourceGeneration && play && video.paused) video.play().catch(playError)
      })
      player.initialize(video, url, false)
    } else {
      const player = library.createPlayer({ type: format, url }, { enableWorker: false })
      extraPlayer = player
      player.on(library.Events.ERROR, fail)
      player.attachMediaElement(video)
      player.load()
      if (play) video.play().catch(playError)
    }
  } catch {
    fail()
  }
}

// Prefer native HLS. Only load the self-hosted decoder on browsers that need it.
async function setVideoSource(url, format, play) {
  releaseSource()
  const generation = sourceGeneration
  const selected = format || extraFormat(url)
  hlsSource = selected === 'hls'
  sourceFormat = hlsSource ? undefined : selected
  // Request CORS permission for WebRTC capture on the sharing device.
  canStreamSource = !!(captureElement && play && !apk && /^https:/.test(url))
  if (canStreamSource) video.crossOrigin = 'anonymous'
  if (sourceFormat && !apk) return playExtra(url, sourceFormat, play, generation)
  if (hlsSource && !apk && !video.canPlayType('application/vnd.apple.mpegurl')) {
    video.pause()
    video.removeAttribute('src')
    video.load()
    try {
      const Hls = await loadPlayerLibrary('hls')
      if (generation !== sourceGeneration) return
      if (!Hls.isSupported()) throw Error()
      const player = (hlsPlayer = new Hls({ maxBufferLength: 20 }))
      player.on(Hls.Events.ERROR, (_, error) => {
        if (!error.fatal || player !== hlsPlayer) return
        releaseSource()
        sourceFailure()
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
    if (
      !online ||
      !send({ type: 'share', mode: 'url', url, hls: hlsSource, format: sourceFormat || undefined })
    )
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
      if (!media && generation === sourceGeneration)
        streamElement(() =>
          modal(
            'Live capture unavailable',
            'Your browser could not capture both video and audio. ' + notice,
            'Share link',
            shareLink,
          ),
        )
    },
  )
  alternative('Share link', shareLink)
}
function streamElement(fallback) {
  if (video.paused || video.ended || video.mediaKeys)
    return hint('Start an unprotected video with audio before sharing.')
  try {
    const source = captureElement.call(video)
    if (!source.getVideoTracks().length || !source.getAudioTracks().length) {
      source.getTracks().forEach((t) => t.stop())
      if (fallback) return fallback()
      return hint('Start a video with an audio track before sharing.')
    }
    startLive(source, true)
  } catch {
    if (fallback) return fallback()
    hint('Live capture is unavailable for this video. Try a public link or Share tab.')
  }
}
