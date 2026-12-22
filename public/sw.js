const version = 'vave-4'
const shell = [
  '/',
  '/app.js',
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
  if (url.origin === location.origin && shell.includes(url.pathname))
    e.respondWith(fetch(e.request).catch(() => caches.match(url.pathname)))
})
