// Invoked only by clicking the extension action. Use standard HTML video
// controls. Never read a media URL, capture a frame, or access Netflix internals.
;(() => {
  if (globalThis.vaveDisconnect) return globalThis.vaveDisconnect()
  const videoId = () =>
    location.origin === 'https://www.netflix.com' &&
    /^\/watch\/([1-9]\d{0,11})\/?$/.exec(location.pathname)?.[1]
  const selected = videoId()
  if (!selected) return
  let id,
    timer,
    previous,
    player,
    stopped = false,
    synced
  function disconnect(notify = true) {
    stopped = true
    clearTimeout(timer)
    delete globalThis.vaveDisconnect
    if (notify) chrome.runtime.sendMessage({ type: 'disconnect' }).catch(() => {})
  }
  globalThis.vaveDisconnect = disconnect
  async function poll() {
    if (stopped) return
    if (videoId() !== selected) return disconnect()
    try {
      // Read just before sending. A programmatic seek or a buffering player
      // must not be reported to the room as an intentional pause or seek.
      const stable = player?.isConnected && player.clientWidth && player.clientHeight &&
        !player.ended && !player.seeking && player.readyState >= (player.paused ? 2 : 3)
      const sample = stable
        ? { key: previous, at: player.currentTime, playing: !player.paused }
        : { key: previous, waiting: true }
      const clock = await chrome.runtime.sendMessage({ type: 'poll', id, synced, sample })
      if (stopped) return
      if (
        !clock ||
        clock.video !== selected ||
        (id && clock.id !== id) ||
        !Number.isFinite(clock.start) ||
        !Number.isFinite(clock.at) ||
        clock.at < 0 ||
        clock.at >= 86400
      )
        return disconnect(false)
      if (videoId() !== selected) return disconnect()
      id = clock.id
      const now = Date.now()
      const playing = clock.playing && clock.start <= now
      const target = clock.at + (playing ? (now - clock.start) / 1000 : 0)
      const video = [...document.querySelectorAll('video')]
        .filter((v) => v.clientWidth && v.clientHeight && v.readyState >= 1)
        .sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0]
      const key = String(clock.revision) + (playing ? '/play' : '/pause')
      if (video && target < video.duration && !video.ended) {
        // Apply each explicit room command once. Never fight a local pause,
        // buffering, player restrictions, or a rejected autoplay request.
        if (video !== player || previous !== key) {
          player = video
          previous = key
          if (!playing) video.pause()
          if (Math.abs(video.currentTime - target) > 0.8) video.currentTime = target
          if (playing && video.paused)
            video.play().catch(() => {
              synced = false
            })
        }
        synced = video.paused !== playing && Math.abs(video.currentTime - target) < 1.5
      } else synced = false
      const untilStart = clock.start - Date.now()
      timer = setTimeout(poll, clock.playing && untilStart > 0 ? Math.min(750, untilStart) : 750)
    } catch {
      synced = false
      timer = setTimeout(poll, 1000)
    }
  }
  poll()
})()
