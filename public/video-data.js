// Read declarative metadata and player configuration without evaluating site code.
// Limit matches to video fields so thumbnails, downloads and arbitrary links
// in page state never become playable suggestions.
export function readVideoData(text, add) {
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
    if (entry['@type'] === 'VideoObject') add(entry.contentUrl, entry.encodingFormat)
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
