/* Helgo Prospector: painel. Depende de /shared.js (window.HelgoShared). */
(function () {
  "use strict";
  const S = window.HelgoShared;
  const $ = id => document.getElementById(id);

  const app = {
    storage: "none",        // "server" quando o registro fica no servidor
    terms: null,
    contacts: {},           // chave do lead -> registro
    leads: new Map(),       // chave do lead -> lead
    openJobs: new Set(),
    wa: { ready: false },
    queued: new Set(),   // envio automático disponível (chip conectado)
    polling: new Set()
  };

  // ---------- utilidades ----------
  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  class LoginRequired extends Error {}

  async function api(url, options) {
    const r = await fetch(url, Object.assign({ credentials: "same-origin" }, options || {}));
    const d = await r.json().catch(() => ({ error: "Resposta inválida" }));
    if ((r.status === 401 || r.status === 503) && d.login) {
      showLogin(d.error);
      throw new LoginRequired(d.error);
    }
    if (!r.ok) throw new Error(d.error || "Falha na solicitação");
    return d;
  }

  function postJson(url, body) {
    return api(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }

  function statusLabel(s) {
    return ({ pending: "Na fila", running: "Coletando", paused: "Pausada, pode retomar", completed: "Concluída", interrupted: "Interrompida", cancelled: "Cancelada", failed: "Falhou" })[s] || s || "—";
  }

  // ---------- login ----------
  function showLogin(msg) {
    $("login").style.display = "flex";
    $("loginError").textContent = msg && !/Faça login/.test(msg) ? msg : "";
    ($("username").value ? $("password") : $("username")).focus();
  }

  $("loginForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    $("loginBtn").disabled = true;
    $("loginError").textContent = "";
    try {
      const r = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: $("username").value, password: $("password").value }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "Não foi possível entrar.");
      $("password").value = "";
      $("login").style.display = "none";
      await boot();
    } catch (e) {
      $("loginError").textContent = e.message;
    } finally {
      $("loginBtn").disabled = false;
    }
  });

  $("logout").addEventListener("click", async () => {
    await fetch("/api/login", { method: "DELETE" }).catch(() => {});
    location.reload();
  });

  // ---------- registro (servidor ou navegador) ----------
  const LOCAL_TERMS = "hp_terms";
  const LOCAL_CONTACTS = "hp_contacts";

  async function loadState() {
    const d = await api("/api/state");
    app.storage = d.storage;
    if (d.storage === "server") {
      app.terms = d.terms;
      app.contacts = d.contacts || {};
      $("storageNotice").innerHTML = "";
    } else {
      app.terms = JSON.parse(localStorage.getItem(LOCAL_TERMS) || "null");
      app.contacts = JSON.parse(localStorage.getItem(LOCAL_CONTACTS) || "{}");
      $("storageNotice").innerHTML = '<div class="notice">O registro de contatos está salvo só neste navegador. Para guardar no servidor e evitar contato duplicado em qualquer aparelho, conecte o Upstash for Redis ao projeto na Vercel.</div>';
    }
  }

  async function saveTerms(terms, confirmed) {
    if (app.storage === "server") {
      const d = await postJson("/api/state", { type: "terms", terms, confirmed });
      app.terms = d.terms;
    } else {
      app.terms = Object.assign(S.cleanTerms(terms), { confirmed, updatedAt: new Date().toISOString() });
      localStorage.setItem(LOCAL_TERMS, JSON.stringify(app.terms));
    }
  }

  async function saveContact(key, patch) {
    if (app.storage === "server") {
      const d = await postJson("/api/state", Object.assign({ type: "contact", key }, patch));
      app.contacts[key] = d.contact;
    } else {
      const prev = app.contacts[key] || {};
      const rec = Object.assign({}, prev, patch, { updatedAt: new Date().toISOString() });
      if (patch.state && patch.state !== prev.state) rec.history = (prev.history || []).concat({ state: patch.state, at: rec.updatedAt }).slice(-30);
      app.contacts[key] = rec;
      localStorage.setItem(LOCAL_CONTACTS, JSON.stringify(app.contacts));
    }
    updateContactedMetric();
    return app.contacts[key];
  }

  // ---------- condições da permuta ----------
  function renderTermsForm() {
    const t = Object.assign({}, S.DEFAULT_TERMS, app.terms || {});
    $("termsFields").innerHTML = S.TERMS_FIELDS.map(f => {
      const wide = f.type === "textarea" ? " wide" : "";
      const input = f.type === "textarea"
        ? '<textarea id="term-' + f.id + '" placeholder="' + esc(f.placeholder) + '">' + esc(t[f.id]) + "</textarea>"
        : '<input id="term-' + f.id + '" placeholder="' + esc(f.placeholder) + '" value="' + esc(t[f.id]) + '">';
      return '<div class="' + wide.trim() + '"><label for="term-' + f.id + '">' + esc(f.label) + "</label>" + input + "</div>";
    }).join("");
    $("termsConfirmed").checked = Boolean(app.terms && app.terms.confirmed);
    renderTermsStatus();
  }

  function readTermsForm() {
    const out = {};
    for (const f of S.TERMS_FIELDS) out[f.id] = $("term-" + f.id).value;
    return out;
  }

  function campaignNow() { const c = $("campaign"); return c && c.value === "ugc" ? "ugc" : "hotel"; }
  const UGC_NOTE = "Campanha UGC da Aline: serviço pago de vídeos para anúncios e redes sociais, pacotes a partir de R$ 200. A IA lê o site de cada empresa para escolher o ângulo; o áudio e a assinatura levam só o Instagram e o portfólio da Aline. Quem já foi contatado ou não tem telefone fica de fora.";
  function termsReady() {
    return Boolean(app.terms && app.terms.confirmed);
  }

  function renderTermsStatus() {
    const ready = termsReady();
    $("termsStatus").textContent = ready ? "confirmadas" : "não confirmadas";
    $("termsStatus").style.background = ready ? "#e7f6ef" : "#fef3c7"; $("termsStatus").style.color = ready ? "#0b7d57" : "#b45309";
    const missing = S.missingTerms(app.terms || {});
    $("termsMissing").textContent = missing.length ? "Ainda não definido (as mensagens não vão citar): " + missing.join(", ") + "." : "";
    if (ready) $("termsDetails").open = false;
  }

  $("termsForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    $("termsSave").disabled = true;
    $("termsMsg").className = "";
    $("termsMsg").textContent = "";
    try {
      await saveTerms(readTermsForm(), $("termsConfirmed").checked);
      renderTermsStatus();
      $("termsMsg").className = "ok";
      $("termsMsg").textContent = termsReady() ? "Condições salvas e confirmadas." : "Condições salvas. Marque a confirmação para liberar as mensagens.";
      renderAllOpenLeads();
    } catch (e) {
      if (!(e instanceof LoginRequired)) { $("termsMsg").className = "error"; $("termsMsg").textContent = e.message; }
    } finally {
      $("termsSave").disabled = false;
    }
  });

  // ---------- duplicidade ----------
  function contactIdentity(rec) {
    return { phone: S.digits(rec.phone).slice(-11), ig: String(rec.instagram || "").toLowerCase() };
  }

  function duplicateOf(key, lead) {
    const wa = S.whatsappTarget(lead);
    const phone = S.digits((wa && wa.number) || lead.phone).slice(-11);
    const ig = (S.instagramProfile(lead) || {}).handle || "";
    for (const [k, rec] of Object.entries(app.contacts)) {
      if (k === key || !rec || !S.CONTACTED_STATES.includes(rec.state)) continue;
      const id = contactIdentity(rec);
      if ((phone && phone.length >= 10 && id.phone === phone) || (ig && id.ig === ig)) return rec;
    }
    return null;
  }

  function updateContactedMetric() {
    $("contacted").textContent = Object.values(app.contacts).filter(r => r && S.CONTACTED_STATES.includes(r.state)).length;
  }

  // ---------- cartões de lead ----------
  function stateSelect(key, current) {
    return '<select data-state="' + esc(key) + '">' + S.CONTACT_STATES.map(s =>
      '<option value="' + s.id + '"' + (s.id === (current || "nao_abordado") ? " selected" : "") + ">" + esc(s.label) + "</option>").join("") + "</select>";
  }

  function leadCard(lead) {
    const key = S.leadKey(lead);
    app.leads.set(key, lead);
    const rec = app.contacts[key] || {};
    const name = S.leadName(lead) || "Estabelecimento";
    const wa = S.whatsappTarget(lead);
    const ig = S.instagramProfile(lead);
    const site = S.safeUrl(lead.website);
    const maps = S.safeUrl(lead.mapsUrl);
    const blocked = rec.state === "nao_contatar";
    const dup = duplicateOf(key, lead);

    const links = [];
    if (lead.phone) links.push('<a href="tel:' + esc(S.digits(lead.phone)) + '">Ligar: ' + esc(lead.phone) + "</a>");
    if (ig) links.push('<a class="ig" href="' + esc(ig.url) + '" target="_blank" rel="noopener noreferrer">@' + esc(ig.handle) + "</a>");
    if (site && !ig) links.push('<a href="' + esc(site) + '" target="_blank" rel="noopener noreferrer">Site</a>');
    if (maps) links.push('<a href="' + esc(maps) + '" target="_blank" rel="noopener noreferrer">Mapa</a>');

    const channels = [];
    channels.push(wa ? "WhatsApp: " + esc(wa.number) + " (" + esc(wa.source) + ")" : "WhatsApp: nenhum telefone encontrado");
    channels.push(ig ? "Instagram: @" + esc(ig.handle) : "Instagram: perfil não encontrado");

    let html = '<div class="lead" data-key="' + esc(key) + '"><strong>' + esc(name) + "</strong>";
    html += '<div class="muted">' + esc([lead.category, lead.address].filter(Boolean).join(" · ")) + "</div>";
    html += '<div class="muted">' + channels.join(" · ") + "</div>";
    html += '<div class="lead-actions">' + links.join("") + "</div>";
    html += '<div class="state"><span class="muted">Estado:</span>' + stateSelect(key, rec.state) + "</div>";
    if (dup) html += '<div class="warn">Atenção: o mesmo telefone ou Instagram já foi contatado (' + esc(dup.name || "outro cadastro") + ", " + esc((S.CONTACT_STATES.find(s => s.id === dup.state) || {}).label || dup.state) + ").</div>";
    if (blocked) {
      html += '<div class="warn">Este lugar pediu para não ser contatado. As mensagens ficam bloqueadas.</div>';
    } else {
      html += '<div class="lead-actions"><button data-gen="' + esc(key) + '"' + (termsReady() ? "" : " disabled") + ">" + (rec.whatsapp ? "Gerar de novo" : "Preparar mensagens") + "</button>" +
        (termsReady() ? "" : '<span class="muted">Confirme as condições da permuta para liberar.</span>') + "</div>";
      html += '<div class="msgarea" id="msg-' + esc(key) + '">' + (rec.whatsapp || rec.instagramMessage ? messagesBlock(key, lead, rec, null) : "") + "</div>";
    }
    return html + "</div>";
  }

  function messagesBlock(key, lead, rec, meta) {
    const wa = S.whatsappTarget(lead);
    const ig = S.instagramProfile(lead);
    let h = '<div class="msgs">';
    h += '<div class="msg"><h4>WHATSAPP</h4><textarea data-edit="whatsapp" data-key="' + esc(key) + '">' + esc(rec.whatsapp || "") + "</textarea>";
    h += '<div class="msg-actions">' + (wa ? '<button class="wa primary" data-open-wa="' + esc(key) + '">' + (wa.landline ? "Tentar WhatsApp no fixo" : "Abrir WhatsApp com a mensagem") + "</button>" : '<span class="muted">Sem telefone encontrado. Copie e envie por outro meio.</span>') +
      (wa && app.wa.ready ? '<button class="wa" data-send-wa="' + esc(key) + '">Enviar pelo chip</button>' : "") +
      '<button data-copy="whatsapp" data-key="' + esc(key) + '">Copiar</button></div></div>';
    h += '<div class="msg"><h4>INSTAGRAM (DIRECT)</h4><textarea data-edit="instagramMessage" data-key="' + esc(key) + '">' + esc(rec.instagramMessage || "") + "</textarea>";
    h += '<div class="msg-actions">' + (ig ? '<button class="ig primary" data-open-ig="' + esc(key) + '">Copiar e abrir o perfil</button>' : '<span class="muted">Perfil não encontrado.</span>') +
      '<button data-copy="instagramMessage" data-key="' + esc(key) + '">Copiar</button></div></div>';
    h += "</div>";
    if (meta) {
      if (meta.source === "modelo") h += '<div class="warn">Mensagem simples, sem IA. Configure ANTHROPIC_API_KEY na Vercel para mensagens personalizadas.</div>';
      if (meta.dados_usados && meta.dados_usados.length) h += '<div class="muted">Personalizado com: ' + meta.dados_usados.map(esc).join(", ") + "</div>";
      if (meta.alertas && meta.alertas.length) h += '<div class="warn">Confira: ' + meta.alertas.map(esc).join(" ") + "</div>";
    }
    h += '<div class="muted" data-hint="' + esc(key) + '">Revise o texto antes de enviar. Abrir o WhatsApp ou o Instagram não marca nada como enviado.</div>';
    return h;
  }

  function askMarkStarted(key) {
    const hint = document.querySelector('[data-hint="' + CSS.escape(key) + '"]');
    if (!hint) return;
    hint.innerHTML = 'Enviou a mensagem? <button data-mark-started="' + esc(key) + '">Sim, marcar contato iniciado</button>';
  }

  function renderLeadsInto(box, leads) {
    box.innerHTML = leads.map(leadCard).join("") || '<div class="muted">Nenhum lugar encontrado nesta busca.</div>';
  }

  const leadCache = new Map(); // jobId -> leads

  function renderAllOpenLeads() {
    if (places.open && document.getElementById("placeDetail")) renderPlaces();
    for (const id of app.openJobs) {
      const box = $("leads-" + id);
      if (box && leadCache.has(id)) renderLeadsInto(box, leadCache.get(id));
    }
  }

  async function loadLeads(id) {
    const box = $("leads-" + id);
    if (!box) return;
    if (app.openJobs.has(id)) { app.openJobs.delete(id); box.innerHTML = ""; return; }
    app.openJobs.add(id);
    box.innerHTML = '<div class="muted">Carregando lugares…</div>';
    try {
      const data = await api("/api/mapreach?id=" + encodeURIComponent(id) + "&download=json");
      const arr = Array.isArray(data) ? data : (data.leads || data.results || []);
      leadCache.set(id, arr);
      renderLeadsInto(box, arr);
    } catch (e) {
      if (!(e instanceof LoginRequired)) box.textContent = e.message;
    }
  }

  // ---------- ações nos cartões ----------
  async function generate(key, button) {
    const lead = app.leads.get(key);
    if (!lead) return;
    button.disabled = true;
    button.textContent = "Preparando…";
    const area = $("msg-" + key);
    try {
      const out = await postJson("/api/messages", { lead, terms: app.terms, termsConfirmed: termsReady() });
      const ig = S.instagramProfile(lead);
      const wa = S.whatsappTarget(lead);
      const prev = app.contacts[key] || {};
      const patch = { whatsapp: out.whatsapp, instagramMessage: out.instagram, name: S.leadName(lead), phone: (wa && wa.number) || lead.phone || "", instagram: ig ? ig.handle : "" };
      if (!prev.state || prev.state === "nao_abordado") patch.state = "preparado";
      const rec = await saveContact(key, patch);
      area.innerHTML = messagesBlock(key, lead, rec, out);
      const sel = document.querySelector('select[data-state="' + CSS.escape(key) + '"]');
      if (sel) sel.value = rec.state || "nao_abordado";
      button.textContent = "Gerar de novo";
      // atualiza a etiqueta de estado na tabela de lugares
      const badge = document.querySelector('tr.row[data-place="' + CSS.escape(key) + '"] .st');
      if (badge) { const st = rec.state || "nao_abordado"; badge.className = "st " + st; badge.textContent = (S.CONTACT_STATES.find(x => x.id === st) || {}).label || st; }
    } catch (e) {
      if (!(e instanceof LoginRequired)) area.innerHTML = '<div class="error">' + esc(e.message) + "</div>";
      button.textContent = "Tentar de novo";
    } finally {
      button.disabled = false;
    }
  }

  function currentText(key, field) {
    const ta = document.querySelector('textarea[data-edit="' + field + '"][data-key="' + CSS.escape(key) + '"]');
    return ta ? ta.value.trim() : "";
  }

  // Os cartões de lugar aparecem em "Buscas feitas" e na tabela de lugares.
  const onCards = (type, fn) => { $("jobs").addEventListener(type, fn); $("placesBody").addEventListener(type, fn); };
  onCards("click", async ev => {
    const t = ev.target.closest("button");
    if (!t) return;
    const d = t.dataset;
    if (d.open) return loadLeads(d.open);
    if (d.resume) return jobAction("resume", d.resume);
    if (d.gen) return generate(d.gen, t);
    if (d.copy) {
      const ok = await copyText(currentText(d.key, d.copy));
      t.textContent = ok ? "Copiado" : "Não deu para copiar";
      setTimeout(() => { t.textContent = "Copiar"; }, 2000);
      return;
    }
    if (d.openWa) {
      const lead = app.leads.get(d.openWa);
      const wa = lead && S.whatsappTarget(lead);
      const text = currentText(d.openWa, "whatsapp");
      if (!wa || !text) return;
      window.open(S.whatsappUrl(wa.number, text), "_blank", "noopener");
      askMarkStarted(d.openWa);
      return;
    }
    if (d.queue) {
      try {
        let arr = leadCache.get(d.queue);
        if (!arr) { const data = await api("/api/mapreach?id=" + encodeURIComponent(d.queue) + "&download=json"); arr = Array.isArray(data) ? data : (data.leads || data.results || []); leadCache.set(d.queue, arr); }
        const camp = campaignNow();
        if (camp === "hotel" && !termsReady()) { alert("Confirme as condições da permuta (passo 1) antes do disparo."); return; }
        const w = app.wa || {};
        if (camp === "ugc" ? !confirm("Colocar os lugares desta busca na fila da campanha UGC?\n\n" + UGC_NOTE) : !confirm("Colocar os lugares desta busca na fila do disparo automático?\n\nO sistema manda sozinho, um por vez: até " + (w.dailyLimit || "?") + " por dia, das " + (w.startHour ?? 8) + "h às " + (w.endHour ?? 19) + "h, com intervalo aleatório. Cada mensagem é escrita pela IA para o lugar, com o áudio da Aline. Quem já foi contatado ou não tem telefone fica de fora. Dá para pausar ou limpar a fila a qualquer momento.")) return;
        const out = await postJson("/api/whatsapp", { action: "queue-add", leads: arr, campaign: camp });
        alert(out.added + " lugares entraram na fila (" + out.queue + " no total).\nFicaram de fora: " + out.skipped.semTelefone + " sem telefone, " + out.skipped.jaContatado + " já contatados, " + out.skipped.jaEnviado + " já receberam" + (out.already ? ", " + out.already + " já estavam na fila" : "") + ".");
        waRefresh();
      } catch (e) { if (!(e instanceof LoginRequired)) alert(e.message); }
      return;
    }
    if (d.sendWa) {
      const lead = app.leads.get(d.sendWa);
      const text = currentText(d.sendWa, "whatsapp");
      if (!lead || !text) return;
      if (!confirm("Enviar agora esta mensagem pelo chip para " + S.leadName(lead) + "?")) return;
      t.disabled = true;
      t.textContent = "Enviando…";
      try {
        const out = await postJson("/api/whatsapp", { action: "send", key: d.sendWa, text, lead });
        app.contacts[d.sendWa] = out.contact;
        updateContactedMetric();
        const sel = document.querySelector('select[data-state="' + CSS.escape(d.sendWa) + '"]');
        if (sel) sel.value = "contato_iniciado";
        t.textContent = "Enviado" + (out.audio ? " com áudio" : "") + " (" + out.count + "/" + out.dailyLimit + " hoje)";
        if (out.audioError) alert("O texto foi enviado, mas o áudio falhou: " + out.audioError);
        waRefresh();
      } catch (e) {
        if (e instanceof LoginRequired) return;
        t.disabled = false;
        t.textContent = "Enviar pelo chip";
        alert(e.message);
      }
      return;
    }
    if (d.openIg) {
      const lead = app.leads.get(d.openIg);
      const ig = lead && S.instagramProfile(lead);
      const text = currentText(d.openIg, "instagramMessage");
      if (!ig || !text) return;
      const ok = await copyText(text);
      window.open(ig.url, "_blank", "noopener");
      t.textContent = ok ? "Mensagem copiada. Cole no Direct" : "Copie o texto manualmente";
      askMarkStarted(d.openIg);
      return;
    }
    if (d.markStarted) {
      try {
        await saveContact(d.markStarted, { state: "contato_iniciado" });
        const sel = document.querySelector('select[data-state="' + CSS.escape(d.markStarted) + '"]');
        if (sel) sel.value = "contato_iniciado";
        t.parentElement.textContent = "Marcado como contato iniciado.";
      } catch (e) {
        if (!(e instanceof LoginRequired)) t.parentElement.textContent = e.message;
      }
    }
  });

  onCards("change", async ev => {
    const sel = ev.target.closest("select[data-state]");
    if (!sel) return;
    const key = sel.dataset.state;
    const lead = app.leads.get(key) || {};
    const ig = S.instagramProfile(lead);
    const wa = S.whatsappTarget(lead);
    try {
      await saveContact(key, { state: sel.value, name: S.leadName(lead), phone: (wa && wa.number) || lead.phone || "", instagram: ig ? ig.handle : "" });
      if (sel.value === "nao_contatar" || (app.contacts[key] && app.contacts[key].state !== sel.value)) renderAllOpenLeads();
      else if (places.open) renderPlaces();
    } catch (e) {
      if (!(e instanceof LoginRequired)) alert(e.message);
    }
  });

  // Edições no texto ficam salvas.
  onCards("focusout", async ev => {
    const ta = ev.target.closest("textarea[data-edit]");
    if (!ta) return;
    const key = ta.dataset.key, field = ta.dataset.edit;
    const rec = app.contacts[key] || {};
    if ((rec[field] || "") === ta.value) return;
    try { await saveContact(key, { [field]: ta.value }); } catch {}
  });

  // ---------- buscas ----------
  const isUgcJob = j => String(j.name || "").startsWith("UGC · ");
  const ugcUi = { open: new Set(), off: new Set(), seen: new Set(), imports: [], fit: {}, seg: {}, known: {}, limits: {}, hot: {}, whys: {}, scanned: new Set() };
  const UGC_DAY = 25;
  const dayLimit = () => (app.wa && app.wa.dailyLimit) || UGC_DAY;
  const todayN = id => Math.min(ugcSelected(id).length, dayLimit());
  function ugcTitle(name) {
    const t = String(name).replace(/^UGC · /, ""), i = t.lastIndexOf(" — ");
    if (i < 0) return t;
    const kws = t.slice(0, i).split(",").map(x => x.trim()).filter(Boolean);
    return (kws[0] || "") + (kws.length > 1 ? " e mais " + (kws.length - 1) + " termos" : "") + " · " + t.slice(i + 3).replace(/, Brasil$/, "");
  }
  const hotOf = l => (l && (l.ugcSignal || ugcUi.hot[S.leadKey(l)] || ugcUi.whys[S.leadKey(l)])) || "";
  function ugcRows(id) {
    const arr = leadCache.get(id);
    if (!arr) return '<div class="muted">Carregando as empresas…</div>';
    const rank = r => !r.ok ? 0 : (ugcUi.fit[r.key] && !ugcUi.fit[r.key].fit) || ugcUi.known[r.key] ? 1 : hotOf(r.l) ? 3 : 2;
    const rows = arr.filter(l => l && S.leadName(l)).map(l => ({ l, key: S.leadKey(l), ok: Boolean(S.whatsappTarget(l)) })).sort((a, b) => rank(b) - rank(a));
    if (!rows.length) return '<div class="muted">Nenhuma empresa ainda.</div>';
    return '<div class="ucount howsend">' + ugcCount(id) + '</div><div class="ulist">' + rows.map(({ l, key, ok }) => {
      const ig = S.instagramProfile(l), site = S.safeUrl(l.website), map = S.safeUrl(l.mapsUrl);
      const where = [l.address, l.city && !String(l.address || "").includes(l.city) ? l.city : "", l.state].filter(Boolean).join(", ");
      const ft = ugcUi.fit[key], unfit = ok && ft && !ft.fit, kn = ok && ugcUi.known[key];
      return '<label class="urow' + (ok ? "" : " nowa") + (unfit || kn ? " unfit" : hotOf(l) ? " hot" : "") + '"><input type="checkbox" data-ugckey="' + esc(key) + '"' + (ok ? (ugcUi.off.has(key) ? "" : " checked") : " disabled") + '><div><b>' + esc(S.leadName(l)) + "</b>" +
        (l.category ? '<small class="muted"> · ' + esc(l.category) + "</small>" : "") +
        '<div class="muted">' + esc(where || "endereço não informado") + "</div>" +
        '<div class="ulinks">' + (ok ? '<span class="okwa">WhatsApp ✓</span>' : '<span class="muted">sem telefone: fica de fora</span>') + (kn ? ' <span class="warnwa">' + esc(kn) + "</span>" : "") + (!kn && ok && hotOf(l) ? ' <span class="hotwa">🔥 Já usa UGC: ' + esc(hotOf(l)) + "</span>" : "") + (unfit ? ' <span class="warnwa">Talvez não combine' + (ft.why ? ": " + esc(ft.why) : "") + "</span>" : "") +
        (ig ? ' <a href="' + esc(ig.url) + '" target="_blank" rel="noopener">Instagram</a>' : "") + (site ? ' <a href="' + esc(site) + '" target="_blank" rel="noopener">Site</a>' : "") + (map ? ' <a href="' + esc(map) + '" target="_blank" rel="noopener">Mapa</a>' : "") + "</div>" + (ok && !kn ? '<button type="button" class="rowsend" data-sendone="' + esc(key) + '">📤 Mandar agora</button>' : "") + "</div></label>";
    }).join("") + "</div>";
  }
  function ugcCount(id) {
    const n = ugcSelected(id).length, lim = dayLimit();
    const when = " Envio das " + (($("sendFrom") || {}).value || 9) + "h às " + (($("sendTo") || {}).value || 20) + "h.";
    if (n > lim) return "Marcadas: " + n + ". Hoje vão só as " + lim + " primeiras (o limite do dia, para o WhatsApp não bloquear). As outras ficam para outro dia." + when;
    return "Hoje vão " + n + " empresas" + (n === lim ? " (o limite do dia)" : "") + "." + when;
  }
  function ugcSelected(id) {
    return (leadCache.get(id) || []).filter(l => l && S.leadName(l) && S.whatsappTarget(l) && !ugcUi.off.has(S.leadKey(l))).sort((a, b) => Number(Boolean(hotOf(b))) - Number(Boolean(hotOf(a))));
  }
  function renderUgcJobs(all) {
    ugcUi.jobsAll = all;
    const items = (ugcUi.imports || []).concat(all.filter(isUgcJob)).filter(j => !(/fail|erro|cancel/i.test(String(j.status)) && !Number((j.summary || {}).places || 0))), root = $("ugcJobs");
    if (!items.length) { root.className = "empty"; root.textContent = "Nenhuma busca ainda. Toque em “Buscar empresas” no Início."; return; }
    root.className = "";
    const ready = items.filter(j => (j.status === "completed" || j.status === "done") && Number((j.summary || {}).places || 0) > 0);
    // Com uma lista só, ela já abre sozinha; com várias, a Aline toca na que quer.
    if (ready.length === 1) { const id = String(ready[0].id); if (!ugcUi.seen.has(id) && !ugcUi.open.has(id)) { ugcUi.open.add(id); ugcLoad(id, true).then(() => { refresh(); ugcScan(id); }).catch(() => ugcUi.open.delete(id)); } }
    const kind = j => { const nm = String(j.name || ""); return String(j.id).startsWith("imp-") || /Lojas online/.test(nm) ? "online" : /Marcas que já usam UGC/.test(nm) ? "hot" : "local"; };
    const groups = [["local", "📍 Empresas da região"], ["online", "🌐 Lojas online"], ["hot", "🔥 Marcas que já usam UGC"]];
    const card = j => {
      const s = j.summary || {}, id = String(j.id), n = Number(s.places || 0), done = j.status === "completed" || j.status === "done", open = ugcUi.open.has(id);
      const title = ugcTitle(j.name || id).replace(/^Lojas online: /, "").replace(/^🔥 Marcas que já usam UGC: /, "").replace(/ \(até \d+\)/, "").replace(/ \(A IA não está configurada\.\)/, "");
      const sub = done ? n + " empresas" + (leadCache.get(id) ? " · " + todayN(id) + " para enviar hoje" : "") : id.startsWith("imp-") ? "Procurando e lendo os sites… " + n + " com WhatsApp até agora" : ((s.tiles_done || 0) === 0 && n === 0 ? "Esperando a vez (uma busca por vez). Pode fechar o app." : n + " empresas até agora, ainda buscando (" + Math.min(100, Math.round(100 * (s.tiles_done || 0) / Math.max(1, s.tiles_total || 1))) + "%)");
      const head = n > 0 ? '<button type="button" class="jobhead" data-ugcview="' + esc(id) + '"><span><b>' + esc(title) + "</b><small>" + esc(sub) + '</small></span><i>' + (open ? "▴" : "▾") + "</i></button>" : '<div class="jobhead"><span><b>' + esc(title) + "</b><small>" + esc(sub) + "</small></span></div>";
      return '<div class="job ujob" data-ujob="' + esc(id) + '">' + head +
        (open && n > 0 ? '<div class="sendtop"><button class="btn bigbtn" data-name="' + esc(j.name || "") + '" data-ugcqueue="' + esc(id) + '">📤 Mandar proposta' + (leadCache.get(id) ? " para " + todayN(id) + " empresas" : "") + "</button></div>" : "") +
        (open ? '<div id="ul-' + esc(id) + '">' + ugcRows(id) + "</div>" : "") + "</div>";
    };
    root.innerHTML = groups.map(([k, label]) => { const g = items.filter(j => kind(j) === k); return g.length ? '<h3 class="grouph">' + label + ' <span class="muted">' + g.length + "</span></h3>" + g.map(card).join("") : ""; }).join("");
  }
  function renderJobs(items) {
    renderUgcJobs(items);
    items = items.filter(j => !isUgcJob(j));
    const root = $("jobs");
    if (!items.length) { root.className = "empty"; root.textContent = "Nenhuma busca ainda. Faça a primeira."; return; }
    root.className = "";
    // Não redesenha buscas abertas para não apagar o que está sendo editado.
    const existing = new Set([...root.querySelectorAll(".job")].map(el => el.dataset.job));
    const ids = items.map(j => String(j.id));
    if (existing.size === ids.length && ids.every(id => existing.has(id))) {
      for (const j of items) {
        const pill = root.querySelector('.job[data-job="' + CSS.escape(String(j.id)) + '"] .pill');
        if (pill) pill.textContent = statusLabel(j.status);
      }
      return;
    }
    root.innerHTML = items.map(j => {
      const s = j.summary || {};
      const id = String(j.id);
      return '<div class="job" data-job="' + esc(id) + '"><div class="jobtop"><strong>' + esc(j.name || id) + '</strong><span class="pill">' + esc(statusLabel(j.status)) + "</span></div>" +
        '<small class="muted">' + Number(s.places || 0) + " lugares · " + Number(s.tiles_done || 0) + "/" + Number(s.tiles_total || 0) + " áreas</small>" +
        '<div class="actions"><button data-open="' + esc(id) + '">Ver lugares</button>' +
        (j.status === "paused" || j.status === "interrupted" ? '<button data-resume="' + esc(id) + '">Retomar busca</button>' : "") +
        '<a href="/api/mapreach?id=' + encodeURIComponent(id) + '&download=csv">Baixar CSV</a><button data-queue="' + esc(id) + '">Disparo automático para esta busca</button></div><div id="leads-' + esc(id) + '"></div></div>';
    }).join("");
    app.openJobs.clear();
  }

  async function health() {
    try {
      const h = await api("/api/mapreach?health=1");
      $("health").textContent = h.online ? "Motor de busca online" : "Motor de busca indisponível"; $("health").classList.toggle("off", !h.online);
    } catch {
      $("health").textContent = "Motor de busca offline"; $("health").classList.add("off");
    }
  }

  async function refresh() {
    try {
      const data = await api("/api/mapreach");
      const arr = Array.isArray(data) ? data : (data.jobs || []);
      renderJobs(arr);
      let p = 0, n = 0;
      for (const j of arr) {
        const s = j.summary || {};
        n += Number(s.places || 0);
        p += Number(s.with_phone || 0);
        if (j.status === "running" || j.status === "pending") poll(j.id);
      }
      $("total").textContent = n;
      $("phones").textContent = p;
    } catch (err) {
      if (err instanceof LoginRequired) return;
      $("jobs").textContent = err.message;
      $("jobs").className = "error";
    }
  }

  // Um único acompanhamento por busca (antes, cada atualização criava outro).
  async function poll(id) {
    if (app.polling.has(id)) return;
    app.polling.add(id);
    try {
      for (;;) {
        await new Promise(r => setTimeout(r, 5000));
        const j = await api("/api/mapreach?id=" + encodeURIComponent(id));
        if (j.status !== "running" && j.status !== "pending") break;
      }
      await refresh();
    } catch {
      // tenta de novo na próxima atualização
    } finally {
      app.polling.delete(id);
    }
  }

  async function jobAction(action, id) {
    try {
      await postJson("/api/mapreach", { action, id });
      await refresh();
    } catch (e) {
      if (!(e instanceof LoginRequired)) $("error").textContent = e.message;
    }
  }

  $("form").addEventListener("submit", async ev => {
    ev.preventDefault();
    $("error").textContent = "";
    $("start").disabled = true;
    $("start").textContent = "INICIANDO…";
    try {
      const j = await postJson("/api/mapreach", { action: "start", keyword: $("keyword").value, city: $("city").value, radius_km: Number($("radius").value), max_minutes: Number($("duration").value) });
      $("error").textContent = j.parts > 1 ? "Busca criada em " + j.parts + " partes de 50 km." : "Busca criada.";
      await refresh();
      for (const id of (j.ids || [j.id])) poll(id);
    } catch (e) {
      if (!(e instanceof LoginRequired)) $("error").textContent = e.message;
    } finally {
      $("start").disabled = false;
      $("start").textContent = "INICIAR BUSCA";
    }
  });

  // ---------- WhatsApp automático ----------
  const WA_STATE = { open: "CONECTADO", close: "DESCONECTADO", connecting: "AGUARDANDO LEITURA", missing: "NÃO CONECTADO" };
  async function waRefresh() {
    try {
      const w = await api("/api/whatsapp");
      if (!w.configured) {
        $("waStatus").textContent = "não configurado";
        $("waInfo").textContent = w.reason;
        $("waConnect").disabled = $("waPause").disabled = true;
        app.wa.ready = false;
        return;
      }
      const was = app.wa.ready;
      app.wa = { ready: w.state === "open" && !w.paused, ...w };
      $("waStatus").textContent = (WA_STATE[w.state] || w.state) + (w.paused ? " · PAUSADO" : "");
      $("waInfo").textContent = "Hoje: " + w.count + " de " + w.dailyLimit + " envios · intervalo mínimo " + w.minGap + " s (aleatório até o dobro) · horário " + w.startHour + "h às " + w.endHour + "h.";
      $("waPause").textContent = w.paused ? "Retomar envios" : "Pausar envios";
      $("waConnect").disabled = $("waPause").disabled = false;
      $("waConnect").textContent = w.state === "open" ? "Chip conectado" : "Conectar chip (novo QR)";
      if (w.state === "open") $("waQr").innerHTML = "";
      const LOG = { enviado: "1º contato enviado", teste: "teste enviado", resposta_auto: "resposta automática", lida: "lida (sem resposta)", falhou: "falhou", sem_whatsapp: "número sem WhatsApp" };
      const rows = (w.recent || []).map(r => "<tr><td>" + esc(new Date(r.at).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })) + "</td><td>" + esc(r.name || "") + "</td><td>" + esc(LOG[r.result] || r.result) + (r.detail ? " · " + esc(String(r.detail).replace("_", " ")) : "") + "</td></tr>").join("");
      $("waLog").innerHTML = rows ? '<table class="ptable"><tr><th align="left">Quando</th><th align="left">Lugar</th><th align="left">O que aconteceu</th></tr>' + rows + "</table>" : "Nenhum envio ainda.";
      $("waSentToday").textContent = w.count + "/" + w.dailyLimit;
      $("waReplies").textContent = (w.recent || []).filter(r => r.result === "resposta_auto").length;
      const ugcMode = app.mode === "ugc", qUgc = w.queueUgc || 0, qMode = ugcMode ? qUgc : (w.queue || 0) - qUgc;
      $("waQueue").textContent = qMode;
      app.queued = new Set(w.queuedKeys || []);
      const ni = w.nextInfo || { text: "" };
      $("waQueueInfo").innerHTML = qMode ? "<b>" + esc(ni.text.charAt(0).toUpperCase() + ni.text.slice(1)) + ".</b> Sai um por vez, das " + w.startHour + "h às " + w.endHour + "h, até " + w.dailyLimit + " por dia." : "Fila vazia. " + (ugcMode ? "Toque em Buscar empresas, faça uma busca e mande a proposta." : "Para disparar, vá na aba Lugares, filtre e clique em \"Disparo automático para os lugares filtrados\".");
      { const names = (w.queueNext || []).filter((n, i) => ((w.queueCamp || [])[i] === "ugc") === ugcMode); $("waQueueList").innerHTML = names.slice(0, 30).map(n => "<li>" + esc(n) + "</li>").join("") + (qMode > names.slice(0, 30).length ? '<li class="muted">e mais ' + (qMode - names.slice(0, 30).length) + "…</li>" : ""); }
      const hotN = (w.convs || []).filter(c => ["pronto_para_fechar", "interessado", "precisa_humano"].includes(c.status)).length;
      $("statusBar").innerHTML =
        '<span class="' + (w.state === "open" ? "good" : "bad") + '">Chip: <b>' + (w.state === "open" ? "conectado" : "desconectado") + "</b></span>" +
        "<span>Hoje: <b>" + w.count + "/" + w.dailyLimit + "</b> enviados</span>" +
        "<span>Na fila: <b>" + (w.queue || 0) + "</b>" + (w.queue ? " · " + esc(ni.text) : "") + "</span>" +
        '<span class="' + (w.auto && w.webhook && w.aiReplies ? "good" : "bad") + '">Respostas automáticas: <b>' + (w.auto && w.webhook && w.aiReplies ? "ligadas" : "desligadas") + "</b></span>" +
        (w.paused ? '<span class="bad"><b>ENVIOS PAUSADOS</b></span>' : "") +
        (hotN ? '<span class="hot">Precisam de você: <b>' + hotN + "</b></span>" : "");
      renderCost(w);
      { const end = $("cfgEnd"), start = $("cfgStart");
        if (end && !end.options.length) end.innerHTML = Array.from({ length: 24 }, (_, i) => i + 1).map(h => '<option value="' + h + '">' + (h === 24 ? "meia-noite" : h + "h") + "</option>").join("");
        if (start && !start.options.length) start.innerHTML = Array.from({ length: 24 }, (_, i) => i).map(h => '<option value="' + h + '">' + h + "h</option>").join("");
        const ae = document.activeElement;
        if (ae !== $("cfgLimit") && ae !== end && ae !== start) { $("cfgLimit").value = w.dailyLimit; end.value = String(w.endHour); start.value = String(w.startHour); }
        const st = w.paused ? ["Pausado", "bad"] : w.state !== "open" ? ["Chip desconectado", "bad"] : (w.nextInfo && w.nextInfo.ok === false) ? ["Parado", "warn"] : w.queue ? ["Enviando", "good"] : ["Fila vazia", ""];
        $("sendState").textContent = st[0]; $("sendState").className = "pill " + st[1];
        $("sendInfo").innerHTML = "Hoje: <b>" + w.count + " de " + w.dailyLimit + "</b> mensagens · horário das " + w.startHour + "h às " + w.endHour + "h · " + (w.paused ? "envios pausados." : esc((w.nextInfo && w.nextInfo.text) || "")) + (w.queue ? " · " + w.queue + " na fila." : ""); }
      if (places.list.length) renderPlaces();
      const hot = (w.convs || []).filter(c => ["pronto_para_fechar", "interessado", "precisa_humano"].includes(c.status)).length;
      $("tabHot").hidden = !hot; $("tabHot").textContent = hot;
      $("waHot").textContent = (w.convs || []).filter(c => c.status === "interessado" || c.status === "precisa_humano").length;
      renderAuto(w);
      if (was !== app.wa.ready) renderAllOpenLeads();
    } catch (e) {
      if (!(e instanceof LoginRequired)) { $("waStatus").textContent = "erro"; $("waError").textContent = e.message; }
    }
  }
  // Gastos de IA (Anthropic) do mês, contra o orçamento (AI_BUDGET_USD, padrão US$ 30).
  function renderCost(w) {
    const m = (w.usage && w.usage.month) || {}, t = (w.usage && w.usage.today) || {};
    const usd = (m.usd_micros || 0) / 1e6, usdToday = (t.usd_micros || 0) / 1e6;
    const budget = w.budgetUsd || 30;
    const pct = Math.min(100, (usd / budget) * 100);
    const msgs = (m.ai_primeira || 0) + (m.ai_resposta || 0);
    const fmt = v => "US$ " + v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: v < 1 ? 3 : 2 });
    const bar = $("costBar");
    bar.style.width = Math.max(pct, usd > 0 ? 1 : 0) + "%";
    bar.className = pct >= 90 ? "badc" : pct >= 70 ? "warnc" : "";
    $("costInfo").innerHTML = "<b>" + fmt(usd) + "</b> de " + fmt(budget) + " (" + pct.toFixed(pct < 10 ? 1 : 0) + "%) · hoje " + fmt(usdToday) +
      "<br>" + (m.ai_primeira || 0) + " primeiras mensagens e " + (m.ai_resposta || 0) + " respostas escritas pela IA" + (msgs ? " · média " + fmt(usd / msgs) + " por mensagem" : "") +
      (function () { const k = [["descoberta", "buscar empresas"], ["filtro", "filtrar"], ["primeira", "primeiras mensagens"], ["resposta", "respostas"], ["briefing", "propostas"]].filter(x => m["usd_" + x[0]]).map(x => x[1] + " " + fmt(m["usd_" + x[0]] / 1e6)); return k.length ? "<br>Onde foi: " + k.join(" · ") + (m.searches ? " (" + m.searches + " buscas na web)" : "") : ""; })() +
      "<br>Voz (ElevenLabs): " + (m.tts_calls || 0) + " áudios gerados (" + (m.tts_chars || 0).toLocaleString("pt-BR") + " caracteres) e " + (m.stt_calls || 0) + " áudios transcritos. Esse consumo sai dos créditos do seu plano do ElevenLabs." +
      "<br><span class=\"muted\">Valores da IA estimados pela tabela oficial de preços da Anthropic; o valor exato aparece no console da Anthropic. Contagem começou hoje.</span>";
    const sb = $("statusBar");
    if (sb && !sb.querySelector(".cost")) sb.insertAdjacentHTML("beforeend", '<span class="cost">IA no mês: <b>' + fmt(usd) + "</b> de " + fmt(budget) + "</span>");
  }

  // Alerta grande quando um hotel está pronto para fechar ou precisa de alguém.
  const alerted = new Set();
  function renderBigAlert(list) {
    const box = $("bigAlert");
    if (!list.length) { box.innerHTML = ""; return; }
    box.innerHTML = '<div class="alert"><h2>🔔 ' + (list.length === 1 ? "1 hotel precisa de vocês agora" : list.length + " hotéis precisam de vocês agora") + "</h2>" +
      list.map(c => '<div class="row"><div data-open-conv="' + esc(c.key) + '" style="cursor:pointer"><b>' + esc(c.name || c.key) + "</b>" + (c.number ? " · +" + esc(c.number) : "") + " · " + esc(CONV_STATUS[c.status] || c.status) +
        (c.resumo ? '<div style="font-size:13px;opacity:.9">' + esc(c.resumo) + "</div>" : "") + (c.decisor ? '<div style="font-size:13px">Quem decide: ' + esc(c.decisor) + "</div>" : "") +
        '</div><div style="display:flex;gap:8px;flex-wrap:wrap"><button data-open-conv="' + esc(c.key) + '">Abrir e responder</button><button data-ack="' + esc(c.key) + '">Assumi esta conversa</button></div></div>').join("") +
      '<div style="font-size:12px;margin-top:6px">A IA já saiu dessas conversas. Clique em \"Abrir e responder\" para falar com o hotel por aqui mesmo.</div></div>';
    const fresh = list.filter(c => !alerted.has(c.key));
    fresh.forEach(c => alerted.add(c.key));
    if (fresh.length) {
      try { if ("Notification" in window && Notification.permission === "granted") new Notification("Aline UGC Hub", { body: fresh.map(c => (c.name || "Hotel") + ": " + (CONV_STATUS[c.status] || c.status)).join("\n") }); } catch {}
      try { const a = new AudioContext(), o = a.createOscillator(); o.frequency.value = 880; o.connect(a.destination); o.start(); setTimeout(() => { o.stop(); a.close(); }, 400); } catch {}
    }
  }
  $("bigAlert").addEventListener("click", async ev => {
    const b = ev.target.closest("button[data-ack]");
    if (!b) return;
    try { await postJson("/api/whatsapp", { action: "conv-ack", key: b.dataset.ack }); await waRefresh(); } catch (e) { if (!(e instanceof LoginRequired)) alert(e.message); }
  });
  document.addEventListener("click", () => { try { if ("Notification" in window && Notification.permission === "default") Notification.requestPermission(); } catch {} }, { once: true });

  const CONV_STATUS = { pronto_para_fechar: "PRONTO PARA FECHAR", retomar_depois: "retomar no horário", atendente_automatico: "robô do hotel", aguardando: "aguardando resposta", conversando: "conversando", interessado: "INTERESSADO", precisa_humano: "PRECISA DE VOCÊ", sem_interesse: "sem interesse", nao_contatar: "não contatar" };
  function renderAuto(w) {
    const on = w.auto && w.webhook;
    $("waAuto").textContent = on ? "Desligar respostas automáticas" : "Ligar respostas automáticas";
    $("waAuto").disabled = w.state !== "open";
    const notes = [];
    notes.push(on ? "Respostas automáticas LIGADAS: a IA responde os hotéis que responderem, na voz de quem assina, e passa para você quando o hotel topar, pedir algo que ela não sabe ou mandar áudio." : "Respostas automáticas desligadas: as respostas dos hotéis aparecem só no celular do chip.");
    if (w.auto && !w.webhook && w.state === "open") notes.push("O recebimento de respostas ainda não está ligado no servidor. Clique em \"Ligar respostas automáticas\".");
    if (!w.aiReplies) notes.push("Falta a chave da IA (ANTHROPIC_API_KEY) na Vercel: sem ela nada é respondido automaticamente.");
    notes.push("Se você responder um hotel pelo celular, a IA sai daquela conversa.");
    $("waAutoInfo").textContent = notes.join(" ");
    renderConvs(w);
  }

  // ---------- conversas e chat ----------
  const HOT = ["pronto_para_fechar", "interessado", "precisa_humano"];
  const convUi = { filter: "", list: [], open: null, timer: null, last: "" };
  function convGroup(c) { return HOT.includes(c.status) ? "interessados" : c.status === "aguardando" ? "aguardando" : "responderam"; }
  function ago(iso) {
    const t = Date.parse(iso || ""); if (!t) return "";
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return "agora"; if (m < 60) return m + " min"; if (m < 1440) return Math.round(m / 60) + " h";
    return new Date(t).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  }
  function initials(n) { return (String(n || "?").replace(/[^\p{L}\p{N} ]/gu, "").trim().split(/\s+/).filter(w => w.length > 2 || /\d/.test(w)).slice(0, 2).map(w => w[0]).join("") || "?").toUpperCase(); }
  // Onde fica o hotel: vem gravado na conversa (envios novos) ou da lista de Lugares.
  function placeOf(c) {
    const hit = places.byKey && places.byKey.get(c.key);
    const nota = hit ? { rating: Number(hit.lead.review_rating || hit.lead.rating) || 0, reviews: Number(hit.lead.review_count || hit.lead.reviews) || 0 } : {};
    if (c.place && (c.place.address || c.place.city || c.place.mapsUrl)) return c.place.rating ? c.place : { ...c.place, ...nota };
    if (!hit) return null;
    const l = hit.lead, ig = S.instagramProfile(l);
    return { address: l.address || "", city: l.city || "", state: ufOf(l), category: l.category || "", mapsUrl: S.safeUrl(l.mapsUrl) || "", website: S.safeUrl(l.website) || "", instagram: ig ? ig.url : "", ...nota };
  }
  function placeHtml(c, full) {
    const p = placeOf(c); if (!p) return "";
    const where = [p.city, p.state].filter(Boolean).join(" - ");
    const nome = (c && c.name) || "";
    const booking = nome && !/ugc/.test(c.campaign || "") ? "https://www.booking.com/searchresults.pt-br.html?ss=" + encodeURIComponent(nome + (p.city ? " " + p.city : "")) : "";
    const nota = Number(p.rating) > 0 ? '<span class="nota">★ ' + Number(p.rating).toFixed(1).replace(".", ",") + (p.reviews ? " · " + Number(p.reviews).toLocaleString("pt-BR") + " avaliações no Google" : "") + "</span> " : "";
    const links = [p.mapsUrl ? '<a href="' + esc(p.mapsUrl) + '" target="_blank" rel="noopener">Avaliações no Google</a>' : "", booking ? '<a href="' + esc(booking) + '" target="_blank" rel="noopener">Ver no Booking</a>' : "", p.instagram ? '<a href="' + esc(p.instagram) + '" target="_blank" rel="noopener">Instagram</a>' : "", full && p.website && !/instagram\.com/.test(p.website) ? '<a href="' + esc(p.website) + '" target="_blank" rel="noopener">Site</a>' : ""].filter(Boolean).join(" · ");
    return '<div class="cplace">📍 ' + (where ? "<b>" + esc(where) + "</b>" : "") + (p.address && (full || !where) ? (where ? " · " : "") + esc(p.address) : "") + (p.category ? ' <span class="muted">(' + esc(p.category) + ")</span>" : "") + (nota ? "<div>" + nota + "</div>" : "") + (links ? '<div class="clinks">' + links + "</div>" : "") + "</div>";
  }
  function convRow(c, extra) {
    const lastM = (c.last || []).slice(-1)[0];
    const who = lastM ? (lastM.from === "hotel" ? "" : (lastM.auto ? "IA: " : "Você: ")) : "";
    const temp = { quente: "🔥 quente", morno: "🌤 morno", frio: "❄️ frio" }[c.temperatura] || "";
    return '<div class="crow" data-open-conv="' + esc(c.key) + '"><div class="avatar">' + esc(initials(c.name)) + '</div><div class="cmain">' +
      '<div class="cline"><span class="cname">' + esc(c.name || ("+" + c.number)) + (c.campaign === "ugc" ? ' <span class="pill">UGC</span>' : "") + '</span><span class="ctime">' + esc(ago(c.updatedAt)) + "</span></div>" +
      (c.status !== "aguardando" ? placeHtml(c, extra) : "") +
      '<div class="clast">' + (lastM ? esc(who + lastM.text) : "Mensagem enviada, sem resposta ainda") + "</div>" +
      '<div class="cmeta"><span class="st ' + esc(c.status) + '">' + esc(CONV_STATUS[c.status] || c.status) + "</span>" + (temp ? "<span>" + temp + "</span>" : "") +
      (c.status !== "aguardando" && !c.auto ? '<span class="ai-off">IA fora</span>' : "") + "</div>" +
      (extra && c.resumo ? '<div class="muted" style="margin-top:6px">' + esc(c.resumo) + "</div>" : "") +
      (extra && c.decisor ? '<div class="muted"><b>Quem decide:</b> ' + esc(c.decisor) + "</div>" : "") +
      (extra && c.proximo ? '<div class="warn">' + esc(c.proximo) + "</div>" : "") +
      (c.indicacoes && c.indicacoes.length ? '<div class="ok" style="margin-top:4px">Indicou: ' + c.indicacoes.map(esc).join(", ") + "</div>" : "") +
      "</div></div>";
  }
  function renderConvs(w) {
    const all = (w.convs || []).filter(c => (c.campaign === "ugc") === (app.mode === "ugc")).slice().sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0));
    convUi.list = all;
    try { window.__dispSync(w); } catch {}
    const groups = { interessados: [], responderam: [], aguardando: [] };
    all.forEach(c => groups[convGroup(c)].push(c));
    $("waReplies").textContent = groups.interessados.length + groups.responderam.length;
    $("waHot").textContent = groups.interessados.length;
    renderBigAlert(all.filter(c => c.alert));
    renderBatches(w);
    // Cartões grandes e simples: toca e a lista aparece logo abaixo.
    const T = t => app.mode === "ugc" ? t.replace(/hotéis/g, "empresas").replace(/hotel/g, "empresa") : t;
    const ugcMode = app.mode === "ugc";
    const fila = (w.queueNext || []).filter((n, i) => ((w.queueCamp || [])[i] === "ugc") === ugcMode);
    const filaTotal = ugcMode ? (w.queueUgc || fila.length) : Math.max(0, (w.queue || 0) - (w.queueUgc || 0));
    const by = st => all.filter(c => st.includes(c.status));
    const F = [
      ["fechar", "🔥", "Prontos pra fechar", by(["pronto_para_fechar"]), "f1"],
      ["voce", "🙋", "Precisam de você", by(["precisa_humano"]), "f2"],
      ["querem", "😍", "Querem fechar", by(["interessado"]), "f3"],
      ["conversa", "💬", "Conversando", by(["conversando", "retomar_depois", "atendente_automatico"]), "f4"],
      ["semresp", "⏳", "Sem resposta", by(["aguardando"]), "f5"],
      ["faltam", "📋", "Faltam enviar", fila, "f6", filaTotal]
    ];
    if (!convUi.filter || !F.concat([["todas"]]).some(f => f[0] === convUi.filter)) convUi.filter = (F.find(f => f[0] !== "faltam" && f[3].length) || F[4])[0];
    $("convTabs").className = "fgrid";
    $("convTabs").innerHTML = F.map(f => '<button type="button" data-cf="' + f[0] + '" class="fc ' + f[4] + (convUi.filter === f[0] ? " on" : "") + '"><b>' + (f[5] != null ? f[5] : f[3].length) + "</b><span>" + T(f[2]) + "</span></button>").join("") +
      '<button type="button" data-cf="todas" class="fc f0' + (convUi.filter === "todas" ? " on" : "") + '"><b>' + all.length + "</b><span>Todos</span></button>";
    const cur = F.find(f => f[0] === convUi.filter);
    const empty = { fechar: "Ninguém pronto pra fechar ainda. Quando um hotel topar, aparece aqui.", voce: "Nada pra você agora. Quando a IA precisar de ajuda, aparece aqui.", querem: "Nenhum hotel interessado ainda.", conversa: "Nenhuma conversa rolando agora.", semresp: "Todo mundo que recebeu a mensagem já respondeu.", faltam: "A fila está vazia. A busca automática coloca hotéis novos aqui.", todas: "Nenhuma conversa ainda." };
    if (convUi.filter === "faltam") {
      $("waConvs").innerHTML = fila.length ? fila.slice(0, 100).map(n => '<div class="crow qrow"><div class="avatar">' + esc(initials(n)) + '</div><div class="cmain"><div class="cname">' + esc(n) + '</div><div class="clast">Ainda não recebeu mensagem</div></div></div>').join("") + (filaTotal > fila.length ? '<div class="muted" style="padding:8px">e mais ' + (filaTotal - fila.length) + "…</div>" : "") : '<div class="muted" style="padding:10px 8px">' + T(empty.faltam) + "</div>";
    } else {
      const shown = convUi.filter === "todas" ? all : cur[3];
      $("waConvs").innerHTML = shown.length ? shown.map(c => convRow(c, ["fechar", "voce", "querem"].includes(convUi.filter))).join("") : '<div class="muted" style="padding:10px 8px">' + T(empty[convUi.filter]) + "</div>";
    }
    $("convTitle").textContent = cur ? T(cur[2]) : "Todos";
    $("waDone").innerHTML = "";
    $("waHotList").innerHTML = groups.interessados.length ? groups.interessados.map(c => convRow(c, true)).join("") : '<div class="muted">' + T("Nada por enquanto.") + "</div>";
    if (convUi.open) refreshChatHead();
  }
  $("convTabs").addEventListener("click", ev => {
    const b = ev.target.closest("button[data-cf]"); if (!b) return;
    convUi.filter = b.dataset.cf; renderConvs(app.wa || {});
    try { $("convTitle").scrollIntoView({ behavior: "smooth", block: "start" }); } catch {}
  });
  document.addEventListener("click", ev => {
    if (ev.target.closest("a")) return;
    const r = ev.target.closest("[data-open-conv]"); if (r) openChat(r.dataset.openConv);
  });
  function refreshChatHead() {
    const c = convUi.list.find(x => x.key === convUi.open) || convUi.cur || {};
    $("chatName").textContent = c.name || ("+" + (c.number || ""));
    $("chatSub").innerHTML = (c.number ? "+" + esc(c.number) + " · " : "") + '<span class="st ' + esc(c.status || "") + '">' + esc(CONV_STATUS[c.status] || c.status || "") + "</span>";
    $("chatAuto").textContent = c.auto ? "Tirar a IA desta conversa" : "Devolver para a IA";
    $("chatAuto").dataset.on = c.auto ? "0" : "1";
    $("chatAiNote").textContent = c.auto ? "A IA está respondendo esta conversa. Se você escrever aqui, ela sai e você assume." : "Você está no controle: a IA não responde esta conversa.";
  }
  async function loadChat(scroll) {
    if (!convUi.open) return;
    try {
      const d = await postJson("/api/whatsapp", { action: "conv-get", key: convUi.open });
      convUi.cur = d;
      const box = $("chatMsgs");
      const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
      const sig = d.messages.length + "|" + (d.messages.slice(-1)[0] || {}).at;
      if (sig !== convUi.last) {
        convUi.last = sig;
        let day = "";
        box.innerHTML = d.messages.length ? d.messages.map(m => {
          const dt = new Date(m.at || 0), dd = dt.toLocaleDateString("pt-BR");
          const sep = dd !== day ? (day = dd, '<div class="daysep">' + dd + "</div>") : "";
          const us = m.from !== "hotel";
          return sep + '<div class="bub ' + (us ? "us" : "them") + '">' + esc(m.text) + '<span class="who">' + (us ? (m.auto ? "IA · " : m.human ? "Você · " : "") : "") + dt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) + "</span></div>";
        }).join("") : '<div class="daysep">Sem mensagens ainda</div>';
        if (scroll || atBottom) box.scrollTop = box.scrollHeight;
      }
      $("chatInfo").innerHTML = placeHtml({ ...d, key: convUi.open }, true) + [d.resumo ? "<b>Resumo:</b> " + esc(d.resumo) : "", d.decisor ? "<b>Quem decide:</b> " + esc(d.decisor) : "", d.proximo ? "<b>Próximo passo:</b> " + esc(d.proximo) : "", d.indicacoes && d.indicacoes.length ? "<b>Indicou:</b> " + d.indicacoes.map(esc).join(", ") : ""].filter(Boolean).join("<br>");
      const li = convUi.list.find(x => x.key === convUi.open); if (li) { li.auto = d.auto; li.status = d.status; }
      refreshChatHead();
    } catch (e) { if (!(e instanceof LoginRequired)) $("chatErr").textContent = e.message; }
  }
  function openChat(key) {
    convUi.open = key; convUi.last = ""; convUi.cur = null;
    $("chatMsgs").innerHTML = '<div class="daysep">Carregando…</div>'; $("chatInfo").innerHTML = ""; $("chatErr").textContent = "";
    $("chatBrief").hidden = true; $("chat").hidden = false; $("chatBack").hidden = false;
    refreshChatHead(); loadChat(true);
    clearInterval(convUi.timer); convUi.timer = setInterval(() => loadChat(false), 5000);
    setTimeout(() => $("chatText").focus(), 50);
  }
  function closeChat() { $("chatBrief").hidden = true; convUi.open = null; clearInterval(convUi.timer); $("chat").hidden = true; $("chatBack").hidden = true; }
  $("chatClose").addEventListener("click", closeChat);
  $("chatBackBtn").addEventListener("click", () => { if (!$("chatBrief").hidden) $("chatBrief").hidden = true; else closeChat(); });
  $("chatBack").addEventListener("click", closeChat);
  document.addEventListener("keydown", ev => { if (ev.key === "Escape" && convUi.open) closeChat(); });
  $("chatText").addEventListener("keydown", ev => { if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); $("chatForm").requestSubmit(); } });
  $("chatForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    const text = $("chatText").value.trim(); if (!text || !convUi.open) return;
    $("chatSend").disabled = true; $("chatErr").textContent = "";
    try {
      await postJson("/api/whatsapp", { action: "conv-send", key: convUi.open, text });
      $("chatText").value = "";
      await loadChat(true); waRefresh();
    } catch (e) { if (!(e instanceof LoginRequired)) $("chatErr").textContent = e.message; }
    finally { $("chatSend").disabled = false; }
  });
  function briefHtml(b) {
    const ideas = (b.ideias || []).map((x, i) => '<div class="idea"><b>' + (i + 1) + ". " + esc(x.titulo) + "</b> (" + esc(x.formato) + ")<br><i>Gancho:</i> " + esc(x.gancho) + "<br>" + esc(x.roteiro) + "</div>").join("");
    return "<h4 style='margin-top:0'>" + esc(b.marca) + "</h4>Objetivo: " + esc(b.objetivo) + "<br>Público: " + esc(b.publico) +
      "<h4>🎬 Ideias de vídeo</h4>" + ideas + "<h4>📦 Pacote mensal</h4>" + esc(b.pacote_mensal) +
      "<h4>❓ Perguntas antes de fechar</h4>" + (b.perguntas || []).map(q => "• " + esc(q)).join("<br>") +
      '<h4>💬 Proposta pronta</h4><div class="prop">' + esc(b.proposta_whatsapp) + "</div>";
  }
  $("briefClose").addEventListener("click", () => { $("chatBrief").hidden = true; });
  $("chatBriefBtn").addEventListener("click", async () => {
    if (!convUi.open) return; const b = $("chatBriefBtn"); b.disabled = true; b.textContent = "Montando… (até 30 s)"; $("chatErr").textContent = "";
    try {
      const out = await postJson("/api/whatsapp", { action: "conv-brief", key: convUi.open });
      $("briefBody").innerHTML = briefHtml(out.brief); $("chatBrief").hidden = false; $("briefBody").scrollTop = 0;
      $("briefUse").onclick = () => { $("chatText").value = out.brief.proposta_whatsapp; $("chatBrief").hidden = true; $("chatText").focus(); };
    } catch (e) { if (!(e instanceof LoginRequired)) $("chatErr").textContent = e.message; }
    finally { b.disabled = false; b.textContent = "Gerar proposta e roteiros"; }
  });
  document.querySelectorAll("[data-go]").forEach(el => el.addEventListener("click", () => {
    const g = el.dataset.go;
    if (g[0] === "#") { const t = document.querySelector(g); if (t) t.scrollIntoView({ behavior: "smooth" }); }
    else { const t = document.querySelector('#tabs [data-tab="' + g + '"]'); if (t) t.click(); }
  }));
  $("chatAi").addEventListener("click", async () => {
    const b = $("chatAi"); b.disabled = true; b.textContent = "A IA está escrevendo…"; $("chatErr").textContent = "";
    try { await postJson("/api/whatsapp", { action: "conv-reply", key: convUi.open }); await loadChat(true); waRefresh(); }
    catch (e) { if (!(e instanceof LoginRequired)) $("chatErr").textContent = e.message; }
    finally { b.disabled = false; b.textContent = "Responder agora com IA"; }
  });
  $("chatAuto").addEventListener("click", async () => {
    try { await postJson("/api/whatsapp", { action: "conv-auto", key: convUi.open, on: $("chatAuto").dataset.on === "1" }); await loadChat(false); waRefresh(); }
    catch (e) { if (!(e instanceof LoginRequired)) $("chatErr").textContent = e.message; }
  });
  $("waAuto").addEventListener("click", async () => {
    $("waError").textContent = "";
    try {
      const on = !(app.wa.auto && app.wa.webhook);
      if (on && !confirm("Ligar as respostas automáticas? A IA vai responder pelo chip os hotéis que responderem.")) return;
      await postJson("/api/whatsapp", { action: on ? "auto-on" : "auto-off" });
      await waRefresh();
    } catch (e) { if (!(e instanceof LoginRequired)) $("waError").textContent = e.message; }
  });
  $("waPanel").addEventListener("click", async ev => {
    const rb = ev.target.closest("button[data-conv-reply]");
    if (rb) {
      rb.disabled = true; rb.textContent = "Respondendo…";
      try { await postJson("/api/whatsapp", { action: "conv-reply", key: rb.dataset.convReply }); await waRefresh(); }
      catch (e) { if (!(e instanceof LoginRequired)) alert(e.message); rb.disabled = false; rb.textContent = "Responder agora com IA"; }
      return;
    }
    const b = ev.target.closest("button[data-conv-auto]");
    if (!b) return;
    try { await postJson("/api/whatsapp", { action: "conv-auto", key: b.dataset.convAuto, on: b.dataset.on === "1" }); await waRefresh(); }
    catch (e) { if (!(e instanceof LoginRequired)) alert(e.message); }
  });
  $("waTest").addEventListener("click", async () => {
    const number = prompt("Número para o teste (DDD + número). Ele recebe a mensagem de primeiro contato; responda como se fosse a pousada.");
    if (!number) return;
    $("waError").textContent = "";
    try { const o = await postJson("/api/whatsapp", { action: "test-send", number }); $("waError").textContent = "Teste enviado" + (o.audio ? " com áudio" : "") + (o.audioError ? " (áudio falhou: " + o.audioError + ")" : "") + ". Responda no WhatsApp desse número."; await waRefresh(); }
    catch (e) { if (!(e instanceof LoginRequired)) $("waError").textContent = e.message; }
  });
  $("waSendNow").addEventListener("click", async () => {
    const b = $("waSendNow"); b.disabled = true; $("sendMsg").textContent = "Enviando…";
    try {
      const r = await postJson("/api/whatsapp", { action: "send-now" });
      $("sendMsg").textContent = r.sent ? "Enviada para " + r.sent + "." : r.followup ? "Retomada enviada para " + r.followup + "." : r.error ? "Erro: " + r.error : r.skipped === "aguardando intervalo" ? "Aguarde " + r.seconds + " s: o intervalo mínimo entre envios ainda não passou." : "Não enviou agora: " + (r.skipped || "sem motivo informado") + ".";
      await waRefresh();
    } catch (e) { if (!(e instanceof LoginRequired)) $("sendMsg").textContent = e.message; }
    finally { b.disabled = false; }
  });
  $("cfgSave").addEventListener("click", async () => {
    $("cfgMsg").textContent = "";
    try {
      const o = await postJson("/api/whatsapp", { action: "cfg-set", dailyLimit: Number($("cfgLimit").value), startHour: Number($("cfgStart").value), endHour: Number($("cfgEnd").value) });
      $("cfgMsg").textContent = "Salvo: até " + o.cfg.dailyLimit + " por dia, das " + o.cfg.startHour + "h às " + o.cfg.endHour + "h.";
      await waRefresh();
    } catch (e) { if (!(e instanceof LoginRequired)) $("cfgMsg").textContent = e.message; }
  });
  $("waRefresh").addEventListener("click", waRefresh);
  $("waQueueClear").addEventListener("click", async () => {
    if (!confirm("Tirar todos os lugares da fila do disparo automático? Nada que já foi enviado é desfeito.")) return;
    try { await postJson("/api/whatsapp", { action: "queue-clear" }); await waRefresh(); } catch (e) { if (!(e instanceof LoginRequired)) alert(e.message); }
  });
  // Com o painel aberto, a fila anda a cada minuto (além do agendador no servidor).
  setInterval(async () => {
    if (!app.wa || !app.wa.queue) return;
    try { const r = await fetch("/api/dispatch", { method: "POST" }).then(x => x.json()); if (r.sent) waRefresh(); } catch {}
  }, 60000);

  // ===== Instagram: marcas que usam UGC (só leitura na web; a mensagem é enviada pela própria Aline no Instagram) =====
  (function () {
    const PORT = "https://squirrel-8qr6x4.my.canva.site/alinegirardi-ugc";
    const KEY = "aline-ig-done", IKEY = "aline-ig-items"; let done = {}, items = [], view = "novo";
    try { done = JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch {}
    try { items = JSON.parse(localStorage.getItem(IKEY) || "[]") || []; if (!Array.isArray(items)) items = []; } catch { items = []; }
    const saveItems = () => { try { localStorage.setItem(IKEY, JSON.stringify(items.slice(-800))); } catch {} };
    const save = () => { try { localStorage.setItem(KEY, JSON.stringify(done)); } catch {} };
    const dm = it => it.intl ? "Hi! I'm Aline, a Brazilian UGC creator. I love " + it.name + " and I'd love to create authentic videos for your brand. I shoot in Brazil and can deliver in Portuguese or English. May I send you a quick idea? Portfolio: " + PORT : "Oi, tudo bem? Aqui é a Aline, criadora de conteúdo UGC. Adoro o perfil da " + it.name + " e fiquei pensando em uns vídeos no estilo do dia a dia para vocês. Posso te mandar uma ideia? Meu portfólio: " + PORT;
    const dday = t => t > 1e12 ? new Date(t).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }) : "";
    function render() {
      const box = $("igList"), nNew = items.filter(x => !done[x.handle]).length, nDone = items.length - nNew;
      const tabs = $("igTabs"); if (tabs) { tabs.hidden = !items.length; tabs.innerHTML = '<button type="button" data-iv="novo" class="' + (view === "novo" ? "on" : "") + '">Para mandar (' + nNew + ')</button><button type="button" data-iv="feito" class="' + (view === "feito" ? "on" : "") + '">Já mandei (' + nDone + ")</button>"; }
      const list = items.map((it, i) => ({ it, i })).filter(x => view === "feito" ? done[x.it.handle] : !done[x.it.handle]);
      if (view === "feito") list.sort((a, b) => (Number(done[b.it.handle]) || 0) - (Number(done[a.it.handle]) || 0));
      if (!list.length) { box.innerHTML = items.length ? '<div class="muted" style="padding:14px 0">' + (view === "feito" ? "Ainda não marcou nenhuma como enviada." : "Todas já foram enviadas. Toque em Buscar para achar mais.") + "</div>" : ""; return; }
      box.innerHTML = list.map(({ it, i }) => '<div class="igc' + (done[it.handle] ? " done" : "") + '"><b>' + esc(it.name) + '</b> <span class="muted">@' + esc(it.handle) + "</span>" + (it.intl ? ' <span class="muted">🌎</span>' : "") + '<div class="why">🔥 ' + esc(it.why || "já trabalha com criadores") + "</div>" + (done[it.handle] ? '<div class="muted" style="margin-top:4px">✓ Mensagem enviada' + (dday(done[it.handle]) ? " em " + dday(done[it.handle]) : "") + "</div>" : "") + '<div class="igrow"><a class="ig1" target="_blank" rel="noopener" href="https://www.instagram.com/' + encodeURIComponent(it.handle) + '/">Abrir Instagram</a><button class="ig2" type="button" data-cp="' + i + '">Copiar mensagem</button><button class="ig3" type="button" data-dn="' + i + '">' + (done[it.handle] ? "Desmarcar" : "Já mandei ✓") + '</button></div>' + (it.site ? '<div class="muted" style="margin-top:8px"><a target="_blank" rel="noopener" href="' + esc(it.site) + '">site da marca</a></div>' : "") + "</div>").join("");
    }
    $("igTabs").addEventListener("click", ev => { const b = ev.target.closest("[data-iv]"); if (!b) return; view = b.dataset.iv; render(); });
    render();
    $("igList").addEventListener("click", async ev => {
      const c = ev.target.closest("[data-cp]"), d = ev.target.closest("[data-dn]");
      if (c) { const it = items[Number(c.dataset.cp)]; try { await navigator.clipboard.writeText(dm(it)); c.textContent = "Copiada ✓"; } catch { c.textContent = "Segure e copie"; window.prompt("Copie a mensagem:", dm(it)); } setTimeout(() => { c.textContent = "Copiar mensagem"; }, 2000); }
      if (d) { const it = items[Number(d.dataset.dn)]; if (done[it.handle]) delete done[it.handle]; else done[it.handle] = Date.now(); save(); render(); }
    });
    $("igChips").addEventListener("click", ev => { const b = ev.target.closest("[data-kw]"); if (b) $("igKeyword").value = b.dataset.kw; });
    let nextRd = 0, lastSeg = "";
    const moreBtn = () => { let m = $("igMore"); if (!m) { m = document.createElement("button"); m.type = "button"; m.id = "igMore"; m.className = "btn"; m.style.cssText = "width:100%;margin:10px 0;background:linear-gradient(135deg,#8b5cf6,#6d28d9);color:#fff"; $("igList").after(m); m.addEventListener("click", () => $("igForm").requestSubmit()); } return m; };
    $("igForm").addEventListener("submit", async ev => {
      ev.preventDefault(); const b = $("igStart"); b.disabled = true; $("igError").textContent = "";
      const seg = $("igKeyword").value.trim(); let added = 0, fails = 0;
      if (seg.toLowerCase() !== lastSeg) { lastSeg = seg.toLowerCase(); nextRd = 0; }
      view = "novo";
      if (nextRd >= 6) nextRd = 0;
      const from = nextRd, to = Math.min(6, from + 3);
      try {
        for (let rd = from; rd < to; rd++) {
          b.textContent = "Procurando… parte " + (rd - from + 1) + " de " + (to - from) + " · " + items.length + " marcas";
          try {
            const out = await postJson("/api/whatsapp", { action: "discover-instagram", segment: seg, count: 30, round: rd, intl: $("igIntl").checked, exclude: [...items.map(x => x.handle), ...Object.keys(done)].slice(-150) });
            const fresh = (out.items || []).filter(x => !items.some(y => y.handle.toLowerCase() === x.handle.toLowerCase()));
            items = items.concat(fresh.map(x => ({ ...x, seg }))); added += fresh.length; saveItems(); render();
          } catch (e) { if (e instanceof LoginRequired) throw e; fails++; }
          nextRd = rd + 1;
        }
        const m = moreBtn(); m.hidden = nextRd >= 6; m.textContent = "➕ Buscar mais marcas (" + items.length + " até agora)";
        if (!added) $("igError").textContent = fails ? "A busca falhou agora. Tente de novo em instantes." : "Não achei marcas novas. Tente outro tipo de marca.";
        else $("igError").textContent = "";
      } catch (e) { if (!(e instanceof LoginRequired)) $("igError").textContent = e.message; }
      finally { b.disabled = false; b.textContent = "📸 Buscar no Instagram"; }
    });
  })();

  // Links externos sempre abrem em outra aba (assim o app nunca fica preso sem botão de voltar).
  document.addEventListener("click", ev => {
    const l = ev.target.closest && ev.target.closest("a[href]"); if (!l) return;
    let u; try { u = new URL(l.href, location.href); } catch { return; }
    if (u.origin !== location.origin && /^https?:$/.test(u.protocol)) { l.target = "_blank"; l.rel = "noopener noreferrer"; }
  }, true);
  // Botão "← Voltar ao início" em todas as telas que não são o início.
  (function () {
    const b = document.getElementById("backHome"); if (!b) return;
    b.addEventListener("click", () => { const t = document.querySelector('#tabs [data-tab="whatsapp"]'); if (t) t.click(); window.scrollTo(0, 0); });
    const upd = () => { const cur = document.querySelector("#tabs button.on"); b.hidden = !cur || cur.dataset.tab === "whatsapp"; };
    document.getElementById("tabs").addEventListener("click", () => setTimeout(upd, 0)); upd(); setInterval(upd, 700);
  })();

  // ===== Envio manual: revisar e mandar UMA empresa agora =====
  (function () {
    let cur = null;
    const layer = $("sendLayer");
    const close = () => { layer.hidden = true; cur = null; };
    $("sendClose").addEventListener("click", close); $("sendCancel").addEventListener("click", close);
    $("ugcJobs").addEventListener("click", async ev => {
      const b = ev.target.closest("button[data-sendone]"); if (!b) return;
      ev.preventDefault(); ev.stopPropagation();
      const jobEl = b.closest("[data-ujob]"), id = jobEl && jobEl.dataset.ujob, key = b.dataset.sendone;
      const lead = (leadCache.get(id) || []).find(l => l && S.leadKey(l) === key); if (!lead) return;
      cur = { id, key, lead, name: S.leadName(lead), batch: { id, name: ((leadCache.get("__names") || {})[id]) || "" } };
      $("sendTitle").textContent = "Mandar para " + cur.name; $("sendErr").textContent = ""; $("sendText").value = ""; $("sendText").disabled = true; $("sendGo").disabled = true;
      $("sendHow").textContent = "Escrevendo a mensagem…"; layer.hidden = false;
      try {
        const out = await postJson("/api/whatsapp", { action: "ugc-preview", lead });
        $("sendText").value = out.text; $("sendText").disabled = false; $("sendGo").disabled = false;
        $("sendHow").textContent = "Confira e, se quiser, mude o texto. Ao tocar em Mandar agora, sai pelo WhatsApp da Aline na hora" + (out.audio ? ", com o áudio dela antes" : "") + ". Conta no limite de " + ((app.wa && app.wa.dailyLimit) || 25) + " por dia.";
      } catch (e) { if (!(e instanceof LoginRequired)) { $("sendHow").textContent = ""; $("sendErr").textContent = e.message; } }
    }, true);
    $("sendGo").addEventListener("click", async () => {
      if (!cur) return; const b = $("sendGo"); b.disabled = true; b.textContent = "Mandando…"; $("sendErr").textContent = "";
      try {
        await postJson("/api/whatsapp", { action: "ugc-send-one", lead: cur.lead, text: $("sendText").value, batch: cur.batch });
        ugcUi.known[cur.key] = "Proposta enviada agora"; ugcUi.off.add(cur.key);
        const box = $("ul-" + cur.id); if (box) box.innerHTML = ugcRows(cur.id);
        close(); waRefresh();
      } catch (e) { if (!(e instanceof LoginRequired)) $("sendErr").textContent = e.message; }
      finally { b.disabled = false; b.textContent = "📤 Mandar agora"; }
    });
  })();

  // ===== Disparar mensagens: horário do dia, "Para enviar" e "Já enviadas" =====
  (function () {
    const opts = Array.from({ length: 25 }, (_, i) => '<option value="' + i + '">' + i + "h</option>").join("");
    $("sendFrom").innerHTML = opts; $("sendTo").innerHTML = opts; $("sendFrom").value = "9"; $("sendTo").value = "20";
    let touched = false; ["sendFrom", "sendTo"].forEach(id => $(id).addEventListener("change", () => { touched = true; }));
    window.__dispSync = w => {
      if (!touched && w && Number.isInteger(w.startHour) && Number.isInteger(w.endHour)) { $("sendFrom").value = String(w.startHour); $("sendTo").value = String(w.endHour); }
      const g = (w && w.minGap) || 900, lim = (w && w.dailyLimit) || 25;
      $("sendRule").textContent = "Até " + lim + " por dia, uma por vez, com " + Math.round(g / 60) + " a " + Math.round(g * 2 / 60) + " minutos entre elas, para o WhatsApp não bloquear." + (w && w.queue ? " Na fila agora: " + w.queue + "." : "");
      window.__dispW = w; dispRender();
    };
    let dispDay = "";
    const dayOf = t => { const d = new Date(t); return isNaN(d) ? "" : d.toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" }); };
    const hhmm = t => new Date(t).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });
    const shift = (d, n) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
    function dispRender() {
      const w = window.__dispW || {}, today = dayOf(Date.now()); if (!dispDay) dispDay = today;
      const all = (w.convs || []).filter(c => c.campaign === "ugc" && !String(c.key || "").startsWith("teste:")).map(c => ({ c, t: c.firstAt || c.updatedAt }));
      const rows = all.filter(x => dayOf(x.t) === dispDay).sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
      $("dispSentN").textContent = all.filter(x => dayOf(x.t) === today).length;
      const label = dispDay === today ? "Hoje" : dispDay === shift(today, -1) ? "Ontem" : dispDay.split("-").reverse().join("/");
      const nav = '<div class="daynav"><button type="button" data-dd="-1" aria-label="Dia anterior">‹</button><div><b>' + label + "</b><span>" + dispDay.split("-").reverse().join("/") + " · " + rows.length + ' enviada' + (rows.length === 1 ? "" : "s") + '</span></div><button type="button" data-dd="1" aria-label="Próximo dia"' + (dispDay >= today ? " disabled" : "") + ">›</button></div>";
      const tbl = rows.length ? '<div class="dtable"><div class="dhead"><span>Hora</span><span>Empresa</span><span>Situação</span></div>' + rows.map(({ c, t }) => '<div class="drow" data-open-conv="' + esc(c.key) + '"><span class="dh">' + esc(hhmm(t)) + '</span><span class="dn">' + esc(c.name || ("+" + c.number)) + '</span><span class="st ' + esc(c.status) + '">' + esc(c.status === "aguardando" ? "Sem resposta" : (CONV_STATUS[c.status] || c.status)) + "</span></div>").join("") + "</div>" : '<div class="muted" style="padding:12px 0">Nada enviado neste dia.</div>';
      $("dispEnv").innerHTML = nav + tbl;
    }
    $("dispEnv").addEventListener("click", ev => { const b = ev.target.closest("[data-dd]"); if (!b || b.disabled) return; ev.stopPropagation(); dispDay = shift(dispDay, Number(b.dataset.dd)); dispRender(); });
    $("dispTabs").addEventListener("click", ev => { const b = ev.target.closest("[data-dt]"); if (!b) return; document.querySelectorAll("#dispTabs button").forEach(x => x.classList.toggle("on", x === b)); $("dispPara").hidden = b.dataset.dt !== "para"; $("dispEnv").hidden = b.dataset.dt !== "enviadas"; });
  })();
  $("waPause").addEventListener("click", async () => {
    try { await postJson("/api/whatsapp", { action: app.wa.paused ? "resume" : "pause", hotel: app.mode === "hotel" }); await waRefresh(); }
    catch (e) { if (!(e instanceof LoginRequired)) $("waError").textContent = e.message; }
  });
  // O QR do WhatsApp expira em ~20 s: o painel pede um novo a cada 15 s
  // enquanto o chip não conecta. Clicar de novo reinicia na hora.
  let waConnectRun = 0;
  async function showQr() {
    const c = await postJson("/api/whatsapp", { action: "connect" });
    let h = '<div class="muted">No celular do chip: WhatsApp &gt; Aparelhos conectados &gt; Conectar um aparelho. O código se renova sozinho a cada 15 segundos.</div>';
    if (c.qr) h += '<img alt="QR code do WhatsApp" src="' + esc(c.qr) + '" style="width:260px;height:260px;background:#fff;border-radius:8px;margin-top:8px">';
    if (c.pairingCode) h += '<div style="margin-top:8px">Ou toque em "Conectar com número de telefone" e digite: <b style="font-size:20px;letter-spacing:.12em">' + esc(c.pairingCode) + "</b></div>";
    if (!c.qr && !c.pairingCode) h += '<div class="warn">A Evolution não devolveu QR code. Clique em "Conectar chip" de novo.</div>';
    $("waQr").innerHTML = h;
  }
  $("waConnect").addEventListener("click", async () => {
    if (app.wa.state === "open") return;
    $("waError").textContent = "";
    const run = ++waConnectRun;
    try {
      await showQr();
      // por até 3 minutos: confere a conexão a cada 5 s e renova o QR a cada 15 s
      for (let i = 1; i <= 36 && run === waConnectRun; i++) {
        await new Promise(r => setTimeout(r, 5000));
        if (run !== waConnectRun) return;
        await waRefresh();
        if (app.wa.state === "open") return;
        if (i % 3 === 0) await showQr();
      }
      if (run === waConnectRun) $("waQr").innerHTML = '<div class="muted">O QR code parou de se renovar. Clique em "Conectar chip" para gerar outro.</div>';
    } catch (e) {
      if (!(e instanceof LoginRequired)) $("waError").textContent = e.message;
    }
  });

  // ---------- abas ----------
  // ---------- modos: Hotéis | UGC da Aline ----------
  app.mode = "ugc";
  try { if (localStorage.getItem("hp_mode") === "hotel") app.mode = "hotel"; } catch {}
  function applyMode() {
    document.body.classList.toggle("mode-ugc", app.mode === "ugc");
    document.querySelectorAll("#modebar button").forEach(b => b.classList.toggle("on", b.dataset.mode === app.mode));
    $("modeSwitch").textContent = app.mode === "ugc" ? "🏨 Trocar para o app de hotéis" : "🎬 Voltar para o UGC da Aline";
    const cur = document.querySelector("#tabs button.on");
    if (!cur || cur.classList.contains(app.mode === "ugc" ? "only-hotel" : "only-ugc")) showTab("whatsapp");
    if (app.wa && app.wa.convs) { renderConvs(app.wa); waRefresh(); }
  }
  $("modebar").addEventListener("click", ev => { const b = ev.target.closest("button[data-mode]"); if (!b) return; app.mode = b.dataset.mode; try { localStorage.setItem("hp_mode", app.mode); } catch {} applyMode(); window.scrollTo(0, 0); });
  // Menu fechado no celular; o app de hotéis fica escondido dentro dele.
  $("menuBtn").addEventListener("click", () => { const s = document.querySelector(".side"); const o = s.classList.toggle("open"); $("menuBtn").setAttribute("aria-expanded", o ? "true" : "false"); $("menuBtn").textContent = o ? "✕ Fechar" : "☰ Menu"; });
  const closeMenu = () => { const s = document.querySelector(".side"); s.classList.remove("open"); $("menuBtn").textContent = "☰ Menu"; $("menuBtn").setAttribute("aria-expanded", "false"); };
  $("tabs").addEventListener("click", ev => { if (ev.target.closest("button[data-tab]")) closeMenu(); });
  $("modeSwitch").addEventListener("click", () => { app.mode = app.mode === "ugc" ? "hotel" : "ugc"; try { localStorage.setItem("hp_mode", app.mode); } catch {} applyMode(); closeMenu(); window.scrollTo(0, 0); });
  $("ugcChips").addEventListener("click", ev => { const b = ev.target.closest("button"); if (b) { $("ugcKeyword").value = b.dataset.kw || b.textContent; } });
  // Autocompletar cidade (lista oficial do IBGE, via servidor).
  (function () {
    let t = 0, last = "";
    const fill = async ev => {
      const q = ev.target.value.trim(); if (q.length < 2 || q === last || /,/.test(q)) return; last = q;
      clearTimeout(t); t = setTimeout(async () => {
        try { const out = await postJson("/api/whatsapp", { action: "cities", q }); $("cityList").innerHTML = (out.cities || []).map(c => '<option value="' + esc(c) + '">').join(""); } catch {}
      }, 200);
    };
    for (const id of ["ugcCity", "city"]) { const el = $(id); if (el) { el.addEventListener("input", fill); el.addEventListener("focus", () => { if (el.value.indexOf(",") > 0) { el.dataset.old = el.value; el.select(); } }); } }
  })();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
  $("ugcForm").addEventListener("submit", async ev => {
    ev.preventDefault(); $("ugcError").className = "error"; $("ugcError").textContent = ""; const btn = $("ugcStart"); btn.disabled = true; btn.textContent = "Buscando…";
    try {
      const j = await postJson("/api/mapreach", { action: "start", tag: "ugc", keyword: $("ugcKeyword").value, city: $("ugcCity").value, radius_km: 25, max_minutes: ({ 30: 6, 50: 9, 100: 15 })[$("ugcLimit").value] || 10, limit: Number($("ugcLimit").value) });
      $("ugcError").className = "muted"; $("ugcError").textContent = "Busca iniciada. Em uns 10 minutos as empresas aparecem em “Disparar mensagens”. Pode fechar o app.";
      await refresh(); for (const id of (j.ids || [j.id])) poll(id);
      if ($("ugcHot").checked) discoverOnline($("ugcKeyword").value, Number($("ugcLimit").value), true).catch(() => {});
      if ($("ugcOnline").checked) discoverOnline($("ugcKeyword").value, Number($("ugcLimit").value)).catch(() => {});
    } catch (e) { if (!(e instanceof LoginRequired)) $("ugcError").textContent = e.message; }
    finally { btn.disabled = false; btn.textContent = "Buscar empresas"; }
  });
  // Em segundo plano: lê o site de cada empresa da lista e marca quem já trabalha com criadores/UGC.
  async function ugcScan(id) {
    if (ugcUi.scanned.has(id)) return; ugcUi.scanned.add(id);
    const todo = (leadCache.get(id) || []).filter(l => l && S.safeUrl(l.website) && !l.ugcSignal && !ugcUi.whys[S.leadKey(l)]);
    for (let i = 0; i < todo.length; i += 8) {
      const chunk = todo.slice(i, i + 8);
      try {
        const out = await postJson("/api/whatsapp", { action: "ugc-signals", urls: chunk.map(l => S.safeUrl(l.website)) });
        for (const l of chunk) { const sg = out.signals && out.signals[S.safeUrl(l.website)]; if (sg) ugcUi.hot[S.leadKey(l)] = sg; }
        const box = $("ul-" + id); if (box) { const sc = box.scrollTop; box.innerHTML = ugcRows(id); const q = document.querySelector('[data-ugcqueue="' + id + '"]'); if (q) q.textContent = "📤 Mandar proposta para " + todayN(id) + " empresas"; }
      } catch (e) { if (e instanceof LoginRequired) return; }
    }
  }
  function ugcSegment(id) {
    if (ugcUi.seg[id]) return ugcUi.seg[id];
    const j = (ugcUi.jobsAll || []).find(x => String(x.id) === String(id));
    return String((j && j.name) || "").replace(/^UGC · /, "").split(" — ")[0];
  }
  // Procura lojas online do segmento (IA + web), lê o WhatsApp de cada site e monta uma lista pronta.
  async function discoverOnline(keyword, limit, hot) {
    limit = [30, 50, 100].includes(limit) ? limit : 30;
    const seg = String(keyword || "").split(",").map(x => x.trim()).filter(Boolean).slice(0, 3).join(", ");
    const id = "imp-" + Date.now(), name = "UGC · " + (hot ? "🔥 Marcas que já usam UGC: " : "Lojas online: ") + seg + " — " + new Date().toLocaleDateString("pt-BR") + " (até " + limit + ")";
    const job = { id, name, status: "running", summary: { places: 0 } };
    ugcUi.seg[id] = seg; ugcUi.limits[id] = limit; ugcUi.imports.unshift(job); renderUgcJobs(ugcUi.jobsAll || []);
    const fail = m => { job.status = "failed"; job.name = name + " (" + m + ")"; renderUgcJobs(ugcUi.jobsAll || []); };
    const leads = [], tried = [], got = new Set(), whyHost = {}, hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
    // Cada rodada pede novas lojas à IA e lê o contato dos sites; para quando bater o limite (ou ao fim de 4 rodadas).
    for (let round = 0; round < 4 && leads.length < limit; round++) {
      let urls;
      try {
        const o = await postJson("/api/whatsapp", { action: hot ? "discover-ugc-brands" : "discover-online", segment: seg, count: Math.min(hot ? 40 : 50, Math.ceil((limit - leads.length) * 1.8)), exclude: tried.slice(-60) });
        if (hot) { urls = (o.items || []).map(x => x.url); for (const x of o.items || []) whyHost[hostOf(x.url)] = x.why || "procura ou usa criadores UGC"; } else urls = o.urls || [];
      }
      catch (e) { if (e instanceof LoginRequired) return; if (!leads.length) return fail(e.message); break; }
      urls = urls.filter(u => !tried.includes(u)); if (!urls.length) break; tried.push(...urls);
      for (let i = 0; i < urls.length && leads.length < limit; i += 8) {
        try { const out = await postJson("/api/whatsapp", { action: "import-sites", text: urls.slice(i, i + 8).join("\n") });
          for (const l of out.leads) { const t = S.whatsappTarget(l); if (t && !got.has(t.number) && leads.length < limit) { got.add(t.number); leads.push(l); if (hot) ugcUi.whys[S.leadKey(l)] = whyHost[hostOf(l.website)] || "procura ou usa criadores UGC"; } } } catch (e) { if (e instanceof LoginRequired) return; }
        leadCache.set(id, leads.slice()); job.summary = { places: leads.length }; renderUgcJobs(ugcUi.jobsAll || []);
      }
    }
    if (!leads.length) return fail("nenhuma com WhatsApp no site");
    job.status = "completed"; ugcUi.open.add(id);
    await ugcLoad(id); renderUgcJobs(ugcUi.jobsAll || []); ugcScan(id);
  }
  function ugcLimitOf(id) {
    if (ugcUi.limits[id]) return ugcUi.limits[id];
    const j = (ugcUi.jobsAll || []).find(x => String(x.id) === String(id)), m = String((j && j.name) || "").match(/\(até (\d+)\)/);
    return m ? Number(m[1]) : 0;
  }
  async function ugcLoad(id, force) {
    const imp = String(id).startsWith("imp-");
    if (!imp && (force || !leadCache.has(id))) { const data = await api("/api/mapreach?id=" + encodeURIComponent(id) + "&download=json"); leadCache.set(id, Array.isArray(data) ? data : (data.leads || data.results || [])); }
    if (!ugcUi.seen.has(id)) {
      ugcUi.seen.add(id);
      // Limite pedido (30/50/100): fica com as que têm WhatsApp primeiro.
      const lim = ugcLimitOf(id);
      if (lim) {
        const okL = [], noL = [];
        for (const l of leadCache.get(id) || []) { if (!l || !S.leadName(l)) continue; (S.whatsappTarget(l) ? okL : noL).push(l); }
        leadCache.set(id, okL.slice(0, lim).concat(noL.slice(0, Math.max(0, lim - Math.min(okL.length, lim)))));
      }
      const cand = (leadCache.get(id) || []).filter(l => l && S.leadName(l) && S.whatsappTarget(l));
      // Cruzamento: repetidas (mesmo WhatsApp em várias empresas ou listas) e quem já recebeu proposta.
      const first = new Map();
      for (const [jid, arr] of leadCache) { if (jid === id) continue; if (!ugcUi.seen.has(jid)) continue; for (const l of arr || []) { const t = l && S.whatsappTarget(l); if (t && !first.has(t.number)) first.set(t.number, true); } }
      try {
        const nums = cand.map(l => S.whatsappTarget(l).number);
        const out = await postJson("/api/whatsapp", { action: "ugc-check", numbers: nums });
        for (const l of cand) { const k = out.known && out.known[S.whatsappTarget(l).number]; if (k) ugcUi.known[S.leadKey(l)] = k; }
      } catch (e) { if (e instanceof LoginRequired) throw e; }
      const seenNum = new Set();
      for (const l of cand) { const n = S.whatsappTarget(l).number, k = S.leadKey(l); if (seenNum.has(n) || first.has(n)) { if (!ugcUi.known[k]) ugcUi.known[k] = "repetida em outra lista"; } seenNum.add(n); }
      try {
        const out = await postJson("/api/whatsapp", { action: "ugc-classify", segment: ugcSegment(id), leads: cand.slice(0, 120).map(l => ({ name: S.leadName(l), category: l.category || "", website: l.website || "", description: l.description || "" })) });
        for (const it of (out.items || [])) { const l = cand[it.i]; if (l) ugcUi.fit[S.leadKey(l)] = { fit: it.fit, why: it.why }; }
      } catch (e) { if (e instanceof LoginRequired) throw e; }
      for (const l of cand) { const k = S.leadKey(l), f = ugcUi.fit[k]; if ((f && !f.fit) || ugcUi.known[k]) ugcUi.off.add(k); }
      // Só as 25 melhores (com 🔥 primeiro) já vêm marcadas; as demais ficam desmarcadas para outro dia.
      ugcSelected(id).slice(dayLimit()).forEach(l => ugcUi.off.add(S.leadKey(l)));
    }
    return leadCache.get(id);
  }
  function renderBatches(w) {
    const box = $("batchList"); if (!box) return;
    const map = {};
    for (const q of (w.queueBatches || [])) map[q.id] = { id: q.id, name: q.name, queue: q.n, sent: 0, replied: 0, hot: 0 };
    for (const c of (w.convs || [])) {
      if (c.campaign !== "ugc" || !c.batch) continue;
      const m = map[c.batch.id] || (map[c.batch.id] = { id: c.batch.id, name: c.batch.name, queue: 0, sent: 0, replied: 0, hot: 0 });
      m.sent++;
      const g = convGroup(c);
      if (g === "interessados") { m.hot++; m.replied++; } else if (g === "responderam") m.replied++;
    }
    const list = Object.values(map);
    if (!list.length) { box.className = "muted"; box.textContent = "Nenhuma campanha ainda. Faça uma busca em “Buscar empresas”."; return; }
    box.className = "";
    const ug = (w.convs || []).filter(c => c.campaign === "ugc"), tot = { sent: list.reduce((a, m) => a + m.sent, 0), replied: list.reduce((a, m) => a + m.replied, 0), hot: list.reduce((a, m) => a + m.hot, 0), close: ug.filter(c => c.status === "pronto_para_fechar").length, stuck: ug.filter(c => c.status === "precisa_humano").length };
    const pc = (a, b) => b ? Math.round(100 * a / b) + "%" : "0%";
    const bar = (label, n, base, cls) => '<div class="frow"><span>' + label + '</span><div class="bbar"><i class="' + cls + '" style="width:' + (base ? Math.max(n ? 4 : 0, Math.round(100 * n / base)) : 0) + '%"></i></div><b>' + n + "</b></div>";
    let tip = "";
    if (tot.sent >= 10 && tot.replied / tot.sent < 0.1) tip = "Poucas respostas até agora. Teste outro segmento ou deixe as marcas 🔥 que já usam UGC em primeiro lugar.";
    else if (tot.replied >= 3 && tot.hot / tot.replied < 0.3) tip = "Muita gente responde mas poucos querem conversar. Veja as conversas e use \"Gerar proposta e roteiros\" nas mais promissoras.";
    else if (tot.close) tip = "🔥 Tem " + tot.close + " empresa(s) pronta(s) para fechar. Chame agora!";
    else if (tot.stuck) tip = "Tem " + tot.stuck + " conversa(s) esperando você. Responder rápido faz diferença.";
    const funnel = tot.sent ? '<div class="batch"><b>Funil de vendas</b>' + bar("Propostas enviadas", tot.sent, tot.sent, "") + bar("Responderam (" + pc(tot.replied, tot.sent) + ")", tot.replied, tot.sent, "") + bar("Querem conversar (" + pc(tot.hot, tot.replied) + " das que responderam)", tot.hot, tot.sent, "hotbar") + bar("Prontas para fechar", tot.close, tot.sent, "hotbar") + (tip ? '<div class="muted" style="margin-top:8px"><b>Dica:</b> ' + tip + "</div>" : "") + "</div>" : "";
    box.innerHTML = funnel + list.sort((a, b) => b.queue - a.queue || b.sent - a.sent).map(m => {
      const total = m.sent + m.queue, pct = total ? Math.round(100 * m.sent / total) : 0, noReply = Math.max(0, m.sent - m.replied);
      const state = m.queue ? "Enviando: faltam " + m.queue : "Todas enviadas";
      return '<div class="batch"><b>' + esc(ugcTitle(m.name || "Campanha")) + '</b><div class="muted">' + state + " · enviadas " + m.sent + " de " + total + '</div><div class="bbar"><i style="width:' + pct + '%"></i></div>' +
        '<div class="bchips"><span class="hot">🔥 ' + m.hot + ' querem conversar</span><span class="ok">💬 ' + m.replied + ' responderam</span><span>⏳ ' + noReply + ' sem resposta</span><span>🕓 ' + m.queue + ' na fila</span></div></div>';
    }).join("");
  }
  $("ugcImportBtn").addEventListener("click", async () => {
    const btn = $("ugcImportBtn"), msg = $("ugcImportMsg"); btn.disabled = true; msg.textContent = "Lendo os sites…";
    try {
      const out = await postJson("/api/whatsapp", { action: "import-sites", text: $("ugcSites").value });
      if (!out.leads.length) { msg.textContent = "Não achei WhatsApp publicado nesses sites. Tente outros ou procure o contato no Instagram."; return; }
      const id = "imp-" + Date.now(); ugcUi.seg[id] = "lojas online";
      leadCache.set(id, out.leads); ugcUi.open.add(id);
      ugcUi.imports.unshift({ id, name: "UGC · Lojas online (lista de sites) — " + new Date().toLocaleDateString("pt-BR"), status: "completed", summary: { places: out.leads.length } });
      await ugcLoad(id); renderUgcJobs([]);
      msg.textContent = out.leads.length + " lojas com WhatsApp." + (out.noContact.length ? " " + out.noContact.length + " sem WhatsApp no site ficaram de fora." : "");
    } catch (e) { if (!(e instanceof LoginRequired)) msg.textContent = e.message; } finally { btn.disabled = false; }
  });
  $("ugcJobs").addEventListener("change", ev => {
    const c = ev.target.closest("input[data-ugckey]"); if (!c) return;
    if (c.checked) ugcUi.off.delete(c.dataset.ugckey); else ugcUi.off.add(c.dataset.ugckey);
    const job = c.closest("[data-ujob]"); const q = job && job.querySelector("[data-ugcqueue]");
    if (q) q.textContent = "📤 Mandar proposta para " + todayN(job.dataset.ujob) + " empresas";
    const cnt = job.querySelector(".ucount"); if (cnt) cnt.textContent = ugcCount(job.dataset.ujob);
  });
  $("ugcJobs").addEventListener("click", async ev => {
    const v = ev.target.closest("button[data-ugcview]");
    if (v) {
      const id = v.dataset.ugcview;
      if (ugcUi.open.has(id)) ugcUi.open.delete(id); else { ugcUi.open.add(id); try { await ugcLoad(id, true); } catch (e) { ugcUi.open.delete(id); if (!(e instanceof LoginRequired)) alert(e.message); } }
      refresh(); return;
    }
    const b = ev.target.closest("button[data-ugcqueue]"); if (!b) return; const id = b.dataset.ugcqueue;
    try {
      await ugcLoad(id, true);
      const chosen = (ugcUi.open.has(id) ? ugcSelected(id) : (leadCache.get(id) || [])).slice(0, dayLimit());
      if (!chosen.length) { alert("Nenhuma empresa selecionada."); return; }
      const from = Number($("sendFrom").value), to = Number($("sendTo").value);
      if (!(to > from)) { alert("O horário de envio precisa terminar depois de começar. Ajuste em “Horário de hoje”."); return; }
      if (!confirm("Mandar a sua proposta para " + chosen.length + " empresas hoje, das " + from + "h às " + to + "h?\n\nO app manda uma por vez, com um intervalo entre elas, um áudio na sua voz e depois o texto. Só vão as empresas que você marcou: nada sai sozinho depois. Quando alguém responder, aparece no Início.")) return;
      await postJson("/api/whatsapp", { action: "cfg-set", startHour: from, endHour: to });
      b.disabled = true;
      const jobName = ((leadCache.get("__names") || {})[id]) || ""; const out = await postJson("/api/whatsapp", { action: "queue-add", leads: chosen, campaign: "ugc", batch: { id, name: b.dataset.name || jobName } });
      if (out.added && app.wa && app.wa.paused) { try { await postJson("/api/whatsapp", { action: "resume" }); } catch {} }
      alert("Pronto! " + out.added + " empresas entraram na fila e vão receber a proposta aos poucos." + (out.skipped.jaContatado + out.skipped.jaEnviado ? "\n" + (out.skipped.jaContatado + out.skipped.jaEnviado) + " já tinham recebido antes e ficaram de fora." : ""));
      b.disabled = false; showTab("whatsapp"); waRefresh();
    } catch (e) { b.disabled = false; if (!(e instanceof LoginRequired)) alert(e.message); }
  });
  function showTab(name) {
    document.querySelectorAll("#tabs button").forEach(b => b.classList.toggle("on", b.dataset.tab === name));
    document.querySelectorAll("[data-pane]").forEach(p => p.classList.toggle("on", p.dataset.pane === name));
    const titles = { disparo: ["Disparar mensagens", "Escolha as empresas e o horário, e mande."], igbusca: ["Instagram", "Marcas que já usam UGC, com o perfil de cada uma."], ugcbusca: ["Buscar empresas", "Ache empresas e mande a proposta de vídeos UGC."], whatsapp: ["Início", "Disparos, conversas e quem precisa de vocês agora."], lugares: ["Lugares", "Hotéis e pousadas encontrados, com WhatsApp e Instagram."], busca: ["Nova busca", "Procure hospedagens numa cidade ou região."], condicoes: ["Configurações", "Condições da permuta e chip do WhatsApp."] };
    const t = titles[name] || ["", ""];
    $("pageTitle").textContent = t[0]; $("pageSub").textContent = t[1];
    try { localStorage.setItem("hp_tab", name); } catch {}
    if (name === "lugares") loadPlaces(false);
  }
  try { if (window.innerWidth <= 900) $("filtersBox").open = false; } catch {}
  $("tabs").addEventListener("click", ev => { const b = ev.target.closest("button[data-tab]"); if (b) showTab(b.dataset.tab); });

  // ---------- lugares (todas as buscas juntas) ----------
  const places = { list: [], byKey: new Map(), jobs: [], loading: false, loadedAt: 0, page: 0, perPage: 50, open: null };
  function ufOf(lead) {
    if (lead.state && /^[A-Z]{2}$/.test(lead.state)) return lead.state;
    const m = String(lead.address || "").match(/\b([A-Z]{2}),\s*\d{5}-?\d{3}/) || String(lead.address || "").match(/-\s*([A-Z]{2})\s*(,|$)/);
    return m ? m[1] : "";
  }
  function fillSelect(id, values, allLabel) {
    const sel = $(id), cur = sel.value;
    sel.innerHTML = '<option value="">' + allLabel + "</option>" + values.map(([v, n]) => '<option value="' + esc(v) + '">' + esc(v) + " (" + n + ")</option>").join("");
    sel.value = values.some(([v]) => v === cur) ? cur : "";
  }
  function refreshFilterOptions() {
    const count = (fn, list) => { const m = new Map(); for (const p of list) { const v = fn(p.lead); if (v) m.set(v, (m.get(v) || 0) + 1); } return [...m].sort((a, b) => a[0].localeCompare(b[0], "pt-BR")); };
    fillSelect("fUf", count(ufOf, places.list), "Todos os estados");
    const uf = $("fUf").value;
    fillSelect("fCity", count(cityOf, uf ? places.list.filter(p => ufOf(p.lead) === uf) : places.list), "Todas as cidades");
  }
  function cityOf(lead) {
    if (lead.city) return lead.city;
    const m = String(lead.address || "").match(/,\s*([^,]+?)\s*-\s*[A-Z]{2}\b/);
    return m ? m[1] : "";
  }
  async function loadPlaces(force) {
    if (places.loading || (!force && Date.now() - places.loadedAt < 60000 && places.list.length)) { renderPlaces(); return; }
    places.loading = true;
    try {
      const data = await api("/api/mapreach");
      const jobs = (Array.isArray(data) ? data : (data.jobs || [])).filter(j => !isUgcJob(j));
      places.jobs = jobs;
      const sel = $("fJob"), cur = sel.value;
      sel.innerHTML = '<option value="">Todas as buscas</option>' + jobs.map(j => '<option value="' + esc(j.id) + '">' + esc(j.name || j.id) + " (" + Number((j.summary || {}).places || 0) + ")</option>").join("");
      sel.value = cur;
      const queue = jobs.filter(j => Number((j.summary || {}).places || 0) > 0);
      for (let i = 0; i < queue.length; i += 4) {
        await Promise.all(queue.slice(i, i + 4).map(async j => {
          if (!force && leadCache.has(String(j.id)) && j.status !== "running") return;
          try {
            const d = await api("/api/mapreach?id=" + encodeURIComponent(j.id) + "&download=json");
            leadCache.set(String(j.id), Array.isArray(d) ? d : (d.leads || d.results || []));
          } catch {}
        }));
      }
      places.byKey = new Map();
      for (const j of jobs) {
        for (const lead of leadCache.get(String(j.id)) || []) {
          const key = S.leadKey(lead);
          const hit = places.byKey.get(key);
          if (hit) hit.jobs.add(String(j.id));
          else places.byKey.set(key, { key, lead, jobs: new Set([String(j.id)]) });
        }
      }
      places.list = [...places.byKey.values()];
      refreshFilterOptions();
      places.loadedAt = Date.now();
    } catch (e) {
      if (!(e instanceof LoginRequired)) $("placesBody").innerHTML = '<tr><td colspan="6" class="error">' + esc(e.message) + "</td></tr>";
    } finally {
      places.loading = false;
    }
    renderPlaces();
  }
  function filteredPlaces() {
    const q = $("fText").value.trim().toLowerCase();
    const job = $("fJob").value, waf = $("fWa").value, stf = $("fState").value;
    const uf = $("fUf").value, city = $("fCity").value, type = $("fType").value, igf = $("fIg").value;
    const resp = $("fResp").value, temp = $("fTemp").value;
    return places.list.filter(p => {
      const l = p.lead, st = (app.contacts[p.key] || {}).state || "nao_abordado";
      if (job && !p.jobs.has(job)) return false;
      const wa = S.whatsappTarget(l);
      if (waf === "cel" && !(wa && !wa.landline)) return false;
      if (waf === "tel" && !wa) return false;
      if (waf === "sem" && wa) return false;
      if (uf && ufOf(l) !== uf) return false;
      if (city && cityOf(l) !== city) return false;
      if (type && S.lodgingType((l.category || "") + " " + S.leadName(l)) !== type) return false;
      const ig = S.instagramProfile(l);
      if (igf === "com" && !ig) return false;
      if (igf === "sem" && ig) return false;
      if (stf === "fila" && !(app.queued && app.queued.has(p.key))) return false;
      const rec = app.contacts[p.key] || {};
      if (resp === "sim" && !rec.respondeu) return false;
      if (resp === "nao" && (rec.respondeu || !S.CONTACTED_STATES.includes(st))) return false;
      if (temp && rec.temperatura !== temp) return false;
      if (stf === "novo" && S.CONTACTED_STATES.includes(st)) return false;
      if (stf === "contatado" && !S.CONTACTED_STATES.includes(st)) return false;
      if (stf === "quente" && !["respondeu", "interessado"].includes(st)) return false;
      if (q && !(S.leadName(l) + " " + (l.address || "") + " " + (l.category || "")).toLowerCase().includes(q)) return false;
      return true;
    });
  }
  function renderPlaces() {
    const all = places.list;
    $("pTotal").textContent = all.length;
    $("pWa").textContent = all.filter(p => { const w = S.whatsappTarget(p.lead); return w && !w.landline; }).length;
    $("pDone").textContent = all.filter(p => S.CONTACTED_STATES.includes((app.contacts[p.key] || {}).state)).length;
    const list = filteredPlaces();
    $("pCount").textContent = list.length + " lugares no filtro";
    if (!list.length) {
      $("placesBody").innerHTML = '<tr><td colspan="6" class="muted">' + (places.loading ? "Carregando lugares…" : all.length ? "Nenhum lugar com esse filtro." : "Nenhum lugar ainda. Faça uma busca na aba \"Nova busca\".") + "</td></tr>";
      $("placesPager").innerHTML = "";
      return;
    }
    const label = id => id === "na_fila" ? "Na fila do disparo" : ((S.CONTACT_STATES.find(s => s.id === id) || {}).label || id);
    const pages = Math.max(1, Math.ceil(list.length / places.perPage));
    if (places.page >= pages) places.page = pages - 1;
    const start = places.page * places.perPage;
    $("placesBody").innerHTML = list.slice(start, start + places.perPage).map(p => {
      const l = p.lead, wa = S.whatsappTarget(l), ig = S.instagramProfile(l);
      let st = (app.contacts[p.key] || {}).state || "nao_abordado";
      if (app.queued && app.queued.has(p.key) && !S.CONTACTED_STATES.includes(st)) st = "na_fila";
      const waCell = wa ? '<a href="https://wa.me/' + esc(wa.number) + '" target="_blank" rel="noopener noreferrer">+' + esc(wa.number) + "</a>" + (wa.landline ? '<span class="tag">fixo (pode não ter WhatsApp)</span>' : "") : '<span class="muted">—</span>';
      const igCell = ig ? '<a href="' + esc(ig.url) + '" target="_blank" rel="noopener noreferrer">@' + esc(ig.handle) + "</a>" : '<span class="muted">—</span>';
      const tempv = (app.contacts[p.key] || {}).temperatura;
      const tempCell = tempv ? ({ quente: "🔥 quente", morno: "🌤 morno", frio: "❄️ frio" }[tempv] || tempv) : '<span class="muted nochance">—</span>';
      let row = '<tr class="row" data-place="' + esc(p.key) + '"><td><b>' + esc(S.leadName(l)) + '</b><span class="tag">' + esc(l.category || "") + '</span></td><td class="hide-m">' + esc(cityOf(l)) + '</td><td class="wa">' + waCell + '</td><td class="hide-m">' + igCell + '</td><td><span class="st ' + esc(st) + '">' + esc(label(st)) + "</span></td><td>" + tempCell + "</td></tr>";
      if (places.open === p.key) row += '<tr><td colspan="6" class="detail" id="placeDetail">' + leadCard(l) + "</td></tr>";
      return row;
    }).join("");
    $("placesPager").innerHTML = pages > 1 ? '<button data-page="' + (places.page - 1) + '"' + (places.page ? "" : " disabled") + '>‹ Anterior</button><span class="muted">Página ' + (places.page + 1) + " de " + pages + " · " + (start + 1) + "–" + Math.min(list.length, start + places.perPage) + " de " + list.length + '</span><button data-page="' + (places.page + 1) + '"' + (places.page + 1 < pages ? "" : " disabled") + ">Próxima ›</button>" : "";
  }
  $("placesBody").addEventListener("click", ev => {
    if (ev.target.closest("a")) return;
    const tr = ev.target.closest("tr.row");
    if (!tr) return;
    places.open = places.open === tr.dataset.place ? null : tr.dataset.place;
    renderPlaces();
  });
  ["fText", "fJob", "fWa", "fState", "fUf", "fCity", "fType", "fIg", "fResp", "fTemp"].forEach(id => $(id).addEventListener(id === "fText" ? "input" : "change", () => {
    if (id === "fUf") refreshFilterOptions();
    places.page = 0; places.open = null; renderPlaces();
  }));
  $("fClear").addEventListener("click", () => {
    for (const id of ["fText", "fJob", "fState", "fUf", "fCity", "fType", "fIg", "fResp", "fTemp"]) $(id).value = "";
    $("fWa").value = "";
    refreshFilterOptions(); places.page = 0; places.open = null; renderPlaces();
  });
  $("placesPager").addEventListener("click", ev => { const b = ev.target.closest("button[data-page]"); if (!b || b.disabled) return; places.page = Number(b.dataset.page); places.open = null; renderPlaces(); document.querySelector('[data-pane="lugares"]').scrollIntoView({ behavior: "smooth" }); });
  $("placesReload").addEventListener("click", () => loadPlaces(true));
  $("queueFiltered").addEventListener("click", async () => {
    const list = filteredPlaces().map(p => p.lead);
    if (!list.length) return alert("Nenhum lugar no filtro.");
    const camp = campaignNow();
    if (camp === "hotel" && !termsReady()) { alert("Confirme as condições da permuta antes do disparo."); return; }
    const w = app.wa || {};
    if (camp === "ugc" ? !confirm("Colocar " + list.length + " lugares na fila da campanha UGC?\n\n" + UGC_NOTE) : !confirm("Colocar " + list.length + " lugares na fila do disparo automático?\n\nO sistema manda sozinho, um por vez: até " + (w.dailyLimit || "?") + " por dia, das " + (w.startHour ?? 8) + "h às " + (w.endHour ?? 19) + "h, com intervalo aleatório. Cada mensagem é escrita pela IA para o lugar, com o áudio da Aline. Quem já foi contatado ou não tem telefone fica de fora.")) return;
    try {
      const out = await postJson("/api/whatsapp", { action: "queue-add", leads: list, campaign: camp });
      alert(out.added + " lugares entraram na fila (" + out.queue + " no total).\nFicaram de fora: " + out.skipped.semTelefone + " sem telefone, " + out.skipped.jaContatado + " já contatados, " + out.skipped.jaEnviado + " já receberam" + (out.already ? ", " + out.already + " já estavam na fila" : "") + ".");
      waRefresh();
    } catch (e) { if (!(e instanceof LoginRequired)) alert(e.message); }
  });

  // ---------- início ----------
  let timer = null;
  async function boot() {
    try {
      const s = await fetch("/api/login").then(r => r.json());
      if (!s.configured) { showLogin("Senha do painel não configurada. Defina PROSPECTOR_PASSWORD na Vercel."); $("loginBtn").disabled = true; return; }
      if (!s.authenticated) { showLogin(); return; }
      await loadState();
      renderTermsForm();
      updateContactedMetric();
      let tab = "whatsapp";
      try { tab = localStorage.getItem("hp_tab") || "whatsapp"; } catch {}
      showTab(document.querySelector('[data-pane="' + tab + '"]') ? tab : "whatsapp");
      applyMode();
      await Promise.all([health(), refresh(), waRefresh()]);
      loadPlaces(false).then(() => app.wa && renderConvs(app.wa)).catch(() => {});
      if (!timer) timer = setInterval(() => { health(); refresh(); waRefresh(); }, 15000);
    } catch (e) {
      if (!(e instanceof LoginRequired)) $("jobs").textContent = e.message;
    }
  }
  boot();
})();
