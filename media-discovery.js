// Optional, bounded metadata lookup for a public HTTPS page. Never forward
// cookies, run page scripts, proxy media, or serve the page's markup.
import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { get } from 'node:https'
import sax from 'sax'
import {
  readVideoData,
  mediaInfo,
  directMedia,
  embeddedSource,
  readPlayerSetup,
} from './public/video-data.js'

const reserved = new BlockList()
for (const subnet of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
]) {
  const [address, prefix] = subnet.split('/')
  reserved.addSubnet(address, Number(prefix))
}

function publicURL(raw, base) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 4096) return
  let url
  try {
    url = new URL(raw, base)
  } catch {
    return
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !url.hostname.includes('.') ||
    isIP(url.hostname) ||
    url.hostname.startsWith('[') ||
    /(?:^|\.)(?:local|localhost|internal|home|onion)\.?$/i.test(url.hostname)
  )
    return
  url.hash = ''
  if (url.href.length <= 4096) return url
}

export function publishedVideos(html, page, embeds = new Set()) {
  let base = page,
    inVideo = false,
    json = false
  const sources = new Map()
  const add = (value, type = '') => {
    const url = publicURL(value, base)
    if (url && url.href !== page && (sources.size < 6 || sources.has(url.href))) {
      const item = mediaInfo(url.href, type)
      if (!sources.has(url.href) || item.format || item.hls) sources.set(url.href, item)
    }
  }
  const embed = (raw) => {
    const url = publicURL(raw, base)
    if (!url) return
    const playable = embeddedSource(url.href)
    if (playable) add(playable)
    else if (embeds.size < 2 && url.href !== page) embeds.add(url.href)
  }
  const parser = sax.parser(false, { lowercase: true })
  parser.onopentag = ({ name, attributes: a }) => {
    if (parser.tags.length > 1024) throw Error('Too many nested tags')
    if (name === 'base') base = publicURL(a.href, page)?.href || base
    if (name === 'iframe' && a.width !== '0' && a.height !== '0') {
      const src = a['data-src'] || a['data-lazy-src'] || a.src
      if (
        embeddedSource(src, base) ||
        /player|video|embed|watch|stream/i.test([src, a.title, a.allow, a.class].join(' ')) ||
        'allowfullscreen' in a
      )
        embed(src)
    }
    if (a['data-vimeo-id'] && /^\d{1,13}$/.test(a['data-vimeo-id']))
      embed('https://vimeo.com/' + a['data-vimeo-id'])
    if (name === 'meta' && /^(?:twitter:player|embedurl)$/i.test(a.name || a.property || a.itemprop || ''))
      embed(a.content)
    if (a['data-setup']) readVideoData(a['data-setup'], add, embed)
    if (a['data-sources']) readVideoData('{"sources":' + a['data-sources'] + '}', add)
    add(a['data-hls'], 'hls')
    add(a['data-dash'], 'dash')
    add(a['data-video-src'] || a['data-video-url'])
    if (name === 'video') {
      inVideo = true
      add(a.src || a['data-src'] || a['data-lazy-src'], a.type)
    }
    if (inVideo && name === 'source' && (!/^audio\//i.test(a.type || '') || /mpegurl/i.test(a.type)))
      add(a.src || a['data-src'] || a['data-lazy-src'], a.type)
    if (
      name === 'meta' &&
      /^(og:video(:url|:secure_url)?|twitter:player:stream|contenturl)$/i.test(
        a.property || a.name || a.itemprop || '',
      )
    ) {
      add(a.content)
      if (/^og:video/i.test(a.property || '') && /\/(?:embed|player)(?:[/.?]|$)/i.test(a.content || ''))
        embed(a.content)
    }
    if (name === 'link' && a.as === 'video') add(a.href, a.type)
    if (name === 'script') json = /^application\/(ld\+)?json$/i.test(a.type || '')
  }
  parser.onclosetag = (name) => {
    if (name === 'video') inVideo = false
  }
  parser.onscript = (text) => {
    if (json) readVideoData(text, add, embed)
    else readPlayerSetup(text, add, embed)
  }
  // Fragments can contain several sibling elements without an html root.
  try {
    parser.write('<document>' + html + '</document>').close()
  } catch {}
  return [...sources.values()]
}

function fetchHeaders(url, address, signal) {
  return new Promise((resolve, reject) => {
    // Pin the checked address for this connection while verifying the TLS hostname.
    const req = get(
      url,
      {
        agent: false,
        family: 4,
        signal,
        lookup: (_name, _opts, done) => done(null, address, 4),
        headers: {
          Accept: 'text/html, video/*, application/vnd.apple.mpegurl, application/dash+xml',
          'Accept-Encoding': 'identity',
        },
      },
      resolve,
    )
    req.on('error', reject)
  })
}

export async function discover(raw, { dns = lookup, request = fetchHeaders } = {}) {
  // One level of player documents, with a single time and request budget.
  // The same DNS checks and address pinning apply at every hop.
  const signal = AbortSignal.timeout(7000)
  let remaining = 6
  const embeds = new Set()
  const read = async (address, top) => {
    let url = publicURL(address)
    for (let n = 0; url && n < 4 && remaining > 0; n++) {
      remaining--
      const records = await dns(url.hostname, { family: 4, all: true })
      if (!records.length || records.some(({ address }) => isIP(address) !== 4 || reserved.check(address)))
        return []
      signal.throwIfAborted()
      const res = await request(url, records[0].address, signal)
      try {
        if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
          url = publicURL(res.headers.location, url)
          continue
        }
        if (res.statusCode !== 200 && res.statusCode !== 206) return []
        const mime = (res.headers['content-type'] || '').split(';')[0].toLowerCase().trim()
        if (mime !== 'text/html' && mime !== 'application/xhtml+xml') {
          const chunks = res[Symbol.asyncIterator]()
          const item = await directMedia(url.href, mime, () => chunks.next())
          return item ? [item] : []
        }
        let left = 512 * 1024
        const parts = []
        for await (const chunk of res) {
          parts.push(chunk.subarray(0, left))
          left -= chunk.length
          if (left <= 0) break
        }
        return publishedVideos(Buffer.concat(parts).toString(), url.href, top ? embeds : undefined)
      } finally {
        res.destroy()
      }
    }
    return []
  }
  const results = await read(raw, true)
  const found = new Map(results.map((item) => [item.url, item]))
  for (const link of embeds) {
    if (found.size >= 6 || signal.aborted || remaining <= 0) break
    try {
      for (const item of await read(link, false)) {
        if (found.size < 6) found.set(item.url, item)
      }
    } catch {
      /* Preserve results if a secondary player cannot be checked. */
    }
  }
  return [...found.values()]
}
