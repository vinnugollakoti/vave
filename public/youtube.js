// Only canonical video IDs and numeric start times cross into the player HTML.
function youtubeVideo(value) {
  let u
  try {
    u = new URL(value)
  } catch {
    return null
  }
  if (u.protocol !== 'https:') return null
  const [, route, item] = u.pathname.split('/')
  let id
  if (/^(www\.)?youtu\.be$/.test(u.hostname)) id = route
  else if (/(^|\.)youtube(?:-nocookie)?\.com$/.test(u.hostname)) {
    if (route === 'watch') id = u.searchParams.get('v')
    else if (['shorts', 'live', 'embed', 'v'].includes(route)) id = item
  }
  if (!id || !/^[\w-]{11}$/.test(id)) return null
  const time = u.searchParams.get('t') || u.searchParams.get('start') || u.hash.slice(3)
  const parts = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(time)
  const start = parts
    ? Number(parts[1] || 0) * 3600 + Number(parts[2] || 0) * 60 + Number(parts[3] || 0)
    : 0
  return { id, start: Math.min(start, 86400), url: 'https://www.youtube.com/watch?v=' + id }
}

// This runs in an isolated Android WebView or the browser's player frame.
function youtubeDocument(id, start, origin) {
  function mount(videoId, seconds, appOrigin) {
    const state = (window.vaveYT = { id: videoId, ready: false, playing: false, at: seconds })
    let player
    function update() {
      if (state.ready) {
        state.at = player.getCurrentTime() || 0
        state.playing = player.getPlayerState() === 1
      }
      return {
        id: state.id,
        ready: state.ready,
        playing: state.playing,
        at: state.at,
        blocked: state.blocked,
        error: state.error,
      }
    }
    state.read = update
    state.apply = (at, playing) => {
      if (!state.ready || state.error) return
      update()
      if (Math.abs(at - state.at) > (playing ? 1.25 : 0.35)) player.seekTo(at, true)
      if (playing && !state.playing && !state.blocked && player.getPlayerState() !== 3) player.playVideo()
      else if (!playing && state.playing) player.pauseVideo()
    }
    window.onYouTubeIframeAPIReady = () => {
      player = new YT.Player('player', {
        width: '100%',
        height: '100%',
        videoId,
        playerVars: {
          origin: appOrigin,
          playsinline: 1,
          autoplay: 1,
          start: Math.floor(seconds),
          controls: 1,
        },
        events: {
          onReady: () => {
            state.ready = true
            if (state.error === -1) delete state.error
            update()
          },
          onStateChange: (e) => {
            if (e.data === 1) state.blocked = false
            update()
          },
          onAutoplayBlocked: () => {
            state.blocked = true
          },
          onError: (e) => {
            state.error = e.data
          },
        },
      })
    }
    setTimeout(() => {
      if (!state.ready && !state.error) state.error = -1
    }, 18000)
  }
  return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="referrer" content="strict-origin-when-cross-origin">
  <style>html,body,#player{margin:0;width:100%;height:100%;background:black;overflow:hidden;border:0}</style>
  <div id="player"></div><script>(${mount.toString()})(${JSON.stringify(id)},${start},${JSON.stringify(origin)})</script>
  <script src="https://www.youtube.com/iframe_api"></script>`
}

let youtube = null
function openYoutube(source, at = source.start) {
  youtube = { ...source, at, ready: false, playing: false }
  hint('Loading YouTube…')
  preview = source.url
  video.hidden = true
  $('stage').classList.add('youtube')
  $('sound').hidden = true
  const html = youtubeDocument(source.id, at, apk ? 'https://app.vave' : location.origin)
  if (apk) {
    nativeUrl = source.url
    nativeResize()
    commands.push('Y' + html)
  } else {
    const frame = document.createElement('iframe')
    frame.title = 'YouTube video'
    frame.allow = 'autoplay; fullscreen; encrypted-media; picture-in-picture'
    frame.referrerPolicy = 'strict-origin-when-cross-origin'
    frame.srcdoc = html
    $('screen').append(frame)
    youtube.frame = frame
  }
}
// Construct external links from the validated video ID, never arbitrary chat markup.
function youtubeLink(source, seconds) {
  const link = document.createElement('a')
  const at = Math.floor(seconds)
  link.href = source.url + (at > 0 ? '&t=' + at + 's' : '')
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  link.textContent = 'Watch on YouTube ↗'
  // The Android shell must never navigate away from the room.
  if (apk)
    link.onclick = (event) => {
      event.preventDefault()
      if (media) return toast('Stop sharing before opening a different video.')
      newTab(link.href)
      $('url').value = link.href
    }
  return link
}

function showYoutubeFallback() {
  const source = youtube
  const link = youtubeLink(source, source.at || source.start)
  if (apk) nativeClose()
  source.frame?.remove()
  source.fallback = true
  source.frame = null
  source.playing = false
  if (mine()) sync()
  source.ready = false
  browsing(false)
  hint()
  $('share').hidden = true
  $('share').disabled = true
  $('label').hidden = true
  $('stop').textContent = media ? 'Stop sharing' : 'Choose another video'
  const box = document.createElement('section')
  box.id = 'youtubeFallback'
  const heading = document.createElement('h2')
  heading.textContent = 'Watch this one on YouTube'
  const message = document.createElement('p')
  message.setAttribute('role', 'status')
  message.textContent =
    'The owner disabled embedded playback. You can keep chatting here, but playback on YouTube won’t sync.'
  const share = document.createElement('button')
  share.textContent = 'Send link to chat'
  share.onclick = () => {
    if (!sendChat(link.href)) return
    share.disabled = true
    share.textContent = 'Added to chat'
  }
  box.append(heading, message)
  if (!apk || !media) box.append(link)
  box.append(share)
  $('screen').append(box)
  scrollChat()
}

function readYoutube(state) {
  if (!youtube || !state || state.id !== youtube.id) return
  if (youtube.fallback) return
  if (state.error) youtube.shareWhenPlaying = false
  if (state.error === 101 || state.error === 150) {
    showYoutubeFallback()
    return
  }
  const changed = state.playing !== youtube.playing || state.ready !== youtube.ready
  Object.assign(youtube, { ready: state.ready, playing: state.playing, at: state.at })
  $('share').disabled = !state.ready || !!state.error || !state.playing
  const errors = {
    2: 'Invalid YouTube video ID.',
    5: 'YouTube could not play this video on this device.',
    100: 'This video is private or unavailable.',
    153: 'YouTube could not verify the app identity. Check your browser privacy settings.',
  }
  hint(
    state.error
      ? errors[state.error] || 'Could not load the YouTube player. Check your connection.'
      : !state.ready
        ? 'Loading YouTube…'
        : state.blocked && !state.playing
          ? 'Tap play in YouTube to start playback.'
          : '',
  )
  if (youtube.shareWhenPlaying && !$('share').disabled && !media) {
    youtube.shareWhenPlaying = false
    $('share').click()
    return
  }
  if (changed && state.ready) {
    if (mine()) sync()
    else if (media) follow(media)
  }
}
function followYoutube(at, playing) {
  if (!youtube?.ready || !Number.isFinite(at)) return
  if (apk) commands.push('Jwindow.vaveYT?.apply(' + at + ',' + Boolean(playing) + ')')
  else youtube.frame.contentWindow.vaveYT?.apply(at, playing)
}
setInterval(() => {
  if (!apk && youtube?.frame) {
    try {
      readYoutube(youtube.frame.contentWindow.vaveYT?.read())
    } catch {}
  }
}, 300)
