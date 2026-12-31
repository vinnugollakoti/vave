// Separate WebRTC audio-only connection for voice chat so video playback,
// seeking, switching sources, and video volume remain completely unaffected.
let voiceStream = null,
  voicePC = null,
  voiceActive = false,
  voiceMuted = false,
  voicePeers = [false, false],
  voiceIceQueue = [],
  voiceRetryTimer = null,
  voiceMakingOffer = false

function voiceAudioEl() {
  return $('voiceAudio')
}
function tuneOpus(sdp) {
  if (typeof sdp !== 'string') return sdp
  const opus = /^a=rtpmap:(\d+)\s+opus\/48000/im.exec(sdp)
  if (!opus) return sdp
  const pt = opus[1]
  const fmtpRe = new RegExp('^(a=fmtp:' + pt + '\\s+)(.*)$', 'im')
  const params = 'useinbandfec=1;usedtx=0;maxaveragebitrate=48000;ptime=20'
  if (fmtpRe.test(sdp)) {
    return sdp.replace(fmtpRe, (_, prefix, existing) => {
      const filtered = existing
        .split(';')
        .map((s) => s.trim())
        .filter((s) => s && !/^(useinbandfec|usedtx|maxaveragebitrate|ptime)=/i.test(s))
      return prefix + [...filtered, params].join(';')
    })
  }
  return sdp.replace(
    new RegExp('^(a=rtpmap:' + pt + '\\s+opus\\/48000[^\\r\\n]*)$', 'im'),
    '$1\r\na=fmtp:' + pt + ' ' + params,
  )
}
function updateVoiceUI() {
  const btn = $('voiceBtn')
  const mute = $('voiceMute')
  const mini = $('voiceMuteMini')
  if (!btn || !mute) return
  const otherInVoice = session ? !!voicePeers[1 - session.id] : false
  const connected = voicePC?.connectionState === 'connected'
  btn.classList.toggle('active', voiceActive)
  btn.classList.toggle('calling', !voiceActive && otherInVoice)
  btn.setAttribute('aria-pressed', String(voiceActive))
  btn.textContent = !voiceActive
    ? otherInVoice
      ? 'Join voice'
      : 'Voice'
    : connected
      ? 'In call'
      : otherInVoice
        ? 'Connecting…'
        : 'Waiting…'
  btn.title = voiceActive ? 'Leave voice call' : otherInVoice ? 'Friend is on voice — tap to join' : 'Start voice call'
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
  voiceIceQueue = []
  voiceMakingOffer = false
  if (voicePC) {
    voicePC.onicecandidate = voicePC.ontrack = voicePC.onconnectionstatechange = null
    voicePC.close()
    voicePC = null
  }
  const el = voiceAudioEl()
  if (el) {
    el.pause()
    el.srcObject = null
  }
}
function resetVoice() {
  const wasActive = voiceActive
  voiceActive = false
  voiceMuted = false
  voicePeers = [false, false]
  closeVoicePC()
  if (voiceStream) {
    voiceStream.getTracks().forEach((t) => t.stop())
    voiceStream = null
  }
  if (wasActive && ws?.readyState === 1) send({ type: 'voice-state', active: false })
  updateVoiceUI()
}
function voiceSendSignal(data) {
  send({ type: 'voice-signal', data })
}
function flushVoiceIce() {
  if (!voicePC?.remoteDescription) return
  const pending = voiceIceQueue
  voiceIceQueue = []
  for (const candidate of pending) {
    voicePC.addIceCandidate(candidate).catch(() => {})
  }
}
function ensureVoicePC() {
  if (voicePC) return voicePC
  if (!voiceStream) return null
  const peer = (voicePC = new RTCPeerConnection({ iceServers: ice || [] }))
  for (const track of voiceStream.getAudioTracks()) {
    track.enabled = !voiceMuted
    peer.addTrack(track, voiceStream)
  }
  peer.onicecandidate = (e) => {
    if (e.candidate && peer === voicePC) voiceSendSignal({ candidate: e.candidate })
  }
  peer.ontrack = (e) => {
    if (peer !== voicePC) return
    const el = voiceAudioEl()
    if (!el) return
    el.srcObject = e.streams[0] || new MediaStream([e.track])
    el.volume = 1
    el.muted = false
    el.play().catch((err) => {
      if (err?.name === 'NotAllowedError') {
        toast('Tap anywhere in the room to enable friend’s voice audio.')
        const resume = () => {
          el.play().catch(() => {})
        }
        document.addEventListener('pointerdown', resume, { once: true })
      }
    })
  }
  peer.onconnectionstatechange = () => {
    if (peer !== voicePC) return
    updateVoiceUI()
    if (peer.connectionState === 'failed' || peer.connectionState === 'disconnected') {
      clearTimeout(voiceRetryTimer)
      voiceRetryTimer = setTimeout(() => {
        if (voiceActive && session && voicePeers[1 - session.id] && online) {
          closeVoicePC()
          if (session.id === 0) startVoiceOffer()
          else voiceSendSignal({ ready: true })
        }
      }, 2500)
    }
  }
  return peer
}
async function startVoiceOffer() {
  if (!voiceActive || !voiceStream || !session || !voicePeers[1 - session.id] || voiceMakingOffer) return
  voiceMakingOffer = true
  try {
    const peer = ensureVoicePC()
    if (!peer) return
    const offer = await peer.createOffer({ offerToReceiveAudio: true })
    if (peer !== voicePC) return
    await peer.setLocalDescription({ type: offer.type, sdp: tuneOpus(offer.sdp) })
    voiceSendSignal({ offer: peer.localDescription })
  } catch {
    closeVoicePC()
  } finally {
    voiceMakingOffer = false
    updateVoiceUI()
  }
}
function handleVoicePresence(peers) {
  if (!Array.isArray(peers) || peers.length < 2 || !session) return
  voicePeers = [!!peers[0], !!peers[1]]
  const both = voiceActive && voicePeers[1 - session.id] && online
  if (!both) {
    closeVoicePC()
    updateVoiceUI()
    return
  }
  if (!voicePC) {
    if (session.id === 0) startVoiceOffer()
    else voiceSendSignal({ ready: true })
  }
  updateVoiceUI()
}
async function handleVoiceSignal(data) {
  if (!voiceActive || !voiceStream || !session || !data || typeof data !== 'object') return
  try {
    if (data.ready && session.id === 0) {
      closeVoicePC()
      await startVoiceOffer()
      return
    }
    if (data.offer) {
      closeVoicePC()
      const peer = ensureVoicePC()
      if (!peer) return
      await peer.setRemoteDescription(data.offer)
      flushVoiceIce()
      const answer = await peer.createAnswer()
      if (peer !== voicePC) return
      await peer.setLocalDescription({ type: answer.type, sdp: tuneOpus(answer.sdp) })
      voiceSendSignal({ answer: peer.localDescription })
      updateVoiceUI()
      return
    }
    if (data.answer && voicePC) {
      await voicePC.setRemoteDescription(data.answer)
      flushVoiceIce()
      updateVoiceUI()
      return
    }
    if (data.candidate) {
      if (voicePC?.remoteDescription) await voicePC.addIceCandidate(data.candidate)
      else voiceIceQueue.push(data.candidate)
    }
  } catch {
    /* Next presence/retry tick will recover cleanly without breaking video. */
  }
}
async function toggleVoice() {
  if (voiceActive) {
    resetVoice()
    return
  }
  if (!paired || !session) return toast('Join a room with your friend first.')
  if (!navigator.mediaDevices?.getUserMedia) {
    return toast('Microphone is unavailable in this browser or context (requires HTTPS).')
  }
  try {
    const capture = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
        sampleRate: 48000,
      },
      video: false,
    })
    if (!session) {
      capture.getTracks().forEach((t) => t.stop())
      return
    }
    voiceStream = capture
    voiceActive = true
    voiceMuted = false
    voiceStream.getAudioTracks().forEach((track) => {
      track.enabled = true
      track.onended = () => {
        if (voiceStream === capture) {
          toast('Microphone disconnected.')
          resetVoice()
        }
      }
    })
    voicePeers[session.id] = true
    send({ type: 'voice-state', active: true })
    if (voicePeers[1 - session.id] && online) {
      if (session.id === 0) startVoiceOffer()
      else voiceSendSignal({ ready: true })
    }
    updateVoiceUI()
  } catch (e) {
    const reason =
      e?.name === 'NotAllowedError'
        ? 'Microphone permission denied. Allow mic access and try again.'
        : 'Could not start voice call: ' + (e?.message || e?.name || 'mic unavailable') + '.'
    toast(reason)
  }
}
function toggleVoiceMute() {
  if (!voiceActive || !voiceStream) return
  voiceMuted = !voiceMuted
  for (const track of voiceStream.getAudioTracks()) track.enabled = !voiceMuted
  updateVoiceUI()
}
function initVoice() {
  $('voiceBtn').onclick = toggleVoice
  $('voiceMute').onclick = toggleVoiceMute
  if ($('voiceMuteMini')) $('voiceMuteMini').onclick = toggleVoiceMute
  updateVoiceUI()
}
