// Board Game Rules service worker
// 1) Uygulama dosyaları: önce internet, yoksa önbellek → internetsiz de açılır, güncellemeler hemen gelir.
// 2) PDF.js ve yazı tipleri (CDN): bir kere indir, sonra önbellekten.
// 3) "offline/<id>": cihaza indirilen PDF'leri cihaz depolamasından verir (parça parça okuma dahil).

const SHELL = 'bgr-shell-v1';
const DL = 'bgr-pdf-v1';
const LIB = 'bgr-lib-v1';

const SHELL_FILES = ['./', 'index.html', 'app.js', 'style.css', 'config.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(SHELL).then((c) =>
    Promise.all(SHELL_FILES.map((f) => fetch(new Request(f, { cache: 'no-cache' })).then((r) => r.ok && c.put(new URL(f, self.registration.scope).href, r)).catch(() => {})))
  ));
});
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('bgr-shell-') && k !== SHELL) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.origin === self.location.origin) {
    if (/\/offline\/[A-Za-z0-9_-]+$/.test(u.pathname)) return e.respondWith(serveOffline(req));
    const scope = new URL(self.registration.scope);
    const rel = u.pathname.startsWith(scope.pathname) ? u.pathname.slice(scope.pathname.length) : null;
    if (req.mode === 'navigate' || (rel !== null && SHELL_FILES.includes(rel))) return e.respondWith(networkFirst(req));
    return;
  }
  if (u.hostname === 'cdn.jsdelivr.net' && u.pathname.includes('/pdfjs-dist@')) return e.respondWith(cacheFirst(req, LIB));
  if (u.hostname === 'fonts.googleapis.com' || u.hostname === 'fonts.gstatic.com') return e.respondWith(cacheFirst(req, LIB));
  // Drive API: dokunma.
});

async function networkFirst(req) {
  const c = await caches.open(SHELL);
  try {
    const r = await fetch(req, { cache: 'no-cache' });
    if (r.ok) c.put(req, r.clone());
    return r;
  } catch {
    const hit = await c.match(req, { ignoreSearch: req.mode === 'navigate' });
    if (hit) return hit;
    if (req.mode === 'navigate') {
      const idx = (await c.match(new URL('./', self.registration.scope).href)) || (await c.match(new URL('index.html', self.registration.scope).href));
      if (idx) return idx;
    }
    return new Response('offline', { status: 503 });
  }
}

async function cacheFirst(req, name) {
  const c = await caches.open(name);
  const hit = await c.match(req);
  if (hit) return hit;
  try {
    const r = await fetch(req);
    if (r.ok || r.type === 'opaque') c.put(req, r.clone());
    return r;
  } catch { return new Response('', { status: 503 }); }
}

async function serveOffline(req) {
  const hit = await (await caches.open(DL)).match(req.url);
  if (!hit) return new Response('not downloaded', { status: 404 });
  const blob = await hit.blob();
  const size = blob.size;
  const head = { 'Content-Type': 'application/pdf', 'Accept-Ranges': 'bytes' };
  const range = req.headers.get('range');
  if (range) {
    const m = range.match(/bytes=(\d*)-(\d*)/);
    let start = m && m[1] !== '' ? +m[1] : 0;
    let end = m && m[2] !== '' ? +m[2] : size - 1;
    if (m && m[1] === '' && m[2] !== '') { start = size - +m[2]; end = size - 1; }
    end = Math.min(end, size - 1);
    if (start >= size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    return new Response(blob.slice(start, end + 1), { status: 206, headers: { ...head, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) } });
  }
  return new Response(blob, { status: 200, headers: { ...head, 'Content-Length': String(size) } });
}
