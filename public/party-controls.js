// Shared room controls for the bundled Android adapter and optional Chrome
// helper. Only timing and transport state leave the linked player.
let androidLinked = false
let androidKey = ''
let pollAfter = 0
let lastSample = null

function partyPosition(now = Date.now()) {
  const elapsed = (now + offset - media.now) / 1000
  const playing = media.playing && elapsed >= 0
  return {
    playing,
    at: media.at + (playing ? elapsed : 0),
    key: String(media.revision) + (playing ? '/play' : '/pause'),
  }
}

function controlParty(playing, at) {
  if (media?.mode !== 'netflix' || !media.started || Date.now() + offset < media.now) return
  partyCommand('control', { playing, at: Math.min(86399, Math.max(0, at)), revision: media.revision })
}

// Arm outgoing changes only after the player has followed this exact command.
// Ignore echoes of our own play/seek, missing position data, buffering and
// stale samples after a suspended tab or connection gap.
function playerChange(previous, sample, target, now) {
  const known = Number.isFinite(sample.at) && sample.at >= 0 && sample.at < 86400
  const aligned = sample.playing === target.playing && (!known || Math.abs(sample.at - target.at) < 1.6)
  const baseline = previous?.key === target.key && now - previous.time < 3200 && now >= previous.time
  const changed = baseline && (previous.playing !== sample.playing ||
    (known && previous.known && Math.abs(sample.at - previous.at -
      (previous.playing ? (now - previous.time) / 1000 : 0)) > 2.5))
  return {
    aligned, known, changed: Boolean(changed),
    next: aligned ? { key: target.key, time: now, at: sample.at, known, playing: sample.playing } : null,
  }
}

function reportPlayer(sample) {
  if (!partyId || sample?.id !== partyId || media?.mode !== 'netflix') return
  const now = Date.now()
  const target = partyPosition(now)
  if (sample.key !== target.key) return
  linkedUntil = now + 3500
  if (sample.waiting || typeof sample.playing !== 'boolean') {
    lastSample = null
    helperStatus = sample.waiting ? 'Buffering…' : 'Check player'
  } else {
    const result = playerChange(lastSample, sample, target, now)
    lastSample = result.next
    helperStatus = !result.aligned ? 'Check player' : !result.known ? 'Play/pause only' : 'In sync'
    if (result.changed && media.started && online && now + offset >= media.now) {
      lastSample = null
      controlParty(sample.playing, result.known ? sample.at : target.at)
    }
  }
  refreshNetflix()
}

function androidMessage(op, data = {}) {
  return 'M' + JSON.stringify({ op, id: partyId, ...data })
}

function releasePartyPlayer() {
  if (apk && partyId) {
    commands = commands.filter((c) => !c.startsWith('M'))
    commands.push(androidMessage('unlink'))
  }
  androidLinked = false
  androidKey = ''
  pollAfter = linkedUntil = 0
  lastSample = null
  helperStatus = ''
}

function nativePartyPoll() {
  if (!partyId || !androidLinked || document.hidden || ws?.readyState !== 1 ||
      (!online && !media.playing)) return ''
  const now = Date.now()
  const target = partyPosition(now)
  if (target.key !== androidKey && !(androidKey === '' && now < pollAfter)) {
    // Apply once per command. A rejected action never triggers a retry loop.
    androidKey = target.key
    pollAfter = now + 550
    return androidMessage('apply', target)
  }
  if (!androidKey || now < pollAfter) return ''
  pollAfter = now + 600
  return androidMessage('status', { key: target.key })
}

function confirmPlayerLink() {
  if (androidLinked) {
    releasePartyPlayer()
    refreshNetflix()
    return
  }
  const current = partyId
  modal('Link this Netflix player?',
    'Check that the right episode is open in Netflix. Linking moves it to the room time. Either viewer can play, pause and seek. Vave shares playback timing only. Unlink anytime.',
    'Link this player', () => {
      if (current === partyId && online) commands.push(androidMessage('link'))
    })
  const access = document.createElement('button')
  access.className = 'netflixLink'
  access.textContent = 'Manage notification access'
  access.onclick = () => {
    dialog.close()
    explainPlayerAccess()
  }
  $('details').append(access)
}

function explainPlayerAccess() {
  const current = partyId
  modal('Optional Android access',
    'Android requires notification access to control media in another app. This is a broad permission that can expose private notifications. Vave does not read or send them. Enable Vave playback controls only if comfortable, then return and tap Link player again. Revoke access here anytime or close to use the timer.',
    'Open Android settings', () => {
      if (current === partyId) commands.push(androidMessage('settings'))
    })
}

function onAndroidPlayer(sample) {
  if (!apk || !partyId || sample?.id !== partyId || media?.mode !== 'netflix') return
  if (sample.error) {
    releasePartyPlayer()
    refreshNetflix()
    if (sample.error === 'permission' && !dialog.open) return explainPlayerAccess()
    const reason = {
      missing: 'Start the episode in the Netflix app, then return and link again.',
      ambiguous: 'More than one Netflix player is active. Keep only one open.',
      changed: 'The Netflix player changed. Check the episode and link again.',
    }
    return toast(reason[sample.error] || 'Player controls unavailable. Follow the timer manually.')
  }
  if (sample.key === '') {
    androidLinked = true
    androidKey = ''
    pollAfter = 0
    linkedUntil = Date.now() + 3500
    helperStatus = 'Linking…'
    refreshNetflix()
    return
  }
  if (!androidLinked || sample.key !== androidKey || sample.applied) return
  // Wait for a buffering player before dispatching the command.
  if (sample.waiting) androidKey = ''
  reportPlayer(sample)
}

function initPartyControls() {
  if (apk) window.vaveNetflixStatus = onAndroidPlayer
  else window.addEventListener('vave-player-status', (e) => reportPlayer(e.detail))
  $('partyLink').onclick = confirmPlayerLink
  for (const [name, shift] of [['partyBack', -10], ['partyForward', 10], ['partySync', 0]]) {
    $(name).onclick = () => {
      if (media?.mode !== 'netflix') return
      const { playing, at } = partyPosition()
      if (media.started) controlParty(playing, at + shift)
      else partyCommand('seek', { at: Math.max(0, Math.min(86399, Math.round(at + shift))) })
    }
  }
}

