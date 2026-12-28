// La mémoire du Radar : ce que tu as entendu, quand, et ce que tu en as fait. Elle reste d'une séance
// à l'autre (sur ton PC, rien n'est envoyé) et sert à trois choses :
//
// 1. Ne pas tourner en rond. Un son déjà entendu se repose avant de pouvoir revenir (au moins dix jours,
//    beaucoup plus s'il a été passé), et un artiste très joué ces jours-ci laisse la place aux autres.
//    Les sons sont reconnus à leur titre et à leur artiste : une autre version du même son compte aussi.
// 2. Apprendre tes goûts artiste par artiste. Chaque son gardé ou passé note son artiste.
// 3. Deviner pour ceux que tu ne connais pas. Les artistes qui reviennent dans les mêmes radios et les
//    mêmes playlists se ressemblent : si tu gardes les voisins d'un artiste, il a de bonnes chances de te
//    plaire ; si tu les passes, non.

import { cleanTitle } from "./lyrics.js";

const KEY = "radarMind";
const HOUR = 36e5;
const DAY = 24; // les dates sont rangées en heures : deux fois plus court à enregistrer
const MAX_SONGS = 3500;
const MAX_BASKETS = 260;
const KINDS = ["full", "part", "skip", "quick"];
const REST = { full: 10, part: 18, skip: 60, quick: 200 }; // jours de repos avant qu'un son puisse revenir
const SHOWN_REST = 3; // jours : proposé par le Radar mais pas joué (séance arrêtée avant)
const PRIOR = 3; // poids des voisins face à ce que tu as montré toi-même

const norm = (s) => (s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
const now = () => Math.floor(Date.now() / HOUR);
const fade = (v, hours, half) => v * 0.5 ** (Math.max(0, hours) / (half * DAY));

/** Un même son, quelle que soit la version : « Titre (feat. X) » et « Titre - Remastered » n'en font qu'un. */
export function songKey(title, artist) {
  const t = norm(cleanTitle(title ?? "")).replace(/\s*[([].*$/, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return `${norm(artist)}|${t || norm(title)}`;
}

function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) || "null");
    if (d?.v === 1) return d;
  } catch {}
  return { v: 1, songs: {}, uris: {}, arts: {}, rest: {}, shown: {}, anchors: {}, days: {}, baskets: [] };
}

export class Mind {
  constructor() {
    this.d = load();
    this.saveTimer = 0;
    this.index();
  }

  /** Première fois : on part de ce qu'Opale sait déjà (historique daté, stats du mois, anciens passages du Radar). */
  seed({ history = [], stats = null, played = [] } = {}) {
    if (this.d.seeded) return;
    const t = now();
    const put = (uri, title, artist, hour, kind = 0) => {
      const e = [hour, 1, kind];
      if (uri && !(this.d.uris[uri]?.[0] > hour)) this.d.uris[uri] = e;
      if (title && artist) {
        const k = songKey(title, artist);
        if (!(this.d.songs[k]?.[0] > hour)) this.d.songs[k] = e;
      }
    };
    for (const u of played) put(u, "", "", t - 8 * DAY);
    if (stats) {
      const months = Object.keys(stats.months ?? {}).sort();
      months.forEach((mk, i) => {
        const [y, m] = mk.split("-").map(Number);
        const end = Math.min(t - DAY, Math.floor(new Date(y, m, 1).getTime() / HOUR));
        for (const uri of Object.keys(stats.months[mk].t ?? {})) {
          const meta = stats.meta?.t?.[uri];
          put(uri, meta?.name, (meta?.artists ?? "").split(",")[0], i === months.length - 1 ? t - 4 * DAY : end);
        }
      });
    }
    for (const e of history) if (e?.uri) put(e.uri, e.name, (e.sub ?? "").split(",")[0], Math.floor((e.at ?? Date.now() - 864e5) / HOUR));
    this.d.seeded = 1;
    this.save();
  }

  // ───────────────────────── ce que tu écoutes ─────────────────────────

