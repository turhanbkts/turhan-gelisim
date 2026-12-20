const ALANLAR = ['plan', 'gunluk', 'spor', 'ingilizce'];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // --- Sifre kilidi ---
    const kilit = await kilitKontrol(request, env, url);
    if (kilit) return kilit;

    if (!url.pathname.startsWith('/api/')) {
      return env.ASSETS.fetch(request);
    }

    if (url.pathname === '/api/get') {
      const key = url.searchParams.get('key');
      if (!key) return json({ error: 'key yok' }, 400);
      const value = await env.DATA.get(key);
      return json({ value: value ? JSON.parse(value) : null });
    }

    if (url.pathname === '/api/set' && request.method === 'POST') {
      const body = await request.json();
      if (!body.key) return json({ error: 'key yok' }, 400);
      await env.DATA.put(body.key, JSON.stringify(body.value));
      return json({ ok: true });
    }

    if (url.pathname === '/api/sil' && request.method === 'POST') {
      const body = await request.json();
      if (!body.key) return json({ error: 'key yok' }, 400);
      await env.DATA.delete(body.key);
      return json({ ok: true });
    }

    if (url.pathname === '/api/gun') {
      const tarih = url.searchParams.get('tarih');
      if (!tarih) return json({ error: 'tarih yok' }, 400);
      const degerler = await Promise.all(
        ALANLAR.map((alan) => env.DATA.get(alan + ':' + tarih))
      );
      const sonuc = {};
      ALANLAR.forEach((alan, i) => {
        sonuc[alan] = degerler[i] ? JSON.parse(degerler[i]) : '';
      });
      return json(sonuc);
    }

    if (url.pathname === '/api/gunler') {
      const tarihler = new Set();
      for (const alan of ALANLAR) {
        let cursor;
        do {
          const sonuc = await env.DATA.list({ prefix: alan + ':', cursor: cursor });
          for (const k of sonuc.keys) tarihler.add(k.name.slice(alan.length + 1));
          cursor = sonuc.list_complete ? undefined : sonuc.cursor;
        } while (cursor);
      }
      return json({ gunler: Array.from(tarihler).sort().reverse() });
    }

    if (url.pathname.startsWith('/api/galeri/')) {
      return galeri(request, env, url);
    }

    return json({ error: 'Bulunamadi' }, 404);
  },
};

const PARCA = 8 * 1024 * 1024;
const GB = 1024 * 1024 * 1024;

function medyaId(id) {
  return /^[a-z0-9]{6,40}$/.test(id || '') ? id : null;
}

// R2 bagliysa 10 GB, degilse KV icin 1 GB ucretsiz sinir
function sinirBul(env) { return env.MEDYA ? 10 * GB : GB; }

async function kullanimOku(env) {
  return Number(await env.DATA.get('galeri-kullanim')) || 0;
}
async function kullanimDegistir(env, fark) {
  const yeni = Math.max(0, (await kullanimOku(env)) + fark);
  await env.DATA.put('galeri-kullanim', String(yeni));
}

