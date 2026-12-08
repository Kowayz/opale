// Tes stats : tops 5 (titres, artistes, albums) du mois et depuis le début, écoutes et temps d'écoute.
//
// Tout est compté par Opale, depuis que tu l'utilises (ListenStats) : une écoute compte à partir
// de 30 secondes, comme chez Spotify, et le temps d'écoute est le temps réellement joué.

import * as sp from "./api.js";
import { taste } from "./taste.js";

const KEY = "listenStats";
const MIN_MS = 30000;
const MAX_TRACKS = 2500; // au-delà, on oublie les titres écoutés une seule fois (localStorage limité)

const monthKey = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};
const blank = () => ({ n: 0, ms: 0, t: {}, a: {}, al: {} });
const idOf = (uri) => uri?.split(":").pop();
// Les artistes sont rangés par nom (simplifié) : l'historique d'Opale n'a que leurs noms.
const artistKey = (name) => (name ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();

export function fmtDuration(ms) {
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${String(m).padStart(2, "0")}` : `${h} h`;
}
const plays = (n) => `${n} écoute${n > 1 ? "s" : ""}`;

// Les pochettes Spotify existent en 64, 300 et 640 px à la même adresse (seul un code change) :
// l'historique ne gardait que la petite, on prend la 300 px pour un affichage net.
const sharp = (url) => (url ? url.replace("ab67616d00004851", "ab67616d00001e02") : url);

// ---------- Compteur d'écoutes ----------

export class ListenStats {
  constructor() {
    let d = null;
    try {
      d = JSON.parse(localStorage.getItem(KEY) || "null");
    } catch {}
    this.d = d?.v === 1 ? d : { v: 1, since: Date.now(), months: {}, all: blank(), meta: { t: {}, a: {}, al: {} } };
    this.saveTimer = 0;
  }

  /** Fiche minimale d'un titre (à partir d'un titre du lecteur Spotify ou de l'API). */
  static card(track) {
    if (!track?.uri) return null;
    return {
      uri: track.uri,
      name: track.name,
      img: sp.pickImage(track.album?.images, 300),
      artists: (track.artists ?? []).map((a) => ({ id: idOf(a.uri) ?? a.id, name: a.name })).filter((a) => a.name),
      album: track.album?.uri ? { uri: track.album.uri, name: track.album.name, img: sp.pickImage(track.album.images, 300) } : null,
      dur: track.duration_ms ?? 0,
    };
  }

  /** Un titre vient d'être écouté pendant `ms` millisecondes (compté à partir de 30 s). */
  record(card, ms, at = Date.now()) {
    if (!card?.uri || ms < MIN_MS) return;
    const mk = monthKey(at);
    const month = (this.d.months[mk] ??= blank());
    for (const b of [this.d.all, month]) {
      b.n++;
      b.ms += ms;
      bump(b.t, card.uri, ms);
      // Heure de la journée (en secondes d'écoute) : pour « tes heures » dans les stats.
      const hours = (b.h ??= new Array(24).fill(0));
      hours[new Date(at).getHours()] += Math.round(ms / 1000);
      for (const a of card.artists.slice(0, 3)) bump(b.a, artistKey(a.name), ms);
      if (card.album) bump(b.al, card.album.uri, ms);
    }
    this.d.hSince ??= Date.now(); // les heures ne sont comptées que depuis cette date
    const m = this.d.meta;
    // Fiches : on garde la meilleure image connue (les écoutes en direct en ont de plus grandes que l'historique).
    const keepImg = (prev, img) => (img && (!prev || !card.small) ? img : prev);
    m.t[card.uri] = { name: card.name, img: keepImg(m.t[card.uri]?.img, card.img), artists: card.artists.map((a) => a.name).join(", "), album: card.album?.uri };
    for (const a of card.artists) {
      const k = artistKey(a.name);
      m.a[k] = { ...(m.a[k] ?? {}), name: a.name, ...(a.id ? { sid: a.id } : {}) };
    }
    if (card.album) m.al[card.album.uri] = { name: card.album.name, img: keepImg(m.al[card.album.uri]?.img, card.album.img), artist: card.artists[0]?.name ?? "" };
    this.save();
  }

  /**
   * Point de départ : les titres déjà écoutés dans Opale (son historique), une seule fois.
   * Le temps d'écoute de chacun = jusqu'au titre suivant (sans dépasser sa durée).
   */
  seedFromHistory(history) {
    if (this.d.seeded) return;
    const list = (history ?? []).filter((e) => e?.uri && e.at && e.at < this.d.since).sort((a, b) => a.at - b.at);
    list.forEach((e, i) => {
      const next = list[i + 1]?.at ?? this.d.since;
      const ms = Math.min(e.dur || 0, Math.max(0, next - e.at));
      this.record({
        uri: e.uri,
        name: e.name,
        img: sharp(e.img),
        small: true,
        artists: (e.sub ?? "").split(",").map((n) => ({ name: n.trim() })).filter((a) => a.name),
        album: e.albumUri ? { uri: e.albumUri, name: e.albumName || e.name, img: sharp(e.img) } : null,
      }, ms, e.at);
    });
    // Le comptage « officiel » commence au plus ancien titre de l'historique.
    if (list.length) this.d.since = Math.min(this.d.since, list[0].at);
    this.d.seeded = true;
    this.save();
  }

  bucket(scope) {
    return scope === "month" ? this.d.months[monthKey(Date.now())] ?? blank() : this.d.all;
  }

  top(scope, kind, n = 5) {
    const b = this.bucket(scope)[kind];
    return Object.entries(b)
      .map(([id, [count, ms]]) => ({ id, count, ms, ...(this.d.meta[kind][id] ?? {}) }))
      .sort((x, y) => y.count - x.count || y.ms - x.ms)
      .slice(0, n);
  }

  /** Écoutes et temps d'un élément (titre, artiste ou album), ou null. */
  get(scope, kind, id) {
    const v = this.bucket(scope)[kind][id];
    return v ? { count: v[0], ms: v[1] } : null;
  }

  totals(scope) {
    const b = this.bucket(scope);
    return { n: b.n, ms: b.ms, tracks: Object.keys(b.t).length, artists: Object.keys(b.a).length };
  }

  artistImage(key) {
    return this.d.meta.a[key]?.img;
  }
  setArtistImage(key, img, sid) {
    if (!this.d.meta.a[key]) this.d.meta.a[key] = {};
    this.d.meta.a[key].img = img;
    if (sid) this.d.meta.a[key].sid = sid;
    this.save();
  }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.prune();
      try {
        localStorage.setItem(KEY, JSON.stringify(this.d));
      } catch {}
    }, 800);
  }

  /** Garde la taille raisonnable : vieux mois résumés, titres écoutés une seule fois oubliés si besoin. */
  prune() {
    const months = Object.keys(this.d.months).sort();
    for (const k of months.slice(0, -13)) this.d.months[k] = { ...this.d.months[k], t: {}, a: {}, al: {} };
    const all = this.d.all.t;
    const keys = Object.keys(all);
    if (keys.length > MAX_TRACKS) {
      keys.sort((a, b) => all[a][0] - all[b][0]).slice(0, keys.length - MAX_TRACKS).forEach((k) => delete all[k]);
    }
  }
}

function bump(map, id, ms) {
  const v = map[id] ?? [0, 0];
  v[0]++;
  v[1] += ms;
  map[id] = v;
}

// ---------- Page ----------

function h(tag, className, ...children) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  for (const c of children) if (c != null && c !== false) n.append(c);
  return n;
}
function svgUse(id) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", `#${id}`);
  svg.append(use);
  return svg;
}
function img(src, className = "") {
  const i = h("img", className);
  i.alt = "";
  i.decoding = "async";
  if (src) i.src = src;
  return i;
}

export class StatsPage {
  /** handlers = { stats: ListenStats, profile(), onOpenArtist(spotifyId, name), onOpenAlbum(uri), onPlay(uri) } */
  constructor(root, handlers) {
    this.root = root;
    this.h = handlers;
    this.scope = "month";
    root.innerHTML = `<button class="icon-btn sr-back" title="Retour (Échap)"><svg><use href="#i-back"/></svg></button><div class="st-body"></div>`;
    this.body = root.querySelector(".st-body");
    root.querySelector(".sr-back").addEventListener("click", () => this.close());
  }

  get isOpen() {
    return !this.root.hidden;
  }

  async open() {
    this.root.hidden = false;
    document.body.classList.add("stats-open");
    this.root.scrollTop = 0;
    this.root.classList.remove("enter");
    void this.root.offsetWidth;
    this.root.classList.add("enter");
    this.render();
  }

  close() {
    this.root.hidden = true;
    document.body.classList.remove("stats-open");
  }

  /** Les tops à afficher, d'après les écoutes comptées par Opale. */
  data() {
    const S = this.h.stats;
    const scope = this.scope;
    return {
      tracks: S.top(scope, "t").map((t) => ({ kind: "t", id: t.id, name: t.name, sub: t.artists, img: sharp(t.img), count: t.count, ms: t.ms })),
      artists: S.top(scope, "a").map((a) => ({ kind: "a", id: a.id, sid: a.sid, name: a.name, img: a.img, count: a.count, ms: a.ms })),
      albums: S.top(scope, "al").map((a) => ({ kind: "al", id: a.id, name: a.name, sub: a.artist, img: sharp(a.img), count: a.count, ms: a.ms })),
      totals: S.totals(scope),
    };
  }

  render() {
    const d = this.data();
    const prof = this.h.profile() ?? {};
    const parts = [this.head(prof), this.numbers(d.totals)];
    const habit = this.habit();
    if (habit) parts.push(habit);
    if (d.artists[0]) parts.push(this.heroArtist(d.artists[0]));
    if (d.tracks.length || d.artists.length > 1) {
      parts.push(h("div", "st-cols",
        d.tracks.length ? this.section("Top 5 titres", h("ol", "st-tracks", ...d.tracks.map((t, i) => this.trackRow(t, i)))) : null,
        d.artists.length > 1 ? this.section("Top 5 artistes", h("ol", "st-artists", ...d.artists.map((a, i) => this.artistRow(a, i)))) : null));
    }
    if (d.albums.length) parts.push(this.section("Top 5 albums", h("div", "st-albums", ...d.albums.map((a, i) => this.albumCard(a, i)))));
    if (!d.tracks.length && !d.artists.length) parts.push(this.empty());
    parts.push(this.footnote());
    this.body.replaceChildren(...parts);
    this.fillArtistImages(d.artists);
    this.last = d;
  }

  head(prof) {
    const tabs = h("div", "st-tabs");
    for (const [scope, label] of [["month", "Ce mois-ci"], ["all", "Depuis le début"]]) {
      const b = h("button", `st-tab${this.scope === scope ? " on" : ""}`, label);
      b.addEventListener("click", () => {
        if (this.scope === scope) return;
        this.scope = scope;
        this.render();
      });
      tabs.append(b);
    }
    const month = new Date().toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
    return h("header", "st-head",
      h("span", "st-avatar", h("span", "st-avatar-ring"), prof.img ? img(prof.img, "st-avatar-img") : h("span", "st-avatar-img st-avatar-none", (prof.name ?? "?")[0])),
      h("div", "st-who",
        h("span", "st-kicker", this.scope === "month" ? `Tes stats · ${month}` : `Tes stats · depuis le ${this.sinceText()}`),
        h("h1", "st-name", prof.name ?? "Toi")),
      h("div", "st-actions", tabs));
  }

  numbers(t) {
    const block = (value, label) => h("div", "st-num", h("b", "", value), h("span", "", label));
    const hours = Math.floor(t.ms / 3600000);
    const mins = Math.round((t.ms % 3600000) / 60000);
    return h("div", "st-nums",
      block(hours ? `${hours} h ${String(mins).padStart(2, "0")}` : `${mins} min`, "d'écoute"),
      block(String(t.n), t.n > 1 ? "écoutes" : "écoute"),
      block(String(t.artists), t.artists > 1 ? "artistes" : "artiste"),
      block(String(t.tracks), t.tracks > 1 ? "titres différents" : "titre"));
  }

  /** Une phrase sur ta façon d'écouter : part des titres écoutés jusqu'au bout, et quand tu passes. */
  habit() {
    const s = taste.summary(this.scope);
    if (s.n < 5) return null;
    const pct = Math.round(s.fullShare * 100);
    const when = s.skips ? `Quand tu passes un titre, c'est en moyenne au bout de ${Math.max(1, Math.round(s.avgSkip / 1000))} s.` : "Tu ne passes presque jamais un titre.";
    return h("p", "st-habit", h("b", "", `${pct} %`), ` de tes titres écoutés jusqu'au bout. ${when}`);
  }

  meta(x) {
    return `${plays(x.count)} · ${fmtDuration(x.ms)}`;
  }

  sinceText() {
    return new Date(this.h.stats.d.since).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });
  }

  heroArtist(a) {
    const card = h("section", "st-hero",
      h("div", "st-hero-bg", a.img ? img(a.img, "") : null),
      h("div", "st-hero-photo", a.img ? img(a.img, "") : null),
      h("div", "st-hero-txt",
        h("span", "st-hero-kicker", "Ton artiste n°1"),
        h("h2", "st-hero-name", a.name),
        h("span", "st-hero-meta", this.meta(a))));
    card.dataset.artist = a.id;
    card.addEventListener("click", () => this.h.onOpenArtist(a.sid, a.name));
    return card;
  }

  section(title, content) {
    return h("section", "st-sec", h("h3", "st-h", title), content);
  }

  trackRow(t, i) {
    const row = h("li", "st-track",
      h("span", "st-rank", String(i + 1)),
      img(t.img, "st-cover"),
      h("span", "st-txt", h("b", "", t.name), h("small", "", t.sub ?? "")),
      h("span", "st-meta", h("b", "", plays(t.count)), h("small", "", fmtDuration(t.ms))));
    row.style.animationDelay = `${80 + i * 50}ms`;
    row.title = "Écouter";
    row.addEventListener("click", () => this.h.onPlay(t.id));
    return row;
  }

  artistRow(a, i) {
    const pic = h("span", "st-face", a.img ? img(a.img, "") : null);
    pic.dataset.artist = a.id;
    const row = h("li", "st-artist",
      h("span", "st-rank small", String(i + 1)),
      pic,
      h("span", "st-txt", h("b", "", a.name), h("small", "", this.meta(a))));
    row.style.animationDelay = `${120 + i * 50}ms`;
    row.addEventListener("click", () => this.h.onOpenArtist(a.sid, a.name));
    return row;
  }

  albumCard(a, i) {
    const card = h("div", `st-album${i === 0 ? " first" : ""}`,
      h("div", "st-album-art", img(a.img, ""), h("span", "st-album-rank", String(i + 1))),
      h("b", "", a.name),
      h("small", "", `${plays(a.count)} · ${fmtDuration(a.ms)}`));
    card.style.animationDelay = `${160 + i * 50}ms`;
    card.title = a.name;
    card.addEventListener("click", () => this.h.onOpenAlbum(a.id));
    return card;
  }

  empty() {
    const b = h("div", "st-empty", h("b", "", "Tes stats se remplissent au fil de tes écoutes"), h("p", "", "Écoute quelques titres avec Opale : chaque écoute de plus de 30 secondes est comptée."));
    return b;
  }

  footnote() {
    return h("div", "st-foot", h("p", "st-note", `Écoutes et temps d'écoute comptés par Opale depuis le ${this.sinceText()} · une écoute compte à partir de 30 secondes.`));
  }

  /** Photos des artistes : l'API ne les donne pas avec les titres, on les récupère une fois (et on les garde). */
  async fillArtistImages(artists) {
    const S = this.h.stats;
    for (const a of artists) {
      if (a.img) continue;
      let pic = S.artistImage(a.id);
      if (!pic) {
        // Avec son identifiant Spotify si on l'a, sinon on le retrouve par son nom.
        const full = a.sid
          ? await sp.artist(a.sid).catch(() => null)
          : (await sp.api("/search", { query: { q: a.name, type: "artist", limit: 1 } }).catch(() => null))?.artists?.items?.[0];
        pic = sp.pickImage(full?.images, 300);
        if (pic) S.setArtistImage(a.id, pic, a.sid ?? full?.id);
        if (!a.sid && full?.id) a.sid = full.id;
      }
      if (!pic) continue;
      a.img = pic;
      for (const n of this.body.querySelectorAll(`[data-artist="${CSS.escape(a.id)}"]`)) {
        if (n.classList.contains("st-hero")) {
          n.querySelector(".st-hero-bg").replaceChildren(img(pic));
          n.querySelector(".st-hero-photo").replaceChildren(img(pic));
        } else {
          n.replaceChildren(img(pic));
        }
      }
    }
  }
}
