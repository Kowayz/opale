// « Pour toi » : ce qu'on montre quand la recherche est encore vide.
//
// Spotify ne donne plus ses Daily Mix (ni ses playlists éditoriales, nouveautés ou recommandations)
// aux applis extérieures. Opale fabrique donc les siens, à partir de tes Titres likés :
// - Mix du jour : un groupe d'artistes qui vont ensemble (tes plus écoutés + leurs proches, via Deezer),
//   tes titres likés de ces artistes, et quelques découvertes glissées au milieu ;
// - Coups de cœur récents, Redécouvertes (likés il y a longtemps), Radar (que des découvertes) ;
// - Reprendre (ce que tu as écouté dernièrement), Nouveautés de tes artistes, Tes albums.
// Tout est recalculé une fois par jour et gardé en mémoire : l'ouverture reste instantanée.

import * as sp from "./api.js";
import { cleanTitle } from "./lyrics.js";
import { taste } from "./taste.js";

const { invoke } = window.__TAURI__.core;
const CACHE_KEY = "forYou";
const VERSION = 4;
const MIX_COLORS = ["#8b6cff", "#ff6fa8", "#2ec5b6", "#ffb347", "#5aa9ff"];

const norm = (s) => (s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
const today = () => new Date().toLocaleDateString("fr-CA"); // AAAA-MM-JJ, heure locale
const DAY = 86400000;

async function deezer(path) {
  const j = JSON.parse(await invoke("deezer", { path }));
  // Deezer répond « 200 » même quand il refuse (trop de demandes d'un coup) : on le traite comme une erreur,
  // pour ne rien garder en mémoire de faux.
  if (j?.error) throw new Error(j.error.message || "Deezer indisponible");
  return j;
}

/** Hasard reproductible : les mêmes mix toute la journée, d'autres demain. */
function rng(seedText) {
  let h = 1779033703 ^ seedText.length;
  for (let i = 0; i < seedText.length; i++) h = Math.imul(h ^ seedText.charCodeAt(i), 3432918353), (h = (h << 13) | (h >>> 19));
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}
function shuffled(list, rand) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Lance fn sur chaque élément, n à la fois. */
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i).catch(() => null);
    }
  }));
  return out;
}

function h(tag, className, ...children) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  for (const c of children) if (c != null && c !== false) n.append(c);
  return n;
}
function svgUse(id, className) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  if (className) svg.setAttribute("class", className);
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", `#${id}`);
  svg.append(use);
  return svg;
}
function img(src, className) {
  const i = h("img", className);
  i.alt = "";
  i.loading = "lazy";
  i.decoding = "async";
  if (src) i.src = src;
  return i;
}

function since(date) {
  const d = Math.floor((Date.now() - new Date(date).getTime()) / DAY);
  if (d <= 0) return "Aujourd'hui";
  if (d === 1) return "Hier";
  if (d < 7) return `Il y a ${d} jours`;
  if (d < 14) return "La semaine dernière";
  if (d < 60) return `Il y a ${Math.round(d / 7)} semaines`;
  return `Il y a ${Math.round(d / 30)} mois`;
}

function greeting() {
  const hr = new Date().getHours();
  if (hr < 5) return "Bonne nuit";
  if (hr < 12) return "Bonjour";
  if (hr < 18) return "Bon après-midi";
  return "Bonsoir";
}

// ---------- Données ----------

/** Tes titres likés, en version compacte (les 500 plus récents + quelques pages plus anciennes). */
async function likedSnapshot() {
  const first = await sp.likedTracks(0);
  const total = first?.total ?? 0;
  const offsets = [];
  for (let o = 50; o < Math.min(total, 500); o += 50) offsets.push(o);
  // Quelques pages tirées au hasard plus loin, pour les « Redécouvertes ».
  const rand = rng(today() + "old");
  for (let i = 0; i < 3 && total > 550; i++) offsets.push(500 + Math.floor((rand() * (total - 500)) / 50) * 50);
  const pages = [first, ...(await pool([...new Set(offsets)], 3, (o) => sp.likedTracks(o)))];
  const seen = new Set();
  const out = [];
  for (const p of pages) {
    for (const it of p?.items ?? []) {
      const t = it?.track;
      if (!t?.uri || t.is_local || seen.has(t.uri)) continue;
      seen.add(t.uri);
      out.push({
        uri: t.uri,
        name: t.name,
        artists: (t.artists ?? []).map((a) => ({ id: a.id, name: a.name })),
        img: sp.pickImage(t.album?.images, 300),
        added: Date.parse(it.added_at) || 0,
      });
    }
  }
  return { total, tracks: out.sort((a, b) => b.added - a.added) };
}

