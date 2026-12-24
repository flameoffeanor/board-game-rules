// Board Game Rules — kutu oyunu kurallarım. Vanilla JS, derleme yok.
// Drive klasörünü API anahtarıyla okur (klasör "bağlantıya sahip herkes görüntüleyebilir").
// Favoriler / son açılanlar / kalınan sayfa Apps Script senkronuyla cihazlar arasında ortak.
import * as pdfjs from 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs';
pdfjs.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';

const APP_VERSION = '1.2.0';
const CFG = window.BGR_CONFIG || {};
const DRIVE = 'https://www.googleapis.com/drive/v3/';
const DEMO = new URLSearchParams(location.search).has('demo');
const $ = (s) => document.querySelector(s);
const now = () => Date.now();
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LS = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem('bgr.' + k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem('bgr.' + k, JSON.stringify(v)); } catch {} },
};
const S = {
  set: LS.get('set', { folder: '', sync: '' }),
  games: LS.get('lib', []),
  tab: 'all', q: '', open: null,
  sync: null, syncOk: null, syncAt: 0,
  dl: new Set(), jobs: {},
};

/* =========================================================
   Ad biçimi ve türler
   ========================================================= */
const NAME_RE = /^(.+?) - (.+) \((TR|EN)\)\.pdf$/i;
const TYPES = ['Kurallar', 'Nasıl Oynanır', 'Kural Referansı', 'Kısa Kurallar', 'Özet', 'SSS', 'Errata', 'Senaryo', 'Kampanya', 'Varyant', 'Ek Paket', 'Almanak',
  'Karakter Kuralları', 'Kart Rehberi', 'Minyatür Rehberi', 'Değişken Kurulum', 'Olay Kartları', 'Karakter Kağıdı', 'Karakter Jetonları', 'Jetonlar'];
const typeRank = (t) => { const i = TYPES.findIndex((x) => t.startsWith(x)); return i < 0 ? 99 : i; };
function splitType(t) {
  const k = [...TYPES].sort((a, b) => b.length - a.length).find((x) => t.startsWith(x));
  return k ? [k, t.slice(k.length).trim()] : [t, ''];
}
const stem = (n) => n.replace(/\.[^.]+$/, '');
const isPdf = (f) => f.mimeType === 'application/pdf' || /\.pdf$/i.test(f.name);
const isFolder = (f) => f.mimeType === 'application/vnd.google-apps.folder';
function extraLabel(f) {
  const m = f.mimeType || '';
  if (m.endsWith('spreadsheet') || /\.xlsx?$/i.test(f.name)) return 'Tablo';
  if (m.endsWith('document')) return 'Doc';
  if (m.startsWith('image/')) return 'Görsel';
  return 'Dosya';
}

/* =========================================================
   Drive
   ========================================================= */
function folderIdFrom(link) {
  link = String(link || '').trim();
  const m = link.match(/folders\/([A-Za-z0-9_-]{10,})/) || link.match(/[?&]id=([A-Za-z0-9_-]{10,})/);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{10,}$/.test(link) ? link : null;
}
const isSyncUrl = (u) => /^https:\/\/script\.google(usercontent)?\.com\/.+/.test(String(u || '').trim());
const ready = () => !!(folderIdFrom(S.set.folder) && CFG.API_KEY);

class DriveError extends Error {}
async function api(path) {
  const url = DRIVE + path + (path.includes('?') ? '&' : '?') + 'key=' + encodeURIComponent(CFG.API_KEY);
  let r;
  try { r = await fetch(url); } catch { throw new DriveError('İnternet bağlantısı yok'); }
  if (!r.ok) {
    let msg = '';
    try { msg = (await r.json()).error?.message || ''; } catch {}
    if (r.status === 404) throw new DriveError('Klasör bulunamadı. Link doğru mu, "bağlantıya sahip herkes" ile paylaşıldı mı?');
    if (r.status === 403) throw new DriveError('Drive erişimi reddetti: ' + (msg || 'API anahtarını kontrol et'));
    throw new DriveError(`Drive hatası ${r.status}: ${msg}`);
  }
  return r.json();
}
const mediaUrl = (id) => `${DRIVE}files/${id}?alt=media&key=${encodeURIComponent(CFG.API_KEY)}`;

async function listChildren(id) {
  const out = [];
  let pageToken = '';
  do {
    const q = encodeURIComponent(`'${id}' in parents and trashed=false`);
    const r = await api(`files?q=${q}&fields=nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink)&pageSize=1000${pageToken ? '&pageToken=' + pageToken : ''}`);
    out.push(...r.files);
    pageToken = r.nextPageToken;
  } while (pageToken);
  return out;
}
async function collect(id, folders, depth) {
  const kids = await listChildren(id);
  const files = [], subs = [];
  for (const k of kids) {
    if (isFolder(k)) { if (depth < 4) subs.push(collect(k.id, [...folders, k.name], depth + 1)); }
    else files.push({ ...k, folders });
  }
  for (const s of await Promise.all(subs)) files.push(...s);
  return files;
}

// Dosya listesinden oyun kartları: "Oyun - Tür (Dil).pdf" adından okunur.
// Biçime uymayan PDF: klasördeyse klasörün oyunu, kökteyse dosya adı oyun olur.
function buildGames(files) {
  const games = new Map();
  const get = (ad) => { if (!games.has(ad)) games.set(ad, { ad, files: [], extras: [] }); return games.get(ad); };
  const rootExtras = [];
  for (const f of files) {
    if (f.name === 'desktop.ini' || /BOZUK/i.test(f.name)) continue;
    const top = f.folders[0];
    if (isPdf(f)) {
      const m = f.name.match(NAME_RE);
      const ad = m ? m[1].trim() : top || stem(f.name);
      const tur = m ? m[2].trim() : (top ? stem(f.name) : 'Kurallar');
      get(ad).files.push({ id: f.id, name: f.name, tur, dil: m ? m[3].toUpperCase() : '', size: +f.size || 0, mod: f.modifiedTime });
    } else {
      const x = { id: f.id, name: f.name, label: extraLabel(f), link: f.webViewLink || '' };
      if (top) x.folderGame = top; else rootExtras.push(x);
      if (top) get(top).extras.push(x);
    }
  }
  // Klasördeki ekler: klasör adı ile PDF'lerdeki oyun adı farklıysa PDF'lerin oyununa taşı.
  for (const g of [...games.values()]) {
    if (g.files.length || !g.extras.length) continue;
    const target = [...games.values()].find((x) => x.files.length && x.extras !== g.extras && fold(x.ad) === fold(g.ad));
    if (target) { target.extras.push(...g.extras); games.delete(g.ad); }
  }
  // Kökteki Sheet/Doc/görseller: adı bir oyunla başlıyorsa o oyuna bağlanır.
  const names = [...games.keys()].sort((a, b) => b.length - a.length);
  for (const x of rootExtras) {
    const ad = names.find((n) => fold(x.name).replace(/ /g, '').startsWith(fold(n).replace(/ /g, '')));
    if (ad) games.get(ad).extras.push(x);
  }
  return [...games.values()]
    .filter((g) => g.files.length)
    .map((g) => {
      g.files.sort((a, b) => typeRank(a.tur) - typeRank(b.tur) || a.dil.localeCompare(b.dil) || a.tur.localeCompare(b.tur, 'tr'));
      g.diller = [...new Set(g.files.map((f) => f.dil || '?'))].sort();
      return g;
    })
    .sort((a, b) => a.ad.replace(/^the /i, '').localeCompare(b.ad.replace(/^the /i, ''), 'tr', { sensitivity: 'base' }));
}

async function scanDrive() {
  const rootId = folderIdFrom(S.set.folder);
  if (!rootId) throw new DriveError('Klasör linki geçersiz');
  await api(`files/${rootId}?fields=id`);
  return buildGames(await collect(rootId, [], 0));
}

