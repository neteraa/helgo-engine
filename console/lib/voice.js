// Áudio com a voz clonada (ElevenLabs) para a primeira mensagem.
// Variáveis: ELEVENLABS_API_KEY (segredo), ELEVENLABS_VOICE_ID (opcional;
// sem ela, procura a voz pelo nome em ELEVENLABS_VOICE_NAME, padrão "Aline"),
// ELEVENLABS_MODEL (padrão eleven_multilingual_v2).
const API = (process.env.ELEVENLABS_BASE_URL || "https://api.elevenlabs.io") + "/v1";
let cachedVoiceId = "";

function configured() {
  return Boolean(process.env.ELEVENLABS_API_KEY);
}

async function voiceId() {
  if (process.env.ELEVENLABS_VOICE_ID) return process.env.ELEVENLABS_VOICE_ID;
  if (cachedVoiceId) return cachedVoiceId;
  const name = (process.env.ELEVENLABS_VOICE_NAME || "Aline").toLowerCase();
  const r = await fetch(API + "/voices", { headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error("ElevenLabs recusou listar as vozes (" + r.status + ").");
  const data = await r.json();
  const hit = (data.voices || []).find(v => String(v.name || "").trim().toLowerCase() === name);
  if (!hit) throw new Error("Voz \"" + name + "\" não encontrada no ElevenLabs.");
  cachedVoiceId = hit.voice_id;
  return cachedVoiceId;
}

// Texto do áudio a partir do modelo aprovado: {hotel} vira o nome do lugar.
function scriptFor(template, hotelName) {
  return String(template || "").replace(/\{hotel\}/gi, String(hotelName || "vocês")).replace(/\s+/g, " ").trim().slice(0, 600);
}

// Devolve o MP3 em base64.
async function speak(text) {
  const id = await voiceId();
  const r = await fetch(API + "/text-to-speech/" + encodeURIComponent(id) + "?output_format=mp3_44100_128", {
    method: "POST",
    headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY, "Content-Type": "application/json", Accept: "audio/mpeg" },
    body: JSON.stringify({ text, model_id: process.env.ELEVENLABS_MODEL || "eleven_multilingual_v2", voice_settings: { stability: 0.5, similarity_boost: 0.8, style: 0.2, use_speaker_boost: true } }),
    signal: AbortSignal.timeout(40000)
  });
  if (!r.ok) throw new Error("ElevenLabs não gerou o áudio (" + r.status + ").");
  await require("./usage.js").recordVoice("tts", text.length);
  return Buffer.from(await r.arrayBuffer()).toString("base64");
}

// Transcreve um áudio recebido (ElevenLabs Speech to Text).
async function transcribe(base64, mimetype) {
  const form = new FormData();
  form.append("model_id", process.env.ELEVENLABS_STT_MODEL || "scribe_v1");
  form.append("language_code", "por");
  form.append("file", new Blob([Buffer.from(base64, "base64")], { type: mimetype || "audio/ogg" }), "audio.ogg");
  const r = await fetch(API + "/speech-to-text", { method: "POST", headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY }, body: form, signal: AbortSignal.timeout(40000) });
  if (!r.ok) throw new Error("ElevenLabs não transcreveu o áudio (" + r.status + ").");
  await require("./usage.js").recordVoice("stt", 1);
  const data = await r.json();
  return String(data.text || "").trim();
}

module.exports = { configured, voiceId, scriptFor, speak, transcribe };