/** Artistes que tu likes le plus, les likes récents comptant davantage. */
function topArtists(tracks) {
  const now = Date.now();
  const map = new Map();
  for (const t of tracks) {
    const age = now - t.added;
    const w = 1 + (age < 60 * DAY ? 1.5 : age < 365 * DAY ? 0.5 : 0);
    t.artists.forEach((a, i) => {
      if (!a.id) return;
      const c = map.get(a.id) ?? { id: a.id, name: a.name, score: 0, count: 0, img: t.img };
      c.score += i === 0 ? w : w * 0.5;
      c.count++;
      map.set(a.id, c);
    });
  }
  return [...map.values()].sort((a, b) => b.score - a.score);
}

async function deezerArtist(name) {
  const found = await deezer(`/search/artist?q=${encodeURIComponent(name)}&limit=1`);
  const a = found?.data?.[0];
  if (!a) return null;
  const rel = await deezer(`/artist/${a.id}/related?limit=25`).catch(() => null);
  return {
    id: a.id,
    picture: a.picture_big || a.picture_medium || "",
    related: (rel?.data ?? []).map((r) => ({ id: r.id, name: r.name, pic: r.picture_big || r.picture_medium || "" })),
  };
}

/** Les Mix du jour : groupes d'artistes qui vont ensemble. */
async function buildMixes(tracks, artists, rand) {
  const top = artists.slice(0, 14);
  const known = new Set(artists.map((a) => norm(a.name)));
  // Points de départ du jour : tirés parmi tes artistes les plus présents (les premiers ont plus de chances).
  const order = [];
  const poolList = [...top];
  while (poolList.length) {
    const total = poolList.reduce((n, a) => n + a.score, 0);
    let r = rand() * total;
    const i = Math.max(0, poolList.findIndex((a) => (r -= a.score) <= 0));
    order.push(poolList.splice(i, 1)[0]);
  }
  const seeds = order.slice(0, 8);
  const infos = await pool(seeds, 4, (a) => deezerArtist(a.name));

  const used = new Set();
  const mixes = [];
  const discoveries = [];
  seeds.forEach((seed, si) => {
    const info = infos[si];
    if (mixes.length >= 5 || used.has(seed.id) || !info) return;
    const relNames = new Set(info.related.map((r) => norm(r.name)));
    // Tes autres artistes proches de celui-ci forment le groupe.
    const group = [seed, ...artists.slice(0, 60).filter((a) => a.id !== seed.id && !used.has(a.id) && relNames.has(norm(a.name)))].slice(0, 6);
    const ids = new Set(group.map((a) => a.id));
    // Tes likes de ces artistes, sans ceux que tu passes presque toujours (et ceux que tu écoutes en entier d'abord).
    const own = shuffled(tracks.filter((t) => t.artists.some((a) => ids.has(a.id)) && taste.track(t.uri) >= 0.4), rand)
      .sort((x, y) => taste.track(y.uri) * (0.7 + rand() * 0.6) - taste.track(x.uri) * (0.7 + rand() * 0.6))
      .slice(0, 40);
    if (own.length < 6) return;
    group.forEach((a) => used.add(a.id));
    // Découvertes : artistes proches que tu n'as pas (encore) likés.
    const fresh = info.related.filter((r) => !known.has(norm(r.name))).slice(0, 8);
    discoveries.push(...fresh.slice(0, 4));
    mixes.push({
      id: `mix${mixes.length + 1}`,
      kind: "mix",
      title: `Mix ${mixes.length + 1}`,
      color: MIX_COLORS[mixes.length % MIX_COLORS.length],
      picture: info.picture || seed.img,
      artists: group.map((a) => a.name),
      tracks: own.map((t) => t.uri),
      covers: own.slice(0, 4).map((t) => t.img),
      fresh: shuffled(fresh, rand).slice(0, 6),
    });
  });
  return { mixes, discoveries };
}