async function galeri(request, env, url) {
  const yol = url.pathname.slice('/api/galeri/'.length);

  if (yol === 'bilgi') {
    return json({ depo: env.MEDYA ? 'r2' : 'kv', sinir: sinirBul(env), kullanim: await kullanimOku(env) });
  }

  if (yol === 'dosya') {
    const id = medyaId(url.searchParams.get('id'));
    if (!id) return json({ error: 'id gecersiz' }, 400);
    const metaMetin = await env.DATA.get('galeri/' + id + '/meta');
    if (metaMetin) return kvVer(request, env, id, JSON.parse(metaMetin));
    if (env.MEDYA) return r2Ver(request, env, 'galeri/' + id);
    return new Response('Bulunamadi', { status: 404 });
  }

  if (yol === 'parca' && request.method === 'PUT') {
    const id = medyaId(url.searchParams.get('id'));
    const uploadId = url.searchParams.get('uploadId');
    const no = Number(url.searchParams.get('no'));
    if (!id || !uploadId || !(no >= 1)) return json({ error: 'eksik bilgi' }, 400);
    const veri = await request.arrayBuffer();
    if (uploadId === 'kv') {
      await env.DATA.put('galeri/' + id + '/' + no, veri);
      return json({ partNumber: no, etag: '' });
    }
    if (!env.MEDYA) return json({ error: 'R2 bagli degil' }, 500);
    const parca = await env.MEDYA.resumeMultipartUpload('galeri/' + id, uploadId).uploadPart(no, veri);
    return json({ partNumber: parca.partNumber, etag: parca.etag });
  }

  if (request.method !== 'POST') return json({ error: 'yontem' }, 405);
  const body = await request.json();
  const id = medyaId(body.id);
  if (!id) return json({ error: 'id gecersiz' }, 400);

  if (yol === 'baslat') {
    const boyut = Number(body.boyut) || 0;
    if ((await kullanimOku(env)) + boyut > sinirBul(env) * 0.95) {
      return json({ error: 'Depolama sınırı dolu' }, 413);
    }
    if (!env.MEDYA) return json({ uploadId: 'kv' });
    const yukleme = await env.MEDYA.createMultipartUpload('galeri/' + id, {
      httpMetadata: { contentType: body.tip || 'application/octet-stream' },
    });
    return json({ uploadId: yukleme.uploadId });
  }

  if (yol === 'bitir') {
    if (body.uploadId === 'kv') {
      const boyut = Number(body.boyut) || 0;
      const meta = { tip: body.tip || 'application/octet-stream', boyut: boyut, adet: (body.parcalar || []).length, parca: PARCA };
      await env.DATA.put('galeri/' + id + '/meta', JSON.stringify(meta));
      await kullanimDegistir(env, boyut);
      return json({ ok: true });
    }
    if (!env.MEDYA) return json({ error: 'R2 bagli degil' }, 500);
    await env.MEDYA.resumeMultipartUpload('galeri/' + id, body.uploadId).complete(body.parcalar || []);
    const bas = await env.MEDYA.head('galeri/' + id);
    await kullanimDegistir(env, bas ? bas.size : Number(body.boyut) || 0);
    return json({ ok: true });
  }

  if (yol === 'iptal') {
    if (body.uploadId === 'kv') await parcalariSil(env, id);
    else if (env.MEDYA) await env.MEDYA.resumeMultipartUpload('galeri/' + id, body.uploadId).abort();
    return json({ ok: true });
  }

  if (yol === 'sil') {
    let boyut = 0;
    const metaMetin = await env.DATA.get('galeri/' + id + '/meta');
    if (metaMetin) {
      boyut = JSON.parse(metaMetin).boyut || 0;
      await parcalariSil(env, id);
    }
    if (env.MEDYA) {
      const bas = await env.MEDYA.head('galeri/' + id);
      if (bas) {
        boyut = boyut || bas.size;
        await env.MEDYA.delete('galeri/' + id);
      }
    }
    if (boyut) await kullanimDegistir(env, -boyut);
    return json({ ok: true });
  }

  return json({ error: 'Bulunamadi' }, 404);
}

async function parcalariSil(env, id) {
  let cursor;
  do {
    const sonuc = await env.DATA.list({ prefix: 'galeri/' + id + '/', cursor: cursor });
    for (const k of sonuc.keys) await env.DATA.delete(k.name);
    cursor = sonuc.list_complete ? undefined : sonuc.cursor;
  } while (cursor);
}

async function r2Ver(request, env, key) {
  const nesne = await env.MEDYA.get(key, { range: request.headers });
  if (!nesne) return new Response('Bulunamadi', { status: 404 });
  const basliklar = new Headers();
  nesne.writeHttpMetadata(basliklar);
  basliklar.set('etag', nesne.httpEtag);
  basliklar.set('Accept-Ranges', 'bytes');
  basliklar.set('Cache-Control', 'private, max-age=3600');
  let durum = 200;
  const r = nesne.range;
  if (r && request.headers.get('range')) {
    const offset = r.offset !== undefined ? r.offset : nesne.size - r.suffix;
    const uzunluk = r.length !== undefined ? r.length : (r.suffix !== undefined ? r.suffix : nesne.size - offset);
    basliklar.set('Content-Range', 'bytes ' + offset + '-' + (offset + uzunluk - 1) + '/' + nesne.size);
    basliklar.set('Content-Length', String(uzunluk));
    durum = 206;
  } else {
    basliklar.set('Content-Length', String(nesne.size));
  }
  return new Response(nesne.body, { status: durum, headers: basliklar });
}

async function kvVer(request, env, id, meta) {
  const toplam = meta.boyut;
  const P = meta.parca || PARCA;
  let bas = 0;
  let son = toplam - 1;
  let durum = 200;
  const r = request.headers.get('range');
  if (r) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(r.trim());
    if (m && (m[1] || m[2])) {
      if (m[1] === '') {
        bas = Math.max(0, toplam - Number(m[2]));
      } else {
        bas = Number(m[1]);
        if (m[2]) son = Math.min(Number(m[2]), toplam - 1);
      }
      if (bas > son || bas >= toplam) {
        return new Response('Aralik gecersiz', { status: 416, headers: { 'Content-Range': 'bytes */' + toplam } });
      }
      durum = 206;
    }
  }
  const ilk = Math.floor(bas / P) + 1;
  const bitis = Math.floor(son / P) + 1;
  let n = ilk;
  const govde = new ReadableStream({
    async pull(kontrol) {
      if (n > bitis) { kontrol.close(); return; }
      const tampon = await env.DATA.get('galeri/' + id + '/' + n, 'arrayBuffer');
      if (!tampon) { kontrol.error(new Error('Parca eksik')); return; }
      const dizi = new Uint8Array(tampon);
      const a = n === ilk ? bas - (n - 1) * P : 0;
      const b = n === bitis ? son - (n - 1) * P + 1 : dizi.length;
      kontrol.enqueue(dizi.subarray(a, b));
      n++;
    },
  });
  const basliklar = new Headers();
  basliklar.set('Content-Type', meta.tip);
  basliklar.set('Accept-Ranges', 'bytes');
  basliklar.set('Cache-Control', 'private, max-age=3600');
  basliklar.set('Content-Length', String(son - bas + 1));
  if (durum === 206) basliklar.set('Content-Range', 'bytes ' + bas + '-' + son + '/' + toplam);
  return new Response(govde, { status: durum, headers: basliklar });
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status: status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
// ================== SIFRE KILIDI ==================
// Sifre koda yazilmaz; Cloudflare'de "SIFRE" adli gizli degiskende (secret) durur.
const CEREZ = 'giris';
const CEREZ_SURE = 30 * 24 * 60 * 60; // 30 gun
const MAKS_DENEME = 10;               // 15 dakikada en fazla 10 yanlis deneme

