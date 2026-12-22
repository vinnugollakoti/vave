async function applyPreference() {
  const enabled = localStorage.getItem('vave.filterAds') !== 'off'
  try {
    const ok = await chrome.runtime.sendMessage({ enabled })
    if (document.documentElement)
      document.documentElement.dataset.vaveHelper = ok ? (enabled ? 'active' : 'off') : 'unavailable'
  } catch {
    if (document.documentElement) document.documentElement.dataset.vaveHelper = 'unavailable'
  }
}
window.addEventListener('vave-filter', applyPreference)
window.addEventListener('pageshow', applyPreference)
applyPreference()
