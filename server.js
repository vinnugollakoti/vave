import { createServer } from 'node:http'
import { randomBytes, randomInt, createHmac } from 'node:crypto'
import { statSync, createReadStream } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { discover } from './media-discovery.js'
import { WebSocketServer } from 'ws'

export const rooms = new Map()
const token = () => randomBytes(18).toString('base64url')
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
function createCode() {
  let code
  do {
    code = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join('')
  } while (rooms.has(code))
  return code
}
function iceServers() {
  const servers = [{ urls: 'stun:stun.l.google.com:19302' }]
  if (process.env.TURN_SECRET && process.env.TURN_URL) {
    const urls = process.env.TURN_URL.split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (urls.length) {
      const username = Math.ceil(Date.now() / 1000 + 86400) + ':' + token()
      servers.push({
        urls,
        username,
        credential: createHmac('sha1', process.env.TURN_SECRET).update(username).digest('base64'),
      })
    }
  }
  return servers
}
function send(ws, msg) {
  if (ws?.bufferedAmount > 1024 * 1024) return ws.terminate()
  if (ws?.readyState === 1) ws.send(JSON.stringify(msg))
}
function broadcast(room, msg) {
  for (const peer of room.peers) send(peer.ws, msg)
}
function end(room) {
  rooms.delete(room.code)
  for (const peer of room.peers) {
    clearTimeout(peer.timer)
    send(peer.ws, { type: 'ended' })
    peer.ws?.close()
  }
}
let activeLookups = 0

// Both devices play locally through Netflix. The server only coordinates a
// title, readiness and a reference clock. No player or credential access.
function pauseNetflix(media, now) {
  if (now < media.now) media.started = false
  if (media.playing) media.at += Math.max(0, now - media.now) / 1000
  media.now = now
  media.playing = false
  media.ready = [false, false]
}

function updateNetflix(room, me, m, now) {
  const media = room.media
  const connected = room.peers.every((p) => p.ws?.readyState === 1)
  if (m.revision !== undefined && m.revision !== media.revision) return
  if (m.action === 'ready' && !media.playing && typeof m.value === 'boolean') {
    if (!connected) return
    media.ready[me.id] = m.value
    if (media.ready.every(Boolean)) {
      media.now = now + 5000
      media.playing = true
      media.started = true
      media.revision++
    }
  } else if (m.action === 'pause' && media.playing) {
    pauseNetflix(media, now)
    media.revision++
  } else if (m.action === 'control') {
    // Both viewers must have agreed to start. A report from a delayed
    // player must never undo a newer room command or cancel the countdown.
    if (
      !connected ||
      !media.started ||
      now < media.now ||
      m.revision !== media.revision ||
      typeof m.playing !== 'boolean' ||
      !Number.isFinite(m.at) ||
      m.at < 0 ||
      m.at >= 86400
    )
      return
    media.now = now
    media.at = m.at
    media.playing = m.playing
    media.ready = [false, false]
    media.revision++
  } else if (
    m.action === 'seek' &&
    !media.playing &&
    Number.isSafeInteger(m.at) &&
    m.at >= 0 &&
    m.at < 86400
  ) {
    pauseNetflix(media, now)
    media.at = m.at
    media.revision++
  } else return
  broadcast(room, { type: 'netflix-state', media })
}

