import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { connect, rooms } from './server.js'

function client(resolveVideos) {
  const socket = new EventEmitter()
  socket.readyState = 1
  const history = []
  socket.send = (data) => history.push(JSON.parse(data))
  socket.close = () => {
    socket.readyState = 3
    socket.emit('close')
  }
  connect(socket, resolveVideos)
  return {
    close: socket.close,
    history,
    send: (type, data = {}) => socket.emit('message', JSON.stringify({ ...data, type })),
    last: (type) => history.findLast((item) => item.type === type),
  }
}
function pair() {
  const a = client(),
    b = client()
  a.send('create')
  const { code } = a.last('ready')
  b.send('join', { code })
  return { a, b, code }
}
test('two slots, a private resume token, and explicit exit', () => {
  const { a, b, code } = pair()
  const stranger = client()
  assert.equal(a.last('presence').online, 2)
  b.close()
  assert.equal(a.last('presence').online, 1)
  stranger.send('join', { code })
  stranger.send('resume', { code, token: 'bad' })
  assert.equal(stranger.history.filter((m) => m.type === 'error').length, 2)
  const same = client()
  same.send('resume', b.last('ready'))
  assert.equal(same.last('ready').id, 1)
  assert.equal(a.last('presence').online, 2)
  a.send('leave')
  assert.ok(same.last('ended'))
  assert.equal(rooms.has(code), false)
})
test('chat retries are idempotent and room history is bounded', () => {
  const { a, b, code } = pair()
  a.send('chat', { text: '  hello ', key: 'one' })
  a.send('chat', { text: 'hello', key: 'one' })
  assert.deepEqual(
    b.history.filter((m) => m.type === 'chat').map((m) => m.text),
    ['hello'],
  )
  for (let i = 0; i < 103; i++) a.send('chat', { text: String(i), key: String(i) })
  assert.equal(rooms.get(code).chat.length, 100)
  assert.equal(rooms.get(code).chat[0].text, '3')
  b.send('leave')
})
test('reject unsafe URLs, simultaneous sharing, stale updates, and viewer seeks', () => {
  const { a, b, code } = pair()
  const room = rooms.get(code)
  a.send('share', { mode: 'url', url: 'javascript:alert(1)' })
  assert.equal(room.media, null)
  a.send('share', { mode: 'url', url: '/sample.mp4' })
  const session = room.media.session
  b.send('share', { mode: 'live' })
  b.send('sync', { session, at: 99 })
  assert.equal(room.media.at, 0)
  a.send('sync', { session, at: 9 })
  assert.equal(b.last('sync').media.at, 9)
  b.send('stop', { session })
  b.send('share', { mode: 'live' })
  a.send('stop', { session })
  assert.equal(room.media.mode, 'live')
  b.send('signal', { session: room.media.session, data: { offer: 'sdp' } })
  assert.equal(a.last('signal').data.offer, 'sdp')
  a.send('leave')
})

test('only the paired requester sees discovery results and lookups are throttled', async () => {
  let calls = 0
  const sources = [{ url: 'https://video.example.test/stream', hls: false }]
  const a = client(async () => {
    calls++
    return sources
  })
  const b = client()
  a.send('create')
  const { code } = a.last('ready')
  const find = () => a.send('find-video', { url: 'https://video.example.test/watch', id: 5 })
  find()
  assert.equal(calls, 0)
  b.send('join', { code })
  find()
  await new Promise((done) => setImmediate(done))
  assert.deepEqual(a.last('video-sources'), { type: 'video-sources', id: 5, sources })
  find()
  assert.equal(calls, 1)
  assert.deepEqual(a.last('video-sources').sources, [])
  assert.equal(b.last('video-sources'), undefined)
  assert.equal(rooms.get(code).media, null)
  a.send('leave')
})

