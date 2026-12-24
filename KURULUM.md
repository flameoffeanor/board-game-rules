# Board Game Rules — Kurulum (bir kere, ~10 dk)

Giriş ekranı yok. Kurallar senin Drive klasöründen açılır; favoriler, son açılanlar ve
"kaldığın sayfa" senin hesabındaki küçük bir Apps Script'te tutulur. PC ↔ telefon böyle eşitlenir.

## 1. Drive klasörü
`Board Game Rules` klasörü → **Paylaş → Genel erişim → "Bağlantıya sahip olan herkes" → Görüntüleyici.**
Alt klasörler ve sonradan eklediğin dosyalar bu ayarı otomatik alır. Linki kimseyle paylaşmadığın sürece kimse bulamaz.

Dosya adı biçimi: `Oyun Adı - Tür (TR).pdf` ya da `(EN)`. Aynı oyunun bütün dosyaları tek kartta toplanır.
Biçime uymayan PDF de görünür: klasördeyse klasörün oyununa, kökteyse kendi adıyla.
Oyun klasöründeki Sheet/Doc/görseller oyun sayfasında "Ekler" olarak çıkar.

## 2. API anahtarı
Mırıl'ın anahtarı kullanılıyor (`config.js`). Anahtar `https://flameoffeanor.github.io/*` adresine izinli
olduğu için ek ayar gerekmez. "Drive erişimi reddetti" hatası çıkarsa Google Cloud Console'da anahtarın
izinli adreslerine bunu ekle.

## 3. Senkron (Apps Script)
1. https://script.new aç (kendi Google hesabınla).
2. `apps-script.gs` dosyasının tamamını yapıştır.
3. En üstteki `ANAHTAR` değerini kendine özel bir şeyle değiştir.
4. **Dağıt → Yeni dağıtım** → dişli → **Web uygulaması**
   - Şu kullanıcı olarak yürüt: **Ben**
   - Erişimi olanlar: **Herkes**
   - İlk seferde Google izin ister → hesabını seç → Gelişmiş → devam → İzin ver.
5. Çıkan adresin sonuna `?k=ANAHTARIN` ekle.

## 4. İlk açılış
1. https://flameoffeanor.github.io/board-game-rules/ → **Kurulumu yap**.
2. Klasör linkini ve senkron adresini yapıştır → **Kaydet ve dene**.
3. ⚙︎ Ayarlar → **Kurulum linkini paylaş** → kendi telefonuna gönder. Açtığı an kurulur.
4. Telefonda Chrome → ⋮ → **Ana ekrana ekle**.

## Kullanım
- **Yenile** düğmesi Drive'ı hemen tarar; yeni PDF/klasör anında görünür. Uygulama açılırken de kendisi tarar.
- **İndir** PDF'i cihaza kaydeder, internetsiz açılır. **Sil** yalnız cihazdaki kopyayı siler, Drive'a dokunmaz.
- PDF içinde arama: büyüteç (PC'de Ctrl+F). Metni olmayan (taranmış) PDF'te uygulama uyarır;
  PDF programında OCR'dan geçirip aynı adla kaydedince arama açılır.
- Kitap simgesi: sayfaları **tek** ya da **yan yana** göster. Sırası karışık basılmış PDF'lerde **Sayfaları düzenle**:
  1. **Böl**: sayfanın kaç parça olduğunu seç; çizgiyi sürükle ya da dokunup kaldır.
  2. **Sırala**: parçalara okuma sırasıyla dokun.
  3. **Birleştir**: yalnız istediğin sayfaları yan yana koymak için aralarındaki + düğmesine dokun → **Kaydet**. PDF değişmez, düzen diğer cihaza da geçer.
- Sayfa numarasına dokunup sayfaya atlanır. Son kaldığın sayfa diğer cihaza da geçer.

## Güncellemeler
Yeni sürüm GitHub'a yüklenince iki cihaza kendiliğinden gelir (~10 dk gecikebilir).
Apps Script kodunu değiştirirsen: Dağıt → Dağıtımları yönet → kalem → Sürüm: **Yeni sürüm** (adres aynı kalır).
