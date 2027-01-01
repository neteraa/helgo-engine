// Funções usadas tanto pelo navegador (window.HelgoShared) quanto pelas
// funções serverless (require("../shared.js")). Sem dependências.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HelgoShared = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // Estados de abordagem. Só mudam por ação registrada pelo usuário
  // (ou, no futuro, pela integração de envio). "preparado" significa que as
  // mensagens foram geradas e salvas, não que algo foi enviado.
  const CONTACT_STATES = [
    { id: "nao_abordado", label: "Não abordado" },
    { id: "preparado", label: "Mensagens preparadas" },
    { id: "contato_iniciado", label: "Contato iniciado" },
    { id: "respondeu", label: "Respondeu" },
    { id: "interessado", label: "Interessado: falar com a Aline" },
    { id: "sem_interesse", label: "Sem interesse" },
    { id: "nao_contatar", label: "Pediu para não ser contatado" }
  ];
  const STATE_IDS = CONTACT_STATES.map(s => s.id);
  // Estados que contam como "já falamos com eles" para o aviso de duplicidade.
  const CONTACTED_STATES = ["contato_iniciado", "respondeu", "interessado", "sem_interesse", "nao_contatar"];

  function digits(s) {
    return String(s || "").replace(/\D/g, "");
  }

  // Aceita só http(s). Bloqueia javascript:, data: etc. vindos de dados raspados.
  function safeUrl(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : "https://" + s;
    try {
      const u = new URL(withScheme);
      if (u.protocol !== "http:" && u.protocol !== "https:") return "";
      return u.href;
    } catch {
      return "";
    }
  }

  // Normaliza um telefone brasileiro e diz se parece celular.
  // Celular BR: DDD (2 dígitos, 11–99) + 9 dígitos começando com 9.
  function brazilPhone(raw) {
    let n = digits(raw);
    if (!n) return { e164: "", mobile: false };
    if (n.startsWith("00")) n = n.slice(2);
    if (n.startsWith("55") && (n.length === 12 || n.length === 13)) n = n.slice(2);
    if (n.startsWith("0") && (n.length === 11 || n.length === 12)) n = n.slice(1);
    if (n.length !== 10 && n.length !== 11) return { e164: "", mobile: false };
    const ddd = Number(n.slice(0, 2));
    if (ddd < 11 || ddd > 99) return { e164: "", mobile: false };
    const mobile = n.length === 11 && n[2] === "9";
    return { e164: "55" + n, mobile };
  }

  // Link do WhatsApp com o texto preenchido. Usa, em ordem:
  // 1) link wa.me/api.whatsapp encontrado no site/perfis do lugar;
  // 2) telefone do Google ou do site que seja celular;
  // 3) telefone fixo: muitos hotéis usam WhatsApp Business no fixo, então
  //    também gera link, marcado como "fixo" para a pessoa conferir.
  function whatsappTarget(lead) {
    const socials = Array.isArray(lead.socials) ? lead.socials : [];
    for (const raw of socials) {
      const url = safeUrl(raw);
      if (!url) continue;
      const u = new URL(url);
      const host = u.hostname.replace(/^www\./, "").toLowerCase();
      if (host === "wa.me") {
        const n = digits(u.pathname);
        if (n.length >= 10) return { number: n, source: "link do próprio lugar" };
      }
      if (host === "api.whatsapp.com" || host === "wa.link" || host === "whatsapp.com") {
        const n = digits(u.searchParams.get("phone"));
        if (n.length >= 10) return { number: n, source: "link do próprio lugar" };
      }
    }
    const phones = [lead.phone].concat(Array.isArray(lead.websitePhones) ? lead.websitePhones : []);
    for (const p of phones) {
      const bp = brazilPhone(p);
      if (bp.e164 && bp.mobile) return { number: bp.e164, source: p === lead.phone ? "telefone do Google" : "telefone do site" };
    }
    for (const p of phones) {
      const bp = brazilPhone(p);
      if (bp.e164) return { number: bp.e164, source: "fixo, pode não ter WhatsApp", landline: true };
    }
    return null;
  }

  function whatsappUrl(number, text) {
    const n = digits(number);
    if (!n) return "";
    return "https://wa.me/" + n + (text ? "?text=" + encodeURIComponent(text) : "");
  }

  const IG_RESERVED = ["p", "reel", "reels", "stories", "accounts", "explore", "tv", "direct", "about", "legal"];

  function instagramProfile(lead) {
    const candidates = (Array.isArray(lead.socials) ? lead.socials : []).concat(lead.website || "");
    for (const raw of candidates) {
      const url = safeUrl(raw);
      if (!url) continue;
      const u = new URL(url);
      const host = u.hostname.replace(/^www\./, "").toLowerCase();
      if (host !== "instagram.com" && host !== "m.instagram.com") continue;
      const first = u.pathname.split("/").filter(Boolean)[0] || "";
      if (!/^[A-Za-z0-9._]{1,30}$/.test(first)) continue;
      if (IG_RESERVED.includes(first.toLowerCase())) continue;
      return { handle: first.toLowerCase(), url: "https://www.instagram.com/" + first + "/" };
    }
    return null;
  }

  // Chave estável do lead, igual à usada pelo motor MapReach.
  function leadKey(lead) {
    const k = lead.dataId || lead.placeId || lead.mapsUrl;
    if (k) return String(k).slice(0, 300);
    return (String(lead.name || "") + "|" + String(lead.address || "")).slice(0, 300);
  }

  function leadName(lead) {
    return String(lead.name || lead.title || "").trim();
  }

  // Campos das condições da permuta. Os que ficam vazios nunca viram
  // promessa na mensagem.
  const TERMS_FIELDS = [
    { id: "apresentacao", label: "Quem somos (como você se apresenta)", type: "textarea", placeholder: "Ex.: Sou o Neto, criador de conteúdo de viagem do interior de SP." },
    { id: "assinatura", label: "Nome que assina a mensagem", type: "text", placeholder: "Ex.: Neto" },
    { id: "pacote", label: "O que oferecemos em troca", type: "textarea", placeholder: "" },
    { id: "fotos", label: "Quantidade de fotos", type: "text", placeholder: "Deixe vazio se ainda não definiu" },
    { id: "videos", label: "Quantidade de vídeos", type: "text", placeholder: "Deixe vazio se ainda não definiu" },
    { id: "reels", label: "Quantidade de Reels", type: "text", placeholder: "Deixe vazio se ainda não definiu" },
    { id: "canais", label: "Canais e perfis que vão divulgar", type: "textarea", placeholder: "Ex.: @seuperfil no Instagram. Deixe vazio se ainda não definiu" },
    { id: "prazo", label: "Prazo e calendário das publicações", type: "text", placeholder: "Deixe vazio se ainda não definiu" },
    { id: "diarias", label: "Diárias pedidas", type: "text", placeholder: "Ex.: 2 diárias. Deixe vazio se ainda não definiu" },
    { id: "pessoas", label: "Pessoas na hospedagem", type: "text", placeholder: "Deixe vazio se ainda não definiu" },
    { id: "audiencia", label: "Números reais de audiência que podem ser citados", type: "textarea", placeholder: "Só números confirmados. Deixe vazio para não citar nenhum." },
    { id: "agenda", label: "Datas ou períodos em que podemos nos hospedar (a IA usa para fechar)", type: "textarea", placeholder: "Ex.: janeiro e fevereiro, de domingo a quinta; ou qualquer fim de semana de março" },
    { id: "precos", label: "Pacote pago: preços e o que inclui (vazio = a IA não fala de preço)", type: "textarea", placeholder: "Ex.: 1 Reels + 5 stories: R$ 800. Deixe vazio para a Aline responder pessoalmente." },
    { id: "sobre", label: "Sobre nós: tudo que a IA pode usar para responder dúvidas dos hotéis", type: "textarea", placeholder: "Quem somos, países que já visitamos, o que entregamos, como funciona a parceria..." },
    { id: "audio", label: "Texto do áudio com a voz clonada (use {hotel} para o nome do lugar; vazio = sem áudio)", type: "textarea", placeholder: "Ex.: Oi, tudo bem? Aqui é a Aline! A gente adoraria conhecer {hotel}..." },
    { id: "observacoes", label: "Outras orientações para as mensagens", type: "textarea", placeholder: "Ex.: tom mais leve, mencionar que somos da região" }
  ];

  const DEFAULT_TERMS = {
    apresentacao: "",
    assinatura: "",
    pacote: "Divulgação do estabelecimento no Instagram, produção de fotos e vídeos do local, criação e publicação de Reels e divulgação nos canais de quem participa da parceria.",
    fotos: "", videos: "", reels: "", canais: "", prazo: "", diarias: "", pessoas: "", audiencia: "", observacoes: ""
  };

  function cleanTerms(input) {
    const out = {};
    for (const f of TERMS_FIELDS) {
      out[f.id] = String((input && input[f.id]) || "").trim().slice(0, f.id === "sobre" ? 5000 : 1500);
    }
    return out;
  }

  // Lista das definições que ainda faltam (seção 9 do documento).
  function missingTerms(terms) {
    const t = terms || {};
    return TERMS_FIELDS.filter(f => ["apresentacao", "assinatura", "fotos", "videos", "reels", "canais", "prazo", "diarias", "pessoas", "audiencia"].includes(f.id) && !String(t[f.id] || "").trim()).map(f => f.label);
  }

  // Tipo de hospedagem pelo nome/categoria, para o texto sem IA.
  function lodgingType(text) {
    const t = String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    if (/hotel[\s-]*fazenda|fazenda[\s-]*hotel/.test(t)) return "hotel fazenda";
    if (/resort/.test(t)) return "resort";
    if (/pousada/.test(t)) return "pousada";
    return "hotel";
  }

  function lodgingArticle(tipo) {
    return { "pousada": "a pousada", "resort": "o resort", "hotel fazenda": "o hotel fazenda" }[tipo] || "o hotel";
  }

  // Assinatura que vai no fim da mensagem de WhatsApp. No painel, partes
  // separadas por "|" viram linhas (ex.: nome | link do Instagram | outro link).
  function signatureBlock(terms) {
    return String((terms && terms.assinatura) || "").split("|").map(x => x.trim()).filter(Boolean).join("\n");
  }

  function withSignature(text, terms) {
    const sig = signatureBlock(terms);
    const body = String(text || "").trim();
    if (!sig || body.endsWith(sig)) return body;
    return body + "\n\n" + sig;
  }


  // Filtro de hotel "high ticket": lugar com experiência (resort, hotel fazenda,
  // eco, trilha, spa, eventos...) e bem avaliado. Hotelzinho comum de cidade fica de fora.
  const RUIM = /camping|campismo|hostel|albergue|motel|pens[aã]o|dormit|quartos? para|kitnet|rep[uú]blica|econ[oô]mic|budget|pernoite|rodovi[aá]ria|\bposto\b|hospedaria|alojamento|casa de h[oó]spedes|flat\b|aluguel|temporada/;
  // O lugar precisa SER hospedagem (pela categoria do Google ou, sem categoria, pelo nome).
  // Sem isso, qualquer cadastro do Maps sem nota passava no filtro e a Aline mandava mensagem pra gente comum.
  const HOSP = /hotel|hot[eé]is|pousada|resort|hospedagem|hospedaria|lodge|chal[eé]|glamping|villa|bangal|cabana|\bcabin\b|\binn\b|su[ií]tes?\b|apart[ -]?hotel|guest ?house|bed ?and ?breakfast|hostel|alberg|camping|motel|hospedar|lodging|hosped/;
  function ehHospedagem(l) {
    const cat = [l.category, Array.isArray(l.categories) ? l.categories.join(" ") : l.categories].filter(Boolean).join(" ").toLowerCase();
    if (cat.trim()) return HOSP.test(cat);
    return HOSP.test([l.name, l.title, l.description].filter(Boolean).join(" ").toLowerCase());
  }
  const TOP = /resort|boutique|fazenda|\bspa\b|\beco|lodge|glamping|villa|vin[ií]cola|termas|thermas|chal[eé]|charme|trilha|cachoeira|aventura|ecoturismo|lago|serra|montanha|ref[uú]gio|luxo|premium|eventos|casamento|golf|rafting|c[aâ]nion|caverna|bangal|cabana|cabin|praia|beach|mirante|natureza|bosque|vale\b|cervejaria|haras|wellness|experi[eê]ncia/;
  // Itapeva: até ~70 km entra quase todo hotel/pousada decente; mais longe, só high ticket (gasto de combustível).
  const BASE = { lat: -23.982, lon: -48.876 };
  const PERTO = /itapeva|itarar[eé]|itaber[aá]|buri\b|taquariva[ií]|nova campina|ribeir[aã]o branco|ribeir[aã]o grande|guapiara|cap[aã]o bonito|bom sucesso de itarar[eé]|riversul|coronel macedo|itapor[aã]|taquarituba/;
  function kmBase(l) {
    const lat = Number(l.latitude != null ? l.latitude : l.lat), lon = Number(l.longitude != null ? l.longitude : (l.longtitude != null ? l.longtitude : l.lon));
    if (!lat || !lon) return null;
    const r = Math.PI / 180, dLat = (lat - BASE.lat) * r, dLon = (lon - BASE.lon) * r;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(BASE.lat * r) * Math.cos(lat * r) * Math.sin(dLon / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(a));
  }
  function hotelPerto(lead) {
    const l = lead || {};
    const km = kmBase(l);
    if (km != null) return km <= 70;
    return PERTO.test([l.city, l.address].join(" ").toLowerCase());
  }
  function hotelTop(lead) {
    const l = lead || {};
    const t = [l.name, l.title, l.category, Array.isArray(l.categories) ? l.categories.join(" ") : l.categories, l.description].join(" ").toLowerCase();
    if (RUIM.test(t)) return false;
    if (!ehHospedagem(l)) return false; // não é hospedagem: nem entra na fila, nem recebe mensagem
    const top = TOP.test(t);
    const nota = Number(l.rating != null ? l.rating : l.review_rating);
    const qtd = Number(l.reviews != null ? l.reviews : l.review_count);
    const preco = String(l.priceRange || l.price_range || "").trim();
    if (hotelPerto(l)) return !(nota > 0) || nota >= 4.0; // perto: só tira motel/camping/hostel e mal avaliado
    if (/^\$$|^R\$$/.test(preco)) return false;
    if (nota > 0) {
      // Longe: hospedagem bem avaliada e com movimento (as regiões do rodízio já são destinos turísticos).
      if (nota < 4.4 || !(qtd >= 30)) return false;
      return top || nota >= 4.5;
    }
    return top;
  }


  return {
    hotelTop, hotelPerto, signatureBlock, withSignature,
    CONTACT_STATES, STATE_IDS, CONTACTED_STATES, TERMS_FIELDS, DEFAULT_TERMS,
    digits, safeUrl, brazilPhone, whatsappTarget, whatsappUrl, instagramProfile,
    leadKey, leadName, cleanTerms, missingTerms, lodgingType, lodgingArticle
  };
});
