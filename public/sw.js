importScripts('/ad-filter.js')
const version = 'vave-9'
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
  '/site-video.js',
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
  if (VaveAds.matches(url)) {
    e.respondWith(caches.match(disabledKey).then((off) => (off ? fetch(e.request) : Response.error())))
    return
  }
  if (url.origin === location.origin && shell.includes(url.pathname))
    e.respondWith(fetch(e.request).catch(() => caches.match(url.pathname)))
})