export function connect(ws, resolveVideos = discover) {
  let room,
    me,
    count = 0,
    start = Date.now()
  const error = (message) => send(ws, { type: 'error', message })
  ws.on('error', () => ws.terminate())
  ws.on('message', (raw) => {
    const now = Date.now()
    if (now - start > 5000) {
      count = 0
      start = now
    }
    if (++count > 150) return ws.close(1008)
    let m
    try {
      m = JSON.parse(raw)
    } catch {
      return
    }
    if (!m || typeof m.type !== 'string') return
    if (m.type === 'ping') return send(ws, { type: 'pong', time: m.time, now })
    if (!me) {
      if (m.type === 'create') {
        if (rooms.size >= 5000) return error('Server busy. Please try later.')
        room = { code: createCode(), peers: [], chat: [], media: null }
        rooms.set(room.code, room)
      } else if (m.type === 'join' || m.type === 'resume' || m.type === 'browser-transfer') {
        room = rooms.get(m.code)
        if (!room) return error('Room not found. Check the code or create a new room.')
        if (m.type !== 'join') {
          if (m.type === 'browser-transfer') {
            const seat = room.peers.find(
              (p) => p.transfer && p.transfer.ticket === m.ticket && p.transfer.expires > now,
            )
            if (!seat || room.media) return error('Room transfer expired or playback already started.')
            me = seat
            me.token = token()
          } else {
            me = room.peers.find((p) => p.token === m.token)
            if (!me) return error('This session expired. Create a new room.')
          }
          delete me.transfer
          me.voice = false
          clearTimeout(me.timer)
          const previous = me.ws
          me.ws = ws
          previous?.close(4001)
        } else if (room.peers.length === 2) return error('This room already has two people.')
      } else return
      if (!me) {
        me = { token: token(), id: room.peers.length, ws }
        room.peers.push(me)
      }
      me.netflix = m.netflix === true
      if (room.media?.mode === 'netflix' && !me.netflix) {
        room.media = null
        broadcast(room, { type: 'media', media: null })
      }
      send(ws, {
        type: 'ready',
        code: room.code,
        token: me.token,
        id: me.id,
        chat: room.chat,
        media: room.media,
        now,
        ice: iceServers(),
        paired: room.peers.length === 2,
        browserTransfer: true,
        voice: room.peers.map((p) => !!p.voice),
      })
      broadcast(room, {
        type: 'presence',
        online: room.peers.filter((p) => p.ws).length,
        paired: room.peers.length === 2,
        netflix: room.peers.every((p) => p.netflix),
      })
      if (room.peers.length === 2) {
        broadcast(room, { type: 'voice-presence', peers: room.peers.map((p) => !!p.voice) })
      }
      return
    }
    if (me.ws !== ws || !rooms.has(room.code)) return
    if (m.type === 'leave') return end(room)
    const other = room.peers[1 - me.id]
    if (!other) return
    if (m.type === 'voice-state' && typeof m.active === 'boolean') {
      me.voice = m.active
      return broadcast(room, { type: 'voice-presence', peers: room.peers.map((p) => !!p.voice) })
    }
    if (m.type === 'voice-signal' && m.data && typeof m.data === 'object' && !Array.isArray(m.data)) {
      const allowed = new Set(['ready', 'offer', 'answer', 'candidate', 'gen'])
      const clean = {}
      for (const [k, v] of Object.entries(m.data)) {
        if (allowed.has(k)) clean[k] = v
      }
      if (Object.keys(clean).length && me.voice && other.voice && other.ws?.readyState === 1)
        send(other.ws, { type: 'voice-signal', data: clean })
      return
    }
    if (m.type === 'prepare-browser' && Number.isSafeInteger(m.id)) {
      if (room.media || other.ws?.readyState !== 1) return
      me.transfer = { ticket: token(), expires: now + 60000 }
      return send(ws, { type: 'browser-link', ticket: me.transfer.ticket, id: m.id })
    }
    if (m.type === 'share') for (const peer of room.peers) delete peer.transfer
    if (m.type === 'find-video' && typeof m.url === 'string' && Number.isSafeInteger(m.id)) {
      const reply = (sources) => send(ws, { type: 'video-sources', id: m.id, sources })
      if (room.media || !other.ws || activeLookups >= 8 || me.finding || now - (me.lastFind || 0) < 2000)
        return reply([])
      me.finding = true
      me.lastFind = now
      activeLookups++
      resolveVideos(m.url)
        .then(reply, () => reply([]))
        .finally(() => {
          me.finding = false
          activeLookups--
        })
      return
    }
    if (
      m.type === 'chat' &&
      typeof m.text === 'string' &&
      m.text.trim() &&
      m.text.length <= 1500 &&
      typeof m.key === 'string' &&
      /^[\w-]{1,64}$/.test(m.key)
    ) {
      const old = room.chat.find((c) => c.key === m.key && c.from === me.id)
      if (old) return send(ws, old)
      const entry = { type: 'chat', text: m.text.trim(), from: me.id, now, key: m.key }
      room.chat.push(entry)
      if (room.chat.length > 100) room.chat.shift()
      broadcast(room, entry)
    }
    if (m.type === 'share' && m.mode === 'netflix') {
      if (room.media || !room.peers.every((p) => p.netflix && p.ws?.readyState === 1)) return
      if (
        typeof m.url !== 'string' ||
        !/^https:\/\/www\.netflix\.com\/(?:title|watch)\/[1-9]\d{0,11}$/.test(m.url)
      )
        return
      room.media = {
        mode: 'netflix',
        owner: me.id,
        session: token(),
        url: m.url,
        title: typeof m.title === 'string' ? m.title.trim().slice(0, 60) : '',
        revision: 0,
        started: false,
        at: 0,
        playing: false,
        now,
        ready: [false, false],
      }
      return broadcast(room, { type: 'media', media: room.media })
    }
    if (m.type === 'share' && !room.media) {
      if (m.mode === 'url') {
        if (typeof m.url !== 'string' || m.url.length > 8192) return
        if (m.url !== '/sample.mp4') {
          try {
            const u = new URL(m.url)
            if (u.protocol !== 'https:' || u.username || u.password) return
          } catch {
            return
          }
        }
      } else if (m.mode !== 'live') return
      room.media = {
        mode: m.mode,
        url: m.mode === 'url' ? m.url : null,
        ...(m.mode === 'url' && m.url !== '/sample.mp4' && ['dash', 'mpegts', 'flv'].includes(m.format)
          ? { format: m.format }
          : {}),
        ...(m.mode === 'url' && m.hls === true && m.url !== '/sample.mp4' ? { hls: true } : {}),
        owner: me.id,
        session: token(),
        at: 0,
        playing: true,
        now,
      }
      broadcast(room, { type: 'media', media: room.media })
    }
    const media = room.media
    if (!media || m.session !== media.session) return
    if (m.type === 'stop') {
      room.media = null
      broadcast(room, { type: 'media', media: null })
    } else if (m.type === 'netflix' && media.mode === 'netflix') {
      updateNetflix(room, me, m, now)
    } else if (
      m.type === 'sync' &&
      media.mode === 'url' &&
      me.id === media.owner &&
      Number.isFinite(m.at) &&
      m.at >= 0
    ) {
      Object.assign(media, { at: m.at, playing: !!m.playing, now })
      send(other.ws, { type: 'sync', media })
    } else if (m.type === 'signal' && media.mode === 'live') {
      send(other.ws, { type: 'signal', data: m.data, session: m.session })
    }
  })
  ws.on('close', () => {
    if (!me || me.ws !== ws || rooms.get(room.code) !== room) return
    me.ws = null
    if (me.voice) {
      me.voice = false
      broadcast(room, { type: 'voice-presence', peers: room.peers.map((p) => !!p.voice) })
    }
    const media = room.media
    if (media?.mode === 'netflix' && (!media.playing || media.now > Date.now())) {
      pauseNetflix(media, Date.now())
      media.started = false
      media.revision++
      broadcast(room, { type: 'netflix-state', media })
    }
    broadcast(room, {
      type: 'presence',
      online: room.peers.filter((p) => p.ws).length,
      paired: room.peers.length === 2,
    })
    // Phones can suspend Vave while Netflix is in the foreground. Reserve
    // the room for a movie, while keeping the usual timeout for other modes.
    const watching = media?.mode === 'netflix' && media.playing
    me.timer = setTimeout(() => end(room), watching ? 3 * 60 * 60 * 1000 : 120000)
    me.timer.unref()
  })
}

