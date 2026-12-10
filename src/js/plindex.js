// Ce que contiennent tes playlists, pour reconnaître un son qui y est déjà.
//
// Lu doucement (une page de 100 titres toutes les 1,5 s) pour ménager le quota Spotify, et seulement
// pour les playlists qui ont changé depuis la dernière fois (Spotify donne une « empreinte » de chaque
// version de playlist). Gardé sur ton PC.

import * as sp from "./api.js";

const KEY = "plIndex";
const PAGE_DELAY = 1500;
const MAX_PER_LIST = 1000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) || "null");
    if (d?.v === 1) return d;
  } catch {}
  return { v: 1, lists: {}, tracks: {} }; // lists : id → { snap, name } ; tracks : uri → { p: [ids], a: [artistes] }
}

class PlaylistIndex {
  constructor() {
    this.d = load();
    this.running = false;
  }

  /** Nom d'une playlist qui contient ce titre (ou null). */
  playlistOf(uri) {
    const ids = this.d.tracks[uri]?.p;
    if (!ids?.length) return null;
    return this.d.lists[ids[0]]?.name ?? null;
  }

  /** Tous les titres de tes playlists : [{ u, artists }]. */
  tracks() {
    return Object.entries(this.d.tracks).map(([u, t]) => ({ u, artists: t.a ?? [] }));
  }

  /** Ce que contient une playlist : ses titres, et ses artistes du plus présent au moins présent ([{ name, n }]). */
  content(id) {
    const count = new Map();
    const uris = [];
    for (const [u, t] of Object.entries(this.d.tracks)) {
      if (!t.p?.includes(id)) continue;
      uris.push(u);
      const a = t.a?.[0];
      if (a) count.set(a, (count.get(a) ?? 0) + 1);
    }
    return { uris, artists: [...count].map(([name, n]) => ({ name, n })).sort((x, y) => y.n - x.n) };
  }

  /** Met à jour l'index pour les playlists qui ont changé (en arrière-plan, sans se presser). */
  async refresh(playlists) {
    if (this.running || !playlists?.length) return;
    this.running = true;
    try {
      const alive = new Set(playlists.map((p) => p.id));
      // Playlists supprimées : on les oublie.
      for (const id of Object.keys(this.d.lists)) if (!alive.has(id)) this.drop(id);
      for (const p of playlists) {
        const known = this.d.lists[p.id];
        if (known && known.snap === p.snapshot_id) {
          known.name = p.name;
          continue;
        }
        const uris = new Map();
        let ok = true;
        for (let offset = 0; offset < MAX_PER_LIST; offset += 100) {
          const page = await sp.playlistItems(p.id, offset).catch(() => null);
          if (!page) {
            ok = offset > 0; // playlist illisible (ex. faite par Spotify) : on garde ce qu'on a
            break;
          }
          for (const it of page.items ?? []) {
            const t = it?.track ?? it?.item;
            if (t?.uri?.startsWith("spotify:track:")) uris.set(t.uri, (t.artists ?? []).map((a) => a.name).filter(Boolean));
          }
          if (!page.next) break;
          await sleep(PAGE_DELAY);
        }
        if (!ok) continue;
        this.drop(p.id);
        for (const [u, a] of uris) {
          const t = (this.d.tracks[u] ??= { p: [], a });
          if (!t.p.includes(p.id)) t.p.push(p.id);
          if (!t.a?.length) t.a = a;
        }
        this.d.lists[p.id] = { snap: p.snapshot_id, name: p.name };
        this.save();
        await sleep(PAGE_DELAY);
      }
    } finally {
      this.running = false;
      this.save();
    }
  }

  drop(id) {
    delete this.d.lists[id];
    for (const [u, t] of Object.entries(this.d.tracks)) {
      t.p = t.p.filter((x) => x !== id);
      if (!t.p.length) delete this.d.tracks[u];
    }
  }

  save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.d));
    } catch {}
  }
}

export const plIndex = new PlaylistIndex();
