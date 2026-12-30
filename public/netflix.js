// Playback stays in each viewer's Netflix player. Only a canonical title
// address, optional label, and clock controls are sent to Vave.
let netflixAvailable = false
let partyTicker,
  partyId,
  linkedUntil = 0,
  helperStatus = ''

function isNetflixSite(raw) {
  try {
    const u = new URL(raw)
    return u.protocol === 'https:' && /(^|\.)netflix\.com$/.test(u.hostname)
  } catch {
    return false
  }
}
function netflixLink(raw) {
  try {
    const text = raw.trim()
    const value = /\s/.test(text) ? text.split(/\s+/).find((part) => /^https:\/\//i.test(part)) : text
    const u = new URL(value.includes('://') ? value : 'https://' + value)
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.port ||
      !/^(www\.|m\.)?netflix\.com$/.test(u.hostname)
    )
      return null
    // Strip tracking parameters and fragments, including from mobile shares.
    const path = u.pathname.replace(/^\/[a-z]{2}(?:-[a-z]{2})?\//i, '/')
    const match = /^\/(title|watch)\/([1-9]\d{0,11})\/?$/.exec(path)
    if (match) return 'https://www.netflix.com/' + match[1] + '/' + match[2]
    const id = u.searchParams.get('jbv')
    if (/^\/browse\/?$/.test(path) && /^[1-9]\d{0,11}$/.test(id))
      return 'https://www.netflix.com/title/' + id
  } catch {}
  return null
}
function setNetflixDestination(link, url) {
  link.href = url
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  if (apk)
    link.onclick = (event) => {
      event.preventDefault()
      commands.push('N' + url)
    }
}
function setupNetflix(initial = '') {
  if (!online) return toast('Wait for your friend to reconnect.')
  if (!netflixAvailable)
    return toast('Netflix parties need the latest Vave server and app on both devices.')
  const address = document.createElement('input')
  address.id = 'netflixAddress'
  address.className = 'field'
  address.placeholder = 'Paste a Netflix link'
  address.setAttribute('aria-label', 'Netflix title or watch link')
  address.autocomplete = 'off'
  address.inputMode = 'url'
  address.value = netflixLink(initial) || pendingNetflix || ''
  const label = document.createElement('input')
  label.id = 'netflixLabel'
  label.className = 'field'
  label.maxLength = 60
  label.placeholder = 'Title or episode (optional)'
  label.setAttribute('aria-label', label.placeholder)
  label.autocomplete = 'off'
  const browse = document.createElement('a')
  browse.className = 'netflixLink'
  browse.textContent = 'Browse Netflix ↗'
  setNetflixDestination(browse, 'https://www.netflix.com/')
  const error = document.createElement('div')
  error.id = 'netflixError'
  error.setAttribute('role', 'alert')
  modal(
    'Watch Netflix together',
    'Each person plays the same title on Netflix with their own access. Link a supported player or follow the timer manually. Use a watch link for a specific episode.',
    'Invite to watch',
  )
  $('details').append(address, label, error, browse)
  $('confirm').onclick = () => {
    const url = netflixLink(address.value)
    if (!url) {
      error.textContent = 'Paste a netflix.com/title/ or netflix.com/watch/ link.'
      address.focus()
      return
    }
    if (
      !online ||
      !netflixAvailable ||
      media ||
      !send({ type: 'share', mode: 'netflix', url, title: label.value.trim() })
    ) {
      error.textContent = 'Check that both people are connected and try again.'
      return
    }
    pendingNetflix = null
    dialog.close()
  }
  for (const field of [address, label])
    field.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault()
        $('confirm').click()
      }
    }
  if (!address.value) address.focus()
}
function clockTime(seconds) {
  const n = Math.floor(seconds)
  const fields = [Math.floor(n / 60) % 60, n % 60]
  if (n >= 3600) fields.unshift(Math.floor(n / 3600))
  return fields.map((x) => String(x).padStart(2, '0')).join(':')
}
function parseClock(value) {
  if (!/^(?:\d{1,2}:)?[0-5]?\d:[0-5]\d$/.test(value.trim())) return null
  const seconds = value
    .trim()
    .split(':')
    .reduce((sum, n) => sum * 60 + Number(n), 0)
  return seconds < 86400 ? seconds : null
}
function partyCommand(action, data = {}) {
  if (
    media?.mode !== 'netflix' ||
    (!online && action !== 'pause') ||
    !send({ type: 'netflix', session: media.session, action, ...data })
  )
    toast('Reconnect to the room and try again.')
}
function setPartyTime() {
  if (media?.mode !== 'netflix' || (media.playing && media.now > Date.now() + offset)) return
  const current = media.session
  const input = document.createElement('input')
  input.className = 'field'
  input.id = 'partyTimeInput'
  input.value = clockTime(partyPosition().at)
  input.setAttribute('aria-label', 'Starting time')
  modal(
    'Set the room time',
    'Use MM:SS or HH:MM:SS. Linked players will try to jump to this time. Move other players manually.',
    'Set time',
  )
  $('details').append(input)
  $('confirm').onclick = () => {
    const at = parseClock(input.value)
    if (at === null) {
      input.setCustomValidity('Enter a time such as 05:30 or 1:05:30.')
      input.reportValidity()
      return
    }
    dialog.close()
    if (current !== media?.session) return
    if (media.started) controlParty(media.playing, at)
    else if (!media.playing) partyCommand('seek', { at })
  }
  input.oninput = () => input.setCustomValidity('')
  input.onkeydown = (e) => {
    if (e.key === 'Enter') $('confirm').click()
  }
  input.select()
}
function clearNetflix() {
  clearInterval(partyTicker)
  if (partyId && dialog.open) dialog.close()
  setPartyDock(false)
  releasePartyPlayer()
  partyId = null
  delete $('netflixWatch').dataset.clock
  $('openNetflix').removeAttribute('href')
  $('openNetflix').onclick = null
  $('netflixTitle').textContent = ''
}
function showNetflix() {
  panel('netflix')
  partyId = Array.from(crypto.getRandomValues(new Uint32Array(3))).join('-')
  $('netflixTitle').textContent = media.title || 'Netflix · ' + media.url.split('/').pop()
  setNetflixDestination($('openNetflix'), media.url)
  refreshNetflix()
  partyTicker = setInterval(refreshNetflix, 200)
}
function updateNetflixState(next) {
  if (media?.mode !== 'netflix' || media.session !== next?.session) return
  media = next
  if (next.playing && next.now > Date.now() + offset && dialog.open && $('partyTimeInput')) dialog.close()
  refreshNetflix()
}
function refreshNetflix() {
  if (media?.mode !== 'netflix' || !partyId) return
  const now = Date.now()
  const delta = (now + offset - media.now) / 1000
  const countdown = media.playing && delta < 0
  const { at } = partyPosition(now)
  const mineReady = media.ready[session.id]
  const friendReady = media.ready[1 - session.id]
  const connected = ws?.readyState === 1 && (online || (media.playing && !countdown))
  const linked = linkedUntil > now
  const controls = Number.isSafeInteger(media.revision)
  const active = media.started && !countdown
  const write = (id, value) => {
    if ($(id).textContent !== value) $(id).textContent = value
  }
  write('partyClock', countdown && !$('pipSpace').hidden ? Math.ceil(-delta) + '…' : clockTime(at))
  let cue = linked ? 'Both viewers tap ready to start' : 'Pause Netflix at the time above'
  if (countdown) cue = 'Play in ' + Math.ceil(-delta) + '…'
  else if (media.playing) {
    cue = linked ? 'Use the room controls or your player' : 'Use Netflix picture-in-picture to watch and chat'
    if (!linked && delta < 2 && media.ready.every(Boolean)) cue = 'Play now!'
  } else if (active) cue = linked ? 'Room paused' : 'Room paused · Pause Netflix too'
  else if (friendReady) cue = 'Your friend is ready'
  else if (mineReady) cue = 'Keep Netflix paused until the countdown ends'
  write('partyHint', connected ? cue : 'Waiting for the room to reconnect…')
  write(
    'partyAction',
    countdown ? 'Cancel' : media.playing ? 'Pause' : active ? 'Resume' : mineReady ? 'Undo ready' : 'I’m ready',
  )
  $('partyAction').disabled = !connected
  $('partySeek').disabled = !online || countdown || (!controls && media.playing)
  $('partyLink').hidden = !apk || !controls
  $('partyLink').disabled = !androidLinked && !online
  write('partyLink', androidLinked ? 'Unlink' : 'Link player')
  $('partySync').hidden = !active || !linked
  for (const id of ['partyBack', 'partyForward', 'partySync'])
    $(id).disabled = !online || countdown || !controls
  const hasHelper = document.documentElement.dataset.vaveControls === 'installed'
  let status = 'Manual playback'
  if (!controls) status = 'Update the Vave server'
  else if (linked) status = helperStatus
  else if (hasHelper) status = 'Link from the Netflix tab'
  else if (mineReady && !media.playing) status = 'You’re ready'
  else if (friendReady && !media.playing) status = '5s countdown when ready'
  write('partyStatus', status)
  $('partyStatus').dataset.linked = String(linked && helperStatus === 'In sync')
  // The helper reads a temporary local identifier, never the room credentials.
  const panel = $('netflixWatch')
  if (connected && !apk) {
    const clock = JSON.stringify({
      id: partyId,
      video: media.url.split('/').pop(),
      at: media.at,
      playing: media.playing,
      revision: media.revision ?? media.now,
      start: media.now - offset,
    })
    if (panel.dataset.clock !== clock) panel.dataset.clock = clock
  } else delete panel.dataset.clock
}
let pendingNetflix = null,
  netflixShares
