function watchId(url) {
  return /^https:\/\/www\.netflix\.com\/watch\/([1-9]\d{0,11})\/?(?:[?#]|$)/.exec(url)?.[1]
}
async function badge(tabId, text, title) {
  try {
    await chrome.action.setBadgeText({ tabId, text })
    await chrome.action.setTitle({ tabId, title })
  } catch {} // The selected tab may have closed.
}
chrome.action.onClicked.addListener(async (tab) => {
  if (!watchId(tab.url))
    return badge(tab.id, '?', 'Start the matching episode at www.netflix.com/watch/ first')
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['player.js'] })
  } catch {
    badge(tab.id, '!', 'Reload the watch page and click again')
  }
})
async function readClock(message, video) {
  const tabs = await chrome.tabs.query({ url: 'https://13.234.144.150/*' })
  const responses = await Promise.all(
    tabs.map((tab) =>
      chrome.tabs
        .sendMessage(
          tab.id,
          {
            type: 'clock',
            video,
            id: message.id,
            sample: message.sample,
          },
          { frameId: 0 },
        )
        .catch(() => null),
    ),
  )
  const matches = responses.filter((clock) => clock?.video === video)
  return matches.length === 1 ? matches[0] : null
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.tab) return
  const video = watchId(sender.url)
  const tabId = sender.tab.id
  if (message.type === 'disconnect') {
    badge(tabId, '', 'Link this Netflix player to Vave')
    return
  }
  if (!video || message.type !== 'poll') return
  readClock(message, video).then(
    (clock) => {
      if (!clock) badge(tabId, '?', 'Open one Vave party with this exact watch link, then click again')
      else if (message.synced === false) badge(tabId, '!', 'Check the player. Click to unlink.')
      else badge(tabId, 'ON', 'Linked to Vave. Click to unlink.')
      respond(clock)
    },
    () => respond(null),
  )
  return true
})
