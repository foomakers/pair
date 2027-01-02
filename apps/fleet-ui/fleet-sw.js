// The export supplies a build-specific list of shell files. API reads always bypass this worker.
const { build, assets } = self.fleet
const prefix = 'pair-fleet-shell-'
const cacheName = prefix + build

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(assets)))
})

self.addEventListener('activate', event => {
  event.waitUntil(
    caches
      .keys()
      .then(names =>
        Promise.all(
          names
            .filter(name => name.startsWith(prefix) && name !== cacheName)
            .map(name => caches.delete(name)),
        ),
      ),
  )
})

self.addEventListener('fetch', event => {
  const { request } = event
  const { origin, pathname } = new URL(request.url)
  if (request.method !== 'GET' || origin !== self.location.origin || !assets.includes(pathname))
    return
  event.respondWith(fetch(request).catch(() => caches.match(pathname, { cacheName })))
})