let refreshing = null;
async function refresh(manual) {
  if (DEMO) { if (manual) toast('Demo: liste sabit'); return; }
  if (!ready()) return;
  if (refreshing) return refreshing;
  const btn = $('#refresh'); btn.classList.add('spin');
  refreshing = (async () => {
    try {
      const before = new Set(S.games.flatMap((g) => g.files.map((f) => f.id)));
      const games = await scanDrive();
      const fresh = games.flatMap((g) => g.files).filter((f) => !before.has(f.id)).length;
      S.games = games; LS.set('lib', games); LS.set('libAt', now());
      render(); if (S.open) openSheet(S.open.ad, true);
      pruneDownloads();
      if (manual) toast(fresh && before.size ? `${fresh} yeni PDF` : 'Liste güncel');
    } catch (e) {
      if (manual || !S.games.length) toast(e.message || 'Drive okunamadı');
      console.warn('refresh', e);
    }
    btn.classList.remove('spin'); refreshing = null;
  })();
  return refreshing;
}

/* =========================================================
   Yazım hatası toleranslı arama (yalnız oyun adları)
   ========================================================= */
function fold(s) {
  return String(s || '').toLocaleLowerCase('tr').replace(/ı/g, 'i').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
}
function lev(a, b) {
  const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
  let p = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const c = [i];
    for (let j = 1; j <= n; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    p = c;
  }
  return p[n];
}
// Düşük puan = iyi eşleşme. Infinity = eşleşmedi.
function score(g, q) {
  const qs = fold(q); if (!qs) return 0;
  const names = [g.ad, (CFG.ALIASES || {})[g.ad]].filter(Boolean).map(fold);
  let best = Infinity;
  for (const n of names) {
    if (n.includes(qs)) { best = Math.min(best, n.startsWith(qs) ? 0 : 0.1); continue; }
    const nw = n.split(' '), qw = qs.split(' ');
    let tot = 0, ok = true;
    for (const w of qw) {
      let b = Infinity;
      for (const x of nw) b = Math.min(b, lev(w, x.slice(0, w.length)) / w.length, lev(w, x) / Math.max(w.length, x.length));
      if (b > (w.length <= 3 ? 0.34 : 0.4)) { ok = false; break; }
      tot += b;
    }
    if (ok) best = Math.min(best, 0.2 + tot / qw.length);
    const joined = n.replace(/ /g, ''), qj = qs.replace(/ /g, '');
    if (qj.length >= 4) { const d = lev(qj, joined.slice(0, qj.length)) / qj.length; if (d <= 0.3) best = Math.min(best, 0.3 + d); }
  }
  return best;
}

/* =========================================================
   Senkron (Apps Script): favoriler, son açılanlar, kalınan sayfa
   ========================================================= */
const KEYS = ['fav', 'recent', 'pages'];
const emptySync = () => ({ v: 1, fav: {}, recent: {}, pages: {} });
const newer = (a, b) => (!a ? b : !b ? a : (b.at || 0) > (a.at || 0) ? b : a);
function merge(a, b) {
  const out = emptySync();
  for (const src of [a, b]) if (src) for (const k of KEYS) for (const [id, v] of Object.entries(src[k] || {})) out[k][id] = newer(out[k][id], v);
  return out;
}
const saveLocal = () => LS.set('sync', S.sync);
async function syncCall(body) {
  const url = S.set.sync.trim();
  const opts = body ? { method: 'POST', body, headers: { 'Content-Type': 'text/plain;charset=utf-8' } } : {};
  const r = await fetch(body ? url : url + (url.includes('?') ? '&' : '?') + '_=' + now(), opts);
  if (!r.ok) throw new Error('Senkron hatası ' + r.status);
  let d;
  try { d = await r.json(); } catch { throw new Error('Senkron adresi JSON döndürmedi (dağıtım erişimi "Herkes" mi?)'); }
  if (d.error) throw new Error(d.error);
  return d.data || {};
}
async function pull() {
  if (DEMO || !isSyncUrl(S.set.sync)) return;
  try { S.sync = merge(S.sync, await syncCall()); saveLocal(); S.syncOk = true; S.syncAt = now(); }
  catch (e) { S.syncOk = false; throw e; }
}
let pushing = null, pushAgain = false, pushT;
async function push() {
  if (DEMO || !isSyncUrl(S.set.sync)) return;
  if (pushing) { pushAgain = true; return; }
  pushing = (async () => {
    try { S.sync = merge(S.sync, await syncCall(JSON.stringify(S.sync))); saveLocal(); S.syncOk = true; S.syncAt = now(); }
    catch (e) { S.syncOk = false; console.warn('push', e); }
    pushing = null;
    if (pushAgain) { pushAgain = false; push(); }
  })();
}
const pushSoon = (ms = 1500) => { clearTimeout(pushT); pushT = setTimeout(push, ms); };
function touch(key, id, val) { S.sync[key][id] = { ...val, at: now() }; saveLocal(); pushSoon(); }
const isFav = (ad) => !!S.sync.fav[ad]?.on;

/* =========================================================
   İndirme: cihaza çevrimdışı kayıt (Drive'dan asla silmez)
   ========================================================= */
const DL_CACHE = 'bgr-pdf-v1';
const offKey = (id) => new URL('offline/' + id, location.href).href;
const mb = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1).replace('.', ',') + ' GB' : (n / 1048576 < 10 ? (n / 1048576).toFixed(1).replace('.', ',') : Math.round(n / 1048576)) + ' MB');
async function dlInit() {
  if (!('caches' in window)) return;
  try { S.dl = new Set((await (await caches.open(DL_CACHE)).keys()).map((r) => r.url.split('/').pop())); } catch (e) { console.warn('dl', e); }
}
async function download(f) {
  if (S.jobs[f.id] || S.dl.has(f.id)) return;
  if (!('caches' in window)) return toast('Bu tarayıcı indirmeyi desteklemiyor');
  try { await navigator.storage?.persist?.(); } catch {}
  const job = S.jobs[f.id] = { done: 0, total: f.size || 1, ctrl: new AbortController() };
  updateRows();
  try {
    const r = await fetch(DEMO ? f.src : mediaUrl(f.id), { signal: job.ctrl.signal });
    if (!r.ok) throw new Error('Drive ' + r.status);
    const counter = new TransformStream({ transform(chunk, ctl) { job.done += chunk.byteLength; updateRows(); ctl.enqueue(chunk); } });
    await (await caches.open(DL_CACHE)).put(offKey(f.id), new Response(r.body.pipeThrough(counter), { headers: { 'Content-Type': 'application/pdf' } }));
    S.dl.add(f.id);
  } catch (e) {
    if (e.name === 'QuotaExceededError') toast('Cihazda yer kalmadı');
    else if (e.name !== 'AbortError') toast('İndirme yarıda kaldı', 'Tekrar', () => download(f));
    console.warn('download', e);
  }
  delete S.jobs[f.id];
  updateRows(true); render();
}
async function removeDownload(ids) {
  ids.forEach((id) => S.jobs[id]?.ctrl.abort());
  const c = await caches.open(DL_CACHE);
  await Promise.all(ids.map((id) => c.delete(offKey(id))));
  ids.forEach((id) => S.dl.delete(id));
  updateRows(true); render();
}
// Drive'da artık olmayan dosyaların cihazdaki kopyalarını temizle.
async function pruneDownloads() {
  const live = new Set(S.games.flatMap((g) => g.files.map((f) => f.id)));
  const dead = [...S.dl].filter((id) => !live.has(id));
  if (dead.length && !Object.keys(S.jobs).length) await removeDownload(dead);
}
const gameDl = (g) => g.files.filter((f) => S.dl.has(f.id));

/* =========================================================
   Ana ekran
   ========================================================= */
const PALETTE = ['#8a3b2e', '#2f5d50', '#3a4f86', '#7a5a1f', '#5b3a73', '#1f5f73', '#6e2f4f', '#4f6a2c', '#8a4a1c', '#34495e', '#6b3d2a', '#2d6a5a'];
function colorOf(s) { let h = 0; for (const ch of s) h = (h * 31 + ch.codePointAt(0)) >>> 0; return PALETTE[h % PALETTE.length]; }
function tile(g) {
  const n = g.ad.length;
  return `<div class="tile made" style="--c:${colorOf(g.ad)}"><span class="made-name ${n > 22 ? 'long' : n > 12 ? 'mid' : ''}">${esc(g.ad)}</span></div>`;
}
const chips = (g) => g.diller.map((d) => `<span class="chip ${d === '?' ? 'Q' : d}">${d}</span>`).join('');
const heart = '<svg viewBox="0 0 24 24"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>';

