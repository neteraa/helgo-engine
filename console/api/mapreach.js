module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const base = (process.env.MAPREACH_URL || "").replace(/\/+$/, "");
  const token = process.env.MAPREACH_TOKEN || "";
  if (!base || token.length < 16) return res.status(500).json({ error: "MapReach não configurado no servidor." });
  const upstream = async (path, options = {}) => fetch(base + path, {
    ...options,
    headers: { Authorization: "Bearer " + token, Accept: "application/json", ...(options.headers || {}) },
    signal: AbortSignal.timeout(120000)
  });
  try {
    if (req.method === "GET") {
      if (req.query.health === "1") {
        const r = await fetch(base + "/api/v1/health", { signal: AbortSignal.timeout(15000) });
        const data = await r.json();
        return res.status(r.status).json({ online: r.ok, engine: data });
      }
      if (req.query.id && req.query.download) {
        const id = String(req.query.id);
        if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) return res.status(400).json({ error: "ID inválido." });
        const format = ["csv", "json", "ndjson"].includes(String(req.query.download)) ? String(req.query.download) : "csv";
        const r = await upstream("/api/v1/jobs/" + encodeURIComponent(id) + "/download?format=" + format);
        const body = await r.arrayBuffer();
        res.setHeader("Content-Type", r.headers.get("content-type") || "application/octet-stream");
        if (!r.ok) return res.status(r.status).send(Buffer.from(body));
        return res.status(200).send(Buffer.from(body));
      }
      if (req.query.id) {
        const r = await upstream("/api/v1/jobs/" + encodeURIComponent(String(req.query.id)));
        return res.status(r.status).json(await r.json());
      }
      const r = await upstream("/api/v1/jobs");
      return res.status(r.status).json(await r.json());
    }
    if (req.method !== "POST") return res.status(405).json({ error: "Método não permitido." });
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const action = String(body.action || "");
    if (action === "start") {
      const city = String(body.city || "").trim();
      const keyword = String(body.keyword || "").trim();
      if (!city || !keyword) return res.status(400).json({ error: "Informe segmento e cidade." });
      const geo = await fetch("https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=" + encodeURIComponent(city), {
        headers: { "User-Agent": "HelgoProspector/1.0 contact: suporte@helgo.com" },
        signal: AbortSignal.timeout(20000)
      });
      const places = await geo.json();
      if (!places.length) return res.status(422).json({ error: "Não consegui localizar essa cidade." });
      const payload = {
        keywords: [keyword], lat: Number(places[0].lat), lon: Number(places[0].lon),
        radius_m: Math.max(1000, Math.min(100000, Number(body.radius_km || 25) * 1000)),
        zoom: 15, lang: "pt-BR", enrich: true,
        max_minutes: Math.max(1, Math.min(120, Number(body.max_minutes || 5))),
        name: keyword + " — " + city
      };
      const r = await upstream("/api/v1/jobs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      return res.status(r.status).json(await r.json());
    }
    const id = String(body.id || "");
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) return res.status(400).json({ error: "ID inválido." });
    if (!["pause", "resume", "cancel"].includes(action)) return res.status(400).json({ error: "Ação inválida." });
    const r = await upstream("/api/v1/jobs/" + encodeURIComponent(id) + "/" + action, { method: "POST" });
    const raw = await r.text();
    try { return res.status(r.status).json(JSON.parse(raw)); }
    catch { return res.status(r.status).send(raw); }
  } catch (error) {
    return res.status(502).json({ error: "Falha ao conversar com o motor MapReach.", detail: error.message });
  }
};