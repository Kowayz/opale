// Le « cerveau » du Radar : Claude (API Anthropic), avec la clé que tu as saisie dans Opale.
//
// - curate()   : parmi les meilleurs candidats de l'algorithme, choisit les prochains sons et leur ordre,
//                comme un DJ, avec une courte raison pour chacun ;
// - interpret(): comprend une demande en langage normal (« un truc posé pour bosser ») ;
// - updateTaste(): réécrit ton profil de goût à partir de tes stats et de tes « passer » (sa mémoire).
// Ce qui est envoyé : des titres, des artistes et des statistiques d'écoute — jamais ton nom ni ton compte.
// Si l'IA n'est pas disponible (pas de clé, erreur), le Radar continue avec l'algorithme seul.

const { invoke } = window.__TAURI__.core;
const MODEL = "claude-opus-5-5";
const USAGE_KEY = "aiUsage";
const TASTE_KEY = "aiTaste";
const PREFS_KEY = "aiEnabled";
// Tarifs de Claude Opus 5.5 (par million de jetons), pour l'estimation affichée.
const PRICE_IN = 4;
const PRICE_OUT = 20;
const DAILY_CALLS_MAX = 400; // garde-fou

let keyKnown = null;

export const ai = {
  /** Clé enregistrée et IA activée ? */
  async available() {
    if (localStorage.getItem(PREFS_KEY) === "off") return false;
    if (keyKnown === null) keyKnown = await invoke("claude_key_status").catch(() => false);
    return keyKnown;
  },
  async hasKey() {
    keyKnown = await invoke("claude_key_status").catch(() => false);
    return keyKnown;
  },
  /** « sk-ant-…ABCD » pour reconnaître la clé enregistrée (la clé complète n'est jamais renvoyée). */
  keyHint: () => invoke("claude_key_hint").catch(() => null),
  async setKey(key) {
    await invoke("claude_key_set", { key });
    keyKnown = !!key.trim();
  },
  enabled: () => localStorage.getItem(PREFS_KEY) !== "off",
  setEnabled: (on) => localStorage.setItem(PREFS_KEY, on ? "on" : "off"),

  /** Consommation du mois (appels, jetons, coût estimé). */
  usage() {
    const u = readUsage();
    return { ...u, cost: (u.inTok * PRICE_IN + u.outTok * PRICE_OUT) / 1e6 };
  },

  /** Requête avec réponse JSON garantie par un schéma. */
  async json(system, user, schema, { effort = "medium", maxTokens = 8000 } = {}) {
    const u = readUsage();
    if (u.today >= DAILY_CALLS_MAX) throw new Error("Limite d'appels du jour atteinte.");
    const body = {
      model: MODEL,
      max_tokens: maxTokens,
      system,
      messages: [{ role: "user", content: user }],
      output_config: { effort, format: { type: "json_schema", schema } },
      fallbacks: "default",
    };
    const raw = await invoke("claude_ask", { body: JSON.stringify(body) });
    const res = JSON.parse(raw);
    noteUsage(res.usage);
    if (res.stop_reason === "refusal") throw new Error("Claude a refusé cette demande.");
    if (res.stop_reason === "max_tokens") throw new Error("Réponse incomplète.");
    const text = (res.content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("");
    return JSON.parse(text);
  },

  /** Profil de goût (la mémoire de Claude sur toi). */
  taste() {
    try {
      return JSON.parse(localStorage.getItem(TASTE_KEY) || "null");
    } catch {
      return null;
    }
  },

  /**
   * Choisit `n` sons parmi les candidats, dans l'ordre d'écoute, avec une courte raison pour chacun.
   * ctx = { vibe, anchor, loved[], skipped[], recent[], request }
   */
  async curate(candidates, n, ctx) {
    const taste = ai.taste();
    const system = `Tu es le DJ d'Opale, un lecteur de musique. Tu choisis les prochains morceaux d'une radio personnalisée pour un seul auditeur.
Règles :
- Reste dans une seule ambiance, cohérente avec ce que l'auditeur écoute en entier en ce moment. Ne mélange pas les styles.
- Un morceau passé vite veut dire « pas celui-là », pas « change d'ambiance » : reste dans l'ambiance de l'artiste d'ancrage, évite seulement cet artiste et ce type précis de morceau.
- L'auditeur n'aime pas les paris : privilégie des morceaux très proches de ce qu'il écoute en entier, d'artistes qu'il écoute déjà ou très voisins. Mieux vaut un choix sûr qu'une découverte audacieuse.
- Varie les artistes (pas deux fois le même d'affilée) et construis un enchaînement fluide, comme un vrai DJ.
- Fais comme le DJ de Spotify : avance par petits blocs de 3 à 4 morceaux autour d'une même vibe, puis glisse doucement vers une vibe voisine. Dans chaque bloc, mélange des titres proches de ses favoris récents et au plus une découverte.
- Ne choisis que parmi les candidats fournis (par leur numéro).
- Chaque raison est en français, très courte (8 mots maximum), concrète et parle à l'auditeur (« même énergie que BOOM, en plus mélodique »).`;
    const lines = candidates.map((c, i) => `${i}. ${c.artist} – ${c.title} (${c.tier}, ${Math.round(c.duration / 1000)} s${c.note ? ", " + c.note : ""})`);
    const user = [
      taste?.profile ? `Profil de goût de l'auditeur :\n${taste.profile}` : "",
      ctx.request ? `Sa demande : « ${ctx.request} »` : "",
      ctx.vibe ? `Ambiance visée : ${ctx.vibe}` : "",
      ctx.anchor ? `Artiste d'ancrage de la session : ${ctx.anchor}` : "",
      ctx.loved?.length ? `Écoutés jusqu'au bout récemment :\n- ${ctx.loved.join("\n- ")}` : "",
      ctx.skipped?.length ? `Passés vite récemment :\n- ${ctx.skipped.join("\n- ")}` : "",
      ctx.djLoved?.length ? `Proposés par le DJ de Spotify et écoutés en entier (Spotify connaît bien ses goûts) :\n- ${ctx.djLoved.join("\n- ")}` : "",
      ctx.djSkipped?.length ? `Proposés par le DJ de Spotify mais passés :\n- ${ctx.djSkipped.join("\n- ")}` : "",
      ctx.recent?.length ? `Déjà joués dans la session (ne pas répéter l'artiste juste après) : ${ctx.recent.join(" ; ")}` : "",
      `Candidats :\n${lines.join("\n")}`,
      `Choisis ${n} morceaux, dans l'ordre où ils doivent passer.`,
    ].filter(Boolean).join("\n\n");
    const schema = {
      type: "object",
      additionalProperties: false,
      required: ["picks"],
      properties: {
        picks: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["index", "reason"],
            properties: { index: { type: "integer" }, reason: { type: "string" } },
          },
        },
      },
    };
    const out = await ai.json(system, user, schema, { effort: "medium", maxTokens: 8000 });
    const seen = new Set();
    return (out.picks ?? []).filter((p) => Number.isInteger(p.index) && p.index >= 0 && p.index < candidates.length && !seen.has(p.index) && seen.add(p.index));
  },

  /** Demande en langage normal → artistes de départ (réels) et ambiance visée. */
  async interpret(request, ctx = {}) {
    const taste = ai.taste();
    const system = `Tu aides la radio d'Opale à comprendre la demande d'un auditeur. Tu proposes des artistes réels, existants, qui correspondent à la demande et, autant que possible, aux goûts de l'auditeur. Réponds en français.`;
    const user = [
      taste?.profile ? `Profil de goût de l'auditeur :\n${taste.profile}` : "",
      ctx.topArtists?.length ? `Ses artistes les plus écoutés : ${ctx.topArtists.join(", ")}` : "",
      `Demande : « ${request} »`,
      `Donne 4 à 6 artistes de départ (les plus représentatifs d'abord) et une phrase courte qui décrit l'ambiance visée.`,
    ].filter(Boolean).join("\n\n");
    const schema = {
      type: "object",
      additionalProperties: false,
      required: ["artists", "vibe"],
      properties: { artists: { type: "array", items: { type: "string" } }, vibe: { type: "string" } },
    };
    return ai.json(system, user, schema, { effort: "medium", maxTokens: 4000 });
  },

  /**
   * Réécrit le profil de goût (une fois par jour, s'il y a assez de nouvelles écoutes).
   * evidence = { topTracks[], topArtists[], loved[], skippedArtists[], completedArtists[], habits }
   */
  async updateTaste(evidence) {
    const prev = ai.taste();
    const system = `Tu tiens à jour le profil de goût musical d'un auditeur, pour qu'une radio personnalisée le comprenne. Écris en français, de façon concrète : styles et sous-genres, ambiances, artistes repères, ce qu'il passe souvent, ses habitudes d'écoute. 900 caractères maximum. Pas de généralités vides.`;
    const user = [
      prev?.profile ? `Profil précédent (à mettre à jour, pas à recopier) :\n${prev.profile}` : "",
      `Données d'écoute récentes :\n${JSON.stringify(evidence)}`,
    ].filter(Boolean).join("\n\n");
    const schema = {
      type: "object",
      additionalProperties: false,
      required: ["profile"],
      properties: { profile: { type: "string" } },
    };
    const out = await ai.json(system, user, schema, { effort: "medium", maxTokens: 6000 });
    const taste = { profile: out.profile, at: Date.now(), plays: evidence.plays ?? 0 };
    localStorage.setItem(TASTE_KEY, JSON.stringify(taste));
    return taste;
  },
};

function monthKey() {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}`;
}
function readUsage() {
  let u = null;
  try {
    u = JSON.parse(localStorage.getItem(USAGE_KEY) || "null");
  } catch {}
  const day = new Date().toDateString();
  if (!u || u.month !== monthKey()) u = { month: monthKey(), calls: 0, inTok: 0, outTok: 0, day, today: 0 };
  if (u.day !== day) Object.assign(u, { day, today: 0 });
  return u;
}
function noteUsage(usage) {
  const u = readUsage();
  u.calls++;
  u.today++;
  u.inTok += (usage?.input_tokens ?? 0) + (usage?.cache_read_input_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0);
  u.outTok += usage?.output_tokens ?? 0;
  localStorage.setItem(USAGE_KEY, JSON.stringify(u));
}