function netflixPair() {
  const a = client(),
    b = client()
  a.send('create', { netflix: true })
  const { code } = a.last('ready')
  b.send('join', { code, netflix: true })
  const url = 'https://www.netflix.com/watch/12345678'
  return { a, b, room: rooms.get(code), url }
}
test('Netflix needs two capable clients and canonical URLs only', () => {
  const { a, b, room, url } = netflixPair()
  for (const invalid of [
    url + '?token=x',
    url + '#foo',
    'https://netflix.com.example/watch/123',
    'https://www.netflix.com/title/no',
    'javascript:void(0)',
    null,
    [url],
  ]) {
    a.send('share', { mode: 'netflix', url: invalid })
    assert.equal(room.media, null)
  }
  assert.equal(b.last('presence').netflix, true)
  a.send('leave')
  const legacy = pair()
  legacy.a.send('share', { mode: 'netflix', url })
  assert.equal(legacy.b.last('presence').netflix, false)
  assert.equal(rooms.get(legacy.code).media, null)
  legacy.b.send('leave')
})
test('Netflix countdown is server-timed, pause and time changes reset readiness', () => {
  const { a, b, room, url } = netflixPair()
  a.send('share', { mode: 'netflix', url })
  const { session } = room.media
  const ready = { session, action: 'ready', value: true }
  a.send('netflix', ready)
  a.send('netflix', ready)
  assert.deepEqual(room.media.ready, [true, false])
  b.send('netflix', { ...ready, session: 'wrong' })
  b.send('netflix', { session, action: 'seek', at: -5 })
  assert.equal(room.media.playing, false)
  assert.equal(room.media.at, 0)
  b.send('netflix', { session, action: 'seek', at: 75 })
  assert.deepEqual(room.media.ready, [false, false])
  b.send('netflix', ready)
  const start = Date.now()
  a.send('netflix', ready)
  assert.ok(room.media.playing && room.media.now >= start + 5000)
  assert.deepEqual(a.last('netflix-state'), b.last('netflix-state'))
  b.send('netflix', { session, action: 'seek', at: 90 })
  a.send('sync', { session, at: 200, playing: false })
  assert.equal(room.media.at, 75)
  room.media.now = Date.now() - 3000
  b.send('netflix', { session, action: 'pause' })
  assert.ok(room.media.at >= 78 && room.media.at < 79)
  assert.deepEqual(room.media.ready, [false, false])
  a.send('stop', { session })
  assert.equal(room.media, null)
  b.send('leave')
})
test('Netflix cancels a countdown on disconnect and restores the room on resume', () => {
  const { a, b, room, url } = netflixPair()
  b.send('share', { mode: 'netflix', url })
  const ready = { session: room.media.session, action: 'ready', value: true }
  a.send('netflix', ready)
  b.send('netflix', ready)
  assert.equal(room.media.playing, true)
  b.close()
  assert.equal(room.media.playing, false)
  assert.deepEqual(room.media.ready, [false, false])
  const resumed = client()
  resumed.send('resume', { ...b.last('ready'), netflix: true })
  assert.deepEqual(resumed.last('ready').media, room.media)
  a.send('leave')
})
test('Netflix controls require a completed countdown, a matching revision and an active pair', () => {
  const { a, b, room, url } = netflixPair()
  a.send('share', { mode: 'netflix', url })
  const { session } = room.media
  const change = { session, action: 'control', playing: false, at: 42.75, revision: 0 }
  b.send('netflix', change)
  assert.equal(room.media.at, 0)
  const ready = { session, action: 'ready', value: true }
  a.send('netflix', ready)
  b.send('netflix', ready)
  change.revision = room.media.revision
  b.send('netflix', change)
  assert.equal(room.media.playing, true)
  room.media.now = Date.now() - 2000
  for (const invalid of [
    { at: -5 },
    { at: 86400 },
    { at: '5' },
    { playing: 1 },
    { revision: null },
    { session: 'old' },
  ])
    a.send('netflix', { ...change, ...invalid })
  assert.equal(room.media.at, 0)
  b.send('netflix', change)
  assert.equal(room.media.playing, false)
  assert.equal(room.media.at, change.at)
  assert.deepEqual(a.last('netflix-state'), b.last('netflix-state'))
  const rev = room.media.revision
  a.send('netflix', { ...change, playing: true, at: 5 })
  assert.equal(room.media.revision, rev)
  a.send('netflix', { ...change, playing: true, revision: rev })
  assert.equal(room.media.playing, true)
  assert.equal(room.media.revision, rev + 1)
  b.send('netflix', { session, action: 'pause', revision: rev })
  assert.equal(room.media.playing, true)
  b.close()
  a.send('netflix', { ...change, revision: room.media.revision })
  assert.equal(room.media.playing, true)
  a.send('leave')
})

