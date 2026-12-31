importScripts('/ad-filter.js', '/netflix.js')
const version = 'vave-3.0.1'
const preferenceCache = 'settings-vave'
const disabledKey = '/.filter-disabled'
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'vave-filter' || typeof event.data.enabled !== 'boolean') return
  event.waitUntil(
    caches
      .open(preferenceCache)
      .then((cache) =>
        event.data.enabled ? cache.delete(disabledKey) : cache.put(disabledKey, new Response('off')),
      ),
  )
})
const shell = [
  '/',
  '/app.js',
  '/browser.js',
  '/vimeo.js',
  '/voice.js',
  '/site-video.js',
  '/netflix.js',
  '/party-controls.js',
  '/video-data.js',
  '/ad-filter.js',
  '/youtube.js',
  '/style.css',
  '/app.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
]
self.addEventListener('install', (e) => e.waitUntil(caches.open(version).then((c) => c.addAll(shell))))
self.addEventListener('activate', (e) =>
  e.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k.startsWith('vave-') && k !== version).map((k) => caches.delete(k)),
        ),
      ),
  ),
)
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  // Keep incoming addresses in the fragment only, away from server logs.
  // Never share an incoming URL with another viewer without confirmation.
  if (url.origin === location.origin && url.pathname === '/share-title' && e.request.method === 'POST') {
    e.respondWith(
      (async () => {
        let title
        try {
          const form = await e.request.formData()
          title = netflixLink(form.get('url')) || netflixLink(form.get('text'))
          if (!title) {
            const text = String(form.get('url') || form.get('text') || '')
            const raw = text.match(/(?:^|\s)(https:\/\/[^\s<>]+)/i)?.[1]
            if (raw && raw.length <= 8192) {
              const page = new URL(raw)
              if (
                !page.username &&
                !page.password &&
                page.origin !== location.origin &&
                !/(^|\.)netflix\.com(\.|$)/i.test(page.hostname)
              ) {
                page.hash = ''
                return Response.redirect(
                  location.origin + '/#website=' + encodeURIComponent(page.href),
                  303,
                )
              }
            }
          }
        } catch {}
        const route = title ? new URL(title).pathname : 'invalid'
        return Response.redirect(location.origin + '/#netflix=' + route, 303)
      })(),
    )
    return
  }
  if (VaveAds.matches(url)) {
    e.respondWith(caches.match(disabledKey).then((off) => (off ? fetch(e.request) : Response.error())))
    return
  }
  if (url.origin === location.origin && shell.includes(url.pathname))
    e.respondWith(fetch(e.request).catch(() => caches.match(url.pathname)))
})