  /** Une écoute vient de finir. t = { uri, title, artist } ; kind = full, part, skip ou quick. */
  hear(t, kind, { radar = false, fresh = false, at = Date.now() } = {}) {
    const slot = KINDS.indexOf(kind);
    if (slot < 0 || !t?.uri) return;
    const h = Math.floor(at / HOUR);
    const bump = (map, k) => {
      const n = (map[k]?.[1] ?? 0) + 1;
      delete map[k]; // remis en fin : les plus anciens partent les premiers au ménage
      map[k] = [h, n, slot];
    };
    bump(this.d.uris, t.uri);
    const ak = norm(t.artist);
    if (t.title && ak) bump(this.d.songs, songKey(t.title, t.artist));
    if (!ak) return this.save();
    const a = this.d.arts[ak] ?? [0, 0, h];
    const dt = h - a[2];
    this.d.arts[ak] = [fade(a[0], dt, 75) + [1, 0.35, 0, 0][slot], fade(a[1], dt, 75) + [0, 0, 0.6, 1][slot], h];
    this.tire(ak, slot === 3 ? 0.4 : 1, h);
    if (radar && fresh) {
      const day = Math.floor(h / DAY);
      const d = (this.d.days[day] ??= [0, 0]);
      d[0]++;
      if (slot <= 1) d[1]++;
      for (const k of Object.keys(this.d.days)) if (k < day - 60) delete this.d.days[k];
    }
    this.save();
  }

  /** Lassitude d'un artiste : elle monte à chaque passage et retombe de moitié en quatre jours. */
  tire(ak, by, h = now()) {
    const r = this.d.rest[ak] ?? [0, h];
    this.d.rest[ak] = [fade(r[0], h - r[1], 4) + by, h];
  }

  /** Un geste clair (« plus comme ça », un like) : l'artiste compte tout de suite, sans attendre la fin du titre. */
  love(artist, by = 1.2) {
    const ak = norm(artist);
    if (!ak) return;
    const [g, b] = this.own(ak);
    this.d.arts[ak] = [g + by, b * 0.6, now()];
    this.save();
  }

  /** « Je m'en lasse » : ce son se repose trois mois, son artiste quelques jours. Ça ne veut pas dire que tu ne l'aimes pas. */
  weary(t) {
    const h = now();
    for (const [map, k] of [[this.d.uris, t.uri], [this.d.songs, songKey(t.title, t.artist)]]) map[k] = [h + 80 * DAY, (map[k]?.[1] ?? 0) + 1, 0];
    this.tire(norm(t.artist), 4);
    this.save();
  }

  // ───────────────────────── ne pas tourner en rond ─────────────────────────

  entry(uri, key) {
    const a = this.d.uris[uri];
    const b = key ? this.d.songs[key] : null;
    return !a ? b : !b ? a : a[0] >= b[0] ? a : b;
  }

  /** Jours écoulés depuis la dernière fois (Infini : jamais entendu). */
  daysSince(uri, key) {
    const e = this.entry(uri, key);
    return e ? (now() - e[0]) / DAY : Infinity;
  }

  /** Un son que tu connais peut-il revenir ? */
  rested(uri, key) {
    const e = this.entry(uri, key);
    if (!e) return true;
    return (now() - e[0]) / DAY >= REST[KINDS[e[2]]] + Math.min(20, (e[1] - 1) * 2);
  }

  /** Jamais entendu, et pas déjà proposé ces jours-ci. */
  isNew(uri, key) {
    if (this.entry(uri, key)) return false;
    const s = this.d.shown[key] ?? this.d.shown[uri];
    return s === undefined || now() - s >= SHOWN_REST * DAY;
  }

  show(key) {
    delete this.d.shown[key];
    this.d.shown[key] = now();
    this.save();
  }

  /** 1 = artiste reposé, proche de 0 = beaucoup joué ces jours-ci. */
  freshness(ak) {
    const r = this.d.rest[ak];
    return r ? 1 / (1 + 0.35 * fade(r[0], now() - r[1], 4)) : 1;
  }

  /** Un artiste qui a déjà servi de point de départ récemment laisse son tour. */
  anchorRest(ak) {
    const h = this.d.anchors[ak];
    if (h === undefined) return 1;
    const days = (now() - h) / DAY;
    return days < 1.5 ? 0.06 : days < 4 ? 0.3 : days < 8 ? 0.65 : 1;
  }
  anchored(ak) {
    if (!ak) return;
    this.d.anchors[ak] = now();
    this.save();
  }

