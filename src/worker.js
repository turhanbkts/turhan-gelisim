export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/get") {
      const key = url.searchParams.get("key");
      if (!key) return json({ error: "key yok" }, 400);
      const value = await env.DATA.get(key);
      return json({ value: value ? JSON.parse(value) : null });
    }

    if (url.pathname === "/api/set" && request.method === "POST") {
      const body = await request.json();
      if (!body.key) return json({ error: "key yok" }, 400);
      await env.DATA.put(body.key, JSON.stringify(body.value));
      return json({ ok: true });
    }

    if (url.pathname === "/api/list") {
      const prefix = url.searchParams.get("prefix") || "";
      const list = await env.DATA.list({ prefix });
      return json({ keys: list.keys.map((k) => k.name) });
    }

    return env.ASSETS.fetch(request);
  },
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
