// File d'attente « modifiable », par-dessus celle de Spotify.
//
// Spotify ne laisse pas une appli extérieure déplacer ou retirer un titre de la file : on le simule.
// - Insérer un titre à une place = le prévoir « après tel titre », et l'envoyer à Spotify
//   (en « prochain titre ») au moment où ce titre commence.
// - Retirer un titre = le cacher, et le sauter automatiquement s'il démarre quand même.
// - Déplacer = retirer de sa place + insérer à la nouvelle.
// Les suggestions de l'aléatoire intelligent utilisent le même mécanisme (kind « smart »).

import * as sp from "./api.js";

const bump = (map, key, n) => {
  const v = (map.get(key) ?? 0) + n;
  if (v > 0) map.set(key, v);
  else map.delete(key);
};
/** Retire 1 au compteur s'il est positif ; renvoie vrai si c'était le cas. */
const take = (map, key) => {
  if (!map.get(key)) return false;
  bump(map, key, -1);
  return true;
};

let nextId = 1;

export class QueueOverlay {
  /** handlers = { getDeviceId(), onChange(), onQueued(), onError(e) } */
  constructor(handlers) {
    this.h = handlers;
    this.inserts = []; // { id, after: uri, track, kind: "move" | "smart" }
    this.hidden = new Map(); // uri → nombre de passages à sauter
    this.expected = new Map(); // uri → envoyé à Spotify, va être joué depuis la file
    this.sentAfter = new Map(); // uri → titre du Radar envoyé juste après lui (pour garder deux titres d'avance)
    this.context = undefined;
    this.skipNext = false;
    this.working = Promise.resolve();
    this.paused = false; // pendant le DJ de Spotify : rien n'est envoyé à sa file (ça arrêterait le DJ)
  }

  /** DJ en cours : on n'envoie plus rien à la file de Spotify (ajouter un titre met fin au DJ). */
  setPaused(on) {
    this.paused = on;
    if (on) {
      this.inserts = [];
      this.hidden.clear();
      this.expected.clear();
      this.h.onChange?.();
    }
  }

  serial(fn) {
    this.working = this.working.then(fn).catch((e) => this.h.onError?.(e));
    return this.working;
  }

  /** Nouvelle playlist / nouvel album : les modifications d'avant ne s'appliquent plus. */
  setContext(uri) {
    if (uri === this.context) return;
    const first = this.context === undefined;
    this.context = uri;
    if (first) return;
    // Titres déjà envoyés à Spotify pour l'ancienne playlist : ils resteraient dans sa file et joueraient
    // sans prévenir. On les signale pour qu'ils soient sautés automatiquement.
    const leftovers = [...this.expected.entries()].filter(([, n]) => n > 0).map(([u]) => u);
    if (leftovers.length) this.h.onOrphans?.(leftovers);
    this.inserts = [];
    this.hidden.clear();
    this.expected.clear();
    this.h.onChange?.();
  }

  /** Retire des titres prévus (pas encore envoyés à Spotify). */
  unplan(uris) {
    const set = new Set(uris);
    const before = this.inserts.length;
    this.inserts = this.inserts.filter((i) => i.sent || !set.has(i.track.uri));
    if (this.inserts.length !== before) this.h.onChange?.();
  }

  /**
   * La file telle qu'on l'affiche : celle de Spotify, sans les titres retirés,
   * avec les titres insérés à leur place.
   * entries : [{ track, kind: "base" | "sent" | "move" | "smart", insert?, baseIndex? }]
   */
  view(queueData) {
    const current = queueData?.currently_playing ?? null;
    const base = (queueData?.queue ?? []).filter(Boolean);
    const exp = new Map(this.expected);
    const hid = new Map(this.hidden);
    const entries = [];
    const placed = new Set();
    const addAfter = (uri, depth = 0) => {
      if (depth > 20) return;
      for (const ins of this.inserts) {
        if (ins.after !== uri || placed.has(ins.id)) continue;
        placed.add(ins.id);
        entries.push({ track: ins.track, kind: ins.kind, insert: ins });
        addAfter(ins.track.uri, depth + 1);
      }
    };
    if (current) addAfter(current.uri);
    let skipNext = false;
    base.forEach((item, baseIndex) => {
      if (take(exp, item.uri)) entries.push({ track: item, kind: "sent", baseIndex });
      else if (take(hid, item.uri)) {
        if (baseIndex === 0) skipNext = true; // le prochain titre de Spotify va être sauté
        return;
      } else entries.push({ track: item, kind: "base", baseIndex });
      addAfter(item.uri);
    });
    this.skipNext = skipNext;
    return { current, entries };
  }

  /** Retire les insertions dont le titre « d'avant » n'est plus dans la file (saut, autre playlist…). */
  prune(queueData) {
    const v = this.view(queueData);
    const present = new Set([v.current?.uri, ...v.entries.map((e) => e.track.uri)]);
    const before = this.inserts.length;
    this.inserts = this.inserts.filter((i) => present.has(i.after));
    if (this.inserts.length !== before) this.h.onChange?.();
  }

