// Separate WebRTC audio-only connection for voice chat so video playback,
// seeking, switching sources, and video volume remain completely separate
// at the app level (OS call routing or Bluetooth HFP may still affect volume).
let voiceStream = null,
  voicePC = null,
  voiceActive = false,
  voiceMuted = false,
  voiceStarting = false,
  voicePeers = [false, false],
  voiceIceQueue = [],
  voiceRetryTimer = null,
  voiceGen = 0,
  voiceActiveGen = 0,
  voiceResumeListener = null,
  voiceSessionEpoch = 0,
  voiceRetryCount = 0

function voiceAudioEl() {
  return $('voiceAudio')
}
function clearVoiceResumeListener() {
  if (voiceResumeListener) {
    document.removeEventListener('pointerdown', voiceResumeListener)
    voiceResumeListener = null
  }
}
function playVoiceAudio(el) {
  if (!el || !el.srcObject) return
  el.volume = 1
  el.muted = false
  el.play().catch((err) => {
    if (err?.name === 'NotAllowedError' && !voiceResumeListener) {
      toast('Tap anywhere in the room to enable friend’s voice audio.')
      voiceResumeListener = () => {
        clearVoiceResumeListener()
        playVoiceAudio(voiceAudioEl())
      }
      document.addEventListener('pointerdown', voiceResumeListener)
    }
  })
}
// RFC 7587: useinbandfec/usedtx/maxaveragebitrate belong in a=fmtp;
// ptime is a standalone media-level attribute (never inside a=fmtp).
function tuneOpus(sdp) {
  if (typeof sdp !== 'string') return sdp
  const opus = /^a=rtpmap:(\d+)\s+opus\/48000/im.exec(sdp)
  if (!opus) return sdp
  const pt = opus[1]
  const fmtpRe = new RegExp('^(a=fmtp:' + pt + '\\s+)(.*)$', 'im')
  const params = 'minptime=10;useinbandfec=1;usedtx=0;maxaveragebitrate=48000'
  let out = fmtpRe.test(sdp)
    ? sdp.replace(fmtpRe, (_, prefix, existing) => {
        const filtered = existing
          .split(';')
          .map((s) => s.trim())
          .filter((s) => s && !/^(minptime|useinbandfec|usedtx|maxaveragebitrate|ptime)=/i.test(s))
        return prefix + [...filtered, params].join(';')
      })
    : sdp.replace(
        new RegExp('^(a=rtpmap:' + pt + '\\s+opus\\/48000[^\\r\\n]*)$', 'im'),
        '$1\r\na=fmtp:' + pt + ' ' + params,
      )
  if (/^a=ptime:\d+/im.test(out)) out = out.replace(/^a=ptime:\d+/im, 'a=ptime:20')
  else out = out.replace(/^(m=audio[^\r\n]*)/im, '$1\r\na=ptime:20')
  return out
}
function updateVoiceUI() {
  const btn = $('voiceBtn')
  const mute = $('voiceMute')
  const mini = $('voiceMuteMini')
  if (!btn || !mute) return
  const otherInVoice = session ? !!voicePeers[1 - session.id] : false
  const state = voicePC?.connectionState
  const connected = state === 'connected'
  const retrying = state === 'disconnected' || state === 'failed'
  btn.classList.toggle('active', voiceActive)
  btn.classList.toggle('calling', !voiceActive && otherInVoice)
  btn.setAttribute('aria-pressed', String(voiceActive))
  btn.textContent = voiceStarting
    ? 'Starting…'
    : !voiceActive
      ? otherInVoice
        ? 'Join voice'
        : 'Voice'
      : connected
        ? 'In call'
        : retrying
          ? 'Reconnecting…'
          : otherInVoice
            ? 'Connecting…'
            : 'Waiting…'
  btn.title = voiceActive
    ? 'Leave voice call'
    : otherInVoice
      ? 'Friend is on voice — tap to join'
      : 'Start voice call'
  mute.hidden = !voiceActive
  mute.setAttribute('aria-pressed', String(voiceMuted))
  mute.title = voiceMuted ? 'Unmute microphone' : 'Mute microphone'
  mute.setAttribute('aria-label', voiceMuted ? 'Unmute microphone' : 'Mute microphone')
  if (mini) {
    mini.hidden = !voiceActive
    mini.setAttribute('aria-pressed', String(voiceMuted))
    mini.title = voiceMuted ? 'Unmute microphone' : 'Mute microphone'
    mini.setAttribute('aria-label', voiceMuted ? 'Unmute microphone' : 'Mute microphone')
  }
}
function closeVoicePC() {
  clearTimeout(voiceRetryTimer)
  voiceRetryTimer = null
  clearVoiceResumeListener()
  voiceIceQueue = []
  voiceActiveGen = 0
  if (voicePC) {
    const old = voicePC
    voicePC = null
    old.onicecandidate = old.ontrack = old.onconnectionstatechange = null
    old.close()
  }
  const el = voiceAudioEl()
  if (el) {
    el.pause()
    el.srcObject = null
  }
}
function resetVoice() {
  voiceSessionEpoch++
  const wasActive = voiceActive
  voiceStarting = false
  voiceActive = false
  voiceMuted = false
  voiceRetryCount = 0
  voicePeers = [false, false]
  closeVoicePC()
  if (voiceStream) {
    voiceStream.getTracks().forEach((t) => {
      t.onended = null
      t.stop()
    })
    voiceStream = null
  }
  if (wasActive && ws?.readyState === 1) send({ type: 'voice-state', active: false })
  updateVoiceUI()
}
function voiceSendSignal(data, gen = voiceActiveGen) {
  if (!gen || !voiceActive) return
  send({ type: 'voice-signal', data: { ...data, gen } })
}
function flushVoiceIce(peer) {
  if (!peer || peer !== voicePC || !peer.remoteDescription) return
  const pending = voiceIceQueue
  voiceIceQueue = []
  for (const candidate of pending) {
    peer.addIceCandidate(candidate).catch(() => {})
  }
}
async function acquireVoiceMic() {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
      sampleRate: 48000,
    },
    video: false,
  })
}
function bindVoiceTrackEnded(streamRef, track) {
  track.onended = () => {
    if (voiceStream !== streamRef || !voiceActive) return
    // Mobile OS builds can end a muted mic track; try silently restoring it
    // only when unmuting or let the user know when it happens live.
    if (!voiceMuted) {
      toast('Microphone disconnected.')
      resetVoice()
    }
  }
}
function applyVoiceMuteToSenders() {
  if (voiceStream) {
    for (const track of voiceStream.getAudioTracks()) {
      if (track.readyState === 'live') track.enabled = !voiceMuted
    }
  }
  if (voicePC) {
    for (const sender of voicePC.getSenders()) {
      if (sender.track?.kind === 'audio' && sender.track.readyState === 'live') {
        sender.track.enabled = !voiceMuted
      }
    }
  }
}
function scheduleVoiceRetry(peer, delayMs) {
  clearTimeout(voiceRetryTimer)
  voiceRetryTimer = setTimeout(() => {
    if (peer !== voicePC || !voiceActive || !session || !voicePeers[1 - session.id] || !online) return
    if (peer.connectionState === 'connected') return
    if (voiceRetryCount >= 5) {
      updateVoiceUI()
      return
    }
    voiceRetryCount++
    if (session.id === 0) {
      closeVoicePC()
      startVoiceOffer(true)
    } else {
      closeVoicePC()
      voiceActiveGen = ++voiceGen
      voiceSendSignal({ ready: true }, voiceActiveGen)
    }
  }, delayMs)
}
function createVoicePC(gen) {
  closeVoicePC()
  if (!voiceStream) return null
  voiceActiveGen = gen
  const peer = (voicePC = new RTCPeerConnection({ iceServers: ice || [] }))
  for (const track of voiceStream.getAudioTracks()) {
    track.enabled = !voiceMuted
    peer.addTrack(track, voiceStream)
  }
  peer.onicecandidate = (e) => {
    if (e.candidate && peer === voicePC) voiceSendSignal({ candidate: e.candidate }, gen)
  }
  peer.ontrack = (e) => {
    if (peer !== voicePC) return
    const el = voiceAudioEl()
    if (!el) return
    el.srcObject = e.streams[0] || new MediaStream([e.track])
    playVoiceAudio(el)
  }
  peer.onconnectionstatechange = () => {
    if (peer !== voicePC) return
    updateVoiceUI()
    if (peer.connectionState === 'connected') {
      clearTimeout(voiceRetryTimer)
      voiceRetryTimer = null
      voiceRetryCount = 0
      applyVoiceMuteToSenders()
      playVoiceAudio(voiceAudioEl())
      return
    }
    if (peer.connectionState === 'failed') {
      scheduleVoiceRetry(peer, 1500)
    } else if (peer.connectionState === 'disconnected') {
      // Transient blips (e.g. toggling mute or brief Wi-Fi jitter) often
      // self-recover without tearing down the call.
      scheduleVoiceRetry(peer, 6000)
    }
  }
  return peer
}
async function startVoiceOffer(iceRestart = false) {
  if (!voiceActive || !voiceStream || !session || !voicePeers[1 - session.id] || !online) return
  const gen = ++voiceGen
  const peer = createVoicePC(gen)
  if (!peer) return
  try {
    const offer = await peer.createOffer({ offerToReceiveAudio: true, iceRestart })
    if (peer !== voicePC) return
    await peer.setLocalDescription({ type: offer.type, sdp: tuneOpus(offer.sdp) })
    if (peer !== voicePC) return
    voiceSendSignal({ offer: peer.localDescription }, gen)
  } catch {
    if (peer === voicePC) closeVoicePC()
  } finally {
    updateVoiceUI()
  }
}
function handleVoicePresence(peers) {
  if (!Array.isArray(peers) || peers.length < 2 || !session) return
  voicePeers = [!!peers[0], !!peers[1]]
  const otherInVoice = voicePeers[1 - session.id]
  if (!voiceActive || !otherInVoice) {
    // Only tear down when a peer actually left voice — NOT on brief WS blips.
    closeVoicePC()
    updateVoiceUI()
    return
  }
  if (!online) {
    updateVoiceUI()
    return
  }
  if (!voicePC) {
    voiceRetryCount = 0
    if (session.id === 0) startVoiceOffer()
    else {
      voiceActiveGen = ++voiceGen
      voiceSendSignal({ ready: true }, voiceActiveGen)
    }
  }
  updateVoiceUI()
}
async function handleVoiceSignal(data) {
  if (!voiceActive || !voiceStream || !session || !data || typeof data !== 'object') return
  const incomingGen = Number.isSafeInteger(data.gen) && data.gen > 0 ? data.gen : null
  try {
    if (data.ready && session.id === 0) {
      // Do not tear down an active or connecting peer connection when a
      // duplicate ready arrives simultaneously during initial handshake.
      const st = voicePC?.connectionState
      if (voicePC && (st === 'connecting' || st === 'connected' || st === 'new')) return
      await startVoiceOffer()
      return
    }
    if (data.offer) {
      const gen = incomingGen || ++voiceGen
      const peer = createVoicePC(gen)
      if (!peer) return
      await peer.setRemoteDescription(data.offer)
      if (peer !== voicePC) return
      flushVoiceIce(peer)
      const answer = await peer.createAnswer()
      if (peer !== voicePC) return
      await peer.setLocalDescription({ type: answer.type, sdp: tuneOpus(answer.sdp) })
      if (peer !== voicePC) return
      voiceSendSignal({ answer: peer.localDescription }, gen)
      updateVoiceUI()
      return
    }
    if (data.answer && voicePC) {
      if (incomingGen && incomingGen !== voiceActiveGen) return
      if (voicePC.signalingState !== 'have-local-offer') return
      const peer = voicePC
      await peer.setRemoteDescription(data.answer)
      if (peer !== voicePC) return
      flushVoiceIce(peer)
      updateVoiceUI()
      return
    }
    if (data.candidate) {
      if (incomingGen && voiceActiveGen && incomingGen !== voiceActiveGen) return
      if (voicePC?.remoteDescription) {
        const peer = voicePC
        await peer.addIceCandidate(data.candidate)
      } else if (voiceIceQueue.length < 50) {
        voiceIceQueue.push(data.candidate)
      }
    }
  } catch {
    /* Non-fatal signaling error; retry timer recovers cleanly without touching video. */
  }
}
async function toggleVoice() {
  if (voiceStarting) return
  if (voiceActive) {
    resetVoice()
    return
  }
  if (!paired || !session) return toast('Join a room with your friend first.')
  if (!navigator.mediaDevices?.getUserMedia) {
    return toast('Microphone is unavailable in this browser or context (requires HTTPS).')
  }
  const epoch = voiceSessionEpoch
  const startToken = session.token
  voiceStarting = true
  updateVoiceUI()
  try {
    const capture = await acquireVoiceMic()
    if (epoch !== voiceSessionEpoch || !session || !paired || session.token !== startToken || voiceActive) {
      capture.getTracks().forEach((t) => t.stop())
      return
    }
    voiceStream = capture
    voiceActive = true
    voiceMuted = false
    voiceRetryCount = 0
    voiceStream.getAudioTracks().forEach((track) => {
      track.enabled = true
      bindVoiceTrackEnded(capture, track)
    })
    voicePeers[session.id] = true
    send({ type: 'voice-state', active: true })
    if (voicePeers[1 - session.id] && online) {
      if (session.id === 0) startVoiceOffer()
      else {
        voiceActiveGen = ++voiceGen
        voiceSendSignal({ ready: true }, voiceActiveGen)
      }
    }
  } catch (e) {
    const reason =
      e?.name === 'NotAllowedError'
        ? 'Microphone permission denied. Allow mic access and try again.'
        : 'Could not start voice call: ' + (e?.message || e?.name || 'mic unavailable') + '.'
    toast(reason)
  } finally {
    voiceStarting = false
    updateVoiceUI()
  }
}
async function toggleVoiceMute() {
  if (!voiceActive) return
  voiceMuted = !voiceMuted
  applyVoiceMuteToSenders()
  updateVoiceUI()
  // If unmuting and the OS ended the mic track while muted, seamlessly
  // re-acquire a live mic track and swap it onto the existing sender(s)
  // so voice resumes immediately with no "Connecting…" teardown.
  if (!voiceMuted) {
    const currentTracks = voiceStream?.getAudioTracks() || []
    const needsNewTrack = !currentTracks.length || currentTracks.every((t) => t.readyState !== 'live')
    if (needsNewTrack && navigator.mediaDevices?.getUserMedia) {
      const epoch = voiceSessionEpoch
      try {
        const fresh = await acquireVoiceMic()
        if (epoch !== voiceSessionEpoch || !voiceActive) {
          fresh.getTracks().forEach((t) => t.stop())
          return
        }
        const newTrack = fresh.getAudioTracks()[0]
        if (!newTrack) {
          fresh.getTracks().forEach((t) => t.stop())
          return
        }
        newTrack.enabled = !voiceMuted
        const oldStream = voiceStream
        voiceStream = fresh
        bindVoiceTrackEnded(fresh, newTrack)
        if (voicePC) {
          for (const sender of voicePC.getSenders()) {
            if (!sender.track || sender.track.kind === 'audio') {
              await sender.replaceTrack(newTrack).catch(() => {})
            }
          }
        }
        if (oldStream && oldStream !== fresh) {
          oldStream.getTracks().forEach((t) => {
            t.onended = null
            t.stop()
          })
        }
      } catch {
        voiceMuted = true
        toast('Could not reactivate microphone. Check mic permission.')
      }
      updateVoiceUI()
    }
    playVoiceAudio(voiceAudioEl())
  }
}
function initVoice() {
  $('voiceBtn').onclick = toggleVoice
  $('voiceMute').onclick = toggleVoiceMute
  if ($('voiceMuteMini')) $('voiceMuteMini').onclick = toggleVoiceMute
  updateVoiceUI()
}