function visible() {
  let list = S.games;
  if (S.tab === 'fav') list = list.filter((g) => isFav(g.ad));
  if (S.tab === 'recent') list = Object.entries(S.sync.recent).sort((a, b) => b[1].at - a[1].at).slice(0, 30).map(([ad]) => S.games.find((g) => g.ad === ad)).filter(Boolean);
  if (S.tab === 'dl') list = list.filter((g) => gameDl(g).length);
  if (S.q.trim()) list = list.map((g) => [g, score(g, S.q)]).filter(([, s]) => s < Infinity).sort((a, b) => a[1] - b[1]).map(([g]) => g);
  return list;
}
function render() {
  $('#count').textContent = S.games.length ? `${S.games.length} oyun` : '';
  if (!ready() && !DEMO) return renderSetup();
  const list = visible();
  $('#grid').innerHTML = list.map((g) => `
    <div class="card" data-g="${esc(g.ad)}">
      <button class="open-g" aria-label="${esc(g.ad)}">${tile(g)}</button>
      <div class="meta">${chips(g)}${gameDl(g).length ? '<span class="dl-dot" title="Cihazda"></span>' : ''}</div>
      <button class="fav ${isFav(g.ad) ? 'on' : ''}" aria-label="Favori">${heart}</button>
    </div>`).join('');
  const empty = $('#empty');
  const msg = { fav: 'Henüz favori yok. Bir oyunun kalbine dokun.', recent: 'Henüz bir kural açmadın.', dl: 'İndirilmiş kural yok. İndirdiklerin internetsiz açılır.', all: refreshing ? 'Drive okunuyor…' : 'Klasörde PDF bulunamadı.' };
  empty.hidden = list.length > 0;
  empty.textContent = S.q.trim() ? `"${S.q.trim()}" için oyun bulunamadı.` : msg[S.tab];
}
function renderSetup() {
  $('#grid').innerHTML = '';
  const e = $('#empty'); e.hidden = false;
  e.innerHTML = `<h2>Kurulum</h2><p>Kural klasörünün Drive linkini ve senkron adresini bir kere girmen yeterli.</p>
    <button class="big-btn" id="go-setup">Kurulumu yap</button>`;
  $('#go-setup').onclick = settingsSheet;
}

$('#grid').addEventListener('click', (e) => {
  const card = e.target.closest('.card'); if (!card) return;
  if (e.target.closest('.fav')) return toggleFav(card.dataset.g);
  openSheet(card.dataset.g);
});
function toggleFav(ad) {
  touch('fav', ad, { on: !isFav(ad) });
  render(); if (S.open?.ad === ad) openSheet(ad, true);
}
let qT;
$('#q').addEventListener('input', (e) => { clearTimeout(qT); qT = setTimeout(() => { S.q = e.target.value; render(); window.scrollTo({ top: 0 }); }, 60); });
$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  S.tab = b.dataset.tab; document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('on', x === b)); render();
});
$('#refresh').addEventListener('click', () => refresh(true));
$('#settings').addEventListener('click', settingsSheet);

/* =========================================================
   Alttan açılan sayfa (oyun / ayarlar) + geri tuşu
   ========================================================= */
const layers = []; // açık katmanlar: 'sheet' | 'viewer' — telefonun geri tuşu en üsttekini kapatır
function pushLayer(name) { if (layers[layers.length - 1] === name) return; layers.push(name); history.pushState({ layer: name }, ''); }
window.addEventListener('popstate', () => { const top = layers.pop(); if (top === 'edit') closeEdit(); else if (top === 'viewer') closeViewer(); else if (top === 'sheet') closeSheet(); });
const back = () => history.back();

function showSheet(html) {
  $('#sheet-body').innerHTML = html;
  $('#scrim').hidden = false; $('#sheet').classList.add('open'); $('#sheet').setAttribute('aria-hidden', 'false');
  pushLayer('sheet');
}
function closeSheet() { S.open = null; $('#sheet').classList.remove('open'); $('#scrim').hidden = true; $('#sheet').setAttribute('aria-hidden', 'true'); }
$('#scrim').addEventListener('click', back);

const ICON = {
  dl: '<svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>',
  ok: '<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"/></svg>',
  del: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
  ext: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  stop: '<svg viewBox="0 0 24 24"><path d="M7 7h10v10H7z"/></svg>',
};
function dlButton(f) {
  const j = S.jobs[f.id];
  if (j) return `<button class="dl busy" data-stop="${f.id}" aria-label="Durdur">%${Math.min(99, Math.floor(j.done / j.total * 100))}</button>`;
  if (S.dl.has(f.id)) return `<span class="dl done" title="Cihazda">${ICON.ok}</span><button class="dl del" data-del="${f.id}" aria-label="Cihazdan sil">${ICON.del}</button>`;
  return `<button class="dl" data-dl="${f.id}" aria-label="İndir">${ICON.dl}</button>`;
}
function fileRow(f) {
  const [t, ek] = splitType(f.tur);
  const last = S.sync.pages[f.id]?.p;
  return `<li class="file"><button class="open" data-open="${f.id}">
      <span class="t">${esc(t)}${ek ? ` <small>${esc(ek)}</small>` : ''}</span>
      <span class="s">${f.dil ? `<span class="chip ${f.dil}">${f.dil}</span>` : ''}${mb(f.size)}${S.dl.has(f.id) ? ' · cihazda' : ''}${last > 1 ? ` · s. ${last}'de kaldın` : ''}</span>
    </button><span class="act" data-act="${f.id}">${dlButton(f)}</span></li>`;
}
function openSheet(ad, rerender) {
  const g = S.games.find((x) => x.ad === ad); if (!g) return;
  S.open = g;
  const allDl = g.files.every((f) => S.dl.has(f.id));
  const html = `
    <div class="g-head">${tile(g)}<div>
      <h2>${esc(g.ad)}</h2>${CFG.ALIASES?.[g.ad] ? `<div class="alt">${esc(CFG.ALIASES[g.ad])}</div>` : ''}
      <div class="meta">${chips(g)}</div></div></div>
    <div class="g-links">
      <button class="pill ${isFav(g.ad) ? 'on' : ''}" id="s-fav">${heart}${isFav(g.ad) ? 'Favoride' : 'Favori'}</button>
      ${g.files.length > 1 ? `<button class="pill" id="s-all">${allDl ? ICON.del + 'Hepsini cihazdan sil' : ICON.dl + 'Hepsini indir'}</button>` : ''}
    </div>
    <div class="sec">Kurallar</div>
    <ul class="files">${g.files.map(fileRow).join('')}</ul>
    ${g.extras.length ? `<div class="sec">Ekler</div><div class="extra">${g.extras.map((x) => `<a class="pill" href="${esc(x.link)}" target="_blank" rel="noopener">${ICON.ext}${esc(x.label)}: ${esc(stem(x.name))}</a>`).join('')}</div>` : ''}`;
  if (rerender) { $('#sheet-body').innerHTML = html; return; }
  showSheet(html);
}
let rowT = 0;
function updateRows(force) {
  if (!S.open || (!force && now() - rowT < 200)) return;
  rowT = now();
  if (force) return openSheet(S.open.ad, true);
  for (const f of S.open.files) { const el = document.querySelector(`[data-act="${f.id}"]`); if (el) el.innerHTML = dlButton(f); }
}
$('#sheet').addEventListener('click', async (e) => {
  const t = e.target.closest('button'); const g = S.open;
  if (!t || !g) return;
  if (t.id === 's-fav') return toggleFav(g.ad);
  if (t.id === 's-all') {
    if (g.files.every((f) => S.dl.has(f.id))) { if (confirm(`${g.ad}: bütün kurallar bu cihazdan silinsin mi?\nDrive'daki dosyalar silinmez.`)) await removeDownload(g.files.map((f) => f.id)); }
    else for (const f of g.files) await download(f);
    return;
  }
  const f = g.files.find((x) => x.id === (t.dataset.dl || t.dataset.del || t.dataset.open || t.dataset.stop));
  if (!f) return;
  if (t.dataset.dl) return download(f);
  if (t.dataset.stop) return S.jobs[f.id]?.ctrl.abort();
  if (t.dataset.del) { await removeDownload([f.id]); return toast('Cihazdan silindi · Drive\'daki dosya duruyor'); }
  if (t.dataset.open) return openViewer(g, f);
});

