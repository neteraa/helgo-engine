// Reposição automática da fila de hotéis: quando a fila de hotéis fica baixa,
// busca mais hotéis no MapReach (uma região por vez, em rodízio) e coloca na fila.
// Roda a cada chamada do disparo (cron de 5 em 5 min). Só uma busca por vez.
const shared = require("../shared.js");

const PREMIUM = ["Itapeva, SP", "Capão Bonito, SP", "Itararé, SP", "Buri, SP", "Itaberá, SP", "Guapiara, SP", "Ribeirão Branco, SP", "Ribeirão Grande, SP", "Taquarivaí, SP", "Nova Campina, SP", "Apiaí, SP", "Iporanga, SP", "Campos do Jordão, SP", "Ilhabela, SP", "Holambra, SP", "Serra Negra, SP", "Brotas, SP", "Socorro, SP", "Águas de Lindóia, SP", "Atibaia, SP", "São Luiz do Paraitinga, SP", "Ubatuba, SP", "Botucatu, SP", "Avaré, SP", "Tibagi, PR", "Morretes, PR", "Ibiúna, SP", "São Roque, SP", "Itu, SP", "Bragança Paulista, SP", "Santo Antônio do Pinhal, SP", "Cunha, SP", "Paraty, RJ", "Monte Verde, MG", "São Bento do Sapucaí, SP", "Gonçalves, MG", "Extrema, MG", "Cananéia, SP", "Ilha Comprida, SP", "Joanópolis, SP", "São Sebastião, SP", "Caraguatatuba, SP", "Ilhabela Norte, SP", "Bertioga, SP", "Juquehy, SP", "Maresias, SP", "Pirenópolis, GO", "Tiradentes, MG", "São Thomé das Letras, MG", "Carrancas, MG", "Aiuruoca, MG", "Visconde de Mauá, RJ", "Penedo, RJ", "Itatiaia, RJ", "Petrópolis, RJ", "Teresópolis, RJ", "Búzios, RJ", "Angra dos Reis, RJ", "Ilha Grande, RJ", "Lençóis Paulista, SP", "Analândia, SP", "São Pedro, SP", "Águas de São Pedro, SP", "Avaré Represa, SP", "Piraju, SP", "Fartura, SP", "Carlópolis, PR", "Jaguariaíva, PR", "Tibagi Cânion, PR", "Prudentópolis, PR", "Lapa, PR", "Antonina, PR", "Guaratuba, PR", "Ilha do Mel, PR", "Urubici, SC", "Urupema, SC", "Bom Jardim da Serra, SC", "Gramado, RS", "Canela, RS", "Nova Petrópolis, RS", "Bonito, MS", "Chapada dos Veadeiros, GO", "Alto Paraíso de Goiás, GO", "Poços de Caldas, MG", "Caxambu, MG", "São Lourenço, MG", "Lindóia, SP", "Amparo, SP", "Pedreira, SP", "Cabreúva, SP", "Salesópolis, SP", "Paranapiacaba, SP", "Juquitiba, SP", "Sete Barras, SP", "Iguape, SP", "Peruíbe, SP"];
const ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

function engine() {
  const base = (process.env.MAPREACH_URL || "").replace(/\/+$/, "");
  const token = process.env.MAPREACH_TOKEN || "";
  if (!base || token.length < 16) return null;
  return (path, options = {}) => fetch(base + path, { ...options, headers: { Authorization: "Bearer " + token, Accept: "application/json", ...(options.headers || {}) }, signal: AbortSignal.timeout(25000) });
}

async function geocode(city) {
  const r = await fetch("https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=" + encodeURIComponent(city), { headers: { "User-Agent": "HelgoProspector/1.0 contact: suporte@helgo.com" }, signal: AbortSignal.timeout(15000) });
  const p = (await r.json())[0];
  return p ? { lat: Number(p.lat), lon: Number(p.lon) } : null;
}

