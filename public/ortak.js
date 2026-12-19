/* Ortak yardımcılar: menü, saat, veri okuma-yazma, otomatik kaydetme */
const SATIR = String.fromCharCode(10);
const GEMINI_URL = 'https://gemini.google.com/app';
const MENU = [
  ['/', 'Ana sayfa', 'index'],
  ['/plan.html', 'Gün planı', 'plan'],
  ['/gunluk.html', 'Günlük', 'gunluk'],
  ['/spor.html', 'Spor', 'spor'],
  ['/ingilizce.html', 'İngilizce', 'ingilizce'],
  ['/bilgi.html', 'Mühendislik', 'bilgi'],
  ['/dersler.html', 'Derslerim', 'dersler'],
  ['/galeri.html', 'Galeri', 'galeri'],
  ['/koc.html', 'Hayat koçu', 'koc'],
  ['/gecmis.html', 'Geçmiş', 'gecmis'],
  ['/notlar.html', 'Notlar', 'notlar']
];

function el(id) { return document.getElementById(id); }

function yeni(etiket, sinif, metin) {
  const e = document.createElement(etiket);
  if (sinif) e.className = sinif;
  if (metin !== undefined && metin !== null) e.textContent = metin;
  return e;
}

function yeniId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/* Tarih yardımcıları */
function yerelAnahtar(d) {
  const p = function (n) { return String(n).padStart(2, '0'); };
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}
function bugunAnahtar() { return yerelAnahtar(new Date()); }
function gunKaydir(gun, fark) {
  const d = new Date(gun + 'T00:00:00');
  d.setDate(d.getDate() + fark);
  return yerelAnahtar(d);
}
function sonGunler(n) {
  const liste = [];
  for (let i = 0; i < n; i++) liste.push(gunKaydir(bugunAnahtar(), -i));
  return liste;
}
function tarihYazi(tarih) {
  const d = new Date(tarih + 'T00:00:00');
  return d.toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}
function yilinGunu(d) {
  const bas = Date.UTC(d.getFullYear(), 0, 0);
  const simdi = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((simdi - bas) / 86400000);
}
function bilgiIndeksi(gun, n) { return ((gun - 1) * 37) % n; }

// Adreste ?gun=YYYY-AA-GG varsa o günün kaydı açılır (yalnızca bugün ve geçmiş günler)
function gunSec() {
  const g = new URLSearchParams(location.search).get('gun');
  if (g && /^\d{4}-\d{2}-\d{2}$/.test(g) && g <= bugunAnahtar()) return g;
  return bugunAnahtar();
}
let aktifGun = gunSec();
const ACILIS_GUNU = bugunAnahtar();
let VERI_HAZIR = false;

/* Üst bölüm: tarih, saat ve menü */
function saatiGuncelle() {
  const d = new Date();
  const t = el('tarih');
  const s = el('saat');
  if (t) t.textContent = d.toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  if (s) s.textContent = d.toLocaleTimeString('tr-TR');
}

function ustKur() {
  const sayfa = document.body.getAttribute('data-sayfa') || '';
  const ust = yeni('header', 'ust');
  const sol = yeni('div');
  const t = yeni('div'); t.id = 'tarih';
  const s = yeni('div'); s.id = 'saat';
  sol.appendChild(t);
  sol.appendChild(s);
  const menu = yeni('nav', 'menu');
  MENU.forEach(function (m) {
    const a = yeni('a', m[2] === sayfa ? 'aktif' : '', m[1]);
    a.href = m[0];
    menu.appendChild(a);
  });
  ust.appendChild(sol);
  ust.appendChild(menu);
  document.body.insertBefore(ust, document.body.firstChild);
  saatiGuncelle();
  setInterval(saatiGuncelle, 1000);
}
ustKur();

/* Durum yazısı ve uyarılar */
function durum(id, metin) {
  const e = el(id);
  if (!e) return;
  e.textContent = metin;
  clearTimeout(e._zaman);
  e._zaman = setTimeout(function () { e.textContent = ''; }, 3000);
}

function yukleHata(mesaj) {
  let k = el('uyari');
  if (!k) {
    k = yeni('div', 'uyari');
    k.id = 'uyari';
    const ana = document.querySelector('main') || document.body;
    ana.insertBefore(k, ana.firstChild);
  }
  k.textContent = mesaj;
}

function hazirOl() {
  VERI_HAZIR = true;
  document.querySelectorAll('[data-kilit]').forEach(function (e) { e.disabled = false; });
}

/* Sunucu ile konuşma */
async function oku(key) {
  const r = await fetch('/api/get?key=' + encodeURIComponent(key));
  if (!r.ok) throw new Error('Okuma hatası');
  const j = await r.json();
  return j.value;
}

async function yaz(key, value) {
  const govde = JSON.stringify({ key: key, value: value });
  const r = await fetch('/api/set', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: govde,
    keepalive: govde.length < 60000
  });
  if (!r.ok) throw new Error('Kayıt hatası');
}

async function sil(key) {
  const r = await fetch('/api/sil', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: key })
  });
  if (!r.ok) throw new Error('Silme hatası');
}

/* Otomatik kaydetme: değişiklik olunca kısa süre sonra kaydeder */
const KAYITCILAR = [];