/* =========================================================
   Ayarlar
   ========================================================= */
function setupLink() {
  const code = btoa(unescape(encodeURIComponent(JSON.stringify({ f: S.set.folder, s: S.set.sync }))));
  return `${location.origin}${location.pathname}#kurulum=${encodeURIComponent(code)}`;
}
function readSetupLink() {
  const m = location.hash.match(/kurulum=([^&]+)/);
  if (!m) return false;
  try {
    const d = JSON.parse(decodeURIComponent(escape(atob(decodeURIComponent(m[1])))));
    S.set = { folder: d.f || '', sync: d.s || '' }; LS.set('set', S.set);
  } catch (e) { console.warn('kurulum linki', e); }
  history.replaceState(null, '', location.pathname + location.search);
  return true;
}
const ago = (t) => { const s = Math.round((now() - t) / 1000); return s < 60 ? 'az önce' : s < 3600 ? `${Math.round(s / 60)} dk önce` : `${Math.round(s / 3600)} sa önce`; };
async function dlSummary() {
  const box = $('#st-dl'); if (!box) return;
  const files = S.games.flatMap((g) => g.files.filter((f) => S.dl.has(f.id)).map((f) => ({ ...f, ad: g.ad })));
  let free = '';
  try { const est = await navigator.storage.estimate(); free = ` · cihazda yaklaşık ${mb(est.quota - est.usage)} boş`; } catch {}
  box.innerHTML = files.length
    ? `<p class="note">${files.length} PDF · ${mb(files.reduce((a, f) => a + f.size, 0))}${free}</p>
       <ul class="dl-list">${files.map((f) => `<li><span>${esc(f.ad)} <small>${esc(f.tur)} (${f.dil})</small></span><small>${mb(f.size)}</small><button class="dl del" data-sdel="${f.id}" aria-label="Sil">${ICON.del}</button></li>`).join('')}</ul>
       <div class="row-btns"><button class="big-btn alt" id="st-dlall">Hepsini cihazdan sil</button></div>`
    : `<p class="note">Cihazda indirilmiş kural yok${free}.</p>`;
  box.querySelectorAll('[data-sdel]').forEach((b) => (b.onclick = async () => { await removeDownload([b.dataset.sdel]); dlSummary(); }));
  const all = $('#st-dlall');
  if (all) all.onclick = async () => { if (confirm('İndirilen bütün kurallar bu cihazdan silinsin mi? Drive\'dakiler silinmez.')) { await removeDownload([...S.dl]); dlSummary(); } };
}
function settingsSheet() {
  const st = S.syncOk == null ? '' : S.syncOk ? `<span class="sync-dot ok"></span>Senkron çalışıyor · ${ago(S.syncAt)}` : '<span class="sync-dot bad"></span>Senkrona ulaşılamadı; değişiklikler bu cihazda bekliyor';
  showSheet(`
    <h3>Ayarlar</h3>
    <label class="field"><span>Kural klasörü (Drive linki)</span><input id="st-folder" inputmode="url" autocomplete="off" placeholder="https://drive.google.com/drive/folders/…" value="${esc(S.set.folder)}"></label>
    <label class="field"><span>Senkron adresi (Apps Script)</span><input id="st-sync" inputmode="url" autocomplete="off" placeholder="https://script.google.com/macros/s/…/exec?k=…" value="${esc(S.set.sync)}"></label>
    <p class="note" id="st-msg">${st}</p>
    <div class="row-btns"><button class="big-btn" id="st-save">Kaydet ve dene</button>
      ${ready() ? '<button class="big-btn alt" id="st-share">Kurulum linkini paylaş</button>' : ''}</div>
    <div class="box"><b>Bu cihazdaki indirilenler</b><div id="st-dl"><p class="note">Hesaplanıyor…</p></div></div>
    <p class="note" style="text-align:center;margin-top:18px">Sürüm ${APP_VERSION}</p>`);
  dlSummary();
  $('#st-save').onclick = async () => {
    const folder = $('#st-folder').value.trim(), sync = $('#st-sync').value.trim(), msg = $('#st-msg');
    msg.className = 'note err';
    if (!folderIdFrom(folder)) return (msg.textContent = 'Klasör linkini tanıyamadım. Drive\'da klasörü açıp adres çubuğundaki linki yapıştır.');
    if (sync && !isSyncUrl(sync)) return (msg.textContent = 'Senkron adresi "https://script.google.com/macros/s/…/exec?k=…" gibi olmalı.');
    const prev = S.set; S.set = { folder, sync };
    msg.className = 'note'; msg.textContent = 'Deneniyor…';
    try {
      const games = await scanDrive();
      if (sync) await pull();
      LS.set('set', S.set); S.games = games; LS.set('lib', games);
      msg.textContent = `✓ ${games.length} oyun bulundu${sync ? ', senkron çalışıyor' : ''}.`;
      render(); pushSoon(500);
      setTimeout(back, 900);
    } catch (e) { S.set = prev; msg.className = 'note err'; msg.textContent = e.message || 'Olmadı'; }
  };
  const sh = $('#st-share');
  if (sh) sh.onclick = async () => {
    const link = setupLink();
    try { if (navigator.share) await navigator.share({ title: 'Board Game Rules kurulumu', url: link }); else { await navigator.clipboard.writeText(link); toast('Kurulum linki kopyalandı'); } }
    catch (e) { if (e.name !== 'AbortError') prompt('Bu linki kopyala:', link); }
  };
}

/* =========================================================
   PDF görüntüleyici (PDF.js) — içinde arama, kalınan sayfa
   ========================================================= */
