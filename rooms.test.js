import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { connect, rooms } from './server.js'

function client() {
  const socket = new EventEmitter()
  socket.readyState = 1
  const history = []
  socket.send = (data) => history.push(JSON.parse(data))
  socket.close = () => {
    socket.readyState = 3
    socket.emit('close')
  }
  connect(socket)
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
