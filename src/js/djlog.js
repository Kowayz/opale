// Ce que le DJ de Spotify te fait écouter, et ta réaction.
//
// Le DJ choisit avec l'algorithme de Spotify (les écoutes de millions de gens) : chaque son qu'il te passe,
// et le fait que tu l'écoutes en entier ou que tu le passes, est un signal précieux pour le Radar d'Opale
// et pour Claude. Gardé sur ton PC (les 400 derniers sons).

import { listenKind } from "./taste.js";

const KEY = "djLog";
const MAX = 400;

function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) || "null");
    if (Array.isArray(d)) return d;
  } catch {}
  return [];
}

class DjLog {
  constructor() {
    this.items = load(); // [{ uri, title, artists: [noms], kind, at }]
  }

  /** Un son du DJ vient de se terminer : `ms` joués sur `duration`. */
  record(card, ms, duration) {
    if (!card?.uri || !(ms > 1500)) return;
    this.items.push({
      uri: card.uri,
      title: card.name,
      artists: (card.artists ?? []).map((a) => a.name).filter(Boolean),
      kind: listenKind(ms, duration),
      at: Date.now(),
    });
    this.items = this.items.slice(-MAX);
    try {
      localStorage.setItem(KEY, JSON.stringify(this.items));
    } catch {}
  }

  /** Sons du DJ que tu as écoutés jusqu'au bout (les plus récents d'abord). */
  loved(n = 20) {
    const seen = new Set();
    return this.items.filter((e) => e.kind === "full" && !seen.has(e.uri) && seen.add(e.uri)).reverse().slice(0, n);
  }

  /** Sons du DJ que tu as passés vite. */
  skipped(n = 12) {
    return this.items.filter((e) => e.kind === "quick" || e.kind === "skip").reverse().slice(0, n);
  }

  /** Artistes que le DJ te passe, avec un score (écouté en entier +1, passé −0,6). */
  artists() {
    const m = new Map();
    for (const e of this.items) {
      const v = { full: 1, part: 0.4, skip: -0.4, quick: -0.6 }[e.kind] ?? 0;
      for (const a of e.artists.slice(0, 2)) m.set(a, (m.get(a) ?? 0) + v);
    }
    return [...m.entries()].map(([name, score]) => ({ name, score })).sort((a, b) => b.score - a.score);
  }
}

export const djLog = new DjLog();
