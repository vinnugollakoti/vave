import WebSocket from 'ws'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'

const { origin } = new URL(process.argv[2] || 'https://13.234.144.150')
const endpoint = origin.replace(/^http/, 'ws') + '/socket'
const sockets = []
const send = (socket, type, body = {}) => socket.send(JSON.stringify({ type, ...body }))

async function open() {
  const socket = new WebSocket(endpoint, { origin, handshakeTimeout: 8000 })
  sockets.push(socket)
  socket.on('error', () => {}) // Connection and message waiters handle failures.
  await once(socket, 'open')
  return socket
}

function wait(socket, type) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => fail(new Error('Timeout waiting for ' + type)), 8000)
    function clear() {
      clearTimeout(timer)
      socket.off('message', receive)
      socket.off('error', fail)
      socket.off('close', closed)
    }
    function fail(error) {
      clear()
      reject(error)
    }
    function closed() {
      fail(new Error('Disconnected waiting for ' + type))
    }
    function receive(raw) {
      let msg
      try {
        msg = JSON.parse(raw)
      } catch (error) {
        return fail(error)
      }
      if (msg.type === 'error') return fail(new Error(msg.message))
      if (msg.type !== type) return
      clear()
      resolve(msg)
    }
    socket.on('message', receive)
    socket.on('error', fail)
    socket.on('close', closed)
  })
}

try {
  const response = await fetch(origin, { signal: AbortSignal.timeout(8000), redirect: 'error' })
  assert.equal(response.status, 200)
  assert.match(await response.text(), /<title>Vave/i)
  console.log('PASS Vave homepage', origin)
  for (const path of [
    '/site-video.js',
    '/video-data.js',
    '/hls.js',
    '/dash.js',
    '/mpegts.js',
    '/browser.js',
    '/vimeo.js',
    '/vimeo-sdk.js',
    '/netflix.js',
    '/party-controls.js',
  ]) {
    const asset = await fetch(origin + path, {
      method: 'HEAD',
      signal: AbortSignal.timeout(8000),
      redirect: 'error',
    })
    assert.equal(asset.status, 200, path)
    assert.match(asset.headers.get('content-type') || '', /javascript/)
  }
  console.log('PASS website video player assets')
  const a = await open()
  send(a, 'ping', { time: Date.now() })
  await wait(a, 'pong')
  console.log('PASS WebSocket ping', endpoint)
  send(a, 'create', { netflix: true })
  const { code } = await wait(a, 'ready')
  assert.match(code, /^[A-Z2-9]{6}$/)
  const b = await open()
  send(b, 'join', { code, netflix: true })
  const joined = await wait(b, 'ready')
  assert.equal(joined.code, code)
  assert.equal(joined.paired, true)
  console.log('PASS create and join temporary room')
  // Invalid input exercises the protocol without an outbound site request.
  send(a, 'find-video', { url: '', id: 1 })
  assert.deepEqual((await wait(a, 'video-sources')).sources, [])
  console.log('PASS website discovery protocol')
  for (const [from, to] of [
    [a, b],
    [b, a],
  ]) {
    const key = randomUUID()
    send(from, 'chat', { key, text: 'Vave test' })
    assert.equal((await wait(to, 'chat')).key, key)
  }
  console.log('PASS two-way chat')
  send(a, 'share', { mode: 'url', url: '/sample.mp4' })
  const { media } = await wait(b, 'media')
  send(a, 'sync', { session: media.session, at: 5, playing: false })
  assert.equal((await wait(b, 'sync')).media.at, 5)
  send(a, 'stop', { session: media.session })
  assert.equal((await wait(b, 'media')).media, null)
  send(a, 'share', { mode: 'netflix', url: 'https://www.netflix.com/watch/12345678' })
  const party = (await wait(b, 'media')).media
  assert.equal(party.mode, 'netflix')
  const ready = { session: party.session, action: 'ready', value: true }
  // Both sockets receive each broadcast. Consume the first update on
  // both before checking the countdown, even when one socket is slower.
  const firstReady = Promise.all([wait(a, 'netflix-state'), wait(b, 'netflix-state')])
  send(a, 'netflix', ready)
  for (const state of await firstReady) assert.deepEqual(state.media.ready, [true, false])
  const countdown = Promise.all([wait(a, 'netflix-state'), wait(b, 'netflix-state')])
  send(b, 'netflix', ready)
  for (const state of await countdown) assert.equal(state.media.playing, true)
  send(a, 'stop', { session: party.session })
  assert.equal((await wait(b, 'media')).media, null)
  console.log('PASS Netflix invitation and shared countdown')
  send(a, 'share', { mode: 'live' })
  const live = await wait(b, 'media')
  send(b, 'signal', { session: live.media.session, data: { ready: true } })
  assert.equal((await wait(a, 'signal')).data.ready, true)
  console.log('PASS playback synchronization messages and WebRTC signaling')
  send(a, 'leave')
  await wait(b, 'ended')
  console.log('PASS room closed')
} catch (error) {
  console.error('FAIL', error.cause?.message || error.message)
  process.exitCode = 1
} finally {
  for (const socket of sockets) {
    if (socket.readyState === WebSocket.OPEN) send(socket, 'leave')
    socket.close()
    setTimeout(() => socket.terminate(), 1000).unref()
  }
}
