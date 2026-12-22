importScripts('ad-filter.js')

const host = '13.234.144.150'
const api = chrome.declarativeNetRequest
function setFilter(tabId, enabled) {
  const id = tabId + 1
  // Both conditions are necessary. A reused tab must not filter other sites.
  const rule = {
    id,
    priority: 1,
    action: { type: 'block' },
    condition: {
      tabIds: [tabId],
      topDomains: [host],
      requestDomains: VaveAds.domains,
      excludedInitiatorDomains: ['youtube.com', 'youtube-nocookie.com', 'youtu.be'],
      excludedResourceTypes: ['main_frame'],
    },
  }
  return api.updateSessionRules({ removeRuleIds: [id], addRules: enabled ? [rule] : [] })
}
chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (
    sender.frameId !== 0 ||
    sender.origin !== 'https://' + host ||
    !Number.isInteger(sender.tab?.id) ||
    typeof msg.enabled !== 'boolean'
  )
    return
  setFilter(sender.tab.id, msg.enabled).then(
    () => respond(true),
    () => respond(false),
  )
  return true
})
chrome.tabs.onRemoved.addListener((id) => setFilter(id, false))
