// Aléatoire intelligent, version Opale.
// Spotify ne laisse pas les applis extérieures activer son propre « aléatoire intelligent » : on le refait.
//
// Choix des titres, d'abord par les « radios » Deezer (titre par titre, l'ambiance plutôt que les tubes) :
// pour les artistes de ce que tu écoutes en ce moment (titre en cours, suivants, derniers joués),
// on récupère la radio Deezer de chacun ; un titre qui revient dans les radios de PLUSIEURS de ces
// artistes colle à l'ambiance du moment. Filtré par genre, puis retrouvé sur Spotify.
// Si ça ne donne rien, l'ancienne méthode prend le relais :
// 1. On repère les artistes qui reviennent le plus dans ce que tu écoutes (file + titres déjà joués).
// 2. Pour chacun, on récupère ses artistes « proches » (Deezer).
// 3. Un artiste proche de PLUSIEURS de tes artistes marque des points : c'est lui qui colle à l'ensemble.
// 4. On vérifie qu'il est du même style : le genre de ses albums (Deezer) doit coller aux genres
//    de ce que tu écoutes (un artiste « proche » d'un autre style passe loin derrière).
// 5. On prend un de ses titres les plus écoutés, et on le retrouve sur Spotify.
//
// Placement : écart aléatoire de 2 à 5 titres entre deux suggestions, affichées à leur place dans la file
// (voir queue-edit.js pour la façon dont elles sont envoyées à Spotify au bon moment).

