// Recebe da Evolution API as mensagens que chegam no chip e responde
// automaticamente os hotéis que nós contatamos. Mensagens de qualquer outro
// número são ignoradas. Endereço protegido por um segredo na URL.
const store = require("../lib/store.js");
const evo = require("../lib/evolution.js");
const agent = require("../lib/agent.js");
const voice = require("../lib/voice.js");
const shared = require("../shared.js");
const { readJsonBody } = require("../lib/http.js");
const crypto = require("crypto");

function safeEqual(a, b) {
  const x = Buffer.from(String(a || "")), y = Buffer.from(String(b || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function replyHoursOk(now = new Date()) {
  const [h0, h1] = String(process.env.WA_REPLY_HOURS || "0-24").split("-").map(Number);
  const h = Number(now.toLocaleString("en-US", { timeZone: "America/Sao_Paulo", hour: "numeric", hourCycle: "h23" }));
  return h >= (Number.isInteger(h0) ? h0 : 0) && h < (Number.isInteger(h1) ? h1 : 24);
}

function extract(item) {
  const key = item.key || {};
  const jid = String(key.remoteJid || "");
  if (!jid || jid.endsWith("@g.us") || jid === "status@broadcast" || jid.endsWith("@newsletter")) return null;
  // Contas com identificador oculto (@lid) trazem o telefone em outro campo.
  const phoneJid = jid.endsWith("@lid") ? String(key.remoteJidAlt || key.senderPn || item.senderPn || "") : jid;
  const number = phoneJid.split("@")[0].replace(/\D/g, "");
  const m = item.message || {};
  const text = m.conversation || (m.extendedTextMessage && m.extendedTextMessage.text) ||
    (m.imageMessage && m.imageMessage.caption) || (m.videoMessage && m.videoMessage.caption) || "";
  const kind = text ? "texto" : (m.audioMessage ? "áudio" : m.imageMessage ? "imagem" : m.videoMessage ? "vídeo" : m.documentMessage ? "documento" : m.stickerMessage ? "figurinha" : "outro");
  return { id: String(key.id || ""), fromMe: Boolean(key.fromMe), number, text: String(text).slice(0, 4000), kind, pushName: String(item.pushName || "").slice(0, 80) };
}

async function updateContact(key, conv, state) {
  const prev = (await store.getContact(key)) || {};
  if (prev.state === state && !conv) return;
  const at = new Date().toISOString();
  const record = { ...prev, updatedAt: at };
  if (state && prev.state !== state && !(prev.state === "interessado" && state === "respondeu")) {
    record.state = state;
    record.history = (prev.history || []).concat({ state, at, via: "atendimento" }).slice(-30);
  }
  if (conv) {
    record.conversa = conv.resumo || ""; record.proximoPasso = conv.proximo || "";
    if (conv.temperatura) record.temperatura = conv.temperatura;
    if (conv.decisor) record.decisor = conv.decisor;
    if (conv.messages && conv.messages.some(m => m.from === "hotel")) record.respondeu = true;
  }
  await store.setContact(key, record);
}

// Avisa a equipe no WhatsApp pessoal (WA_NOTIFY_NUMBER) quando um hotel
// está pronto para fechar ou precisa de alguém.
function notifyNumber() {
  return String(process.env.WA_NOTIFY_NUMBER || "").replace(/\D/g, "");
}
async function notifyTeam(conv, status) {
  const to = notifyNumber();
  if (!to) return;
  const title = status === "pronto_para_fechar" ? "🔔 PRONTO PARA FECHAR" : "🔔 PRECISA DE VOCÊ";
  const text = title + ": " + (conv.name || "hotel") + (conv.number ? " (+" + conv.number + ")" : "") +
    (conv.resumo ? "\n\n" + conv.resumo : "") + (conv.decisor ? "\nQuem decide: " + conv.decisor : "") +
    (conv.proximo ? "\nPróximo passo: " + conv.proximo : "") + "\n\nAssuma pelo WhatsApp do chip. A IA saiu da conversa.";
  // No máximo 1 aviso por número e 4 por dia, só das 8h às 21h, pra não encher o WhatsApp do chefe.
  try {
    const st = await store.wa.refillState();
    const dia = require("../lib/sender.js").today();
    const av = st.avisosTeam && st.avisosTeam.dia === dia ? st.avisosTeam : { dia, n: 0, nums: [] };
    const todos = st.avisadosNums || [];
    const num = String(conv.number || "");
    const hora = Number(new Intl.DateTimeFormat("pt-BR", { hour: "numeric", hour12: false, timeZone: "America/Sao_Paulo" }).format(new Date()));
    if (num && todos.includes(num)) return;
    if (av.n >= 4 || hora < 8 || hora >= 21) return;
    const id = await evo.sendText(to, text, 1000); await store.wa.markOurs(id);
    await store.wa.setRefillState({ ...(await store.wa.refillState()), avisosTeam: { dia, n: av.n + 1, nums: [...av.nums, num] }, avisadosNums: [...todos, num].slice(-500) });
  } catch {}
}

// Pede a resposta à IA, envia e atualiza a conversa (usado no webhook e no "responder agora").
async function replyWithAI(key, conv, msg) {
    // Robô/menu automático do hotel: não gasta IA. Pede o atendente (ou escolhe a opção do menu).
    // Na 3ª resposta de robô seguida, para e espera uma pessoa responder.
    const robo = require("../lib/robo.js");
    if (!msg.transcribed && robo.pareceRobo(msg.text)) {
      conv.robo = (conv.robo || 0) + 1;
      const opc = robo.opcaoAtendente(msg.text);
      let txt = "";
      if (conv.robo === 1) txt = opc || "Oi! Gostaria de falar com um atendente ou com o responsável pelo hotel, por favor.";
      else if (conv.robo === 2) txt = opc || "Atendente, por favor. Gostaria de falar com o responsável pelo hotel.";
      if (txt) {
        const id = await evo.sendText(conv.number || msg.number, txt, 2500 + Math.floor(Math.random() * 3000));
        await store.wa.markOurs(id);
        conv.messages.push({ from: "nos", text: txt, at: new Date().toISOString(), auto: true });
      }
      conv.status = "conversando"; conv.updatedAt = new Date().toISOString();
      conv.proximo = conv.robo >= 3 ? "Só robô respondeu até agora. Esperando uma pessoa do hotel." : "Robô do hotel respondeu; pedimos um atendente (sem gastar IA).";
      await store.wa.setConv(key, conv);
      await store.wa.log({ at: new Date().toISOString(), key, name: conv.name, number: conv.number, result: "robo_do_hotel", detail: txt ? "pediu atendente" + (opc ? " (opção " + opc + ")" : "") : "aguardando pessoa" });
      return "robô do hotel";
    }
    conv.robo = 0;
    const terms = shared.cleanTerms((await store.getTerms()) || {});
    let out;
    try {
      out = await agent.decide(conv, terms);
    } catch (e) {
      conv.status = "precisa_humano"; conv.auto = false; conv.pending = true;
      conv.proximo = "A IA falhou (" + e.message + "). Responda pelo celular.";
      await store.wa.setConv(key, conv);
      await updateContact(key, conv, "respondeu");
      return "erro da IA";
    }
    conv.resumo = String(out.resumo || "").slice(0, 300);
    if (out.decisor) conv.decisor = String(out.decisor).slice(0, 200);
    if (Array.isArray(out.indicacoes) && out.indicacoes.length) conv.indicacoes = [...new Set((conv.indicacoes || []).concat(out.indicacoes.map(x => String(x).slice(0, 120))))].slice(0, 10);
    if (["quente", "morno", "frio"].includes(out.temperatura)) conv.temperatura = out.temperatura;
    conv.proximo = String(out.proximo_passo || "").slice(0, 300);
    conv.status = out.status;
    conv.pending = ["precisa_humano", "interessado", "pronto_para_fechar"].includes(out.status);
    let replyKind = "";
    if (out.enviar && out.resposta) {
      const delay = 3000 + Math.floor(Math.random() * 5000);
      const to = conv.number || msg.number;
      // Hotel mandou áudio: responde em áudio com a voz clonada (WA_REPLY_AUDIO=off desliga).
      // UGC: a primeira resposta também vai em áudio (voz da Aline); nos hotéis, só quando eles mandam áudio.
      // Para economizar: só o primeiro contato vai em áudio. Respostas são sempre em texto
      // (WA_REPLY_AUDIO=on volta a responder em áudio quando o hotel manda áudio).
      const wantAudio = process.env.WA_REPLY_AUDIO === "on" && msg.transcribed && voice.configured();
      let id = "";
      if (wantAudio) {
        try { id = await evo.sendAudio(to, await voice.speak(out.resposta), delay); replyKind = "áudio"; }
        catch (e) { id = ""; }
      }
      if (!id) { id = await evo.sendText(to, out.resposta, delay); replyKind = "texto"; }
      await store.wa.markOurs(id);
      conv.messages.push({ from: "nos", text: (replyKind === "áudio" ? "(áudio) " : "") + out.resposta, at: new Date().toISOString(), auto: true });
      conv.replies = (conv.replies || 0) + 1;
    }
    // Hotel pediu outro horário: agenda a retomada.
    if (out.status === "retomar_depois") {
      const ts = agent.parseLocal(out.retomar_em);
      const text = String(out.mensagem_retomada || "").trim().slice(0, 800);
      if (ts && text) {
        await store.wa.addFollowup(ts, { key, number: conv.number || msg.number, name: conv.name, text });
        conv.followAt = ts;
        conv.proximo = "Retomada automática agendada para " + new Date(ts).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) + ".";
      } else {
        out.status = "precisa_humano";
        conv.status = "precisa_humano";
        conv.proximo = "O hotel pediu outro horário; confira e responda no horário certo.";
      }
    }
    // Depois de fechado, interesse sem condições, recusa ou pedido para parar, a IA sai da conversa.
    if (!["conversando", "retomar_depois", "interessado"].includes(out.status)) conv.auto = false;
    if ((out.status === "pronto_para_fechar" || out.status === "precisa_humano") && !conv.notified) {
      conv.alert = true; conv.notified = true;
      await notifyTeam(conv, out.status);
    }
    await store.wa.setConv(key, conv);
    await updateContact(key, conv, agent.contactState(out.status));
    await store.wa.log({ at: new Date().toISOString(), key, name: conv.name, number: conv.number, result: out.enviar ? "resposta_auto" : "lida", detail: out.status + (replyKind ? " · " + replyKind : "") });
    return "respondida: " + out.status;
}

async function handle(msg) {
  if (!msg.id || !msg.number) return "sem dados";
  let key = await store.wa.keyForNumber(msg.number);
  const isTest = Boolean(key && key.startsWith("teste:"));
  // O número da equipe não é atendido pela IA (WA_IGNORE_TEAM=off volta a atender).
  if (process.env.WA_IGNORE_TEAM !== "off" && notifyNumber() && msg.number === notifyNumber() && !isTest) return "número da equipe";
  if (!(await store.wa.firstTime(msg.id))) return "repetida";
  // Número que não contatamos: se for do outro sistema do mesmo chip, não é com a gente.
  if (!msg.fromMe && !msg.claimed && (!key || String(key).startsWith("in:"))) {
    if (await require("../lib/cross.js").otherOwns(process.env.ZATENDE_URL || "https://zatende-bot.vercel.app", msg.number)) return "número do ZatendeStok (mercados)";
  }
  if (!key) {

    // O chip é só para a prospecção: quem escrever primeiro também é atendido
    // (WA_REPLY_ALL=off volta a responder só os números que contatamos).
    if (process.env.WA_REPLY_ALL === "off" || msg.fromMe) return "número fora da prospecção";
    key = "in:" + msg.number;
    await store.wa.mapNumber(msg.number, key);
    await store.wa.setConv(key, { name: msg.pushName || ("+" + msg.number), number: msg.number, auto: true, replies: 0, status: "conversando", inbound: true, campaign: process.env.WA_INBOUND_CAMPAIGN === "hotel" ? undefined : "ugc", resumo: "", proximo: "", updatedAt: new Date().toISOString(), messages: [] });
  }

  // Uma conversa por vez: se outra mensagem do mesmo hotel está sendo tratada, espera.
  let locked = false;
  for (let i = 0; i < 12 && !(locked = await store.wa.lockConv(key, 55)); i++) await new Promise(r => setTimeout(r, 2500));
  try {
    const now = new Date().toISOString();
    const conv = (await store.wa.getConv(key)) || { name: "", number: msg.number, auto: true, replies: 0, status: "conversando", messages: [] };
    conv.updatedAt = now;
    if (conv.inbound && !conv.campaign && !msg.claimed && !conv.claimedHotel && process.env.WA_INBOUND_CAMPAIGN !== "hotel") { conv.campaign = "ugc"; if ((conv.messages || []).length) conv.ugcFrom = now; }
    if (msg.claimed && !conv.campaign) conv.claimedHotel = true;

    if (msg.fromMe) {
      if (await store.wa.isOurs(msg.id)) return "nossa";
      // Alguém respondeu pelo celular: a pessoa assumiu a conversa.
      conv.messages.push({ from: "nos", text: msg.text || "(" + msg.kind + ")", at: now, human: true });
      conv.auto = false;
      conv.status = conv.status === "aguardando" ? "conversando" : conv.status;
      await store.wa.setConv(key, conv);
      return "humano assumiu";
    }

    // Áudio do hotel: transcreve para a IA entender e responder.
    if (!msg.text && msg.kind === "áudio" && voice.configured()) {
      try {
        const media = await evo.mediaBase64(msg.id);
        const said = await voice.transcribe(media.base64, media.mimetype);
        if (said) { msg.text = said; msg.transcribed = true; }
      } catch (e) {
        msg.transcribeError = e.message;
      }
    }
    conv.messages.push({ from: "hotel", text: msg.text ? (msg.transcribed ? "(áudio) " + msg.text : msg.text) : "(" + msg.kind + ")", at: now });
    if (conv.status === "aguardando") conv.status = "conversando";

    const [auto, st] = await Promise.all([store.wa.autoEnabled(), store.wa.state(new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" }))]);
    let why = "";
    if (!auto) why = "respostas automáticas desligadas";
    else if (st.paused && !String(key).startsWith("teste:") && conv.campaign !== "ugc") why = "envios pausados";
    else if (!conv.auto) why = "conversa com uma pessoa";
    else if (!process.env.ANTHROPIC_API_KEY) why = "sem chave da IA";
    else if (!replyHoursOk()) why = "fora do horário de resposta";
    else if (!msg.text && conv.campaign === "ugc" && ["imagem", "figurinha", "vídeo", "documento"].includes(msg.kind)) { msg.text = "(a pessoa enviou " + (msg.kind === "imagem" ? "uma imagem" : msg.kind === "figurinha" ? "uma figurinha" : msg.kind === "vídeo" ? "um vídeo" : "um documento") + " que não consigo ver; responda de forma simpática, diga que não consegue abrir e peça para explicar por texto ou áudio)"; }
    else if (!msg.text) { why = "mensagem em " + msg.kind; conv.status = "precisa_humano"; conv.auto = false; conv.proximo = "Hotel mandou " + msg.kind + (msg.transcribeError ? " (não deu para transcrever: " + msg.transcribeError + ")" : "") + ". Ouça/veja e responda pelo celular."; }
    else if (conv.replies >= agent.MAX_AUTO_REPLIES) { why = "limite de respostas automáticas"; conv.status = "precisa_humano"; conv.auto = false; conv.proximo = "Conversa longa: assuma pelo celular."; }

    // Atendente automático do hotel: pede uma pessoa uma única vez, sem gastar IA.
    if (!why && agent.looksAutomated(msg.text, conv)) {
      if (conv.askedHuman) {
        why = "atendente automático do hotel";
        conv.status = "atendente_automatico"; conv.auto = false;
        conv.proximo = "O hotel respondeu com atendente automático. Tente outro contato (Instagram ou telefone).";
      } else {
        const askHuman = conv.campaign === "ugc" ? "Oi, tudo bem? Consegue me passar para quem cuida do marketing ou das redes sociais da empresa? É sobre uma proposta de vídeos UGC. Obrigada!" : agent.ASK_HUMAN;
        const id = await evo.sendText(conv.number || msg.number, askHuman, 3000 + Math.floor(Math.random() * 4000));
        await store.wa.markOurs(id);
        conv.askedHuman = true;
        conv.temperatura = "frio";
        conv.status = "atendente_automatico";
        conv.resumo = "Respondeu um atendente automático do hotel.";
        conv.proximo = "Pedimos para falar com uma pessoa; a IA volta se alguém da equipe responder.";
        conv.messages.push({ from: "nos", text: askHuman, at: new Date().toISOString(), auto: true });
        conv.replies = (conv.replies || 0) + 1;
        await store.wa.setConv(key, conv);
        await updateContact(key, conv, "respondeu");
        await store.wa.log({ at: new Date().toISOString(), key, name: conv.name, number: conv.number, result: "resposta_auto", detail: "pediu atendente humano" });
        return "atendente automático: pedimos uma pessoa";
      }
    }

    if (why) {
      conv.pending = true;
      await store.wa.setConv(key, conv);
      await updateContact(key, conv, conv.status === "precisa_humano" ? "respondeu" : "respondeu");
      return "sem resposta automática: " + why;
    }

    return await replyWithAI(key, conv, msg);
  } finally {
    if (locked) await store.wa.unlockConv(key);
  }
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  // O outro sistema do mesmo chip pergunta se um número é nosso (contatado por nós).
  if (req.method === "GET" && req.query && req.query.owns) {
    const n = String(req.query.owns).replace(/\D/g, "");
    if (!require("../lib/cross.js").valid(n, req.query.t) || !store.isConfigured()) return res.status(401).json({ error: "Não autorizado." });
    const k = await store.wa.keyForNumber(n);
    return res.status(200).json({ owns: Boolean(k && !/^(in|teste):/.test(String(k))) });
  }
  // O ZatendeStok fez a triagem de quem escreveu primeiro e viu que é hotel/UGC: a conversa passa para cá.
  if (req.method === "POST" && req.query && req.query.claim) {
    const n = String(req.query.claim).replace(/\D/g, "");
    if (!require("../lib/cross.js").valid(n, req.query.t) || !store.isConfigured() || !evo.config()) return res.status(401).json({ error: "Não autorizado." });
    const b = readJsonBody(req) || {}, m = b.msg || {};
    if (!m.id || String(m.number || "").replace(/\D/g, "") !== n) return res.status(400).json({ error: "Mensagem inválida." });
    let key = await store.wa.keyForNumber(n);
    if (!key) {
      key = "in:" + n;
      await store.wa.mapNumber(n, key);
      await store.wa.setConv(key, { name: String(m.pushName || "").slice(0, 80) || ("+" + n), number: n, auto: true, replies: 0, status: "conversando", inbound: true, campaign: b.tipo === "ugc" ? "ugc" : undefined, resumo: "", proximo: "", updatedAt: new Date().toISOString(), messages: [] });
    }
    const msg = { id: "claim:" + String(m.id).slice(0, 80), number: n, text: String(m.text || "").slice(0, 4000), kind: String(m.kind || "texto").slice(0, 20), pushName: String(m.pushName || "").slice(0, 80), transcribed: Boolean(m.transcribed), fromMe: false, claimed: true };
    try { return res.status(200).json({ result: await handle(msg) }); } catch (e) { return res.status(200).json({ result: "erro: " + e.message }); }
  }
  if (req.method !== "POST") return res.status(405).json({ error: "Método não permitido." });
  if (!evo.config() || !store.isConfigured()) return res.status(503).json({ error: "Não configurado." });
  if (!safeEqual(req.query && req.query.token, evo.webhookToken())) return res.status(401).json({ error: "Não autorizado." });
  const body = readJsonBody(req) || {};
  const event = String(body.event || "").toLowerCase().replace(/_/g, ".");
  if (event !== "messages.upsert") return res.status(200).json({ ignored: event || "sem evento" });
  // Cada sistema tem o seu chip: ignora eventos de outra instância da Evolution.
  const inst = String(body.instance || body.instanceName || "");
  if (inst && inst !== evo.config().instance) return res.status(200).json({ ignored: "outra instância (" + inst.slice(0, 40) + ")" });
  const items = Array.isArray(body.data) ? body.data : [body.data].filter(Boolean);
  const results = [];
  for (const item of items.slice(0, 10)) {
    const msg = extract(item);
    if (!msg) { results.push("ignorada"); continue; }
    try { results.push(await handle(msg)); } catch (e) { results.push("erro: " + e.message); }
  }
  return res.status(200).json({ results });
};

module.exports.extract = extract;
module.exports.replyWithAI = replyWithAI;
