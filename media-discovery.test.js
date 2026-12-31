import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { discover, publishedVideos } from './media-discovery.js'

const page = 'https://video.example.test/watch'
const dns = async () => [{ address: '8.8.8.8' }]
function response(type, body = '', statusCode = 200, location) {
  return Object.assign(Readable.from([Buffer.from(body)]), {
    statusCode,
    headers: { 'content-type': type, location },
  })
}

test('extracts video tags and structured data, omits posters, audio and scripts', () => {
  const html = `
    <base href="https://cdn.example.test/path/">
    <meta property="og:video:secure_url" content="movie?a=1&amp;b=2">
    <video poster="/poster"><source src="movie?a=1&amp;b=2">
    <source type="application/vnd.apple.mpegurl" src="/playlist"></video>
    <audio><source src="/song"></audio>
    <script>const video = '<video src="/pretend">'</script>
    <script type="application/ld+json">{"@graph":[{"@type":"VideoObject","contentUrl":"../real"}]}</script>
    <video src="data:video/mp4,bad"></video><video src="http://example.test/plain"></video>
    <video src="https://name:pw@example.test/video"></video>
  `
  assert.deepEqual(publishedVideos(html, page), [
    { url: 'https://cdn.example.test/path/movie?a=1&b=2', hls: false },
    { url: 'https://cdn.example.test/playlist', hls: true },
    { url: 'https://cdn.example.test/real', hls: false },
  ])
})
test('uses MIME instead of a file extension and passes the checked address', async () => {
  for (const [type, hls] of [
    ['video/mp4; foo', false],
    ['application/x-mpegURL', true],
  ]) {
    const request = async (url, address, signal) => {
      assert.equal(url.href, page)
      assert.equal(address, '8.8.8.8')
      assert.ok(signal instanceof AbortSignal)
      return response(type)
    }
    assert.deepEqual(await discover(page + '#secret', { dns, request }), [{ url: page, hls }])
  }
})
test('checks a small media header for unlabelled downloads and ignores posters and HTML', async () => {
  for (const [body, expected] of [
    [Buffer.from('000000186674797069736f6d', 'hex'), { hls: false }],
    [Buffer.from('1a45dfa37765626d', 'hex'), { hls: false }],
    ['#EXTM3U\n#EXT-X-TARGETDURATION:6\n', { hls: true }],
    ['<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011">', { hls: false, format: 'dash' }],
    ['<html><img src="thumbnail.jpg"></html>', null],
    [Buffer.from('000000186674797061766966', 'hex'), null],
    [' '.repeat(512) + '#EXTM3U\n#EXT-X-TARGETDURATION:6\n', null],
  ]) {
    const request = async () => response('application/octet-stream', body)
    assert.deepEqual(await discover(page, { dns, request }), expected ? [{ url: page, ...expected }] : [])
  }
})
test('rejects local addresses, credentials, invalid ports and mixed DNS answers before connecting', async () => {
  const request = () => assert.fail('unexpected connection')
  for (const url of [
    'http://example.test',
    'https://user:pw@example.test/',
    'https://[::1]/',
    'https://127.1',
    'https://example.test:8443',
    'https://a.local',
    'file:///bad',
  ]) {
    assert.deepEqual(await discover(url, { dns, request }), [])
  }
  for (const address of ['10.0.0.5', '169.254.169.254', '127.0.0.1', '192.168.1.1', '::1', '100.64.0.1']) {
    assert.deepEqual(
      await discover(page, { dns: async () => [...(await dns()), { address }], request }),
      [],
    )
  }
})
test('validates each redirect, bounds redirects and response size', async () => {
  let calls = 0
  const request = async () => {
    calls++
    return response('text/html', '', 302, 'https://second.example.test/')
  }
  assert.deepEqual(
    await discover(page, {
      dns: async (host) => (host.startsWith('second') ? [{ address: '172.16.0.1' }] : dns()),
      request,
    }),
    [],
  )
  assert.equal(calls, 1)
  calls = 0
  await discover(page, { dns, request })
  assert.equal(calls, 4)
  const html = '<video src="first"></video>' + ' '.repeat(524288) + '<video src="last"></video>'
  assert.deepEqual(await discover(page, { dns, request: async () => response('text/html', html) }), [
    { url: 'https://video.example.test/first', hls: false },
  ])
  assert.deepEqual(await discover(page, { dns, request: async () => response('video/mp4', '', 403) }), [])
})