import * as sp from "./api.js";
import { cleanTitle } from "./lyrics.js";
import { artistGenre, genreProfile, genreFit } from "./genre.js";
import { taste } from "./taste.js";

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
  const j = JSON.parse(await invoke("deezer", { path }));
  // Deezer répond « 200 » même quand il refuse (trop de demandes d'un coup) : on le traite comme une erreur,
  // pour ne rien garder en mémoire de faux.
  if (j?.error) throw new Error(j.error.message || "Deezer indisponible");
  return j;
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
    this.seedIds = new Map(); // artiste → identifiant Deezer (pour connaître son genre)
    this.radios = new Map(); // artiste → titres de sa radio Deezer
    this.recentArtists = []; // derniers artistes suggérés (pour varier)
  }

  isSuggestion(uri) {
    return !!uri && (this.session.has(uri) || this.overlay.inserts.some((i) => i.kind === "smart" && i.track.uri === uri));
  }

  setEnabled(on) {
    this.on = on;
    localStorage.setItem("smart", on ? "on" : "off");
    // On retire les suggestions prévues ; celles déjà envoyées à Spotify seront sautées quand elles arrivent.
    this.overlay.inserts = this.overlay.inserts.filter((i) => i.kind !== "smart");
    if (!on) {
      const sent = [...this.session].filter((u) => (this.overlay.expected.get(u) ?? 0) > 0);
      if (sent.length) this.overlay.h.onOrphans?.(sent);
    }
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
      this.seedIds.set(key, id);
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
    list = list.sort((a, b) => b.score - a.score).slice(0, 14);
    // Style : genres de ce que tu écoutes, comparés à celui de chaque candidat.
    const profile = await genreProfile(chosen.map((s) => ({ id: this.seedIds.get(norm(s.name)), w: s.n })).filter((x) => x.id)).catch(() => null);
    if (profile?.size) {
      const genres = await Promise.all(list.map((c) => artistGenre(c.id)));
      list.forEach((c, i) => (c.score *= genreFit(profile, genres[i])));
    }
    return list.sort((a, b) => b.score - a.score).slice(0, 8);
  }

  /** Radio Deezer d'un artiste : des titres de la même ambiance (gardée en mémoire pour la session). */
  async radioOf(name) {
    const key = norm(name);
    if (this.radios.has(key)) return this.radios.get(key);
    const job = (async () => {
      let id = this.seedIds.get(key);
      if (!id) {
        const found = await deezer(`/search/artist?q=${encodeURIComponent(name)}&limit=1`);
        id = found?.data?.[0]?.id;
        if (!id) return [];
        this.seedIds.set(key, id);
      }
      const r = await deezer(`/artist/${id}/radio?limit=40`);
      return (r?.data ?? []).filter((t) => t?.title && t.artist?.name).map((t) => ({ title: t.title, artist: t.artist.name, artistId: t.artist.id }));
    })();
    this.radios.set(key, job);
    job.catch(() => this.radios.delete(key));
    return job;
  }

  /** Un titre qui revient dans les radios de plusieurs artistes de ce que tu écoutes en ce moment. */
  async pickFromRadio(upcoming, exclude) {
    // Ambiance du moment : le titre en cours et les suivants comptent plus que le reste de la playlist.
    const counts = new Map();
    const add = (name, w) => {
      const k = norm(name);
      if (!k) return;
      const c = counts.get(k) ?? { name, n: 0 };
      c.n += w;
      counts.set(k, c);
    };
    upcoming.slice(0, 10).forEach((t, i) => {
      if (this.isSuggestion(t.uri)) return;
      for (const a of (t.artists ?? []).slice(0, 2)) if (a?.name) add(a.name, i < 4 ? 1.5 : 1);
    });
    this.history.slice(-8).forEach((name) => add(name, 0.8));
    const seeds = [...counts.values()].sort((a, b) => b.n - a.n).slice(0, 6);
    if (!seeds.length) return null;

    const radios = await Promise.all(seeds.map((s) => this.radioOf(s.name).catch(() => [])));
    const seen = new Set([...upcoming.map((t) => `${norm(t.artists?.[0]?.name)}|${norm(cleanTitle(t.name ?? ""))}`)]);
    const pool = new Map();
    radios.forEach((list, si) => {
      list.forEach((t, i) => {
        const key = `${norm(t.artist)}|${norm(cleanTitle(t.title))}`;
        if (seen.has(key)) return;
        const c = pool.get(key) ?? { ...t, score: 0, seeds: new Set() };
        c.score += seeds[si].n * (1 - i / 60);
        c.seeds.add(si);
        pool.set(key, c);
      });
    });
    let list = [...pool.values()];
    for (const c of list) {
      c.score *= 1 + 0.9 * (c.seeds.size - 1); // présent dans plusieurs radios : colle à l'ensemble
      if (this.recentArtists.includes(norm(c.artist))) c.score *= 0.25; // on varie les artistes
      c.score *= taste.artist(c.artist); // un artiste que tu passes vite d'habitude passe derrière
    }
    // Si des titres reviennent dans plusieurs radios, on ne garde qu'eux.
    if (list.filter((c) => c.seeds.size >= 2).length >= 3) list = list.filter((c) => c.seeds.size >= 2);
    list = list.sort((a, b) => b.score - a.score).slice(0, 16);
    // Style : genre de chaque candidat comparé à celui de ce que tu écoutes.
    const profile = await genreProfile(seeds.map((s) => ({ id: this.seedIds.get(norm(s.name)), w: s.n })).filter((x) => x.id)).catch(() => null);
    if (profile?.size) {
      const genres = await Promise.all(list.map((c) => artistGenre(c.artistId)));
      list.forEach((c, i) => (c.score *= genreFit(profile, genres[i])));
      list.sort((a, b) => b.score - a.score);
    }
    // Tirage pondéré parmi les meilleurs, puis on le retrouve sur Spotify.
    const pool2 = list.slice(0, 8);
    for (let tries = 0; tries < 4 && pool2.length; tries++) {
      const total = pool2.reduce((n, c) => n + c.score, 0);
      let r = Math.random() * total;
      const idx = Math.max(0, pool2.findIndex((c) => (r -= c.score) <= 0));
      const c = pool2.splice(idx, 1)[0];
      const found = await sp.findTrack(cleanTitle(c.title), c.artist).catch(() => null);
      if (found && !this.seen.has(found.uri) && !exclude.has(found.uri) && !this.added.has(found.uri) && !this.isSuggestion(found.uri)) {
        this.recentArtists = [norm(c.artist), ...this.recentArtists].slice(0, 4);
        return found;
      }
    }
    return null;
  }

  async pick(upcoming, exclude) {
    const viaRadio = await this.pickFromRadio(upcoming, exclude).catch(() => null);
    if (viaRadio) return viaRadio;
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