function receiveNetflixShare() {
  if (apk) {
    window.vaveNetflixShare = (value) => {
      const link = netflixLink(value)
      if (!link) return toast('Share a Netflix title or watch link.')
      pendingNetflix = link
      if (dialog.open && $('netflixAddress')) $('netflixAddress').value = link
      else if (online && !media && !dialog.open) setupNetflix(link)
      else toast('Link ready. Tap Netflix in your room to review it.')
    }
    commands.push('I1')
    return
  }
  // An installed PWA can open a new window for a share. Offer the clean link
  // to an already open room too. No room codes, tokens or automatic invites.
  if ('BroadcastChannel' in window) {
    netflixShares = new BroadcastChannel('vave-netflix-share')
    netflixShares.onmessage = (e) => {
      const link = netflixLink(e.data)
      if (!link || !session || media) return
      pendingNetflix = link
      if (dialog.open && $('netflixAddress') && !$('netflixAddress').value) $('netflixAddress').value = link
      else toast('Netflix link received. Tap Netflix to review it.')
    }
  }
  if (!location.hash.startsWith('#netflix=')) return
  pendingNetflix = netflixLink('https://www.netflix.com' + location.hash.slice(9))
  history.replaceState(null, '', location.pathname)
  if (!pendingNetflix) return toast('Share a Netflix title or episode link.')
  if (!session) netflixShares?.postMessage(pendingNetflix)
  toast('Link ready. Tap Netflix in your Vave room to invite your friend.')
}
function setPartyDock(docked) {
  $('pipSpace').hidden = !docked
  $('netflixWatch').classList.toggle('docked', docked)
  $('partyDock').textContent = docked ? 'Controls' : 'PiP space'
  $('partyDock').setAttribute('aria-pressed', String(docked))
}
function initNetflix() {
  receiveNetflixShare()
  initPartyControls()
  $('netflix').onclick = () => setupNetflix()
  $('endNetflix').onclick = stop
  $('partyDock').onclick = () => {
    setPartyDock($('pipSpace').hidden)
    refreshNetflix()
  }
  $('partySeek').onclick = setPartyTime
  $('partyAction').onclick = () => {
    if (media?.mode !== 'netflix') return
    if (media.playing) partyCommand('pause', {revision: media.revision})
    else if (media.started) controlParty(true, media.at)
    else partyCommand('ready', { value: !media.ready[session.id] })
  }
  document.addEventListener('visibilitychange', refreshNetflix)
}