const V = { doc: null, task: null, file: null, zoom: 1, pages: [], text: [], hits: [], cur: -1, io: null, gen: 0, lay: 0, size: [], units: [], view: null };
async function openViewer(g, f) {
  touch('recent', g.ad, {});
  const [t, ek] = splitType(f.tur);
  $('#v-game').textContent = g.ad;
  $('#v-file').textContent = `${t}${ek ? ' · ' + ek : ''}${f.dil ? ' · ' + f.dil : ''}`;
  $('#viewer').hidden = false; document.body.style.overflow = 'hidden';
  $('#v-pages').innerHTML = ''; $('#v-search').hidden = true; $('#v-q').value = ''; $('#v-hits').textContent = ''; $('#v-note').hidden = true;
  pushLayer('viewer');
  const gen = ++V.gen;
  $('#viewer').classList.remove('bare');
  V.view = viewOf(f.id); V.size = []; V.units = []; V.pages = []; $('#v-view').hidden = true;
  V.file = f; V.zoom = 1; V.text = []; V.hits = []; V.cur = -1; V.q = '';
  const load = $('#v-load'); load.hidden = false; $('#v-bar').style.width = '0'; $('#v-load-t').textContent = 'Açılıyor…';
  const offline = S.dl.has(f.id);
  try {
    // İndirilmişse doğrudan cihazdaki kopyadan okunur (internet ve service worker gerekmez).
    const hit = offline ? await (await caches.open(DL_CACHE)).match(offKey(f.id)) : null;
    const src = hit ? { data: new Uint8Array(await hit.arrayBuffer()) } : { url: DEMO ? f.src : mediaUrl(f.id) };
    if (gen !== V.gen) return;
    V.task = pdfjs.getDocument({ ...src, isEvalSupported: false });
    V.task.onProgress = ({ loaded, total }) => {
      const tot = total || f.size; if (!tot) return;
      $('#v-bar').style.width = Math.min(100, loaded / tot * 100) + '%';
      $('#v-load-t').textContent = `${mb(loaded)} / ${mb(tot)}`;
    };
    const doc = await V.task.promise;
    if (gen !== V.gen) return doc.destroy();
    V.doc = doc;
  } catch (e) {
    if (gen !== V.gen) return;
    load.hidden = true;
    $('#v-note').hidden = false; $('#v-note').textContent = navigator.onLine ? 'PDF açılamadı: ' + (e.message || e.name) : 'İnternet yok. Bu kural cihaza indirilmemiş.';
    return;
  }
  load.hidden = true;
  await layout();
  const last = S.sync.pages[f.id]?.p;
  if (last > 1 && last <= V.units.length) { scrollToPage(last, false); toast(`${last}. sayfada kalmıştın`, 'Başa dön', () => scrollToPage(1, true)); }
  checkText(gen);
}
// Metin katmanı yoksa uyar: arama çalışmaz.
async function checkText(gen) {
  const n = Math.min(V.doc.numPages, 4);
  for (let i = 1; i <= n; i++) if ((await pageText(i)).trim().length > 30) return;
  if (gen !== V.gen) return;
  const note = $('#v-note'); note.hidden = false;
  note.textContent = 'Bu PDF\'te metin yok; içinde arama çalışmaz. PDF programında OCR\'dan geçirip aynı adla kaydedersen arama açılır.';
}
async function pageText(i) {
  if (V.text[i] == null) {
    const p = await V.doc.getPage(i), tc = await p.getTextContent(), vp = p.getViewport({ scale: 1 });
    // x: yazının sayfadaki yatay yeri (0–1); bölünmüş sayfada hangi parçada olduğunu bulmak için.
    V.text[i] = tc.items.filter((it) => it.str != null).map((it) => ({ s: it.str, x: vp.convertToViewportPoint(it.transform[4] + (it.width || 0) / 2, it.transform[5])[0] / vp.width }));
  }
  return V.text[i].map((t) => t.s).join(' ');
}

/* Görünüm: { m: 1 tek | 2 yan yana | 3 seçtiklerim (j: sağındakiyle yan yana duran parçalar, "sayfa:sol"), s: 0 kapak tek (2-3, 4-5) | 1 baştan ikili (1-2, 3-4), o: özel sayfa düzeni }
   o = okuma sırasıyla [[PDF sayfası, sol, sağ], …] (sol/sağ 0–1). Yoksa PDF'in kendi sırası.
   Senkronda "pages" içinde "v:<dosyaId>" anahtarıyla durur (Apps Script değişmeden taşısın diye). */
const viewKey = (id) => 'v:' + id;
function viewOf(id) { const v = S.sync.pages[viewKey(id)] || {}; return { m: v.m === 2 || v.m === 3 ? v.m : 1, s: v.s ? 1 : 0, j: Array.isArray(v.j) ? v.j : [], o: Array.isArray(v.o) && v.o.length ? v.o : null }; }
async function setView(ch) {
  if (!V.doc) return;
  const u = V.units[currentPage() - 1];
  V.view = { ...V.view, ...ch };
  touch('pages', viewKey(V.file.id), V.view);
  await relayout(u);
}
// Yeniden diz, okunan yerde kal.
async function relayout(u) {
  await layout();
  if (!V.doc) return;
  const mid = u ? (u.a + u.b) / 2 : 0;
  let i = u ? V.units.findIndex((x) => x.p === u.p && x.a <= mid && mid < x.b) : 0;
  if (i < 0) i = V.units.findIndex((x) => x.p === u.p);
  scrollToPage(Math.max(0, i) + 1, false);
  onScroll();
  const q = $('#v-q').value; if (q) searchPdf(q);
}
async function pageSize(p) {
  if (!V.size[p]) { const v = (await V.doc.getPage(p)).getViewport({ scale: 1 }); V.size[p] = { w: v.width, h: v.height }; }
  return V.size[p];
}
const allSizes = () => Promise.all(Array.from({ length: V.doc.numPages }, (_, i) => pageSize(i + 1)));
const aspect = (u) => { const z = V.size[u.p] || V.size[1]; return z.w * (u.b - u.a) / z.h; };
const WIDE = 1.25; // bundan geniş sayfa zaten çift sayfadır, yan yana görünümde tek başına durur

