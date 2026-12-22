/**
 * Board Game Rules — senkron sunucusu (Google Apps Script)
 * Favorileri, son açılanları ve PDF'lerde kalınan sayfayı senin Drive'ında tek bir JSON dosyasında tutar.
 *
 * Kurulum:
 *  1. https://script.new  → bu dosyanın tamamını yapıştır.
 *  2. Aşağıdaki ANAHTAR'ı kendine özel, tahmin edilemeyen bir şeyle değiştir.
 *  3. Dağıt (Deploy) → Yeni dağıtım → Tür: Web uygulaması
 *       Yürütme: Ben (kendi hesabın)
 *       Erişim: Herkes
 *  4. Çıkan ".../exec" adresinin sonuna  ?k=ANAHTAR  ekle → uygulamanın Ayarlar ekranına yapıştır.
 *  Kodu sonradan değiştirirsen: Dağıtımları yönet → kalem → Sürüm: Yeni sürüm (adres aynı kalır).
 */
const ANAHTAR = 'BURAYI-DEGISTIR-ornek-zar-4821-x9q';
const DOSYA_ADI = 'board-game-rules-sync.json';
const ALANLAR = ['fav', 'recent', 'pages'];

function doGet(e) {
  if (!yetkili(e)) return cikti({ error: 'Anahtar yanlış' });
  return cikti({ data: oku() });
}

function doPost(e) {
  if (!yetkili(e)) return cikti({ error: 'Anahtar yanlış' });
  const kilit = LockService.getScriptLock();
  kilit.waitLock(15000);
  try {
    const birlesik = birlestir(oku(), JSON.parse((e.postData && e.postData.contents) || '{}'));
    yaz(birlesik);
    return cikti({ data: birlesik });
  } catch (err) {
    return cikti({ error: String(err) });
  } finally {
    kilit.releaseLock();
  }
}

function yetkili(e) { return e && e.parameter && e.parameter.k === ANAHTAR; }
function cikti(obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }

function dosya() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('dosyaId');
  if (id) { try { return DriveApp.getFileById(id); } catch (e) {} }
  const f = DriveApp.createFile(DOSYA_ADI, '{}', 'application/json');
  props.setProperty('dosyaId', f.getId());
  return f;
}
function oku() { try { return JSON.parse(dosya().getBlob().getDataAsString() || '{}'); } catch (e) { return {}; } }
function yaz(obj) { dosya().setContent(JSON.stringify(obj)); }

// Uygulamadaki merge() ile aynı: her kayıtta en yeni "at" kazanır.
function yeni(a, b) { return !a ? b : !b ? a : (b.at || 0) > (a.at || 0) ? b : a; }
function birlestir(a, b) {
  const out = { v: 1, fav: {}, recent: {}, pages: {} };
  [a, b].forEach(function (src) {
    if (!src) return;
    ALANLAR.forEach(function (k) {
      Object.keys(src[k] || {}).forEach(function (id) { out[k][id] = yeni(out[k][id], src[k][id]); });
    });
  });
  return out;
}
