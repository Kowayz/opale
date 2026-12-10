// Les « caps » du Radar : des directions toutes prêtes (rap fr, latino, r&b…) pour partir tout de
// suite vers ce dont tu as envie, au lieu de cliquer « changer d'ambiance » jusqu'à tomber dessus.
//
// Chaque cap a quelques artistes repères. Leurs radios Deezer disent quels artistes sont de ce coin-là :
// ceux que TU écoutes déjà et qui en font partie servent de point de départ (le cap part de chez toi),
// les repères complètent. Un cap où tu n'as encore personne reste proposé : il est « à explorer ».

const KEY = "radarCaps";
const PICS = "radarCapPics";
const TTL = 14 * 86400000;
const norm = (s) => (s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();

// Les grands styles, volontairement peu nombreux. Les repères mêlent les époques : c'est toi (tes artistes
// du coin) qui donnes sa couleur à chaque cap. Pour un style à toi, impossible à nommer : un cap fait
// d'une de tes playlists (voir lists()).
export const CAPS = [
  { id: "rapfr", label: "rap fr", vibe: "rap français", refs: ["Ninho", "Booba", "Jul", "Damso", "PNL", "Gazo", "IAM"], near: ["rapus", "afro", "rnb", "pop"] },
  { id: "rapus", label: "rap us", vibe: "rap américain", refs: ["Drake", "Kendrick Lamar", "50 Cent", "Travis Scott", "2Pac", "Future", "Pop Smoke"], near: ["rnb", "rapfr", "latino"] },
  { id: "rnb", label: "r&b", vibe: "R&B et soul", refs: ["The Weeknd", "SZA", "Usher", "Frank Ocean", "Brent Faiyaz", "Beyoncé", "Bryson Tiller"], near: ["rapus", "afro", "pop"] },
  { id: "latino", label: "latino", vibe: "latino et reggaeton", refs: ["Bad Bunny", "KAROL G", "Daddy Yankee", "Rauw Alejandro", "J Balvin", "Feid", "Ozuna"], near: ["afro", "pop", "rapus"] },
  { id: "afro", label: "afro", vibe: "afrobeats et afro-pop", refs: ["Burna Boy", "Wizkid", "Rema", "Tems", "Asake", "Ayra Starr", "Davido"], near: ["latino", "rnb", "rapfr"] },
  { id: "pop", label: "pop", vibe: "pop", refs: ["Dua Lipa", "Billie Eilish", "Stromae", "Angèle", "Harry Styles", "Ariana Grande", "Taylor Swift"], near: ["rnb", "electro", "rock"] },
  { id: "electro", label: "électro", vibe: "électro et house", refs: ["Daft Punk", "Fred again..", "David Guetta", "KAYTRANADA", "Calvin Harris", "Justice", "Disclosure"], near: ["pop", "rock"] },
  { id: "rock", label: "rock", vibe: "rock", refs: ["Arctic Monkeys", "Queen", "Tame Impala", "Nirvana", "The Strokes", "Red Hot Chili Peppers", "Radiohead"], near: ["pop", "electro"] },
];
const RADIOS = 4; // radios de repères lues par cap (assez pour reconnaître tes artistes, sans noyer Deezer)
const LIST = "pl:"; // préfixe des caps faits d'une playlist

export class RadarCaps {
  /**
   * h = { radioFor(name) → [{ artist }], artists() → [{ name, w }] tes artistes et leur poids, picFor(name) → photo,
   *       lists() → [{ id, name, img, artists: [{ name, n }], uris }] les playlists dont tu as fait un cap, onChange() }
   */
  constructor(h) {
    this.h = h;
    this.members = null; // cap → { artiste normalisé : dans combien de radios de repères il apparaît }
    this.job = null;
    this.pics = {}; // artiste (normalisé) → photo, pour les cartes
    this.picJob = null;
    try {
      this.pics = JSON.parse(localStorage.getItem(PICS) || "{}") ?? {};
    } catch {}
    try {
      const d = JSON.parse(localStorage.getItem(KEY) || "null");
      if (d?.v === 2 && Date.now() - d.at < TTL && CAPS.every((c) => d.m?.[c.id])) this.members = d.m;
    } catch {}
  }

  get ready() {
    return !!this.members;
  }

  /** Lit les radios des repères (une fois toutes les deux semaines), en douceur pour Deezer. */
  ensure() {
    if (this.members || this.job) return this.job ?? Promise.resolve();
    this.job = (async () => {
      const m = {};
      let ok = 0;
      for (const cap of CAPS) {
        const counts = {};
        const radios = await Promise.all(cap.refs.slice(0, RADIOS).map((name) => this.h.radioFor(name).catch(() => [])));
        for (const list of radios) {
          if (list.length) ok++;
          for (const k of new Set(list.map((t) => norm(t.artist)))) if (k) counts[k] = (counts[k] ?? 0) + 1;
        }
        for (const r of cap.refs) counts[norm(r)] = (counts[norm(r)] ?? 0) + RADIOS; // un repère est au cœur de son cap
        m[cap.id] = counts;
        await new Promise((r) => setTimeout(r, 650));
      }
      // Deezer a trop peu répondu : on ne garde rien (on réessaiera), plutôt que des caps faussés pour deux semaines.
      if (ok < CAPS.length * RADIOS * 0.6) return;
      this.members = m;
      try {
        localStorage.setItem(KEY, JSON.stringify({ v: 2, at: Date.now(), m }));
      } catch {}
      this.h.onChange?.();
    })()
      .catch(() => {})
      .finally(() => (this.job = null));
    return this.job;
  }

  /** L'artiste qui « fait l'affiche » d'un cap : ton premier artiste bien ancré dans ce coin, sinon son premier repère. */
  lead(id, mine = this.mine()) {
    return mine.get(id)?.find((a) => a.hits >= 2)?.name ?? CAPS.find((c) => c.id === id)?.refs[0] ?? "";
  }

  /** Va chercher les photos qui manquent (une par cap), en douceur, puis prévient l'affichage. */
  loadPics() {
    if (this.picJob || !this.h.picFor) return this.picJob ?? Promise.resolve();
    const mine = this.mine();
    const need = [...new Set(CAPS.map((c) => this.lead(c.id, mine)))].filter((n) => n && this.pics[norm(n)] === undefined);
    if (!need.length) return Promise.resolve();
    this.picJob = (async () => {
      for (const name of need) {
        const url = await Promise.resolve(this.h.picFor(name)).catch(() => null);
        if (url !== null) this.pics[norm(name)] = url ?? "";
        await new Promise((r) => setTimeout(r, 160));
      }
      try {
        localStorage.setItem(PICS, JSON.stringify(this.pics));
      } catch {}
      this.h.onChange?.();
    })()
      .catch(() => {})
      .finally(() => (this.picJob = null));
    return this.picJob;
  }

  /** Tes artistes rangés par cap : chacun va dans le cap où il est le plus présent (à égalité : dans les deux). */
  mine() {
    const out = new Map(CAPS.map((c) => [c.id, []]));
    if (!this.members) return out;
    for (const a of this.h.artists?.() ?? []) {
      const k = norm(a.name);
      if (!k) continue;
      let best = 0;
      for (const c of CAPS) best = Math.max(best, this.members[c.id][k] ?? 0);
      if (!best) continue;
      for (const c of CAPS) if ((this.members[c.id][k] ?? 0) === best) out.get(c.id).push({ name: a.name, w: a.w ?? 1, hits: best });
    }
    for (const l of out.values()) l.sort((x, y) => y.w * (1 + y.hits) - x.w * (1 + x.hits));
    return out;
  }

  /**
   * Les caps tels qu'on les affiche : [{ id, label, mine: [noms], refs: [noms], share }].
   * share (0 à 1) = la place de ce cap dans tes écoutes (1 = ton cap principal, 0 = à explorer).
   */
  list() {
    const mine = this.mine();
    const weight = (id) => mine.get(id).reduce((s, a) => s + a.w, 0);
    const max = Math.max(1e-9, ...CAPS.map((c) => weight(c.id)));
    // Les caps faits d'une playlist passent devant : ce sont les plus « toi ».
    const lists = (this.h.lists?.() ?? []).map((p) => ({
      id: LIST + p.id,
      label: p.name,
      list: true,
      lead: p.artists[0]?.name ?? "",
      pic: p.img ?? "",
      mine: p.artists.slice(0, 5).map((a) => a.name),
      count: p.artists.length,
      refs: p.artists.slice(0, 4).map((a) => a.name),
      share: 2,
    }));
    return [...lists, ...this.styles(mine, weight, max)];
  }

  styles(mine, weight, max) {
    return CAPS.map((c) => ({
      id: c.id,
      label: c.label,
      lead: this.lead(c.id, mine),
      pic: this.pics[norm(this.lead(c.id, mine))] ?? "",
      mine: mine.get(c.id).slice(0, 5).map((a) => a.name),
      count: mine.get(c.id).length,
      refs: c.refs.slice(0, 4),
      share: mine.get(c.id).length ? Math.max(0.12, Math.sqrt(weight(c.id) / max)) : 0,
    }));
  }

  /** De quoi lancer le Radar vers ce cap : tes artistes du coin d'abord, les repères ensuite. */
  plan(id) {
    if (id.startsWith(LIST)) {
      const p = (this.h.lists?.() ?? []).find((x) => LIST + x.id === id);
      if (!p?.artists.length) return null;
      // Tous ses artistes marquants comptent (pas seulement ceux qui se ressemblent) : c'est le mélange qui fait la playlist.
      const top = p.artists.slice(0, 9);
      const seedArtists = top.map((a, i) => ({ name: a.name, w: Math.max(1.1, 2.6 - i * 0.18) }));
      return { id, label: p.name, vibe: `dans l'esprit de ta playlist « ${p.name} »`, seedArtists, anchors: top.slice(0, 6).map((a) => a.name), mine: top.length, list: true, wide: true, favor: p.uris ?? [] };
    }
    const cap = CAPS.find((c) => c.id === id);
    if (!cap) return null;
    const mine = this.mine().get(id);
    const seen = new Set();
    const seedArtists = [];
    const add = (name, w) => {
      const k = norm(name);
      if (!k || seen.has(k)) return;
      seen.add(k);
      seedArtists.push({ name, w });
    };
    // Un de tes artistes ne sert d'ancre que s'il est bien de ce coin (présent dans plusieurs radios de repères).
    const solid = mine.filter((a) => a.hits >= 2);
    solid.slice(0, 5).forEach((a, i) => add(a.name, 2.5 - i * 0.25));
    cap.refs.slice(0, 5).forEach((r, i) => add(r, solid.length ? 1.2 - i * 0.1 : 2.5 - i * 0.3));
    mine.filter((a) => a.hits < 2).slice(0, 3).forEach((a) => add(a.name, 0.8));
    return { id, label: cap.label, vibe: cap.vibe, seedArtists, anchors: seedArtists.slice(0, 6).map((s) => s.name), mine: solid.length };
  }

  /**
   * Après plusieurs « changer d'ambiance » dans un cap : le cap suivant. D'abord un voisin (un style
   * proche), en préférant ceux où tu as déjà des artistes ; sinon n'importe quel cap pas encore visité.
   */
  next(id, visited = []) {
    const seen = new Set([id, ...visited]);
    const mine = this.mine();
    const score = (c) => mine.get(c)?.length ?? 0;
    const near = (CAPS.find((c) => c.id === id)?.near ?? []).filter((c) => !seen.has(c));
    const rest = CAPS.map((c) => c.id).filter((c) => !seen.has(c) && !near.includes(c));
    const pick = [...near].sort((a, b) => score(b) - score(a))[0] ?? [...rest].sort((a, b) => score(b) - score(a))[0];
    return pick ? this.plan(pick) : null;
  }
}
