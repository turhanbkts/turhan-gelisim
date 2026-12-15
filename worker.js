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

    return json({ error: 'Bulunamadi' }, 404);
  },
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status: status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
