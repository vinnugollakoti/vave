// Only the visible timer is exposed. Never read the WebSocket, chat or room token.
document.documentElement.dataset.vaveControls = 'installed'
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || message.type !== 'clock') return
  const panel = document.getElementById('netflixWatch')
  if (!panel?.dataset.clock || panel.hidden) return
  const clock = JSON.parse(panel.dataset.clock)
  if (clock.video !== message.video || (message.id && message.id !== clock.id)) return
  if (message.id && message.sample)
    window.dispatchEvent(
      new CustomEvent('vave-player-status', {
        detail: {
          id: clock.id,
          key: message.sample.key,
          playing: message.sample.playing,
          at: message.sample.at,
          waiting: message.sample.waiting,
        },
      }),
    )
  respond(clock)
})