/** Dernière sortie de chacun de tes artistes, si elle date de moins de 4 mois. */
async function buildReleases(artists) {
  const list = await pool(artists.slice(0, 12), 3, async (a) => {
    const r = await sp.api(`/artists/${a.id}/albums`, { query: { include_groups: "album,single", limit: 10, market: "from_token" } });
    const items = (r?.items ?? []).filter(Boolean).sort((x, y) => (y.release_date ?? "").localeCompare(x.release_date ?? ""));
    const al = items[0];
    if (!al || Date.now() - Date.parse(al.release_date) > 120 * DAY) return null;
    return {
      uri: al.uri,
      name: al.name,
      type: al.album_type,
      date: al.release_date,
      artist: (al.artists ?? []).map((x) => x.name).join(", "),
      img: sp.pickImage(al.images, 300),
    };
  });
  const seen = new Set();
  return list.filter((x) => x && !seen.has(x.uri) && seen.add(x.uri)).sort((a, b) => b.date.localeCompare(a.date));
}

// ---------- Composant ----------

export class ForYou {
  /** handlers = { onPlayMix(mix), onPlayContext(uri, name), onOpenAlbum(uri), recentContexts() } */
  constructor(handlers) {
    this.h = handlers;
    this.data = null;
    this.job = null;
    try {
      const c = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
      if (c?.v === VERSION && c.day === today() && !this.stale(c)) this.data = c;
    } catch {}
  }