// Coloca os resultados da busca na fila (mesmas regras do botão "colocar na fila").
async function enqueue(store, leads) {
  const contacts = await store.getContacts();
  const evo = require("./evolution.js");
  let checks = 0;
  const items = [];
  for (const lead of leads) {
    if (!lead || typeof lead !== "object" || !shared.leadName(lead)) continue;
    if (/closed|fechad/i.test(String(lead.status || ""))) continue;
    const key = shared.leadKey(lead), target = shared.whatsappTarget(lead);
    if (!target) continue;
    if (!shared.hotelTop(lead)) continue; // só hotel com experiência / high ticket
    const c = contacts[key];
    if (c && shared.CONTACTED_STATES.includes(c.state)) continue;
    if (await store.wa.alreadySent(target.number)) continue;
    // Só entra na fila número que TEM WhatsApp (fixo com WhatsApp Business entra; fixo comum não).
    if (checks >= 40) continue;
    checks++;
    try { if (!(await evo.whatsappNumber(target.number))) continue; } catch { continue; }
    items.push({ key, lead: { name: lead.name, title: lead.title, category: lead.category, categories: lead.categories, address: lead.address, city: lead.city, state: lead.state, description: lead.description, website: lead.website, phone: lead.phone, websitePhones: lead.websitePhones, socials: lead.socials, mapsUrl: lead.mapsUrl, dataId: lead.dataId, placeId: lead.placeId, rating: lead.rating != null ? lead.rating : lead.review_rating, reviews: lead.reviews != null ? lead.reviews : lead.review_count, priceRange: lead.priceRange || lead.price_range, latitude: lead.latitude, longitude: lead.longitude != null ? lead.longitude : lead.longtitude }, addedAt: new Date().toISOString(), auto: true });
  }
  return store.wa.queueAdd(items, false);
}

