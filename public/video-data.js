// Read declarative metadata and player configuration without evaluating site code.
// Limit matches to video fields so thumbnails, downloads and arbitrary links
// in page state never become playable suggestions.
export function readVideoData(text, add, embed = () => {}) {
  let data
  try {
    data = JSON.parse(text)
  } catch {
    return
  }
  const todo = [data]
  while (todo.length) {
    const entry = todo.pop()
    if (!entry || typeof entry !== 'object') continue
    if (entry['@type'] === 'VideoObject' || entry['@type'] === 'MediaObject') {
      add(entry.contentUrl, entry.encodingFormat)
      if (typeof entry.embedUrl === 'string') embed(entry.embedUrl)
    }
    if (typeof entry.file === 'string' && /\.(mp4|webm|mpd|m3u8|mov|flv)(?:$|[?#])/i.test(entry.file))
      add(entry.file, entry.type)
    if (typeof entry.playbackUrl === 'string') add(entry.playbackUrl, entry.type)
    if (typeof entry.videoUrl === 'string') add(entry.videoUrl)
    if (typeof entry.hlsUrl === 'string') add(entry.hlsUrl, 'application/vnd.apple.mpegurl')
    if (typeof entry.dashUrl === 'string') add(entry.dashUrl, 'application/dash+xml')
    if (typeof entry.mpdUrl === 'string') add(entry.mpdUrl, 'application/dash+xml')
    if (typeof entry.manifestUrl === 'string' && /\.(mpd|m3u8)(?:$|[?#])/i.test(entry.manifestUrl))
      add(entry.manifestUrl)
    if (Array.isArray(entry.sources)) {
      for (const source of entry.sources) {
        const src = typeof source === 'string' ? source : source?.src || source?.file || source?.url
        if (typeof src !== 'string') continue
        const mime = typeof source?.type === 'string' ? source.type : ''
        if (/^audio\//i.test(mime) && !/mpegurl/i.test(mime)) continue
        if (
          /^video\/|mpegurl/i.test(mime) ||
          mediaInfo(src, mime).format ||
          mime === 'hls' ||
          /\.(mp4|webm|m4v|ogv|mov|m3u8|mpd|ts|m2ts|flv|mkv|3gp|3g2|avi|mpeg|mpg)(?:$|[?#])/i.test(src)
        )
          add(src, mime)
      }
    }
    for (const child of Object.values(entry)) if (child && typeof child === 'object') todo.push(child)
  }
}

// Extra hints are needed for extensionless manifests on both viewers.
export function mediaInfo(url, mime = '') {
  const type = typeof mime === 'string' ? mime.split(';')[0].trim().toLowerCase() : ''
  const item = { url, hls: /mpegurl/.test(type) }
  if (/^(?:application\/dash\+xml|dash|mpd)$/.test(type)) item.format = 'dash'
  if (/^(?:video\/mp2t|mpegts|m2ts|ts)$/.test(type)) item.format = 'mpegts'
  if (/^(?:video\/x-flv|video\/flv|flv)$/.test(type)) item.format = 'flv'
  if (type === 'hls') item.hls = true
  return item
}

// Some CDNs send generic content types on signed or extensionless URLs.
// Limit inspection to a small prefix, and never guess based on a poster.
export async function directMedia(url, mime, read) {
  const type = mime.split(';')[0].trim().toLowerCase()
  const item = mediaInfo(url, type)
  if (/^video\//.test(type) || item.format || item.hls) return item
  if (
    type &&
    !/^(?:(?:application|binary)\/octet-stream|text\/plain|(?:application|text)\/xml)$/.test(type)
  )
    return
  let head = ''
  while (head.length < 512) {
    const { done, value } = await read()
    if (done) break
    head += String.fromCharCode(...value.subarray(0, 512 - head.length))
  }
  if (head.slice(4, 8) === 'ftyp' && /^(isom|iso\d|mp4[12]|avc1|M4V |qt  |3gp.)/.test(head.slice(8, 12)))
    return item
  if (head.startsWith('\x1a\x45\xdf\xa3') && /webm|matroska/.test(head)) return item
  if (head.startsWith('FLV\x01') && head.charCodeAt(4) & 1) return mediaInfo(url, 'flv')
  if (head[0] === 'G' && head[188] === 'G' && head[376] === 'G') return mediaInfo(url, 'mpegts')
  head = head.replace(/^\xef\xbb\xbf/, '').trimStart()
  if (/^#EXTM3U\s/.test(head) && /#EXT-X-/.test(head)) return mediaInfo(url, 'hls')
  if (/^(?:<\?xml[^>]*>\s*)?<MPD[\s>]/.test(head)) return mediaInfo(url, 'dash')
}

// A player document is HTML, not a media file. Recognize public embed
// players and real media separately from frames requiring metadata lookup.
export function embeddedSource(raw, base) {
  if (typeof raw !== 'string' || !raw.trim()) return
  try {
    const u = new URL(raw, base)
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return
    if (/^(?:www\.|m\.)?youtube(?:-nocookie)?\.com$/i.test(u.hostname)) {
      const id =
        /^\/(?:embed|shorts|live)\/([\w-]{11})(?:\/|$)/.exec(u.pathname)?.[1] ||
        (u.pathname === '/watch' && u.searchParams.get('v'))
      if (id && /^[\w-]{11}$/.test(id)) return 'https://www.youtube.com/watch?v=' + id
    }
    if (u.hostname === 'youtu.be' && /^\/[\w-]{11}\/?$/.test(u.pathname)) return u.href
    if (
      /^(?:player\.|www\.)?vimeo\.com$/.test(u.hostname) &&
      /^\/(?:video\/)?\d{1,13}\/?$/.test(u.pathname)
    )
      return u.href
    if (/\.(?:mp4|webm|m3u8|mpd|flv|mov|ogv|m4v|m2ts|ts)$/i.test(u.pathname)) return u.href
  } catch {}
}

// Parse only literal JSON in known player initializers and direct HTTPS
// media URLs in inline scripts. Never run script bodies or remote scripts.
export function readPlayerSetup(text, add, embed) {
  const value = text.trim().replace(/;\s*$/, '')
  const callRe =
    /(?:jwplayer\([^()]{0,160}\)\.setup|(?:new\s+)?(?:videojs|Plyr)\(\s*['"][^'"]{1,160}['"]\s*,)\s*/g
  let match
  while ((match = callRe.exec(value))) {
    let start = match.index + match[0].length
    if (value[start] === '(') start++
    if (value[start] !== '{') continue
    let depth = 0,
      inStr = null,
      escape = false
    for (let i = start; i < value.length && i - start < 32768; i++) {
      const ch = value[i]
      if (escape) {
        escape = false
        continue
      }
      if (inStr) {
        if (ch === '\\') escape = true
        else if (ch === inStr) inStr = null
        continue
      }
      if (ch === '"' || ch === "'") inStr = ch
      else if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) {
          readVideoData(value.slice(start, i + 1), add, embed)
          break
        }
      }
    }
  }
  const normalized = value.replace(/\\\//g, '/')
  const mediaRe =
    /https:\/\/[^\s"'<>\\`()[\]{}]+?\.(?:m3u8|mpd|mp4|webm|mov|m4v|ogv|flv|m2ts|mts)(?:\?[^\s"'<>\\`()[\]{}]*)?(?=["'`\s<>,;)]|$)/gi
  const seen = new Set()
  let urlMatch
  while ((urlMatch = mediaRe.exec(normalized)) && seen.size < 6) {
    const url = urlMatch[0]
    if (seen.has(url) || /doubleclick|googlesyndication|adserver|sprite|thumb(?:nail)?|poster/i.test(url))
      continue
    seen.add(url)
    const path = url.split(/[?#]/)[0].toLowerCase()
    const mime = path.endsWith('.m3u8')
      ? 'application/vnd.apple.mpegurl'
      : path.endsWith('.mpd')
        ? 'application/dash+xml'
        : path.endsWith('.flv')
          ? 'video/x-flv'
          : /\.(?:m2ts|mts)$/.test(path)
            ? 'video/mp2t'
            : ''
    add(url, mime)
  }
}
