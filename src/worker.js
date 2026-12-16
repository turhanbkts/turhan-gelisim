const ALANLAR = ['plan', 'gunluk', 'spor', 'ingilizce'];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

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