  /** Calcule les recommandations du jour (une seule fois, même si on ouvre la recherche plusieurs fois). */
  load() {
    if (this.data?.day === today() && !this.stale(this.data)) return Promise.resolve(this.data);
    if (this.job) return this.job;
    this.job = (async () => {
      const day = today();
      const rand = rng(day);
      const [liked, albums] = await Promise.all([
        likedSnapshot(),
        sp.api("/me/albums", { query: { limit: 20, market: "from_token" } }).catch(() => null),
      ]);
      const artists = topArtists(liked.tracks);
      const [{ mixes, discoveries }, releases] = await Promise.all([
        buildMixes(liked.tracks, artists, rand).catch(() => ({ mixes: [], discoveries: [] })),
        buildReleases(artists).catch(() => []),
      ]);

      const specials = [];
      const recent = liked.tracks.slice(0, 50);
      if (recent.length >= 8) {
        specials.push({ id: "recent", kind: "special", title: "Coups de cœur récents", icon: "heart", sub: "Tes derniers titres likés", tracks: recent.map((t) => t.uri), covers: recent.slice(0, 4).map((t) => t.img) });
      }
      const old = shuffled(liked.tracks.filter((t) => Date.now() - t.added > 300 * DAY), rand).slice(0, 40);
      if (old.length >= 10) {
        specials.push({ id: "old", kind: "special", title: "Redécouvertes", icon: "history", sub: "Des likes que tu avais peut-être oubliés", tracks: old.map((t) => t.uri), covers: old.slice(0, 4).map((t) => t.img) });
      }
      const radar = shuffled([...new Map(discoveries.map((d) => [norm(d.name), d])).values()], rand).slice(0, 14);

      const data = {
        v: VERSION,
        day,
        at: Date.now(),
        mixes,
        specials,
        radar,
        known: artists.slice(0, 400).map((a) => norm(a.name)),
        top: artists.slice(0, 12).map((a) => a.name),
        // Tes likes en version mini (adresse + artistes), pour les repères du Radar.
        liked: liked.tracks.slice(0, 600).map((t) => ({ u: t.uri, a: t.artists.map((x) => norm(x.name)), n: t.artists[0]?.name ?? "" })),
        releases,
        albums: (albums?.items ?? []).map((x) => x?.album).filter(Boolean).map((al) => ({
          uri: al.uri,
          name: al.name,
          artist: (al.artists ?? []).map((x) => x.name).join(", "),
          img: sp.pickImage(al.images, 300),
        })),
      };
      this.data = data;
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify(data));
      } catch {}
      return data;
    })();
    this.job.finally(() => (this.job = null)).catch(() => {});
    return this.job;
  }

  /** Calcul incomplet (Deezer indisponible, etc.) : on réessaie au bout de 10 minutes au lieu d'attendre demain. */
  stale(d) {
    return (!d.mixes?.length || !d.radar?.length) && Date.now() - (d.at ?? 0) > 10 * 60000;
  }

  /** Remplit `box` (dans la page de recherche vide). */
  render(box) {
    box.replaceChildren();
    const hero = h("div", "fy-hero-slot");
    box.append(hero);
    const recent = this.h.recentContexts?.() ?? [];
    if (recent.length) box.append(this.quickGrid(recent));
    const slot = h("div", "fy-slot");
    box.append(slot);
    const show = (d) => {
      if (!slot.isConnected) return;
      hero.replaceChildren(this.radarHero(d.radar ?? []));
      this.fill(slot, d);
    };
    if (this.data?.day === today() && !this.stale(this.data)) return show(this.data);
    hero.append(this.radarHero(null));
    slot.append(this.skeleton());
    this.load()
      .then(show)
      .catch(() => {
        if (!slot.isConnected) return;
        slot.replaceChildren();
        hero.replaceChildren(); // pas de bannière bloquée sur « le Radar repère… »
      });
  }

  likedTracks() {
    return this.data?.liked ?? [];
  }

  topArtists() {
    return this.data?.top ?? [];
  }

  /** Tes artistes likés (noms simplifiés), pour que le Radar propose surtout des inconnus. */
  knownArtists() {
    return new Set(this.data?.known ?? []);
  }

  // ---------- Radar Opale : bannière ----------

  radarHero(seeds) {
    const sec = h("section", "fy-radar");
    this.heroEl = sec;
    this.heroSeeds = seeds;
    const faces = (seeds ?? []).filter((x) => x.pic).slice(0, 8);
    // Fond : la photo du premier artiste, très floutée, teintée aux couleurs de la pochette.
    const bg = h("div", "fy-rc-bg", faces[0] ? img(faces[0].pic, "") : null);
    // À droite : les portraits des artistes repérés, en bande qui défile doucement (deux fois la liste,
    // pour une boucle sans à-coup).
    const track = h("div", "fy-rc-track");
    for (const round of [0, 1]) {
      faces.forEach((x, i) => {
        const tile = h("figure", "fy-rc-tile", img(x.pic, ""), h("figcaption", "", x.name));
        tile.style.setProperty("--i", i);
        if (round) tile.setAttribute("aria-hidden", "true");
        track.append(tile);
      });
    }
    track.style.setProperty("--n", Math.max(faces.length, 1));
    const scope = h("div", "fy-rc-strip", track);
    const go = h("button", "fy-radar-go");
    // Deuxième départ possible : l'ambiance du son en cours plutôt que tes goûts en général.
    const fromNow = h("button", "fy-radar-alt", svgUse("i-lyrics"), "Depuis le son en cours");
    fromNow.title = "Lance le Radar dans l'ambiance du titre que tu écoutes";
    fromNow.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (fromNow.classList.contains("busy")) return;
      fromNow.classList.add("busy");
      try {
        await this.h.onStartRadar(this.heroSeeds, true);
      } finally {
        fromNow.classList.remove("busy");
      }
    });
    const status = h("span", "fy-radar-status");
    const txt = h("div", "fy-radar-txt",
      h("span", "fy-radar-kicker", h("span", "fy-kicker-ring"), "Radar Opale"),
      h("h2", "fy-radar-title", "Tes sons, et ceux que tu vas aimer"),
      h("p", "fy-radar-sub", "Une radio sans fin qui mêle tes favoris et des découvertes, et qui apprend de toi : ce que tu écoutes jusqu'au bout l'emmène plus loin, ce que tu passes l'en éloigne."),
      h("div", "fy-radar-actions", go, fromNow, status),
      this.requestField(),
    );
    go.addEventListener("click", async (e) => {
      e.stopPropagation();
      const r = this.h.radar;
      if (r?.active) return r.stop();
      if (!this.heroSeeds?.length || go.classList.contains("busy")) return;
      go.classList.add("busy");
      try {
        await this.h.onStartRadar(this.heroSeeds);
      } finally {
        go.classList.remove("busy");
      }
    });
    sec.append(bg, scope, txt);
    this.paintRadar();
    return sec;
  }

  /** « Demande au Radar » : une envie en langage normal, comprise par Claude (si l'IA est configurée). */
  requestField() {
    const input = h("input", "fy-ask-input");
    input.type = "text";
    input.spellcheck = false;
    input.placeholder = "Demande au Radar… « un truc posé pour bosser », « de la drill UK »";
    const go = h("button", "fy-ask-go", svgUse("i-sparkle"));
    go.title = "Lancer";
    const box = h("div", "fy-ask", input, go);
    box.hidden = !this.h.aiReady?.();
    const send = async () => {
      const text = input.value.trim();
      if (!text || box.classList.contains("busy")) return;
      box.classList.add("busy");
      try {
        await this.h.onRadarRequest(text);
        input.value = "";
      } finally {
        box.classList.remove("busy");
      }
    };
    go.addEventListener("click", (e) => {
      e.stopPropagation();
      send();
    });
    input.addEventListener("keydown", (e) => e.key === "Enter" && send());
    return box;
  }

  /** Met la bannière à jour (radar lancé ou non, nombre de découvertes). */
  updateRadar() {
    if (this.heroEl?.isConnected) this.paintRadar();
  }

  paintRadar() {
    const sec = this.heroEl;
    const r = this.h.radar;
    const live = !!r?.active;
    const ready = !!this.heroSeeds?.length;
    sec.classList.toggle("live", live);
    sec.classList.toggle("waiting", !ready && !live);
    const go = sec.querySelector(".fy-radar-go");
    go.replaceChildren(svgUse(live ? "i-pause" : "i-play"), live ? "Arrêter le Radar" : "Lancer le Radar");
    go.disabled = !ready && !live;
    const ask = sec.querySelector(".fy-ask");
    if (ask) ask.hidden = !this.h.aiReady?.();
    const alt = sec.querySelector(".fy-radar-alt");
    if (alt) alt.hidden = live || !this.h.canStartFromCurrent?.();
    const names = (this.heroSeeds ?? []).slice(0, 3).map((x) => x.name);
    sec.querySelector(".fy-radar-status").textContent = live
      ? `En écoute · ${r.count} découverte${r.count > 1 ? "s" : ""} jusqu'ici`
      : ready ? `Pour commencer : ${names.join(", ")}…` : "Le Radar repère des artistes pour toi…";
  }

  fill(slot, d) {
    const parts = [];
    const spotify = this.h.spotifyMixes?.() ?? [];
    const cards = [...d.mixes.map((m, i) => this.mixCard(m, i)), ...d.specials.map((s) => this.mixCard(s))];
    // Pas encore de Daily Mix gardé : la carte d'explication se range au bout des mix du jour.
    if (!spotify.length) cards.push(this.tipCard(false));
    parts.push(this.shelf("Tes mix du jour", "Faits par Opale à partir de tes likes · nouveaux chaque jour", cards, "fy-mixes"));
    if (spotify.length) parts.push(this.spotifyShelf(spotify));
    if (d.releases.length) parts.push(this.shelf("Nouveautés de tes artistes", "", d.releases.map((r) => this.albumCard(r, `${since(r.date)} · ${r.type === "single" ? "Single" : "Album"}`, r.artist))));
    if (d.albums.length >= 3) parts.push(this.shelf("Tes albums", "", d.albums.map((a) => this.albumCard(a, a.artist))));
    slot.replaceChildren(...parts);
  }

  /** Les Daily Mix & co de Spotify que tu as déjà lancés (Spotify ne les donne pas autrement). */
  spotifyShelf(list) {
    const cards = list.map((m) => {
      const artists = Object.keys(m.artists ?? {});
      const art = h("div", "fy-mix-art special");
      if (m.covers?.length >= 4) art.append(h("div", "fy-collage", ...m.covers.slice(0, 4).map((c) => img(c, ""))));
      else art.append(img(m.covers?.[0], "fy-mix-photo"));
      const fab = h("button", "sr-fab", svgUse("i-play"));
      fab.title = "Écouter ce mix Spotify";
      art.append(h("span", "fy-mix-veil"), h("span", "fy-mix-badge", svgUse("i-disc")), fab);
      const card = h("div", "sr-card fy-mix enter", art,
        h("div", "sr-card-name", artists[0] ? `Mix ${artists[0]}` : "Mix Spotify"),
        h("div", "sr-card-sub fy-mix-sub", artists.length > 1 ? `Avec ${artists.slice(1, 4).join(", ")}…` : "Fait par Spotify"));
      card.title = "Mix fait par Spotify";
      card.addEventListener("click", () => this.h.onPlayContext(m.uri, "ce mix Spotify"));
      return card;
    });
    return this.shelf("Tes Daily Mix", "Faits par Spotify · ceux que tu as déjà lancés", [...cards, this.tipCard(true)], "fy-mixes");
  }

  /** Carte « mode d'emploi » des Daily Mix, de la même taille que les autres : un clic ouvre l'appli Spotify. */
  tipCard(hasSome) {
    const tip = h("div", "sr-card fy-mix fy-tip enter",
      h("div", "fy-mix-art tip", h("span", "fy-tip-disc", svgUse("i-disc")), h("span", "fy-tip-open", "Ouvrir Spotify")),
      h("div", "sr-card-name", hasSome ? "Il en manque ?" : "Tes Daily Mix Spotify"),
      h("div", "sr-card-sub fy-mix-sub", "Lances-en un dans Spotify : Opale le gardera ici"));
    tip.title = "Spotify garde ses Daily Mix pour son appli. Lances-en un une fois là-bas : Opale s'en souviendra et le mettra ici.";
    tip.addEventListener("click", () => this.h.onShowSpotify?.());
    return tip;
  }

  skeleton() {
    const row = h("div", "al-shelf fy-skel-row");
    for (let i = 0; i < 6; i++) row.append(h("div", "fy-skel-card", h("div", "sr-skel fy-skel-art"), h("div", "sr-skel fy-skel-line")));
    return h("section", "fy-sec", h("div", "fy-head", h("h2", "sr-h", "Tes mix du jour"), h("span", "fy-note", "Opale prépare tes mix…")), row);
  }

  // ---------- Reprendre ----------

  quickGrid(items) {
    const grid = h("div", "fy-quick");
    items.slice(0, 6).forEach((it, i) => {
      const art = it.glyph ? h("span", `fy-q-glyph ${it.glyph}`, svgUse(`i-${it.glyph}`)) : img(it.img, "fy-q-img");
      const play = h("button", "fy-q-play", svgUse("i-play"));
      play.title = `Écouter « ${it.name} »`;
      const tile = h("div", "fy-q enter", art, h("span", "fy-q-name", it.name), play);
      tile.style.animationDelay = `${40 + i * 30}ms`;
      tile.title = it.name;
      tile.addEventListener("click", () => this.h.onPlayContext(it.uri, it.name));
      grid.append(tile);
    });
    return h("section", "fy-sec fy-sec-quick", h("div", "fy-head", h("h2", "sr-h", "Reprendre")), grid);
  }

  // ---------- Cartes ----------

  mixCard(m, i = 0) {
    const art = h("div", `fy-mix-art ${m.kind}`);
    // Chaque mix a sa teinte, prise dans les couleurs de la pochette (elle suit la musique, comme le logo).
    const tints = ["var(--l1)", "var(--l2)", "var(--l3)", "color-mix(in oklab, var(--l1), var(--l2))", "color-mix(in oklab, var(--l2), var(--l3))"];
    art.style.setProperty("--mix", tints[i % tints.length]);
    if (m.kind === "mix") {
      art.append(img(m.picture, "fy-mix-photo"));
    } else if (m.covers?.length >= 4) {
      art.append(h("div", "fy-collage", ...m.covers.slice(0, 4).map((c) => img(c, ""))));
    } else {
      art.append(h("span", "fy-mix-glyph", svgUse(`i-${m.icon ?? "sparkle"}`)));
    }
    art.append(h("span", "fy-mix-veil"), h("span", "fy-mix-tag", m.kind === "mix" ? m.title : ""));
    if (m.kind === "special") art.append(h("span", "fy-mix-badge", svgUse(`i-${m.icon ?? "sparkle"}`)));
    const fab = h("button", "sr-fab", svgUse("i-play"));
    fab.title = `Écouter « ${m.title} »`;
    art.append(fab);

    const others = (m.artists ?? []).slice(1);
    const sub = m.kind !== "mix" ? m.sub
      : others.length ? `Avec ${others.slice(0, 3).join(", ")}${others.length > 3 ? " et plus" : ""}`
      : "Ses titres que tu aimes, et des artistes proches";
    const card = h("div", "sr-card fy-mix enter", art, h("div", "sr-card-name", m.kind === "mix" ? m.artists[0] + (m.artists.length > 1 ? " & co" : "") : m.title), h("div", "sr-card-sub fy-mix-sub", sub));
    card.title = m.kind === "mix" ? `${m.title} : ${m.artists.join(", ")}` : m.title;
    const go = async () => {
      if (card.classList.contains("busy")) return;
      card.classList.add("busy");
      try {
        await this.h.onPlayMix(m);
      } finally {
        card.classList.remove("busy");
      }
    };
    card.addEventListener("click", go);
    return card;
  }

  albumCard(a, sub, title) {
    const fab = h("button", "sr-fab", svgUse("i-play"));
    fab.title = `Écouter « ${a.name} »`;
    fab.addEventListener("click", (e) => {
      e.stopPropagation();
      this.h.onPlayContext(a.uri, a.name);
    });
    const card = h("div", "sr-card enter", h("div", "sr-card-art", img(a.img, ""), fab), h("div", "sr-card-name", a.name), h("div", "sr-card-sub", sub));
    card.title = title ? `${a.name} — ${title}` : a.name;
    card.addEventListener("click", () => this.h.onOpenAlbum(a.uri));
    return card;
  }

  /** Rangée horizontale avec flèches (même comportement que sur les pages artiste). */
  shelf(title, note, cards, extra = "") {
    const prev = h("button", "icon-btn al-shelf-nav", svgUse("i-back"));
    const next = h("button", "icon-btn al-shelf-nav next", svgUse("i-back"));
    prev.title = "Précédents";
    next.title = "Suivants";
    const row = h("div", `al-shelf ${extra}`);
    cards.forEach((c, i) => {
      c.style.animationDelay = `${80 + Math.min(i, 8) * 35}ms`;
      row.append(c);
    });
    const step = () => Math.max(200, row.clientWidth * 0.8);
    prev.addEventListener("click", () => row.scrollBy({ left: -step(), behavior: "smooth" }));
    next.addEventListener("click", () => row.scrollBy({ left: step(), behavior: "smooth" }));
    const update = () => {
      prev.disabled = row.scrollLeft < 4;
      next.disabled = row.scrollLeft + row.clientWidth > row.scrollWidth - 4;
    };
    row.addEventListener("scroll", update, { passive: true });
    requestAnimationFrame(update);
    // La molette fait défiler la page (pas les pochettes) : on avance dans une rangée avec les flèches,
    // le pavé tactile (glisser de côté) ou Maj + molette.
    const head = h("div", "fy-head", h("div", "fy-titles", h("h2", "sr-h", title), note ? h("span", "fy-note", note) : null), h("span", "al-shelf-fill"), prev, next);
    return h("section", "fy-sec", head, row);
  }
}

/** Retrouve sur Spotify un titre connu de chacun de ces artistes (découvertes des mix). */
export async function resolveFresh(fresh, exclude = new Set()) {
  const found = await pool(fresh, 4, async (a) => {
    const top = await deezer(`/artist/${a.id}/top?limit=5`);
    for (const t of (top?.data ?? []).slice(0, 3)) {
      const tr = await sp.findTrack(cleanTitle(t.title), a.name).catch(() => null);
      if (tr && !exclude.has(tr.uri)) return tr.uri;
    }
    return null;
  });
  return found.filter(Boolean);
}

export { greeting };