  // ───────────────────────── deviner ce qui va te plaire ─────────────────────────

  /** Artistes vus ensemble dans une même radio ou une même playlist. */
  basket(id, names) {
    const list = [...new Set(names.map(norm))].filter(Boolean).slice(0, 45);
    if (list.length < 5) return;
    const old = this.d.baskets.findIndex((b) => b[0] === id);
    if (old >= 0) {
      // une radio relue : ses nouveaux artistes s'ajoutent à ceux d'avant
      for (const n of this.d.baskets[old][1].split("|")) if (list.length < 60 && !list.includes(n)) list.push(n);
      this.d.baskets.splice(old, 1);
    }
    this.d.baskets.push([id, list.join("|")]);
    if (this.d.baskets.length > MAX_BASKETS) this.d.baskets.splice(0, this.d.baskets.length - MAX_BASKETS);
    this.dirty = true;
    this.save();
  }

  index() {
    this.sets = this.d.baskets.map((b) => b[1].split("|"));
    this.where = new Map();
    this.sets.forEach((s, i) => s.forEach((k) => (this.where.get(k) ?? this.where.set(k, []).get(k)).push(i)));
    this.dirty = false;
  }

  /** Ce que tu as montré pour un artiste : [preuves pour, preuves contre]. */
  own(ak) {
    const a = this.d.arts[ak];
    if (!a) return [0, 0];
    const dt = now() - a[2];
    return [fade(a[0], dt, 75), fade(a[1], dt, 75)];
  }

  /** Avis des voisins (−1 à 1), et sur combien de preuves il repose. */
  neighbours(ak) {
    if (this.dirty) this.index();
    const mine = this.where.get(ak);
    if (!mine) return { v: 0, n: 0 };
    const shared = new Map();
    for (const i of mine) for (const k of this.sets[i]) if (k !== ak && this.d.arts[k]) shared.set(k, (shared.get(k) ?? 0) + 1);
    let sum = 0;
    let tot = 0;
    for (const [k, n] of shared) {
      const [g, b] = this.own(k);
      const w = (n / Math.sqrt(mine.length * this.where.get(k).length)) * Math.min(3, g + b);
      sum += (w * (g - b)) / (g + b + 0.5);
      tot += w;
    }
    return { v: sum / (tot + 0.8), n: tot };
  }

  /** À quel point cet artiste devrait te plaire : −1 (non) à 1 (oui), 0 = aucune idée. */
  guess(name) {
    const ak = norm(name);
    const [g, b] = this.own(ak);
    const near = this.neighbours(ak);
    return { v: (g - b + PRIOR * near.v) / (g + b + PRIOR), sure: g + b + near.n };
  }

  /** Artistes que tu gardes vraiment (découverts par le Radar compris), les plus sûrs d'abord. */
  loved(n = 20) {
    return Object.keys(this.d.arts)
      .map((k) => [k, ...this.own(k)])
      .filter(([, g, b]) => g >= 1.5 && g > b * 2)
      .map(([k, g, b]) => ({ name: k, w: Math.min(3, g - b) }))
      .sort((x, y) => y.w - x.w)
      .slice(0, n);
  }

  /** Découvertes gardées : cette semaine et la précédente ({ n, kept } chacune). */
  progress() {
    const today = Math.floor(now() / DAY);
    const sum = (from, to) => Object.entries(this.d.days).reduce((s, [k, [n, kept]]) => (k > today - from && k <= today - to ? { n: s.n + n, kept: s.kept + kept } : s), { n: 0, kept: 0 });
    return { week: sum(7, 0), before: sum(14, 7), known: Object.keys(this.d.songs).length };
  }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 1200);
  }
  flush() {
    const trim = (map, max) => {
      const keys = Object.keys(map);
      if (keys.length > max) for (const k of keys.slice(0, keys.length - max)) delete map[k];
    };
    trim(this.d.songs, MAX_SONGS);
    trim(this.d.uris, MAX_SONGS);
    trim(this.d.arts, 1500);
    trim(this.d.rest, 400);
    trim(this.d.shown, 500);
    trim(this.d.anchors, 80);
    try {
      localStorage.setItem(KEY, JSON.stringify(this.d));
    } catch {}
  }
}

export const mind = new Mind();