async function layout() {
  const box = $('#v-pages'), tok = ++V.lay, doc = V.doc, { m, s, o, j } = V.view, N = doc.numPages;
  let units = (o || []).filter(([p]) => p >= 1 && p <= N).map(([p, a, b]) => ({ p, a, b }));
  if (!units.length) units = Array.from({ length: N }, (_, i) => ({ p: i + 1, a: 0, b: 1 }));
  // Tek görünümde ölçüler ilk sayfadan tahmin edilir, çizilince düzelir (çok sayfalı PDF hızlı açılsın).
  if (m !== 1 || o) await allSizes(); else await pageSize(1);
  if (tok !== V.lay || doc !== V.doc) return;
  const rows = [];
  if (m === 1) units.forEach((_, i) => rows.push([i]));
  else if (m === 3) units.forEach((_, i) => { if (i && j.includes(keyOf(units[i - 1]))) rows.at(-1).push(i); else rows.push([i]); });
  else {
    let open = null;
    units.forEach((u, i) => {
      if (aspect(u) > WIDE) { rows.push([i]); open = null; }
      else if (i === 0 && !s) rows.push([i]);
      else if (open) { open.push(i); open = null; }
      else rows.push(open = [i]);
    });
  }
  V.io?.disconnect();
  box.innerHTML = ''; V.pages = []; V.units = units;
  V.W = Math.min(box.clientWidth - 28, m === 1 ? 1000 : 1800);
  const W = V.W * V.zoom;
  for (const r of rows) {
    const row = document.createElement('div'); row.className = 'row';
    const sum = r.reduce((t, i) => t + aspect(units[i]), 0);
    const w = r.length > 1 || m === 1 ? W : m === 3 ? Math.min(V.W, 1000) * V.zoom : sum <= WIDE ? W / 2 : W;
    r.forEach((i) => {
      const el = document.createElement('div'); el.className = 'page'; el.dataset.n = i + 1;
      const pw = w * aspect(units[i]) / sum;
      el.style.width = pw + 'px'; el.style.height = w / sum + 'px';
      row.appendChild(el); V.pages.push({ el, done: false, w: pw, u: units[i], row: r });
    });
    box.appendChild(row);
  }
  V.io = new IntersectionObserver((ents) => ents.forEach((e) => e.isIntersecting && draw(+e.target.dataset.n)), { root: box, rootMargin: '800px 0px' });
  V.pages.forEach((x) => V.io.observe(x.el));
  box.onscroll = onScroll;
  viewBar();
  onScroll();
}
let pageT;
// Ekrandaki (yan yanaysa soldaki) sayfanın sırası.
function currentPage() {
  const box = $('#v-pages'); if (box.scrollTop < 10) return 1;
  const mid = box.scrollTop + box.clientHeight / 3; let n = 1;
  for (const x of V.pages) { if (x.el.offsetTop <= mid) n = x.row[0] + 1; else break; }
  return n;
}
function onScroll() {
  if (!V.doc) return;
  if (!V.pages.length) return;
  const n = currentPage(), r = V.pages[n - 1].row;
  $('#v-page').textContent = `${r.map((i) => i + 1).join('-')} / ${V.units.length}`;
  clearTimeout(pageT);
  pageT = setTimeout(() => { if (V.file && S.sync.pages[V.file.id]?.p !== n) touch('pages', V.file.id, { p: n }); }, 1200);
}
function scrollToPage(n, smooth) {
  const x = V.pages[n - 1]; if (!x) return;
  $('#v-pages').scrollTo({ top: x.el.offsetTop - 10, behavior: smooth ? 'smooth' : 'auto' });
}
async function draw(n) {
  const x = V.pages[n - 1]; if (!x || x.done) return; x.done = true;
  const gen = V.gen, { p: pn, a, b } = x.u;
  const p = await V.doc.getPage(pn);
  if (gen !== V.gen) return;
  const vp0 = p.getViewport({ scale: 1 });
  V.size[pn] = { w: vp0.width, h: vp0.height };
  const full = x.w / (b - a), scale = full / vp0.width, w = x.w, h = vp0.height * scale; // full: sayfanın bölünmemiş genişliği
  const vp = p.getViewport({ scale }), crop = p.getViewport({ scale, offsetX: -a * full });
  x.el.style.width = w + 'px'; x.el.style.height = h + 'px';
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const c = document.createElement('canvas'); c.width = Math.floor(w * dpr); c.height = Math.floor(h * dpr);
  x.el.appendChild(c);
  await p.render({ canvasContext: c.getContext('2d'), viewport: crop, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null }).promise;
  if (gen !== V.gen) return;
  const tl = document.createElement('div'); tl.className = 'textLayer'; tl.style.setProperty('--scale-factor', vp.scale); tl.style.left = -a * full + 'px'; tl.style.right = 'auto'; x.el.appendChild(tl);
  await new pdfjs.TextLayer({ textContentSource: await p.getTextContent(), container: tl, viewport: vp }).render();
  x.spans = [...tl.querySelectorAll('span')].filter((s) => !s.querySelector('span'));
  mark();
}
async function searchPdf(q) {
  const gen = V.gen, f = fold(q);
  V.hits = []; V.cur = -1; V.q = f;
  if (f.length >= 2) {
    const units = V.units;
    for (let i = 0; i < units.length; i++) {
      const u = units[i];
      await pageText(u.p);
      if (gen !== V.gen || units !== V.units || fold($('#v-q').value) !== f) return;
      let n = 0; // sayfadaki kaçıncı eşleşme; parçaya yalnız kendi sınırındakiler yazılır
      V.text[u.p].forEach((t) => { if (!fold(t.s).includes(f)) return; const k = n++; if ((t.x >= u.a || u.a === 0) && (t.x < u.b || u.b === 1)) V.hits.push({ page: i + 1, n: k }); });
    }
  }
  $('#v-hits').textContent = f.length < 2 ? '' : V.hits.length ? `0 / ${V.hits.length}` : 'Yok';
  mark();
  if (V.hits.length) go(0);
}
// Sayfadaki eşleşen yazı parçaları (text layer span'leri), sırasıyla.
const pageMatches = (x) => (x?.spans && V.q && V.q.length >= 2 ? x.spans.filter((s) => fold(s.textContent).includes(V.q)) : []);
function mark() {
  const cur = V.hits[V.cur];
  V.pages.forEach((x, i) => {
    x.spans?.forEach((s) => s.classList.remove('hit', 'cur'));
    pageMatches(x).forEach((s, n) => { s.classList.add('hit'); if (cur && cur.page === i + 1 && cur.n === n) s.classList.add('cur'); });
  });
}
async function go(i) {
  if (!V.hits.length) return;
  V.cur = (i + V.hits.length) % V.hits.length;
  const h = V.hits[V.cur];
  await draw(h.page); mark();
  const x = V.pages[h.page - 1], s = pageMatches(x)[h.n], box = $('#v-pages');
  const br = box.getBoundingClientRect(), r = (s || x.el).getBoundingClientRect();
  box.scrollTo({
    top: box.scrollTop + r.top - br.top - box.clientHeight / 3,
    left: r.left < br.left || r.right > br.right ? box.scrollLeft + r.left - br.left - 40 : box.scrollLeft, behavior: 'smooth',
  });
  $('#v-hits').textContent = `${V.cur + 1} / ${V.hits.length}`;
}
function closeViewer() {
  V.gen++; V.io?.disconnect(); V.task?.destroy?.(); V.doc = null; V.file = null; V.task = null;
  $('#viewer').hidden = true; $('#v-pages').innerHTML = ''; document.body.style.overflow = '';
  if (S.open) openSheet(S.open.ad, true);
  render();
}
let sT;
$('#v-q').addEventListener('input', (e) => { clearTimeout(sT); sT = setTimeout(() => V.doc && searchPdf(e.target.value), 250); });
$('#v-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(V.cur + (e.shiftKey ? -1 : 1)); } });
$('#v-next').onclick = () => go(V.cur + 1);
$('#v-prev').onclick = () => go(V.cur - 1);
$('#v-view-btn').onclick = () => { const b = $('#v-view'); b.hidden = !b.hidden; };
$('#v-view').onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.m === '3' && !V.view.j.length) openEdit(3);
  else if (b.dataset.m) setView({ m: +b.dataset.m });
  else if (b.dataset.s) setView({ s: +b.dataset.s });
  else openEdit();
};
function viewBar() {
  const v = V.view;
  $('#v-view').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.m ? +b.dataset.m === v.m : b.dataset.s ? +b.dataset.s === v.s : !!v.o));
  $('#v-pair').hidden = v.m !== 2;
}
// Telefon yan çevrilince / pencere genişliği değişince yeniden diz.
let rzT, rzW = innerWidth;
window.addEventListener('resize', () => {
  if (Math.abs(innerWidth - rzW) < 40) return;
  const u = V.units[V.doc && V.pages.length ? currentPage() - 1 : -1];
  clearTimeout(rzT); rzT = setTimeout(() => { rzW = innerWidth; if (V.doc) relayout(u); }, 150);
});
$('#v-search-btn').onclick = () => { const s = $('#v-search'); s.hidden = !s.hidden; if (!s.hidden) $('#v-q').focus(); };
$('#v-back').onclick = back;
$('#v-page').onclick = () => {
  if (!V.doc) return;
  const n = parseInt(prompt(`Sayfaya git (1–${V.units.length})`, currentPage()), 10);
  if (n >= 1 && n <= V.units.length) scrollToPage(n, false);
};
// Yakınlaştırma: (cx, cy) kutu içindeki nokta; o nokta parmağın/imlecin altında kalır.
async function zoom(k, cx, cy) {
  if (!V.doc) return;
  const box = $('#v-pages');
  const z = Math.max(0.5, Math.min(4, V.zoom * k)); if (z === V.zoom) return;
  if (cx == null) { cx = box.clientWidth / 2; cy = box.clientHeight / 2; }
  const rx = (box.scrollLeft + cx) / box.scrollWidth, ry = (box.scrollTop + cy) / box.scrollHeight;
  V.zoom = z;
  await layout();
  box.scrollLeft = rx * box.scrollWidth - cx; box.scrollTop = ry * box.scrollHeight - cy;
  const q = $('#v-q').value; if (q) searchPdf(q);
}
$('#v-zin').onclick = () => zoom(1.25);
$('#v-zout').onclick = () => zoom(0.8);

// İki parmakla yakınlaştırma uygulamanın kendisinde: tarayıcı bütün sayfayı büyütmez, barlar yerinde kalır.
// Tek dokunuş barları gizler / geri getirir.
(() => {
  const box = $('#v-pages'), pts = new Map();
  let pinch = null, tap = null;
  const dist = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  box.addEventListener('pointerdown', (e) => {
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1 && e.pointerType !== 'mouse') tap = { x: e.clientX, y: e.clientY, t: Date.now() };
    if (pts.size === 2) {
      tap = null;
      const [a, b] = [...pts.values()], r = box.getBoundingClientRect();
      pinch = { d0: dist(), k: 1, cx: (a.x + b.x) / 2 - r.left, cy: (a.y + b.y) / 2 - r.top };
      box.style.transformOrigin = `${pinch.cx}px ${pinch.cy}px`;
    }
  });
  box.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (tap && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 10) tap = null;
    if (pinch && pts.size === 2) {
      pinch.k = Math.max(0.5 / V.zoom, Math.min(4 / V.zoom, dist() / pinch.d0));
      box.style.transform = `scale(${pinch.k})`;
    }
  });
  const end = (e) => {
    if (!pts.delete(e.pointerId)) return;
    if (pinch && pts.size < 2) {
      const p = pinch; pinch = null;
      box.style.transform = '';
      if (Math.abs(p.k - 1) > 0.03) zoom(p.k, p.cx, p.cy);
    }
    if (tap && e.type === 'pointerup' && pts.size === 0 && Date.now() - tap.t < 350) $('#viewer').classList.toggle('bare');
    if (pts.size === 0) tap = null;
  };
  box.addEventListener('pointerup', end);
  box.addEventListener('pointercancel', end);
  // PC: Ctrl+tekerlek ve touchpad sıkıştırma
  box.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const r = box.getBoundingClientRect();
    zoom(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
})();
document.addEventListener('keydown', (e) => {
  if ($('#viewer').hidden || !$('#v-edit').hidden) return;
  if ((e.ctrlKey || e.metaKey) && e.key === 'f') { e.preventDefault(); $('#v-search').hidden = false; $('#v-q').focus(); $('#v-q').select(); }
});

