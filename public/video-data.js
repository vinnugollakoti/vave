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
    if (Array.isArray(entry.sources)) {
      for (const source of entry.sources) {
        const src = typeof source === 'string' ? source : source?.src || source?.file || source?.url
        if (typeof src !== 'string') continue
        const mime = typeof source?.type === 'string' ? source.type : ''
        if (/^video\/|mpegurl/i.test(mime) || /\.(mp4|webm|m4v|ogv|mov|m3u8)(?:$|[?#])/i.test(src))
          add(src, mime)
      }
    }
    for (const child of Object.values(entry)) if (child && typeof child === 'object') todo.push(child)
  }
}