test('reads declarative sources from dynamic players without running their scripts', () => {
  const html = `
    <video data-src="/delayed.mp4"></video>
    <script type="application/json">{"props":{"hlsUrl":"/playlist","sources":[
      {"file":"/backup.webm"},{"src":"/poster.jpg"},{"src":"javascript:void(0)","type":"video/mp4"}
    ]}}</script>
    <script type="application/json">broken</script>
    <script>window.player = {"videoUrl":"/unpublished"}</script>
  `
  assert.deepEqual(publishedVideos(html, page), [
    { url: 'https://video.example.test/delayed.mp4', hls: false },
    { url: 'https://video.example.test/playlist', hls: true },
    { url: 'https://video.example.test/backup.webm', hls: false },
  ])
})

test('extensionless video manifests and streams preserve the player selection', async () => {
  for (const [type, props] of [
    ['application/dash+xml; charset=UTF-8', { format: 'dash' }],
    ['video/mp2t', { format: 'mpegts' }],
    ['video/x-flv', { format: 'flv' }],
    ['application/vnd.apple.mpegurl', { hls: true }],
    ['audio/mpegurl', { hls: true }],
  ]) {
    assert.deepEqual(await discover(page, { dns, request: async () => response(type) }), [
      { url: page, hls: false, ...props },
    ])
  }
})
test('discovers lazy video and player data without running site code', () => {
  const html = `<video data-lazy-src="/one.webm"></video>
    <div data-setup='{"sources":[{"src":"/two","type":"application/dash+xml"}]}'></div>
    <div data-sources='[{"file":"/three.flv"}]'></div>
    <div data-hls="/four" data-dash="/five" data-video-src="javascript:alert(0)"></div>
    <script type="application/json">{"dashUrl":"/six"}</script>`
  assert.deepEqual(
    publishedVideos(html, page).map((s) => [new URL(s.url).pathname, s.format || s.hls]),
    [
      ['/one.webm', false],
      ['/two', 'dash'],
      ['/three.flv', false],
      ['/four', true],
      ['/five', 'dash'],
      ['/six', 'dash'],
    ],
  )
})

test('looks inside a bounded number of public player frames and never executes their scripts', async () => {
  const calls = []
  const request = async (url) => {
    calls.push(url.pathname)
    return response(
      'text/html',
      url.pathname === '/watch'
        ? '<iframe src="https://ad.example.test/banner"></iframe><iframe data-src="/embed/player"></iframe><iframe allowfullscreen src="/alt"></iframe><iframe src="/video3"></iframe>'
        : '<iframe src="/player/nested"></iframe><script>jwplayer("clip").setup({"sources":[{"file":"/show.m3u8"}]});</script>',
    )
  }
  assert.deepEqual(await discover(page, { dns, request }), [
    { url: 'https://video.example.test/show.m3u8', hls: false },
  ])
  assert.deepEqual(calls, ['/watch', '/embed/player', '/alt'])
})
test('secondary player fetches use the same public DNS protections as the parent', async () => {
  const calls = []
  const request = async (url) => {
    calls.push(url.href)
    return response(
      'text/html',
      '<iframe src="https://private.example.test/player"></iframe><iframe allowfullscreen src="https://169.254.169.254/"></iframe>',
    )
  }
  const resolve = (host) => (host.startsWith('private') ? [{ address: '10.0.0.1' }] : dns())
  assert.deepEqual(await discover(page, { dns: resolve, request }), [])
  assert.deepEqual(calls, [page])
})
test('embedded providers are recognized without visiting them or following unrelated links', () => {
  const html = `<iframe src="//www.youtube-nocookie.com/embed/M7lc1UVf-VE?rel=0"></iframe>
 <div data-vimeo-id="1234567"></div>
 <script type="application/ld+json">{"@type":"VideoObject","embedUrl":"https://player.vimeo.com/video/1234"}</script>
 <script>jwplayer("x").setup({"sources":[{"file":tool()}]})</script>
 <iframe src="https://vimeo.com.example.test/video/123"></iframe>`
  assert.deepEqual(
    publishedVideos(html, page).map((x) => x.url),
    [
      'https://www.youtube.com/watch?v=M7lc1UVf-VE',
      'https://vimeo.com/1234567',
      'https://player.vimeo.com/video/1234',
    ],
  )
})
test('finds inline script player setups and escaped HTTPS stream URLs without running JS', () => {
  const html = `<script>
    const ready = true;
    hls.loadSource("https:\\/\\/cdn.example.test\\/live\\/master.m3u8?exp=1");
    jwplayer("main").setup({"sources":[{"file":"https://cdn.example.test/clip.mp4"}]});
    const thumb = "https://cdn.example.test/poster-thumb.mp4";
  </script>`
  assert.deepEqual(publishedVideos(html, page), [
    { url: 'https://cdn.example.test/clip.mp4', hls: false },
    { url: 'https://cdn.example.test/live/master.m3u8?exp=1', hls: true },
  ])
})