/* =========================================================
   Sayfa düzenleyici: sayfayı parçalara böl, parçaları okuma sırasına diz.
   PDF'e dokunmaz; yalnız gösterim sırası kaydedilir (V.view.o).
   ========================================================= */
let E = null; // { join: sağındakiyle birleşen parçalar, cuts: {sayfa: [0.33, 0.66]}, order: [parça anahtarı], touched, tab, th: {sayfa: tuval sözü}, io }
const r3 = (n) => Math.round(n * 1000) / 1000;
const keyOf = (u) => u.p + ':' + u.a;
function piecesOf(p) { const c = [0, ...(E.cuts[p] || []), 1]; return c.slice(1).map((b, i) => ({ p, a: c[i], b })); }
const allPieces = () => Array.from({ length: V.doc.numPages }, (_, i) => piecesOf(i + 1)).flat();
async function openEdit(tab = 1) {
  if (!V.doc) return;
  const gen = V.gen; await allSizes(); if (gen !== V.gen || E) return;
  E = { cuts: {}, order: [], touched: false, tab, join: new Set(V.view.j), th: {}, io: null };
  if (V.view.o) {
    for (const [p, a] of V.view.o) if (a > 0) (E.cuts[p] ||= []).push(a);
    Object.values(E.cuts).forEach((c) => c.sort((x, y) => x - y));
    E.order = V.view.o.map(([p, a, b]) => keyOf({ p, a, b }));
    E.touched = E.order.join() !== allPieces().map(keyOf).join();
  }
  $('#v-edit').hidden = false; pushLayer('edit'); drawEdit();
}
function closeEdit() { E?.io?.disconnect(); E = null; $('#v-edit').hidden = true; $('#e-body').innerHTML = ''; }
// Sayfanın küçük resmi; aynı tuvalden parçalar kesilir.
function thumb(p) {
  return E.th[p] ||= (async () => {
    const pg = await V.doc.getPage(p), v = pg.getViewport({ scale: 1 });
    const vp = pg.getViewport({ scale: Math.min(900, 480 * Math.max(1, v.width / v.height)) / v.width });
    const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    return c;
  })();
}
async function paint(cv) {
  const p = +cv.dataset.p, a = +cv.dataset.a, b = +cv.dataset.b, e = E;
  try {
    const src = await thumb(p); if (e !== E) return;
    const x = Math.round(src.width * a), w = Math.max(1, Math.round(src.width * (b - a)));
    cv.width = w; cv.height = src.height; cv.getContext('2d').drawImage(src, x, 0, w, src.height, 0, 0, w, src.height); cv.dataset.ok = 1;
  } catch (err) { console.warn('thumb', err); }
}
function drawEdit() {
  const body = $('#e-body'), N = V.doc.numPages, top = body.scrollTop;
  const cvKey = (c) => [c.dataset.p, c.dataset.a, c.dataset.b].join(), had = new Map([...body.querySelectorAll('canvas[data-ok]')].map((c) => [cvKey(c), c]));
  $('#v-edit').querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', +b.dataset.tab === E.tab));
  const wide = Array.from({ length: N }, (_, i) => i + 1).filter((p) => V.size[p].w / V.size[p].h > WIDE);
  if (E.tab === 1) {
    body.innerHTML = `<p class="e-hint">Yan yana basılmış sayfanın kaç parça olduğunu seç. Turuncu çizgiyi sürükleyerek kaydır, dokunarak kaldır (iki sayfaya yayılan çizim bölünmesin).</p>
      ${wide.length > 1 ? `<div class="row-btns"><button class="pill" data-all="2">Yatay sayfaların hepsini 2'ye böl</button></div>` : ''}
      ${V.size.slice(1).map((z, i) => { const p = i + 1, k = piecesOf(p).length; return `<div class="e-page" data-p="${p}">
        <div class="e-th" style="aspect-ratio:${z.w}/${z.h};width:min(100%, ${Math.round(420 * Math.max(.6, z.w / z.h))}px)"><canvas data-p="${p}" data-a="0" data-b="1"></canvas>
        ${(E.cuts[p] || []).map((c, n) => `<i class="e-cut" data-c="${n}" style="left:${c * 100}%"></i>`).join('')}</div>
        <div class="seg"><span>Parça</span>${[1, 2, 3, 4, 5, 6].map((n) => `<button data-k="${n}" class="${n === k ? 'on' : ''}">${n}</button>`).join('')}</div></div>`; }).join('')}`;
  } else if (E.tab === 3) {
    const us = ordered(), groups = [];
    us.forEach((u, i) => { if (i && E.join.has(keyOf(us[i - 1]))) groups.at(-1).push(i); else groups.push([i]); });
    body.innerHTML = `<p class="e-hint">Yan yana durmasını istediğin iki sayfanın arasındaki + düğmesine dokun. Ayırmak için aradaki × düğmesine dokun. Diğerleri tek kalır.</p>
      <div class="row-btns">${E.join.size ? '<button class="pill" data-split>Hepsini ayır</button>' : ''}</div>
      <div class="e-grid">${groups.map((g) => { const sum = g.reduce((t, i) => t + aspect(us[i]), 0), last = g.at(-1); return `<div class="e-grp ${g.length > 1 ? 'on' : ''}" style="--a:${sum.toFixed(3)}">${g.map((i, n) => `<div class="e-piece num" style="flex:${(aspect(us[i]) * 100).toFixed(1)} 1 0;aspect-ratio:${aspect(us[i]).toFixed(3)}"><canvas data-p="${us[i].p}" data-a="${us[i].a}" data-b="${us[i].b}"></canvas><b>${i + 1}</b>${n < g.length - 1 ? `<button class="e-x" data-join="${keyOf(us[i])}" aria-label="${i + 1} ve ${i + 2} ayrılsın">×</button>` : ''}</div>`).join('')}</div>${last < us.length - 1 ? `<button class="e-plus" data-join="${keyOf(us[last])}" aria-label="${last + 1} ve ${last + 2} yan yana olsun">+</button>` : ''}`; }).join('')}</div>`;
  } else {
    const all = allPieces(), num = E.touched ? Object.fromEntries(E.order.map((k, i) => [k, i + 1])) : Object.fromEntries(all.map((u, i) => [keyOf(u), i + 1]));
    const book = all.length > 2 && all.length === 2 * N;
    body.innerHTML = `<p class="e-hint">${E.touched ? 'Sıradaki sayfaya dokun. Numaralı sayfaya dokunursan numarası silinir. Dokunmadıkların sona eklenir.' : 'Sıra böyle doğruysa dokunma, Kaydet\'e bas. Değilse sayfalara okuma sırasıyla dokun; ilk dokunduğun 1 olur.'}</p>
      <div class="row-btns">${E.touched ? '<button class="pill" data-clear>Baştan başla</button>' : ''}${book ? '<button class="pill" data-book>Kitapçık baskı sırası</button>' : ''}</div>
      <div class="e-grid">${all.map((u) => { const k = keyOf(u); return `<button class="e-piece ${num[k] ? 'num' : ''}" data-key="${k}" style="aspect-ratio:${aspect(u).toFixed(3)}"><canvas data-p="${u.p}" data-a="${u.a}" data-b="${u.b}"></canvas>${num[k] ? `<b>${num[k]}</b>` : ''}</button>`; }).join('')}</div>`;
  }
  body.scrollTop = top;
  E.io?.disconnect();
  E.io = new IntersectionObserver((es, io) => es.forEach((e) => { if (e.isIntersecting) { io.unobserve(e.target); paint(e.target); } }), { root: body, rootMargin: '400px 0px' });
  // Hazır küçük resimleri yeniden kullan, dokundukça titremesin.
  body.querySelectorAll('canvas').forEach((c) => { const o = had.get(cvKey(c)); if (o) c.replaceWith(o); else E.io.observe(c); });
}
function setCuts(p, c) {
  const old = piecesOf(p).map(keyOf);
  if (c.length) E.cuts[p] = c; else delete E.cuts[p];
  // Çizgi yalnız kaydıysa parçalar sıradaki yerini korusun.
  const nw = piecesOf(p).map(keyOf);
  if (nw.length === old.length) E.order = E.order.map((k) => { const i = old.indexOf(k); return i < 0 ? k : nw[i]; });
  if (nw.length === old.length) E.join = new Set([...E.join].map((k) => { const i = old.indexOf(k); return i < 0 ? k : nw[i]; }));
  const live = new Set(allPieces().map(keyOf)); E.order = E.order.filter((k) => live.has(k)); E.join.forEach((k) => live.has(k) || E.join.delete(k));
  if (!E.order.length) E.touched = false;
}
const equalCuts = (k) => Array.from({ length: k - 1 }, (_, i) => r3((i + 1) / k));
$('#v-edit').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b || !E) return;
  const d = b.dataset;
  if (d.tab) { E.tab = +d.tab; $('#e-body').scrollTop = 0; drawEdit(); }
  else if (d.k) { setCuts(+b.closest('.e-page').dataset.p, equalCuts(+d.k)); drawEdit(); }
  else if (d.all) { V.size.forEach((z, p) => { if (z && z.w / z.h > WIDE) setCuts(p, equalCuts(2)); }); drawEdit(); }
  else if (d.join) { if (!E.join.delete(d.join)) E.join.add(d.join); drawEdit(); }
  else if ('split' in d) { E.join.clear(); drawEdit(); }
  else if (d.key) {
    if (!E.touched) { E.touched = true; E.order = []; }
    const i = E.order.indexOf(d.key); if (i < 0) E.order.push(d.key); else E.order.splice(i, 1);
    if (!E.order.length) E.touched = false;
    drawEdit();
  } else if ('clear' in d) { E.touched = false; E.order = []; drawEdit(); }
  else if ('book' in d) {
    // Ortadan zımbalı kitapçık: her yüzde [son, ilk], sonra [ikinci, sondan ikinci]…
    const n = V.doc.numPages * 2, at = [];
    for (let i = 0; i < V.doc.numPages; i++) { const [l, r] = piecesOf(i + 1).map(keyOf), lo = i, hi = n - 1 - i; if (i % 2) { at[lo] = l; at[hi] = r; } else { at[hi] = l; at[lo] = r; } }
    E.touched = true; E.order = at; drawEdit();
  }
});
$('#e-back').onclick = back;
// Şu anki okuma sırası: numara verilenler, sonra kalanlar.
function ordered() {
  const all = allPieces(); if (!E.touched) return all;
  const by = Object.fromEntries(all.map((u) => [keyOf(u), u])), seen = new Set(E.order);
  return [...E.order.map((k) => by[k]), ...all.filter((u) => !seen.has(keyOf(u)))];
}
function finishEdit(ch) { back(); setView(ch).then(() => scrollToPage(1, false)); }
$('#e-reset').onclick = () => { finishEdit({ o: null, j: [], m: V.view.m === 3 ? 1 : V.view.m }); toast('PDF\'in kendi düzeni'); };
$('#e-save').onclick = () => {
  const out = ordered(), last = keyOf(out.at(-1)), j = [...E.join].filter((k) => k !== last);
  const plain = out.length === V.doc.numPages && out.every((u, i) => u.p === i + 1);
  // Birleştirme seçimi değiştiyse "Seçtiklerim" görünümüne geç.
  const changed = [...j].sort().join() !== [...V.view.j].sort().join();
  const m = j.length ? (changed ? 3 : V.view.m) : V.view.m === 3 ? 1 : V.view.m;
  finishEdit({ o: plain ? null : out.map((u) => [u.p, u.a, u.b]), j, m });
  toast('Sayfa düzeni kaydedildi');
};
// Kesme çizgisi: sürükle = kaydır, dokun = kaldır.
$('#e-body').addEventListener('pointerdown', (e) => {
  const ln = e.target.closest('.e-cut'); if (!ln) return;
  e.preventDefault(); ln.setPointerCapture(e.pointerId);
  const r = ln.parentElement.getBoundingClientRect(), p = +ln.closest('.e-page').dataset.p, i = +ln.dataset.c, c = [...E.cuts[p]], x0 = e.clientX;
  let moved = false;
  ln.onpointermove = (m) => {
    if (!moved && Math.abs(m.clientX - x0) < 5) return; moved = true;
    c[i] = r3(Math.max((c[i - 1] || 0) + .05, Math.min((c[i + 1] || 1) - .05, (m.clientX - r.left) / r.width)));
    ln.style.left = c[i] * 100 + '%';
  };
  ln.onpointercancel = () => { ln.onpointermove = null; if (E) drawEdit(); };
  ln.onpointerup = () => { ln.onpointermove = null; if (!E) return; if (!moved) c.splice(i, 1); setCuts(p, c); drawEdit(); };
});

/* =========================================================
   Bildirim
   ========================================================= */
function toast(m, btn, fn, ms = 2600) {
  const t = $('#toast'), b = $('#toast-b');
  $('#toast-t').textContent = m;
  b.hidden = !btn; b.textContent = btn || ''; b.onclick = () => { t.classList.remove('show'); fn && fn(); };
  t.classList.add('show'); clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('show'), btn ? Math.max(ms, 5000) : ms);
}

/* =========================================================
   Açılış
   ========================================================= */
async function loadDemo() {
  await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'onizleme/demo.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  return (window.DEMO || []).map((g) => ({
    ad: g.ad, diller: g.diller,
    files: g.dosyalar.filter((d) => d.dil).map((d) => ({ id: btoa(unescape(encodeURIComponent(d.yol))).replace(/[^A-Za-z0-9]/g, '').slice(-40), name: d.ad, tur: d.tur, dil: d.dil, size: Math.round(d.mb * 1048576), src: 'onizleme/ornek/' + (g.ad.startsWith('Witchstone') ? 'ornek2' : g.ad.startsWith('7 Wonders') ? '7w' : /Kitapçık/.test(d.ad) ? 'kitapcik' : 'ornek1') + '.pdf' })),
    extras: g.dosyalar.filter((d) => !d.dil).map((d) => ({ id: d.yol, name: d.ad, label: d.tur, link: '#' })),
  }));
}
async function boot() {
  const fromLink = readSetupLink();
  S.sync = merge(LS.get('sync'), null);
  if ('serviceWorker' in navigator && !DEMO) {
    try {
      const reg = await navigator.serviceWorker.register('sw.js', { scope: './', updateViaCache: 'none' });
      reg.update().catch(() => {});
      let had = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!had) { had = true; return; }
        if ($('#viewer').hidden) location.reload(); else toast('Yeni sürüm hazır', 'Yenile', () => location.reload());
      });
    } catch (e) { console.warn('sw', e); }
  }
  await dlInit();
  if (DEMO) { S.games = await loadDemo(); render(); toast('Demo: örnek PDF\'ler açılır'); return; }
  render();
  if (!ready()) return;
  if (fromLink) toast('Kurulum tamam');
  pull().then(() => render(), (e) => console.warn('pull', e));
  refresh(false);
  // Uygulamaya geri dönünce (telefonda arka plandan) diğer cihazdaki değişiklikleri al.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { pull().then(render, () => {}); if (now() - (LS.get('libAt', 0)) > 10 * 60e3) refresh(false); }
    else { clearTimeout(pushT); push(); }
  });
}
boot();
