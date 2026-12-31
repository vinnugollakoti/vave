// Only the original site is contacted during automatic discovery. Access
// through the Vave server is a separate, explicit choice for public URLs.
let sitePage, fileURL, localCheck, sourceTimer, previewTimer
let siteRequest = 0
let pageSources = []
const failedSources = new Set()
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
  clearTimeout(previewTimer)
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
  handoffRequest = null
  releaseSource()
  sitePage = null
  failedSources.clear()
  pageSources = []
  if (fileURL) URL.revokeObjectURL(fileURL)
  fileURL = null
  $('siteTools').hidden = true
  placeShareButton()
  $('openSite').hidden = false
  $('openSite').removeAttribute('href')
  $('fileInput').value = ''
}

function canCropTab() {
  return !!navigator.mediaDevices?.getDisplayMedia && !!window.CropTarget
}
function placeShareButton() {
  const share = $('share')
  const tools = $('siteTools')
  const toolsRow = tools.firstElementChild
  if (!tools.hidden) {
    if (share.parentElement !== toolsRow) $('findVideo').after(share)
  } else {
    const actions = document.querySelector('#player .actions')
    if (share.parentElement !== actions) actions.insertBefore(share, $('label'))
  }
}
function websiteTools(url) {
  sitePage = url
  $('siteTools').hidden = false
  $('findVideo').textContent = 'Find video'
  $('openSite').href = url
  $('sample').hidden = true
  $('share').hidden = false
  $('share').disabled = !canCropTab()
  placeShareButton()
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
  const { readVideoData, mediaInfo, directMedia, embeddedSource, readPlayerSetup } = await import(
    './video-data.js'
  )
  const type = response.headers.get('content-type')?.toLowerCase() || ''
  if (!response.ok || !response.body) {
    response.body?.cancel().catch(() => {})
    return []
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let html = '',
    left = 512 * 1024
  try {
    if (!/^(text\/html|application\/xhtml\+xml)/.test(type)) {
      const direct = await directMedia(response.url, type, () => reader.read())
      return direct ? [direct] : []
    }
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
  const embed = (raw) => add(embeddedSource(raw, base))
  function add(raw, mime = '') {
    if (typeof mime !== 'string') mime = ''
    const source = usableSource(raw, base)
    const item = mediaInfo(source, mime)
    if (source && source !== response.url && (!/^audio\//i.test(mime) || item.hls)) candidates.push(item)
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
    if (data.setup) readVideoData(data.setup, add, embed)
    if (data.sources) readVideoData('{"sources":' + data.sources + '}', add)
    add(data.hls, 'hls')
    add(data.dash, 'dash')
    add(data.videoSrc || data.videoUrl)
  }
  for (const el of root.querySelectorAll(
    'iframe,meta[name="twitter:player"],meta[itemprop="embedUrl"],[data-vimeo-id]',
  )) {
    if (el.dataset.vimeoId) embed('https://vimeo.com/' + el.dataset.vimeoId)
    else embed(el.dataset.src || el.dataset.lazySrc || el.getAttribute('src') || el.getAttribute('content'))
  }
  for (const script of root.querySelectorAll('script:not([src])')) {
    if (/^application\/(?:ld\+)?json$/i.test(script.type)) readVideoData(script.textContent, add, embed)
    else readPlayerSetup(script.textContent, add, embed)
  }
  return candidates
}
function siteFallback() {
  if (navigator.mediaDevices?.getDisplayMedia) {
    return window.CropTarget
      ? 'Play the video below and tap Share video. If the site blocks embedding, use Open site and then Share tab with audio.'
      : 'Use Open site, start the video and return to Vave to share that tab with audio.'
  }
  return 'This site needs its own player. For a YouTube or Vimeo embed, copy the video link from its Share menu. On Android, try the Vave APK for in-page playback.'
}
function offerSources(id, sources) {
  if (id !== siteRequest || !sitePage || media) return
  cancelDiscovery()
  const links = new Map()
  for (const source of sources) {
    const url = usableSource(source.url)
    if (url && !failedSources.has(url))
      links.set(url, source.format || (source.hls && 'hls') || links.get(url) || extraFormat(url))
    if (links.size === 6) break
  }
  if (!links.size) {
    pageSources = []
    $('findVideo').textContent = 'Find video'
    hint('No separate video link was published. ' + siteFallback())
    return
  }
  pageSources = sources.filter((item) => links.has(item.url))
  $('findVideo').textContent = 'Videos (' + links.size + ')'
  $('share').hidden = false
  $('share').disabled = false
  placeShareButton()
  hint('Choose a video to preview before sharing.')
  let index = 0
  for (const [url, format] of links) {
    const source = new URL(url)
    const button = document.createElement('button')
    const typeLabel = formatLabel(url, format)
    button.textContent =
      ++index +
      '. ' +
      typeLabel +
      ' · ' +
      source.hostname +
      ' / ' +
      (source.pathname.split('/').pop() || 'Video')
    button.onclick = () => previewSource(url, format)
    $('sourceList').append(button)
  }
}
// Keep the real website mounted until the selected player produces a
// video track. An HTML response, network error or stale request must never
// replace a working page with a broken video element.
function acceptPreview() {
  if (!sitePage || !preview || !video.videoWidth || media) return
  clearTimeout(previewTimer)
  $('screen').querySelector('iframe')?.remove()
  video.hidden = false
  $('share').hidden = false
}
function recoverPage(reason, failedUrl = preview) {
  const frame = $('screen').querySelector('iframe')
  if (!sitePage || !frame || media) return false
  clearTimeout(previewTimer)
  if (failedUrl) {
    failedSources.add(failedUrl)
    pageSources = pageSources.filter((item) => item.url !== failedUrl)
    $('findVideo').textContent = pageSources.length ? 'Videos (' + pageSources.length + ')' : 'Find video'
  }
  preview = null
  releaseSource()
  video.pause()
  video.removeAttribute('src')
  video.load()
  video.hidden = true
  $('play').hidden = true
  const crop = canCropTab()
  $('share').hidden = false
  $('share').disabled = !crop && !pageSources.length
  placeShareButton()
  $('findVideo').disabled = false
  hint(
    reason +
      ' ' +
      (pageSources.length
        ? 'Tap Videos to try another source.'
        : 'Tap Find video to check embedded players. ' + siteFallback()),
  )
  return true
}
async function previewSource(url, format) {
  if (!sitePage || media) return
  if (youtubeVideo(url) || vimeoLink(url)) return navigate(url)
  cancelDiscovery()
  const id = siteRequest
  const hasPage = !!$('screen').querySelector('iframe')
  $('share').disabled = true
  $('play').hidden = true
  hint('Checking this video…')
  if (!format && !extraFormat(url)) {
    const controller = (localCheck = new AbortController())
    const timer = setTimeout(() => controller.abort(), 3000)
    try {
      const { directMedia } = await import('./video-data.js')
      const response = await fetch(url, {
        signal: controller.signal,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      })
      const type = response.headers.get('content-type') || ''
      const reader = response.body?.getReader()
      let info
      try {
        if (response.ok && reader) info = await directMedia(response.url, type, () => reader.read())
      } finally {
        reader?.cancel().catch(() => {})
      }
      if (id !== siteRequest || media) return
      if (/^(text\/html|application\/xhtml\+xml)/i.test(type)) {
        if (!recoverPage('That source is a web page.', url))
          hint('That source is a web page. Choose another video.')
        return
      }
      if (!response.ok) {
        const msg = 'Video request failed (HTTP ' + response.status + ').'
        if (!recoverPage(msg, url)) {
          hint(msg)
          toast(msg)
        }
        return
      }
      format = info?.format || (info?.hls && 'hls') || extraFormat(response.url)
    } catch {
      /* Native playback can still work when fetch is disallowed. */
    } finally {
      clearTimeout(timer)
    }
    if (id !== siteRequest || media) return
  }
  if (hasPage) {
    previewTimer = setTimeout(() => {
      if (id === siteRequest && !media && (video.readyState < 2 || !video.videoWidth))
        recoverPage('The video did not load in time.')
    }, 18000)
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
    !canCropTab()
      ? 'Tap Find video to check the public page and its embedded players.'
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
  if (apk) {
    hint('Play the video in the page first so Vave can detect it.')
    return
  }
  modal(
    'Check a public page?',
    'The room server will check this public address and up to two embedded players for video links. Only use public pages without private tokens. No login cookies are sent.',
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
  if (navigator.mediaDevices?.getDisplayMedia)
    alternative('Share a playing tab', () => {
      if (id === siteRequest && !media) capture()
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
        script.src = (apk ? '' : '/') + name + '.js'
        script.onload = () =>
          resolve(
            name === 'vimeo-sdk'
              ? window.Vimeo
              : name === 'dash'
                ? window.dashjs
                : name === 'hls'
                  ? window.Hls
                  : window.mpegts,
          )
        script.onerror = () => {
          playerLibraries.delete(name)
          reject(Error('Player unavailable'))
        }
        document.head.append(script)
      }),
    )
  return playerLibraries.get(name)
}

function formatLabel(url, format) {
  if (youtubeVideo(url)) return 'YouTube'
  if (vimeoLink(url)) return 'Vimeo'
  if (format) return format.toUpperCase()
  const ext = /\.([a-z0-9]{2,5})$/i.exec(url.split(/[?#]/)[0])?.[1]?.toUpperCase()
  if (ext && /^(MP4|WEBM|M4V|OGV|OGG|MOV|MKV|3GP|3G2|AVI|MPG|MPEG|F4V|TS|M2TS|MTS|FLV|MPD|M3U8)$/.test(ext))
    return ext === 'M3U8' ? 'HLS' : ext === 'MPD' ? 'DASH' : ext
  return 'Video'
}
function mediaErrorText(err) {
  if (!err) return ''
  const labels = {
    1: 'Playback aborted.',
    2: 'Network error while loading the video (check connection or site access).',
    3: 'Decode error (corrupted stream or unsupported codec).',
    4: 'Video format not supported, link expired, or blocked by the site.',
  }
  const base = labels[err.code] || 'Video playback error.'
  return err.message ? base + ' (' + err.message + ')' : base
}
function sourceFailure(reason = 'The selected video could not be played.') {
  if (recoverPage(reason)) {
    toast(reason)
    return
  }
  $('share').disabled = true
  $('play').hidden = true
  const next =
    pageSources.length > 1
      ? 'Tap Videos for another source.'
      : navigator.mediaDevices?.getDisplayMedia
        ? 'Play it on the original site and use Share tab with audio.'
        : 'Try another public video link.'
  hint(reason + ' ' + next)
  toast(reason)
}

async function playExtra(url, format, play, generation) {
  video.pause()
  video.removeAttribute('src')
  video.load()
  const fail = (reason) => {
    if (generation !== sourceGeneration) return
    releaseSource()
    sourceFailure(reason || 'Could not play ' + format.toUpperCase() + ' stream.')
  }
  try {
    const library = await loadPlayerLibrary(format === 'dash' ? 'dash' : 'mpegts')
    if (generation !== sourceGeneration) return
    if (format === 'dash') {
      const player = library.MediaPlayer().create()
      extraPlayer = { destroy: () => player.destroy() }
      player.on(library.MediaPlayer.events.ERROR, (e) => {
        const msg = e?.error?.message || e?.error?.code || e?.type || 'unknown error'
        fail('DASH playback error: ' + msg + '.')
      })
      player.on(library.MediaPlayer.events.STREAM_INITIALIZED, () => {
        if (generation === sourceGeneration && play && video.paused) video.play().catch(playError)
      })
      player.initialize(video, url, false)
    } else {
      const player = library.createPlayer({ type: format, url }, { enableWorker: false })
      extraPlayer = player
      player.on(library.Events.ERROR, (type, detail, info) => {
        const code = info?.code ? ' HTTP ' + info.code : ''
        const text = [type, detail].filter(Boolean).join(' / ') || 'unknown error'
        fail(format.toUpperCase() + ' playback error: ' + text + code + '.')
      })
      player.attachMediaElement(video)
      player.load()
      if (play) video.play().catch(playError)
    }
  } catch (e) {
    fail(format.toUpperCase() + ' player failed to load: ' + (e?.message || 'unavailable') + '.')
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
  if (sourceFormat) return playExtra(url, sourceFormat, play, generation)
  if (hlsSource && !video.canPlayType('application/vnd.apple.mpegurl')) {
    video.pause()
    video.removeAttribute('src')
    video.load()
    try {
      const Hls = await loadPlayerLibrary('hls')
      if (generation !== sourceGeneration) return
      if (!Hls.isSupported()) throw Error('HLS playback is not supported on this device')
      const player = (hlsPlayer = new Hls({ maxBufferLength: 20 }))
      player.on(Hls.Events.ERROR, (_, error) => {
        if (!error.fatal || player !== hlsPlayer) return
        const status = error.response?.code ? ' HTTP ' + error.response.code : ''
        const detail = [error.type, error.details].filter(Boolean).join(' / ') || 'unknown error'
        releaseSource()
        sourceFailure('HLS playback error: ' + detail + status + '.')
      })
      player.on(Hls.Events.MANIFEST_PARSED, () => {
        if (player === hlsPlayer && play) video.play().catch(playError)
      })
      player.loadSource(url)
      player.attachMedia(video)
      return
    } catch (e) {
      if (generation !== sourceGeneration) return
      sourceFailure('HLS player failed to load: ' + (e?.message || 'unavailable') + '.')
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
  } catch (e) {
    if (fallback) return fallback()
    const msg = 'Live capture failed: ' + (e?.message || e?.name || 'blocked by browser') + '.'
    hint(msg + ' Try a public link or Share tab.')
    toast(msg)
  }
}
