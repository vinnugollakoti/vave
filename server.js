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
    const username = Math.ceil(Date.now() / 1000 + 86400) + ':' + token()
    servers.push({
      urls: process.env.TURN_URL.split(','),
      username,
      credential: createHmac('sha1', process.env.TURN_SECRET).update(username).digest('base64'),
    })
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
      } else if (m.type === 'join' || m.type === 'resume') {
        room = rooms.get(m.code)
        if (!room) return error('Room not found. Check the code or create a new room.')
        if (m.type === 'resume') {
          me = room.peers.find((p) => p.token === m.token)
          if (!me) return error('This session expired. Create a new room.')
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
      })
      broadcast(room, {
        type: 'presence',
        online: room.peers.filter((p) => p.ws).length,
        paired: room.peers.length === 2,
      })
      return
    }
    if (me.ws !== ws || !rooms.has(room.code)) return
    if (m.type === 'leave') return end(room)
    const other = room.peers[1 - me.id]
    if (!other) return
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
    broadcast(room, {
      type: 'presence',
      online: room.peers.filter((p) => p.ws).length,
      paired: room.peers.length === 2,
    })
    me.timer = setTimeout(() => end(room), 120000)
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
export function serve(req, res) {
  let path = req.url.split('?')[0]
  if (path === '/') path = '/index.html'
  const ext = path.split('.').pop()
  if (!/^\/[\w-]+\.\w+$/.test(path) || !Object.hasOwn(mime, ext)) return res.writeHead(404).end()
  const file = new URL(
    path === '/hls.js' ? './node_modules/hls.js/dist/hls.min.js' : './public' + path,
    import.meta.url,
  )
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