  /**
   * Un titre démarre. Renvoie "skip" s'il faut le sauter (titre retiré de la file),
   * sinon envoie à Spotify les titres prévus juste après lui.
   */
  onTrack(uri) {
    if (!uri) return "play";
    // Un titre déplacé existe en deux exemplaires : la copie envoyée (jouée) puis l'original (sauté).
    // Un titre envoyé puis mis de côté (changement d'ambiance) n'est plus compté comme envoyé : il est sauté.
    if (take(this.expected, uri)) {
      this.fire(uri);
      return "play";
    }
    if (take(this.hidden, uri)) return "skip";
    this.fire(uri);
    return "play";
  }

  fire(uri) {
    if (this.paused) return;
    const due = this.inserts.filter((i) => i.after === uri);
    // Radar : DEUX titres d'avance chez Spotify. Avec un seul, un « suivant » rapide vidait sa file, et
    // Spotify enchaînait tout seul avec n'importe quoi.
    const first = due.find((i) => i.kind === "radar")?.track.uri ?? this.sentAfter.get(uri);
    if (first) due.push(...this.inserts.filter((i) => i.after === first && i.kind === "radar"));
    if (due.length) this.serial(() => this.send(due));
  }

  /** Spotify joue ce titre sous un autre identifiant que celui envoyé : la file suit le nouveau. */
  rename(from, to) {
    if (!from || !to || from === to) return;
    for (const i of this.inserts) if (i.after === from) i.after = to;
    if (take(this.expected, from)) bump(this.expected, to, 1);
    if (this.sentAfter.has(from)) this.sentAfter.set(to, this.sentAfter.get(from));
  }

  async send(list) {
    let sent = false;
    for (const ins of list) {
      if (!this.inserts.includes(ins)) continue;
      await sp.addToQueue(ins.track.uri, this.h.getDeviceId());
      this.inserts = this.inserts.filter((i) => i !== ins);
      bump(this.expected, ins.track.uri, 1);
      if (ins.kind === "radar") {
        this.sentAfter.set(ins.after, ins.track.uri);
        if (this.sentAfter.size > 60) this.sentAfter.delete(this.sentAfter.keys().next().value);
      }
      ins.sent = true;
      this.h.onSent?.(ins);
      sent = true;
    }
    if (sent) this.h.onQueued?.();
  }

  /**
   * Prévoit un titre juste après `after`. first = le placer avant les autres titres prévus au même endroit.
   * Si `after` est le titre en cours, il part tout de suite chez Spotify.
   */
  insertAfter(after, track, kind, { first = false, currentUri } = {}) {
    const ins = { id: nextId++, after, track, kind };
    const at = first ? this.inserts.findIndex((i) => i.after === after) : -1;
    if (at >= 0) this.inserts.splice(at, 0, ins);
    else this.inserts.push(ins);
    if (after === currentUri) this.serial(() => this.send([ins]));
    return ins;
  }

  /** Les titres prévus après celui-ci se raccrochent au titre d'avant (sinon ils ne partiraient jamais). */
  reanchor(uri, newAfter) {
    for (const i of this.inserts) if (i.after === uri) i.after = newAfter;
  }

  /** Enlève une ligne de la file affichée. entries = la vue actuelle, idx = index de la ligne. */
  detach(entries, idx, currentUri) {
    const e = entries[idx];
    const prev = idx > 0 ? entries[idx - 1].track.uri : currentUri;
    if (e.insert) {
      this.inserts = this.inserts.filter((i) => i !== e.insert);
    } else {
      if (e.kind === "sent") bump(this.expected, e.track.uri, -1);
      bump(this.hidden, e.track.uri, 1);
    }
    this.reanchor(e.track.uri, prev);
    return e;
  }

  /** Met de côté des titres déjà envoyés à Spotify : ils disparaissent de la file et seront sautés. */
  hideUris(uris) {
    for (const u of uris) {
      if ((this.expected.get(u) ?? 0) > 0) bump(this.expected, u, -1); // il ne compte plus comme « envoyé »
      bump(this.hidden, u, 1);
    }
    if (uris.length) this.h.onChange?.();
  }

  remove(queueData, idx) {
    const v = this.view(queueData);
    if (!v.entries[idx]) return;
    this.detach(v.entries, idx, v.current?.uri);
    this.h.onChange?.();
  }

  /** Déplace la ligne `from` à la place `to` (index dans la file affichée). */
  move(queueData, from, to) {
    const v = this.view(queueData);
    const entries = v.entries;
    if (!entries[from] || from === to) return;
    const currentUri = v.current?.uri;
    const e = this.detach(entries, from, currentUri);
    const rest = entries.filter((_, i) => i !== from);
    const anchor = to <= 0 ? currentUri : rest[to - 1]?.track.uri ?? rest.at(-1)?.track.uri ?? currentUri;
    const kind = e.kind === "smart" || e.insert?.kind === "smart" ? "smart" : "move";
    this.insertAfter(anchor, e.track, kind, { first: true, currentUri });
    this.h.onChange?.();
  }

  /** Jouer tout de suite une ligne prévue (pas encore chez Spotify). */
  playNow(ins, next) {
    return this.serial(async () => {
      await this.send([ins]);
      await next();
    });
  }
}