test('Android browser handoff moves one seat, rotates the token and keeps chat private', () => {
  const { a, b, code } = pair()
  a.send('chat', { text: 'Still here', key: 'test' })
  const original = a.last('ready').token
  a.send('prepare-browser', { id: 9 })
  const { ticket } = a.last('browser-link')
  assert.equal(b.last('browser-link'), undefined)
  assert.notEqual(ticket, original)
  const phone = client()
  phone.send('browser-transfer', { code, ticket: 'wrong' })
  assert.ok(phone.last('error'))
  assert.equal(phone.last('ready'), undefined)
  phone.send('browser-transfer', { code, ticket })
  assert.equal(phone.last('ready').id, 0)
  assert.notEqual(phone.last('ready').token, original)
  assert.equal(phone.last('ready').chat[0].text, 'Still here')
  const replay = client()
  replay.send('browser-transfer', { code, ticket })
  replay.send('resume', { code, token: original })
  assert.equal(replay.last('ready'), undefined)
  assert.equal(rooms.get(code).peers.length, 2)
  phone.send('leave')
})

test('expired browser transfers and transfers during playback fail closed', () => {
  const { a, b, code } = pair()
  a.send('prepare-browser', { id: 1 })
  const first = a.last('browser-link').ticket
  const next = client()
  rooms.get(code).peers[0].transfer.expires = Date.now() - 10
  next.send('browser-transfer', { code, ticket: first })
  a.send('prepare-browser', { id: 2 })
  const second = a.last('browser-link').ticket
  b.send('share', { mode: 'live' })
  next.send('browser-transfer', { code, ticket: second })
  assert.equal(next.last('ready'), undefined)
  assert.ok(rooms.get(code).media)
  a.send('leave')
})

test('voice signaling runs independently of video playback and clears on disconnect', () => {
  const { a, b } = pair()
  a.send('voice-state', { active: true })
  assert.deepEqual(a.last('voice-presence').peers, [true, false])
  assert.deepEqual(b.last('voice-presence').peers, [true, false])
  // Signals are ignored until both peers join voice.
  a.send('voice-signal', { data: { offer: { type: 'offer', sdp: 'v=0' } } })
  assert.equal(b.last('voice-signal'), undefined)
  b.send('voice-state', { active: true })
  assert.deepEqual(a.last('voice-presence').peers, [true, true])
  a.send('voice-signal', { data: { offer: { type: 'offer', sdp: 'v=0' }, gen: 1, extra: 'drop' } })
  assert.deepEqual(b.last('voice-signal').data, { offer: { type: 'offer', sdp: 'v=0' }, gen: 1 })
  b.send('voice-signal', { data: ['invalid'] })
  assert.deepEqual(a.last('voice-signal'), undefined)
  b.send('voice-signal', { data: { answer: { type: 'answer', sdp: 'v=0' }, gen: 1 } })
  assert.deepEqual(a.last('voice-signal').data, { answer: { type: 'answer', sdp: 'v=0' }, gen: 1 })
  // Resuming clears stale voice state so a fresh tab never appears stuck in a call.
  const b2 = client()
  b2.send('resume', { ...b.last('ready') })
  assert.deepEqual(a.last('voice-presence').peers, [true, false])
  b2.close()
  assert.deepEqual(a.last('voice-presence').peers, [true, false])
  a.send('leave')
})