const mime = {
  html: 'text/html',
  js: 'text/javascript',
  css: 'text/css',
  png: 'image/png',
  webmanifest: 'application/manifest+json',
  mp4: 'video/mp4',
}
const players = new Map([
  ['/vimeo-sdk.js', './node_modules/@vimeo/player/dist/player.min.js'],
  ['/hls.js', './node_modules/hls.js/dist/hls.min.js'],
  ['/dash.js', './node_modules/dashjs/dist/modern/umd/dash.mediaplayer.min.js'],
  ['/mpegts.js', './node_modules/mpegts.js/dist/mpegts.js'],
])
export function serve(req, res) {
  let path = req.url.split('?')[0]
  if (path === '/') path = '/index.html'
  const ext = path.split('.').pop()
  if (!/^\/[\w-]+\.\w+$/.test(path) || !Object.hasOwn(mime, ext)) return res.writeHead(404).end()
  const file = new URL(players.get(path) || './public' + path, import.meta.url)
  let size
  try {
    size = statSync(file).size
  } catch {
    return res.writeHead(404).end()
  }
  res.setHeader('Content-Type', mime[ext])
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('Accept-Ranges', 'bytes')
  let start = 0,
    end = size - 1
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range)
  if (range) {
    start = +range[1]
    if (range[2]) end = Math.min(+range[2], end)
    if (start > end) return res.writeHead(416).end()
    res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`)
  }
  res.writeHead(range ? 206 : 200, { 'Content-Length': end - start + 1 })
  if (req.method === 'HEAD') return res.end()
  const stream = createReadStream(file, { start, end })
  res.on('close', () => stream.destroy())
  stream.on('error', () => res.destroy())
  stream.pipe(res)
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createServer(serve)
  const wss = new WebSocketServer({
    server,
    path: '/socket',
    maxPayload: 65536,
    verifyClient: ({ origin, req }) =>
      (['null', 'file://'].includes(origin) && process.env.ALLOW_APK !== '0') ||
      ['http://', 'https://'].some((p) => origin === p + req.headers.host),
  })
  wss.on('error', (error) => {
    console.error('Cannot start Vave:', error.message)
    process.exitCode = 1
  })
  wss.on('connection', (ws) => {
    ws.alive = true
    ws.on('pong', () => (ws.alive = true))
    connect(ws)
  })
  setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) ws.terminate()
      else {
        ws.alive = false
        ws.ping()
      }
    }
  }, 15000).unref()
  server.listen(process.env.PORT || 3000, process.env.HOST || '0.0.0.0', () =>
    console.log('Vave listening on', server.address()),
  )
}