async function sha256(metin) {
  const veri = new TextEncoder().encode(metin);
  const ozet = await crypto.subtle.digest('SHA-256', veri);
  return Array.from(new Uint8Array(ozet)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function jetonUret(env) {
  return sha256('turhan-gelisim-giris:' + env.SIFRE);
}

function cerezOku(request, ad) {
  const c = request.headers.get('Cookie') || '';
  for (const parca of c.split(';')) {
    const [k, ...v] = parca.trim().split('=');
    if (k === ad) return v.join('=');
  }
  return null;
}

async function kilitKontrol(request, env, url) {
  if (!env.SIFRE) {
    return new Response('Site kilitli: Cloudflare ayarlarinda SIFRE tanimli degil.', {
      status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }

  if (url.pathname === '/cikis') {
    return new Response(null, {
      status: 302,
      headers: { Location: '/', 'Set-Cookie': CEREZ + '=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax' },
    });
  }

  if (url.pathname === '/giris' && request.method === 'POST') {
    const ip = request.headers.get('CF-Connecting-IP') || 'bilinmiyor';
    const sayacAnahtari = 'giris-deneme:' + ip;
    const deneme = Number(await env.DATA.get(sayacAnahtari)) || 0;
    if (deneme >= MAKS_DENEME) {
      return girisSayfasi('Çok fazla deneme yaptın. 15 dakika sonra tekrar dene.', 429);
    }
    const form = await request.formData();
    const girilen = String(form.get('sifre') || '');
    if (girilen === env.SIFRE) {
      await env.DATA.delete(sayacAnahtari);
      const hedef = String(form.get('hedef') || '/');
      const guvenliHedef = hedef.startsWith('/') && !hedef.startsWith('//') ? hedef : '/';
      return new Response(null, {
        status: 302,
        headers: {
          Location: guvenliHedef,
          'Set-Cookie': CEREZ + '=' + (await jetonUret(env)) + '; Path=/; Max-Age=' + CEREZ_SURE + '; HttpOnly; Secure; SameSite=Lax',
        },
      });
    }
    await env.DATA.put(sayacAnahtari, String(deneme + 1), { expirationTtl: 900 });
    return girisSayfasi('Şifre yanlış.', 401);
  }

  const jeton = cerezOku(request, CEREZ);
  if (jeton && jeton === (await jetonUret(env))) return null; // giris yapilmis

  if (url.pathname.startsWith('/api/')) return json({ error: 'Giris gerekli' }, 401);
  return girisSayfasi('', 401, url.pathname + url.search);
}

function girisSayfasi(hata, durum, hedef = '/') {
  const kacir = (t) => t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const html = `<!DOCTYPE html>
<html lang="tr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Giriş</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
       font-family:system-ui,-apple-system,sans-serif;background:#f4f5f7;color:#222}
  form{background:#fff;padding:32px 28px;border-radius:14px;box-shadow:0 6px 24px rgba(0,0,0,.08);
       width:min(320px,88vw);text-align:center}
  h1{font-size:20px;margin:0 0 18px}
  input{width:100%;box-sizing:border-box;font-size:22px;letter-spacing:6px;text-align:center;
        padding:12px;border:1px solid #ccc;border-radius:10px;margin-bottom:14px}
  button{width:100%;padding:12px;font-size:16px;border:0;border-radius:10px;background:#2563eb;color:#fff;cursor:pointer}
  .hata{color:#c0392b;font-size:14px;margin:0 0 12px}
</style></head><body>
<form method="POST" action="/giris">
  <h1>🔒 Giriş</h1>
  ${hata ? '<p class="hata">' + kacir(hata) + '</p>' : ''}
  <input type="password" name="sifre" inputmode="numeric" autocomplete="current-password" placeholder="Şifre" autofocus required>
  <input type="hidden" name="hedef" value="${kacir(hedef)}">
  <button type="submit">Gir</button>
</form></body></html>`;
  return new Response(html, {
    status: durum,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