async function step(store) {
  const ov = await store.wa.cfgOverrides();
  const cfg = ov.autoRefill;
  if (!cfg || !cfg.on || !Array.isArray(cfg.regions) || !cfg.regions.length) return null;
  const up = engine();
  if (!up) return { refill: "motor não configurado" };
  const st = await store.wa.refillState();

  // 1) Tem busca rodando? Quando terminar, coloca na fila.
  if (st.jobId && ID_RE.test(st.jobId)) {
    const r = await up("/api/v1/jobs/" + encodeURIComponent(st.jobId));
    const j = await r.json().catch(() => ({}));
    const status = String(j.status || "");
    if (status === "running" || status === "pending") {
      if (Date.now() - (st.startedAt || 0) < 40 * 60000) return { refill: "buscando " + st.region };
    }
    let added = 0;
    if (status === "completed" || status === "done" || Number((j.summary || {}).places || 0) > 0) {
      const d = await (await up("/api/v1/jobs/" + encodeURIComponent(st.jobId) + "/download?format=json")).json().catch(() => []);
      added = await enqueue(store, Array.isArray(d) ? d : (d.leads || d.results || []));
    }
    // Região que não rendeu nada entra em descanso de 7 dias, pro rodízio não ficar preso em cidade esgotada.
    const secas = { ...(st.secas || {}) };
    if (added === 0) secas[st.region] = Date.now(); else delete secas[st.region];
    await store.wa.setRefillState({ last: { region: st.region, added, at: new Date().toISOString(), status }, secas, revistos: st.revistos || [], avisos: st.avisos, avisosTeam: st.avisosTeam, avisadosNums: st.avisadosNums });
    await store.wa.log({ at: new Date().toISOString(), key: "auto-busca", name: "Busca automática: " + st.region, result: "fila", detail: added + " hotéis novos na fila" });
    return { refill: "fila +" + added + " (" + st.region + ")" };
  }

  // 2) Fila de hotéis baixa? Começa a próxima região do rodízio.
  const queue = await store.wa.queuePeek(500);
  // Conta só hotel high ticket (os comuns saem da fila sem envio). Busca até ter pelo menos 100 na fila.
  const hotels = queue.filter(q => q.campaign !== "ugc" && shared.hotelTop(q.lead)).length;
  if (hotels >= Math.max(cfg.min || 20, 100)) return null;

  // 2a) Garimpo das buscas antigas: o motor guarda os resultados de todas as buscas automáticas.
  // Com o filtro novo (fixo liberado), muita coisa que foi barrada antes agora entra. Revisa até 4 por rodada.
  const revistos = new Set(Array.isArray(st.revistos) ? st.revistos : []);
  try {
    const lr = await up("/api/v1/jobs");
    const lj = await lr.json().catch(() => []);
    const jobs = (Array.isArray(lj) ? lj : (lj.jobs || []))
      .filter(j => j && ID_RE.test(String(j.id)) && /^Auto · /.test(String(j.name || "")) && !/run|pend|queue|process|start/i.test(String(j.status || "")) && Number((j.summary || {}).places || 0) > 0 && !revistos.has(String(j.id)))
      .slice(0, 4);
    if (!jobs.length && !st.garimpoFim) { const amostra = (Array.isArray(lj) ? lj : (lj.jobs || [])).slice(0, 3).map(j => (j && j.status) + "/" + ((j && j.summary) || {}).places).join(", "); await store.wa.log({ at: new Date().toISOString(), key: "auto-busca", name: "Garimpo: nada a revisar", result: "fila", detail: "status vistos: " + amostra }); await store.wa.setRefillState({ ...st, garimpoFim: Date.now() }); }
    if (jobs.length) {
      let added = 0;
      for (const j of jobs) {
        const d = await (await up("/api/v1/jobs/" + encodeURIComponent(j.id) + "/download?format=json")).json().catch(() => []);
        added += await enqueue(store, Array.isArray(d) ? d : (d.leads || d.results || []));
        revistos.add(String(j.id));
      }
      await store.wa.setRefillState({ ...st, revistos: [...revistos].slice(-800) });
      await store.wa.log({ at: new Date().toISOString(), key: "auto-busca", name: "Garimpo de buscas antigas (" + jobs.length + ")", result: "fila", detail: added + " hotéis novos na fila" });
      return { refill: "garimpo +" + added };
    }
  } catch (e) { /* segue pro rodízio normal */ }
  // Destinos com hotel de experiência primeiro (turismo, serra, eco, resort), depois as regiões do painel.
  const regions = [...new Set([...PREMIUM, ...cfg.regions])];
  // Pula regiões esgotadas (última busca rendeu 0, há menos de 7 dias). Se todas estiverem secas, segue o rodízio normal.
  const secas = st.secas || {};
  const DESCANSO = 7 * 86400000;
  const fresca = c => !(secas[c] && Date.now() - secas[c] < DESCANSO);
  let idx = (Number(cfg.ridx) || 0) % regions.length;
  // Fila zerada é emergência: vai direto pra uma região perto de Itapeva que ainda não secou (busca larga rende rápido).
  const pertoIdx = hotels === 0 ? regions.findIndex(c => fresca(c) && shared.hotelPerto({ city: c })) : -1;
  if (pertoIdx >= 0) idx = pertoIdx;
  else for (let i = 0; i < regions.length; i++) {
    const cand = regions[(idx + i) % regions.length];
    if (fresca(cand)) { idx = (idx + i) % regions.length; break; }
  }
  const region = regions[idx];
  await store.wa.setCfgOverrides({ ...ov, autoRefill: { ...cfg, ridx: idx + 1 } });
  const g = await geocode(region);
  if (!g) return { refill: "não achei " + region };
  const OLD = /^hotel, pousada, resort, hotel fazenda$|^resort, hotel fazenda, pousada de charme, eco resort, glamping$/i;
  const raw = String(cfg.keywords || "").trim();
  // Perto de Itapeva a rede é rala: busca larga (hotel, pousada...) e o filtro decide.
  // Longe, já busca só o perfil high ticket pra não gastar tempo de motor com hotelzinho.
  const perto = shared.hotelPerto({ city: region });
  const padrao = perto ? "hotel, pousada, chalés, hotel fazenda, hospedagem" : "resort, hotel fazenda, pousada de charme, eco resort, glamping";
  const keywords = (raw && !OLD.test(raw) ? raw : padrao).split(",").map(k => k.trim()).filter(Boolean).slice(0, 5);
  const payload = { keywords, lat: Number(g.lat.toFixed(5)), lon: Number(g.lon.toFixed(5)), radius_m: 40000, zoom: 15, lang: "pt-BR", enrich: true, max_minutes: 20, name: "Auto · " + keywords.join(", ") + " — " + region };
  const r = await up("/api/v1/jobs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.id) return { refill: "motor recusou a busca" };
  await store.wa.setRefillState({ jobId: String(data.id), region, startedAt: Date.now(), last: st.last, secas, revistos: [...revistos].slice(-800), avisos: st.avisos, avisosTeam: st.avisosTeam, avisadosNums: st.avisadosNums });
  return { refill: "nova busca: " + region };
}

module.exports = { step, enqueue };