function kayitci(secenek) {
  const k = {
    anahtar: secenek.anahtar,
    deger: secenek.deger,
    durumId: secenek.durumId,
    kirli: false,
    zaman: null,
    sabitAnahtar: null
  };
  k.isaretle = function () {
    if (!VERI_HAZIR) return;
    if (!k.kirli) k.sabitAnahtar = k.anahtar();
    k.kirli = true;
    clearTimeout(k.zaman);
    k.zaman = setTimeout(function () { k.kaydet(); }, 800);
  };
  k.kaydet = async function () {
    clearTimeout(k.zaman);
    if (!k.kirli) return true;
    k.kirli = false;
    try {
      await yaz(k.sabitAnahtar, k.deger());
      if (k.durumId) durum(k.durumId, 'Kaydedildi');
      return true;
    } catch (e) {
      k.kirli = true;
      if (k.durumId) durum(k.durumId, 'Kaydedilemedi, tekrar denenecek');
      return false;
    }
  };
  KAYITCILAR.push(k);
  return k;
}

function hepsiniKaydet() {
  return Promise.all(KAYITCILAR.map(function (k) { return k.kaydet(); }));
}

async function gunuKontrolEt() {
  // Yalnızca bugünü açıkken gece yarısı geçerse sayfa yeni güne geçer
  if (aktifGun !== ACILIS_GUNU || bugunAnahtar() === ACILIS_GUNU) return;
  await hepsiniKaydet();
  if (KAYITCILAR.some(function (k) { return k.kirli; })) return;
  location.reload();
}

setInterval(gunuKontrolEt, 5000);
setInterval(hepsiniKaydet, 15000);
document.addEventListener('visibilitychange', function () {
  if (document.hidden) hepsiniKaydet();
});
window.addEventListener('pagehide', function () { hepsiniKaydet(); });

/* Panoya kopyalama */
async function kopyala(metin, durumId) {
  try {
    await navigator.clipboard.writeText(metin);
    durum(durumId, 'Kopyalandı. Gemini sayfasına yapıştır.');
  } catch (e) {
    durum(durumId, 'Kopyalanamadı. Metni elle seçip kopyala.');
  }
}

/* Bir günün kaydını okunabilir metne çevirir (geçmiş ve koç istemi için) */
function gunMetni(alan, v) {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'string') return v;
  const s = [];
  if (alan === 'plan') {
    if (v.hedef) s.push('Hedef: ' + v.hedef);
    const onc = (v.oncelik || []).filter(function (x) { return x && x.trim(); });
    if (onc.length) s.push('Öncelikler: ' + onc.join(' | '));
    const g = v.gorevler || [];
    if (g.length) {
      const biten = g.filter(function (x) { return x.yapildi; }).length;
      s.push('Görevler (' + biten + '/' + g.length + '):');
      g.forEach(function (x) {
        s.push((x.yapildi ? '[x] ' : '[ ] ') + (x.saat ? x.saat + ' ' : '') + x.metin + (x.kategori ? ' (' + x.kategori + ')' : ''));
      });
    }
    if (v.degerlendirme) s.push('Gün sonu: ' + v.degerlendirme);
    if (v.puan) s.push('Gün puanı: ' + v.puan + '/10');
    if (v.serbest) s.push(v.serbest);
  } else if (alan === 'spor') {
    const baslik = [v.tur, v.sure ? v.sure + ' dk' : ''].filter(Boolean).join(', ');
    if (baslik) s.push(baslik);
    if (v.metin) s.push(v.metin);
  } else if (alan === 'ingilizce') {
    if (v.sure) s.push('Süre: ' + v.sure + ' dk');
    if (v.metin) s.push(v.metin);
  }
  return s.join(SATIR);
}

/* Gün seçici: önceki günlere dönüp kaydı değiştirmek için */
const GUN_SAYFALARI = ['plan', 'gunluk', 'spor', 'ingilizce'];

function gunSeciciKur() {
  const baslik = el('gunBasligi');
  if (!baslik || GUN_SAYFALARI.indexOf(document.body.getAttribute('data-sayfa')) < 0) return;
  const bugun = bugunAnahtar();

  function git(g) {
    hepsiniKaydet().then(function () {
      location.href = location.pathname + (g === bugun ? '' : '?gun=' + encodeURIComponent(g));
    });
  }

  const kutu = yeni('div', 'satir gun-secici');
  kutu.style.marginBottom = '16px';
  const onceki = yeni('button', 'ikincil dar', 'Önceki gün');
  onceki.addEventListener('click', function () { git(gunKaydir(aktifGun, -1)); });
  const tarih = yeni('input', 'dar');
  tarih.type = 'date';
  tarih.value = aktifGun;
  tarih.max = bugun;
  tarih.setAttribute('aria-label', 'Gün seç');
  tarih.addEventListener('change', function () {
    if (tarih.value && tarih.value <= bugun) git(tarih.value);
  });
  const sonraki = yeni('button', 'ikincil dar', 'Sonraki gün');
  sonraki.disabled = aktifGun >= bugun;
  sonraki.addEventListener('click', function () { git(gunKaydir(aktifGun, 1)); });
  const bugunDugme = yeni('button', 'ikincil dar', 'Bugün');
  bugunDugme.disabled = aktifGun === bugun;
  bugunDugme.addEventListener('click', function () { git(bugun); });
  kutu.appendChild(onceki);
  kutu.appendChild(tarih);
  kutu.appendChild(sonraki);
  kutu.appendChild(bugunDugme);
  const ref = baslik.nextElementSibling && baslik.nextElementSibling.classList.contains('durum') ? baslik : baslik;
  ref.insertAdjacentElement('afterend', kutu);
  if (aktifGun !== bugun) {
    const uyari = yeni('div', 'durum', 'Geçmiş bir günü düzenliyorsun. Değişiklikler o güne kaydedilir.');
    uyari.style.color = 'var(--vurgu)';
    kutu.insertAdjacentElement('afterend', uyari);
  }
}
gunSeciciKur();
