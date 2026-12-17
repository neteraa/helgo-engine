// Avisos para a equipe no WhatsApp pessoal (WA_NOTIFY_NUMBER): no máximo um por assunto por dia.
const store = require("./store.js");
const evo = require("./evolution.js");
const sender = require("./sender.js");

async function avisar(assunto, texto) {
  const to = String(process.env.WA_NOTIFY_NUMBER || "").replace(/\D/g, "");
  if (!to) return false;
  const st = await store.wa.refillState();
  const dia = sender.today();
  const avisos = st.avisos || {};
  if (avisos[assunto] === dia) return false;
  try {
    const id = await evo.sendText(to, texto, 500);
    await store.wa.markOurs(id);
    await store.wa.setRefillState({ ...(await store.wa.refillState()), avisos: { ...avisos, [assunto]: dia } });
    return true;
  } catch { return false; }
}

const semCredito = e => /credit|billing|insufficient|balance|quota|402|usage limit/i.test(String((e && (e.message || e)) || ""));

module.exports = { avisar, semCredito };
