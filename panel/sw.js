// Keeps the page itself, so the panel shows while its server is starting: T3 Code opens the address
// the moment the action runs, before the action's command can start one, and never tries again.
// Notes and the key are never kept here: only the page's own files are.
const KEPT = 'ostrakon-panel'
const FILES = ['/', '/panel.js', '/panel.css', '/favicon.svg']

self.addEventListener('install', event => {
  self.skipWaiting()
  event.waitUntil(caches.open(KEPT).then(kept => kept.addAll(FILES)))
})
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

// The server's own answer whenever there is one, so an update shows at once.
const answer = async (request, path) => {
  const kept = await caches.open(KEPT)
  try {
    const fresh = await fetch(request)
    if (fresh.ok) await kept.put(path, fresh.clone())
    return fresh
  } catch (error) {
    const old = await kept.match(path)
    if (old) return old
    throw error
  }
}
self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname === '/healthz') return
  event.respondWith(answer(request, request.mode === 'navigate' ? '/' : url.pathname))
})
