// Public Vimeo videos use Vimeo's own player and controls on each device.
// The room only coordinates the public ID, time and transport state.
let vimeo = null
function vimeoLink(raw) {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.searchParams.has('h'))
      return
    const match =
      url.hostname === 'player.vimeo.com'
        ? /^\/video\/(\d{1,13})\/?$/.exec(url.pathname)
        : /^(www\.)?vimeo\.com$/.test(url.hostname) && /^\/(\d{1,13})\/?$/.exec(url.pathname)
    if (match) return 'https://player.vimeo.com/video/' + match[1]
  } catch {}
}
function closeVimeo() {
  const previous = vimeo
  vimeo = null
  if (!previous) return
  clearTimeout(previous.timer)
  previous.player?.destroy().catch(() => {})
  previous.frame?.remove()
}
async function openVimeo(url) {
  const state = (vimeo = { url, at: 0, playing: false, ready: false, blocked: false })
  preview = url
  video.hidden = true
  $('sound').hidden = true
  $('share').disabled = true
  $('stage').classList.add('youtube')
  hint('Loading Vimeo…')
  const error = () => {
    if (state !== vimeo) return
    state.playing = false
    sync()
    state.ready = false
    $('share').disabled = true
    hint('Vimeo could not open this video. It may be private or restricted to its original site.')
  }
  state.timer = setTimeout(error, 18000)
  try {
    const sdk = await loadPlayerLibrary('vimeo-sdk')
    if (state !== vimeo) return
    const frame = (state.frame = document.createElement('iframe'))
    frame.title = 'Vimeo video'
    frame.allow = 'autoplay; fullscreen; picture-in-picture'
    frame.referrerPolicy = 'strict-origin-when-cross-origin'
    frame.src = url + '?dnt=1&playsinline=1'
    $('screen').append(frame)
    const player = (state.player = new sdk.Player(frame))
    const update = (data, playing) => {
      if (state !== vimeo) return
      if (Number.isFinite(data?.seconds)) state.at = data.seconds
      if (playing !== undefined) {
        state.playing = playing
        if (playing) {
          hint()
          state.blocked = false
          $('share').disabled = false
        }
        sync()
      }
    }
    player.on('timeupdate', (data) => update(data))
    player.on('seeked', (data) => update(data, state.playing))
    for (const name of ['playing', 'pause', 'ended', 'bufferstart'])
      player.on(name, (data) => update(data, name === 'playing'))
    player.on('error', (e) => {
      if (e.name === 'PrivacyError' || e.name === 'PasswordError') error()
    })
    await player.ready()
    if (vimeo !== state) return
    clearTimeout(state.timer)
    state.ready = true
    if (media && !mine()) follow(media)
    else {
      hint('Tap play in Vimeo to start.')
      if (media?.at) await player.setCurrentTime(media.at)
      if (media?.playing !== false) player.play().catch(() => {})
    }
  } catch {
    error()
  }
}
function followVimeo(at, playing) {
  const state = vimeo
  if (!state?.ready || !Number.isFinite(at)) return
  const player = state.player
  if (Math.abs(at - state.at) > (playing ? 1.2 : 0.35)) player.setCurrentTime(at).catch(() => {})
  if (!playing && state.playing) player.pause().catch(() => {})
  if (playing && !state.playing && !state.blocked) {
    player.play().catch(() => {
      if (vimeo === state) {
        state.blocked = true
        hint('Tap play in Vimeo to join the video.')
      }
    })
  }
}
