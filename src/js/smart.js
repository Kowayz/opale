// Aléatoire intelligent, version Opale.
// Spotify ne laisse pas les applis extérieures activer son propre « aléatoire intelligent » : on le refait.
//
// Choix des titres (pour coller à l'ambiance de la playlist, pas à un seul artiste) :
// 1. On repère les artistes qui reviennent le plus dans ce que tu écoutes (file + titres déjà joués).
// 2. Pour chacun, on récupère ses artistes « proches » (Deezer).
// 3. Un artiste proche de PLUSIEURS de tes artistes marque des points : c'est lui qui colle à l'ensemble.
// 4. On prend un de ses titres les plus écoutés, et on le retrouve sur Spotify.
//
// Placement : écart aléatoire de 2 à 5 titres entre deux suggestions, affichées à leur place dans la file
// (voir queue-edit.js pour la façon dont elles sont envoyées à Spotify au bon moment).

import * as sp from "./api.js";
import { cleanTitle } from "./lyrics.js";

const { invoke } = window.__TAURI__.core;
const GAP_MIN = 2;
const GAP_MAX = 5;
const HORIZON = 14;
const MAX_PLANS = 3;
const KEEP = 150;

const randomGap = () => GAP_MIN + Math.floor(Math.random() * (GAP_MAX - GAP_MIN + 1));
const norm = (s) => (s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();

const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

async function deezer(path) {
  return JSON.parse(await invoke("deezer", { path }));
}

export class SmartShuffle {
  /** handlers = { overlay: QueueOverlay, onError(e) } */
  constructor(handlers) {
    this.h = handlers;
    this.overlay = handlers.overlay;
    this.on = localStorage.getItem("smart") === "on";
    // Déjà suggérés un jour (mémorisé) : seulement pour ne pas reproposer les mêmes titres.
    this.added = new Set(JSON.parse(localStorage.getItem("smartAdded") || "[]"));
    // Suggérés pendant CETTE écoute : ceux-là portent l'étiquette « Suggestion ».
    this.session = new Set();
    this.busy = false;
    this.seen = new Set();
    this.history = []; // artistes des derniers titres joués
    this.sinceLast = 1;
    this.related = new Map(); // artiste → artistes proches (Deezer)
    this.recentArtists = []; // derniers artistes suggérés (pour varier)
  }

  isSuggestion(uri) {
    return !!uri && (this.session.has(uri) || this.overlay.inserts.some((i) => i.kind === "smart" && i.track.uri === uri));
  }

  setEnabled(on) {
    this.on = on;
    localStorage.setItem("smart", on ? "on" : "off");
    // On retire les suggestions prévues (celles déjà envoyées à Spotify restent dans sa file).
    this.overlay.inserts = this.overlay.inserts.filter((i) => i.kind !== "smart");
    this.sinceLast = GAP_MAX - 1;
    this.h.onChange?.();
  }

  onTrack(current) {
    if (!current?.uri) return;
    this.seen.add(current.uri);
    for (const a of current.artists ?? []) if (a?.name) this.history.push(a.name);
    this.history = this.history.slice(-60);
    this.sinceLast = this.session.has(current.uri) ? 0 : this.sinceLast + 1;
  }

  // Les recherches de titres (Deezer + Spotify) peuvent prendre plusieurs secondes : elles se font
  // à part, sans bloquer la file (sinon « Lire ensuite » attendrait derrière elles).
  async update(queueData) {
    if (!this.on || this.busy) return;
    this.busy = true;
    try {
      await this.extend(queueData);
    } catch (e) {
      this.h.onError?.(e);
    } finally {
      this.busy = false;
    }
  }

  async extend(queueData) {
    const v = this.overlay.view(queueData);
    const upcoming = [v.current, ...v.entries.map((e) => e.track)].filter(Boolean); // 0 = titre en cours
    const uris = upcoming.map((t) => t.uri);
    const smartPlans = this.overlay.inserts.filter((i) => i.kind === "smart");

    // Dernière suggestion (prévue, déjà dans la file, ou jouée) : point de départ de l'écart suivant.
    const anchors = uris.map((u, i) => (i > 0 && this.isSuggestion(u) ? i - 1 : -Infinity));
    let anchor = Math.max(-(this.sinceLast + 1), ...anchors);
    let planned = smartPlans.length;

    while (planned < MAX_PLANS) {
      const at = Math.max(0, anchor + 1 + randomGap());
      if (at >= Math.min(upcoming.length - 1, HORIZON)) break;
      const after = upcoming[at];
      if (this.isSuggestion(after.uri) || this.isSuggestion(upcoming[at + 1]?.uri)) {
        anchor = at;
        continue;
      }
      const track = await this.pick(upcoming, new Set(uris));
      if (!track || !this.on) break;
      this.overlay.insertAfter(after.uri, track, "smart", { currentUri: v.current?.uri });
      planned++;
      anchor = at;
      this.h.onChange?.();
    }
  }

  // ---------- Choix d'un titre ----------

  /** Artistes qui reviennent le plus (file à venir + titres déjà joués), avec leur poids. */
  profile(upcoming) {
    const counts = new Map();
    const add = (name, w) => {
      const k = norm(name);
      if (!k) return;
      const c = counts.get(k) ?? { name, n: 0 };
      c.n += w;
      counts.set(k, c);
    };
    for (const t of upcoming) for (const a of t.artists ?? []) if (!this.isSuggestion(t.uri)) add(a.name, 1);
    for (const name of this.history) add(name, 0.7);
    return counts;
  }

  async relatedOf(name) {
    const key = norm(name);
    if (this.related.has(key)) return this.related.get(key);
    const job = (async () => {
      const found = await deezer(`/search/artist?q=${encodeURIComponent(name)}&limit=1`);
      const id = found?.data?.[0]?.id;
      if (!id) return [];
      const rel = await deezer(`/artist/${id}/related?limit=30`);
      return (rel?.data ?? []).map((r, i) => ({ id: r.id, name: r.name, rank: i, fans: r.nb_fan ?? 0 }));
    })();
    this.related.set(key, job);
    job.catch(() => this.related.delete(key));
    return job;
  }

  /** Classe les artistes proches de plusieurs de tes artistes à la fois. */
  async candidates(upcoming) {
    const counts = this.profile(upcoming);
    const seeds = [...counts.values()].sort((a, b) => b.n - a.n);
    // Artistes vraiment présents (2 fois ou plus) d'abord ; sinon les premiers venus.
    const strong = seeds.filter((s) => s.n >= 2);
    const chosen = (strong.length >= 2 ? strong : seeds).slice(0, 5);

    const scores = new Map();
    const lists = await Promise.all(chosen.map((s) => this.relatedOf(s.name).catch(() => [])));
    lists.forEach((list, si) => {
      const w = chosen[si].n;
      for (const r of list) {
        const k = norm(r.name);
        const c = scores.get(k) ?? { id: r.id, name: r.name, score: 0, seeds: 0 };
        c.score += w * (1 - r.rank / 40);
        c.seeds++;
        scores.set(k, c);
      }
    });
    for (const [k, c] of scores) {
      if (counts.has(k)) c.score *= 1.35; // artiste déjà présent dans la playlist : bonne ambiance
      if (this.recentArtists.includes(k)) c.score *= 0.25; // on varie
    }
    let list = [...scores.values()];
    // Si des artistes sont proches de plusieurs des tiens, on ne garde qu'eux.
    if (chosen.length > 1 && list.some((c) => c.seeds >= 2)) list = list.filter((c) => c.seeds >= 2);
    return list.sort((a, b) => b.score - a.score).slice(0, 8);
  }

  async pick(upcoming, exclude) {
    const cands = await this.candidates(upcoming);
    // Tirage pondéré parmi les meilleurs, pour ne pas toujours proposer le même artiste.
    const order = [];
    const pool = [...cands];
    while (pool.length) {
      const total = pool.reduce((n, c) => n + c.score, 0);
      let r = Math.random() * total;
      const i = Math.max(0, pool.findIndex((c) => (r -= c.score) <= 0));
      order.push(pool.splice(i, 1)[0]);
    }
    for (const artist of order.slice(0, 4)) {
      const top = await deezer(`/artist/${artist.id}/top?limit=10`).catch(() => null);
      const tracks = shuffle((top?.data ?? []).filter((t) => t.title));
      for (const t of tracks.slice(0, 4)) {
        const found = await sp.findTrack(cleanTitle(t.title), artist.name).catch(() => null);
        if (found && !this.seen.has(found.uri) && !exclude.has(found.uri) && !this.added.has(found.uri) && !this.isSuggestion(found.uri)) {
          this.recentArtists = [norm(artist.name), ...this.recentArtists].slice(0, 4);
          return found;
        }
      }
    }
    return null;
  }

  remember(uri) {
    this.added.add(uri);
    this.session.add(uri);
    const list = [...this.added].slice(-KEEP);
    this.added = new Set(list);
    localStorage.setItem("smartAdded", JSON.stringify(list));
  }
}
