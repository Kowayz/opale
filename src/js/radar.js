// Radar Opale : une radio de découvertes sans fin, qui apprend pendant que tu écoutes.
//
// 1. Le point de départ. Un de tes artistes sert d'ancre, tiré au sort parmi ceux que tu écoutes et que tu
//    aimes ; celui de la dernière fois laisse son tour, pour que chaque lancement parte d'ailleurs.
// 2. Le couloir. Une seule ambiance par séance : l'ancre et tes artistes dont la radio recoupe la sienne.
//    Passer un titre veut dire « pas celui-là », jamais « change d'ambiance » (ça, c'est le bouton).
// 3. La récolte. Trois façons de chercher autour de tes artistes : leurs radios Deezer (relues : elles
//    changent à chaque fois), leurs artistes proches, et les playlists publiques où ils se retrouvent avec
//    d'autres artistes du couloir. Quand la réserve baisse, on récolte de nouveau, ailleurs.
// 4. Le choix. Chaque candidat reçoit une note : la chance que tu le gardes, estimée d'après tes écoutes
//    de cet artiste, de ses voisins (mind.js) et des indices qui marchent pour toi (learn.js).
// 5. Pas de rengaine. Trois titres sur quatre n'ont jamais été entendus (réglable). Le quatrième est un son
//    à toi que tu n'as pas écouté depuis longtemps. Un son entendu se repose avant de pouvoir revenir.
//
// Chaque écoute compte tout de suite : un titre gardé ouvre une nouvelle piste, un titre passé fait retirer
// de « À suivre » ce qui lui ressemble trop.

import * as sp from "./api.js";
import { cleanTitle } from "./lyrics.js";
import { deezer } from "./deezer.js";
import { artistGenre, cachedGenre, genreProfile, genreFit, genreName } from "./genre.js";
import { taste, listenKind } from "./taste.js";
import { learner } from "./learn.js";
import { mind, songKey } from "./mind.js";

const IDS_KEY = "dzIds"; // nom d'artiste → identifiant Deezer
const NEW_KEY = "radarNew"; // part de titres jamais entendus, en % (réglage du bloc Radar)
// Le Radar prévoit 8 titres (affichés dans « À suivre ») mais ne les envoie à Spotify qu'un par un,
// juste avant leur tour : la liste est longue, et un changement d'ambiance remplace ceux qui suivent.
const AHEAD = 8;
const PER_ARTIST = 2; // titres d'un même artiste par séance
const APART = 6; // au moins six titres entre deux sons d'un même artiste
const RESERVE = 45; // candidats valables en dessous desquels on récolte de nouveau
// Trois façons de chercher autour d'un artiste, et la confiance qu'on leur fait.
const WAYS = { radio: 1, lists: 1, near: 0.7 };

const radioCache = new Map(); // artiste → titres de sa radio Deezer (partagé entre les sessions)
const picCache = new Map(); // artiste → photo (promesse)
const nearCache = new Map(); // artiste → artistes proches
const listCache = new Map(); // artiste → playlists publiques où il figure
const relCache = new Map(); // artiste → artistes proches (fiches Deezer)
const topCache = new Map(); // artiste → ses titres
const trackInfo = new Map(); // titre → fiche Deezer (popularité, durée, artistes en featuring)
const norm = (s) => (s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
const radioIds = new Map(
  (() => {
    try {
      return JSON.parse(localStorage.getItem(IDS_KEY) || "[]");
    } catch {
      return [];
    }
  })(),
); // artiste → identifiant Deezer
let idsTimer = 0;
const card = (t) => ({ title: t.title, artist: t.artist.name, artistId: t.artist.id, rank: t.rank ?? 0, duration: (t.duration ?? 0) * 1000 });
const usable = (t) => t?.title && t.artist?.name && t.readable !== false;

/** Tirage au sort pondéré, sans remise : renvoie la liste mélangée, les poids forts plutôt devant. */
const shuffleBy = (list, weight) => list.map((x) => [Math.random() ** (1 / Math.max(1e-6, weight(x))), x]).sort((a, b) => b[0] - a[0]).map((x) => x[1]);
const pickBy = (list, weight) => {
  const ws = list.map((x) => Math.max(0, weight(x)));
  let r = Math.random() * ws.reduce((a, b) => a + b, 0);
  return Math.max(0, ws.findIndex((w) => (r -= w) <= 0));
};

/** Part de titres jamais entendus voulue (0 à 1). */
export const newShare = () => {
  const v = localStorage.getItem(NEW_KEY);
  return v == null || !Number.isFinite(+v) ? 0.75 : Math.max(0.1, Math.min(1, +v / 100));
};
export const setNewShare = (v) => localStorage.setItem(NEW_KEY, String(Math.round(v * 100)));

export class RadarStation {
  /** h = { deviceId(), knownArtists() → Set de noms normalisés, likedTracks() → [{ u, a, n }], topArtists() → [noms], recentUris() → Set, onFound(uri), onDrop(uris), onChange(), onError(e) } */
  constructor(h) {
    this.h = h;
    this.active = false;
    this.session = 0;
    this.reset();
  }

  reset() {
    this.tracks = new Map(); // uri → artiste qui l'a amené { id, name, key }
    this.bag = new Map(); // la réserve de candidats : son → { title, artist, srcs, seeds… }
    this.harvested = new Map(); // « façon|artiste » → nombre de fois où l'on a cherché là
    this.lastKeys = []; // artistes des derniers titres choisis (pour les espacer)
    this.debt = Math.random() * 0.4; // quand ça atteint 1, c'est le tour d'un son que tu connais
    this.loose = 0; // titres en plus permis par artiste quand le couloir n'a plus rien de neuf
    this.penalized = new Set();
    this.focus = null; // { key, left } : les prochains choix viennent des voisins de cet artiste (« Plus comme ça »)
    this.seeds = new Map(); // tes artistes du moment : clé → { name, w }
    this.trackSeeds = new Map(); // les TITRES que tu aimes pendant la session : clé → { title, artist, w, info }
    this.log = []; // ce qui s'est passé pendant la session (pour Claude) : { label, kind, ms }
    this.reasons = new Map(); // uri → raison donnée par Claude (affichée sous le titre)
    this.epoch = 0; // change à chaque changement d'ambiance : un paquet préparé avant est jeté
    this.vibe = ""; // ambiance visée (demande en langage normal)
    this.request = "";
    this.lane = new Map(); // le couloir d'ambiance : artiste → poids (artistes des radios de tes graines)
    this.share = newShare(); // part de titres jamais entendus
    this.usedTracks = new Set();
    this.artistCount = new Map(); // titres déjà proposés par artiste
    this.foreign = 0; // titres d'ailleurs à la suite (pas du Radar)
    this.dropped = new Set(); // titres mis de côté (changement d'ambiance) : sautés automatiquement, sans que ça compte comme « passé »
    this.profile = null; // genres de tes artistes (Map genre → part)
    this.anchorIds = [];
    this.ahead = new Set(); // titres du Radar à venir (prévus dans « À suivre » ou déjà chez Spotify)
    this.objects = new Map(); // uri → titre complet (pour l'affichage dans « À suivre »)
    this.count = 0;
    this.busy = false;
    this.direction = null; // cap choisi au lancement ({ id, label } : « rap fr », « latino »…), ou null : tes goûts du moment
    this.dirVisited = new Set();
    this.dirSwitches = 0;
    this.heard = new Set(); // titres du Radar déjà joués pendant la séance
    this.aliasOf = new Map(); // identifiant joué par Spotify → identifiant envoyé par Opale
  }

  has(uri) {
    return this.active && !!uri && this.tracks.has(uri);
  }

  /**
   * Le titre qui joue est-il un titre du Radar ? Spotify joue parfois une autre version que celle
   * demandée (même titre, autre identifiant) : on la reconnaît à son lien d'origine, sinon à son titre
   * et son artiste parmi les titres attendus, et on la retient comme un titre du Radar à part entière.
   */
  identify(track) {
    if (!track?.uri) return null;
    if (this.tracks.has(track.uri)) return track.uri;
    const linked = track.linked_from?.uri;
    let from = linked && this.tracks.has(linked) ? linked : null;
    if (!from) {
      const artist = norm(track.artists?.[0]?.name);
      const title = norm(cleanTitle(track.name ?? ""));
      // parmi les titres du Radar pas encore joués pendant cette séance (les plus récents d'abord)
      for (const uri of [...this.tracks.keys()].reverse()) {
        if (this.heard.has(uri)) continue;
        const o = this.objects.get(uri);
        const same = o ? norm(cleanTitle(o.name ?? "")) === title && norm(o.artists?.[0]?.name) === artist : this.tracks.get(uri)?.key === artist;
        if (artist && same) {
          from = uri;
          break;
        }
      }
    }
    if (!from) return null;
    this.aliasOf.set(track.uri, from);
    this.heard.add(from);
    this.tracks.set(track.uri, this.tracks.get(from));
    if (this.objects.has(from)) this.objects.set(track.uri, this.objects.get(from));
    if (this.reasons.has(from)) this.reasons.set(track.uri, this.reasons.get(from));
    this.ahead.delete(from);
    return track.uri;
  }

  /** Sous quel identifiant Opale avait envoyé ce titre, si Spotify en joue une autre version (sinon null). */
  origin(track) {
    if (!this.active || !track?.uri) return null;
    this.identify(track);
    return this.aliasOf.get(track.uri) ?? null;
  }

  isFamiliar(uri) {
    return !!this.tracks.get(uri)?.familiar;
  }

  /**
   * Radar à partir du son en cours : son artiste et ses voisins servent de départ et de référence
   * de style (au lieu de tes goûts en général).
   */
  async startFrom(artistName) {
    const found = await deezer(`/search/artist?q=${encodeURIComponent(artistName)}&limit=1`);
    const a = found?.data?.[0];
    if (!a) throw new Error("Le Radar ne trouve pas cet artiste.");
    const rel = await deezer(`/artist/${a.id}/related?limit=12`);
    const seeds = (rel?.data ?? []).map((r) => ({ id: r.id, name: r.name, pic: r.picture_medium, fans: r.nb_fan }));
    if (seeds.length < 3) throw new Error("Pas assez d'artistes proches pour lancer le Radar depuis ce son.");
    return this.start(seeds, {
      fixed: true, // l'artiste demandé reste l'ancre
      anchors: [a.name],
      styleFrom: [{ id: a.id, w: 2 }],
      seedArtists: [{ name: a.name, w: 2.5 }, ...seeds.slice(0, 6).map((s) => ({ name: s.name, w: 0.7 }))],
    });
  }

  /** Artistes proches, avec photo (page artiste) : gardés en mémoire. */
  relatedArtists(name) {
    const k = norm(name);
    if (!nearCache.has(k)) {
      const job = (async () => {
        const a = (await deezer(`/search/artist?q=${encodeURIComponent(name)}&limit=1`))?.data?.[0];
        if (!a || norm(a.name) !== k) return []; // un homonyme approximatif donnerait n'importe quoi
        const rel = await deezer(`/artist/${a.id}/related?limit=16`);
        return (rel?.data ?? []).map((r) => ({ name: r.name, pic: /\/artist\/\//.test(r.picture_medium ?? "") ? "" : r.picture_medium ?? "" }));
      })();
      nearCache.set(k, job);
      job.catch(() => nearCache.delete(k));
    }
    return nearCache.get(k);
  }

  /** Graine (artiste de départ) : ajoutée ou renforcée. */
  addSeed(name, w) {
    const k = norm(name);
    if (!k || this.penalized.has(k)) return;
    const s = this.seeds.get(k) ?? { name, w: 0 };
    s.w = Math.min(3, s.w + w);
    this.seeds.set(k, s);
  }

  /** Photo d'un artiste (pour les cartes des caps) : une simple recherche Deezer, gardée en mémoire. */
  picFor(name) {
    const k = norm(name);
    if (!picCache.has(k)) {
      picCache.set(
        k,
        deezer(`/search/artist?q=${encodeURIComponent(name)}&limit=1`)
          .then((f) => {
            const a = f?.data?.[0];
            const url = a?.picture_big || a?.picture_medium || "";
            return /\/artist\/\//.test(url) ? "" : url; // Deezer n'a pas de photo : image vide par défaut
          })
          .catch(() => (picCache.delete(k), "")),
      );
    }
    return picCache.get(k);
  }

  /** Identifiant Deezer d'un artiste (gardé d'une fois sur l'autre). */
  async idFor(name, low = false) {
    const k = norm(name);
    if (radioIds.has(k)) return radioIds.get(k);
    const found = await deezer(`/search/artist?q=${encodeURIComponent(name)}&limit=3`, low);
    const list = found?.data ?? [];
    const a = list.find((x) => norm(x.name) === k) ?? list[0];
    if (!a) return 0;
    radioIds.set(k, a.id);
    clearTimeout(idsTimer);
    idsTimer = setTimeout(() => {
      try {
        localStorage.setItem(IDS_KEY, JSON.stringify([...radioIds].slice(-900)));
      } catch {}
    }, 2000);
    return a.id;
  }

  /** Radio Deezer d'un artiste. `again` : on la relit (Deezer en donne une autre à chaque fois). */
  async radioFor(name, again = false, low = false) {
    const k = norm(name);
    if (!again && radioCache.has(k)) return radioCache.get(k);
    const job = (async () => {
      const id = await this.idFor(name, low);
      if (!id) return [];
      const r = await deezer(`/artist/${id}/radio?limit=50`, low);
      const list = (r?.data ?? []).filter(usable).map(card);
      mind.basket(`r:${k}`, [name, ...list.map((t) => t.artist)]);
      return list;
    })();
    if (!radioCache.has(k) || again) radioCache.set(k, job);
    job.catch(() => radioCache.delete(k));
    return job;
  }

  /**
   * Playlists publiques autour d'un artiste. Des gens y ont mis côte à côte des sons qui vont ensemble :
   * c'est souvent plus juste qu'une radio. On ne garde que celles où l'on retrouve d'autres artistes du couloir.
   */
  async listsFor(name) {
    const k = norm(name);
    if (!listCache.has(k)) {
      const job = deezer(`/search/playlist?q=${encodeURIComponent(name)}&limit=25`).then((r) => (r?.data ?? []).filter((p) => p?.id && p.nb_tracks >= 15 && p.nb_tracks <= 400).map((p) => ({ id: p.id, title: p.title ?? "", tracks: null })));
      listCache.set(k, job);
      job.catch(() => listCache.delete(k));
    }
    return listCache.get(k);
  }
  async listTracks(p) {
    p.tracks ??= deezer(`/playlist/${p.id}/tracks?limit=100`).then((r) => {
      const list = (r?.data ?? []).filter(usable).map(card);
      mind.basket(`p:${p.id}`, list.map((t) => t.artist));
      return list;
    });
    p.tracks.catch(() => (p.tracks = null));
    return p.tracks;
  }

  async relatedTo(name) {
    const k = norm(name);
    if (!relCache.has(k)) {
      const job = (async () => {
        const id = await this.idFor(name);
        const r = id ? await deezer(`/artist/${id}/related?limit=20`) : null;
        const list = (r?.data ?? []).filter((a) => a?.id && a.name).map((a) => ({ id: a.id, name: a.name }));
        mind.basket(`v:${k}`, [name, ...list.map((a) => a.name)]);
        return list;
      })();
      relCache.set(k, job);
      job.catch(() => relCache.delete(k));
    }
    return relCache.get(k);
  }

  /** Les titres d'un artiste, pas seulement ses trois tubes. */
  async topOf(id) {
    if (!topCache.has(id)) {
      const job = deezer(`/artist/${id}/top?limit=50`).then((r) => (r?.data ?? []).filter(usable).map(card));
      topCache.set(id, job);
      job.catch(() => topCache.delete(id));
    }
    return topCache.get(id);
  }

  /**
   * Couloir d'ambiance : l'ancre (premier de la liste) et seulement les artistes dont la radio recoupe
   * la sienne. Ex. : Jeune Morty et La Fève vont ensemble ; Radiohead, non : il reste hors du couloir.
   */
  async buildLane(cands, { keepAll = false } = {}) {
    if (!cands?.length) return;
    const radios = await Promise.all(cands.map((c) => this.radioFor(c.name).catch(() => [])));
    const artistsOf = (list) => new Set(list.map((t) => norm(t.artist)));
    const anchorKey = norm(cands[0].name);
    const anchorSet = artistsOf(radios[0]);
    anchorSet.add(anchorKey);
    const lane = new Map();
    const bump = (k, w) => lane.set(k, (lane.get(k) ?? 0) + w);
    for (const k of anchorSet) bump(k, 1);
    this.seeds.clear();
    this.anchor = cands[0].name;
    this.addSeed(cands[0].name, Math.max(cands[0].w ?? 1, 1.5));
    cands.slice(1).forEach((c, i) => {
      const k = norm(c.name);
      const set = artistsOf(radios[i + 1]);
      let shared = 0;
      for (const a of set) if (anchorSet.has(a)) shared++;
      const coherence = set.size ? shared / set.size : 0;
      // autre ambiance : on la laisse de côté (sauf cap fait d'une playlist : là, c'est le mélange qui compte)
      if (!keepAll && !anchorSet.has(k) && coherence < 0.15) return;
      this.addSeed(c.name, (c.w ?? 1) * (keepAll ? 1 : 0.5 + coherence));
      bump(k, keepAll ? 2 : 1);
      for (const a of set) bump(a, 0.5);
    });
    this.lane = lane;
    this.wide = keepAll; // cap fait d'une playlist : on fait tourner ses différents coins
    this.lastSeeds = [];
    this.bag.clear();
    this.harvested.clear();
    this.loose = 0;
    this.stepped = new Set();
    mind.anchored(anchorKey);
    for (const [i, c] of cands.entries()) {
      const s = this.seeds.get(norm(c.name));
      if (!s) continue; // une autre ambiance : sa radio reste dehors
      this.harvested.set(`radio|${norm(c.name)}`, 1);
      this.pour(radios[i], { key: norm(c.name), name: s.name, w: s.w }, norm(c.name));
    }
  }

  /** Verse des titres dans la réserve. `src` = d'où ils viennent (deux sources différentes = deux avis). */
  pour(list, seed, src, { list: isList = false } = {}) {
    const sk = norm(seed.name);
    list.forEach((t, i) => {
      const ak = norm(t.artist);
      const key = songKey(t.title, t.artist);
      const c = this.bag.get(key) ?? { ...t, key, ak, pull: 0, seeds: new Set(), srcs: new Set(), lists: 0 };
      if (!c.srcs.has(src)) {
        c.pull += seed.w * (1 - (0.5 * i) / Math.max(1, list.length));
        if (isList) c.lists++;
      }
      c.srcs.add(src);
      c.seeds.add(seed.key);
      if (seed.feat) c.viaFeat = true;
      if (ak === sk) c.ownTrack = true;
      this.bag.set(key, c);
    });
  }

  /** Autour de qui chercher : les titres et les artistes que tu aimes en ce moment. */
  sources() {
    const out = [];
    for (const t of [...this.trackSeeds.values()].filter((s) => s.w > 0.05).sort((a, b) => b.w - a.w).slice(0, 8)) {
      out.push({ key: t.key, name: t.artist, w: t.w * 0.6 });
      for (const f of t.feats.slice(0, 3)) out.push({ key: t.key, name: f, w: t.w, feat: true });
    }
    for (const s of this.seeds.values()) if (s.w > 0.05) out.push({ key: norm(s.name), name: s.name, w: s.w * (this.trackSeeds.size ? 0.7 : 1) });
    return out.filter((s) => !this.penalized.has(norm(s.name)));
  }

  /** Va chercher de nouveaux candidats, là où l'on a le moins cherché jusqu'ici. */
  async harvest(n = 4, only = null) {
    const jobs = [];
    for (const s of only ?? this.sources()) {
      for (const [way, trust] of Object.entries(WAYS)) {
        const done = this.harvested.get(`${way}|${norm(s.name)}`) ?? 0;
        jobs.push({ s, way, w: (s.w * trust) / (1 + done) ** 2 });
      }
    }
    const seen = new Set();
    const picks = shuffleBy(jobs, (j) => j.w).filter((j) => {
      const id = `${j.way}|${norm(j.s.name)}`;
      return !seen.has(id) && seen.add(id);
    }).slice(0, n);
    const lane = this.lane;
    await Promise.all(
      picks.map(async ({ s, way }) => {
        const k = norm(s.name);
        const id = `${way}|${k}`;
        const done = this.harvested.get(id) ?? 0;
        this.harvested.set(id, done + 1);
        if (way === "radio") {
          const list = await this.radioFor(s.name, done > 0);
          if (this.lane === lane) this.pour(list, s, k);
        } else if (way === "near") {
          const rel = (await this.relatedTo(s.name)).filter((a) => !this.penalized.has(norm(a.name)));
          const some = shuffleBy(rel, (a) => Math.exp(2.5 * mind.guess(a.name).v) * (this.lane.size && !this.lane.has(norm(a.name)) ? 0.25 : 1) * mind.freshness(norm(a.name))).slice(0, 3);
          for (const a of some) {
            const top = await this.topOf(a.id).catch(() => []);
            if (this.lane !== lane) return;
            this.pour(shuffleBy(top, (t) => 1 / (3 + top.indexOf(t))).slice(0, 12), { ...s, w: s.w * 0.7 }, k);
          }
        } else {
          const lists = (await this.listsFor(s.name)).slice(done * 2, done * 2 + 2);
          for (const p of lists) {
            const list = await this.listTracks(p).catch(() => []);
            if (this.lane !== lane) return;
            // Combien d'artistes de cette playlist sont déjà du couloir ? Trop peu : elle part dans tous les sens.
            const names = [...new Set(list.map((t) => norm(t.artist)))];
            const inside = names.filter((x) => this.lane.has(x)).length / Math.max(1, names.length);
            if (names.length < 6 || (this.lane.size && inside < 0.25)) continue;
            for (const x of names) this.lane.set(x, (this.lane.get(x) ?? 0) + 0.5 * inside);
            this.pour(list, { ...s, w: s.w * (0.6 + inside) }, `p:${p.id}`, { list: true });
          }
        }
      }).map((j) => j.catch(() => {})),
    );
    this.updateCut();
  }

  /** Poids d'un artiste dans le couloir d'ambiance (0 = hors couloir). */
  inLane(name) {
    return this.lane.get(norm(name)) ?? 0;
  }

  /**
   * Le cœur du couloir : les artistes qui reviennent dans PLUSIEURS radios de l'ambiance. Un artiste
   * croisé une seule fois dans une radio (souvent d'un autre style) est au bord : il ne sert pas de repli.
   */
  updateCut() {
    const top = [...this.lane.values()].sort((a, b) => b - a);
    const ref = top.slice(0, 8).reduce((a, b) => a + b, 0) / Math.max(1, Math.min(8, top.length));
    const cut = Math.max(1.2, ref * 0.4);
    // Couloir tout petit (peu de radios) : pas de tri possible, tout le couloir compte.
    this.cut = top.filter((w) => w >= cut).length >= 10 ? cut : 0.01;
  }

  isCore(name) {
    return (this.lane.get(norm(name)) ?? 0) >= (this.cut ?? 0.01);
  }

  /** Une nouvelle graine élargit le couloir avec les artistes de sa radio. */
  async widenLane(name, w) {
    const list = await this.radioFor(name).catch(() => []);
    for (const t of list) {
      const k = norm(t.artist);
      this.lane.set(k, (this.lane.get(k) ?? 0) + w);
    }
  }

  /** Des titres jamais entendus, tirés des radios de tes graines (en priorité ceux qu'elles ont en commun). */
  /** Fiche Deezer d'un titre : popularité, durée, et ses artistes en featuring (sa vraie « scène »). */
  async enrichTrack(title, artist) {
    const key = `${norm(artist)}|${norm(cleanTitle(title))}`;
    if (trackInfo.has(key)) return trackInfo.get(key);
    const job = (async () => {
      const q = `artist:"${artist}" track:"${cleanTitle(title)}"`;
      const found = await deezer(`/search/track?q=${encodeURIComponent(q)}&limit=1`);
      const t = found?.data?.[0];
      if (!t) return null;
      const d = await deezer(`/track/${t.id}`).catch(() => null);
      const feats = (d?.contributors ?? []).map((c) => c.name).filter((n) => n && norm(n) !== norm(t.artist?.name));
      return { rank: t.rank ?? 0, duration: (t.duration ?? 0) * 1000, feats, year: Number((d?.release_date ?? "").slice(0, 4)) || 0 };
    })();
    trackInfo.set(key, job);
    job.catch(() => trackInfo.delete(key));
    return job;
  }

  /** Un titre que tu aimes devient une graine : on explorera autour de CE titre, pas de tout l'artiste. */
  addTrackSeed(track, w) {
    const title = track?.name ?? track?.title;
    const artist = track?.artists?.[0]?.name ?? track?.artist;
    if (!title || !artist || this.penalized.has(norm(artist))) return null;
    const key = `${norm(artist)}|${norm(cleanTitle(title))}`;
    const seed = this.trackSeeds.get(key) ?? { key, title, artist, w: 0, info: null, feats: (track.artists ?? []).slice(1).map((a) => a.name) };
    seed.w = Math.min(3, seed.w + w);
    this.trackSeeds.set(key, seed);
    this.enrichTrack(title, artist).then((info) => {
      if (!info) return;
      seed.info = info;
      for (const f of info.feats) if (!seed.feats.some((x) => norm(x) === norm(f))) seed.feats.push(f);
    }).catch(() => {});
    return key;
  }

  /** Profil des titres que tu aimes en ce moment (popularité, durée) : les candidats doivent lui ressembler. */
  centroid() {
    let w = 0, lr = 0, dur = 0;
    for (const s of this.trackSeeds.values()) {
      if (!s.info?.rank || !s.info?.duration || s.w <= 0.05) continue;
      w += s.w;
      lr += s.w * Math.log10(s.info.rank + 1);
      dur += s.w * s.info.duration;
    }
    return w ? { lr: lr / w, dur: dur / w } : null;
  }

  /** Les candidats valables de la réserve, notés, les meilleurs d'abord. */
  ranking() {
    const guesses = new Map();
    const guess = (c) => {
      if (!guesses.has(c.ak)) guesses.set(c.ak, mind.guess(c.artist));
      return guesses.get(c.ak);
    };
    const center = this.centroid();
    const known = this.knownSet ?? new Set();
    const lately = new Set(this.lastKeys.slice(-APART));
    const out = [];
    for (const c of this.bag.values()) {
      if (this.usedTracks.has(c.key) || this.trackSeeds.has(c.key) || this.penalized.has(c.ak) || lately.has(c.ak)) continue;
      if ((this.artistCount.get(c.ak) ?? 0) >= this.perArtist() || !mind.isNew("", c.key)) continue;
      c.lane = this.lane.size ? this.lane.get(c.ak) ?? 0 : 1;
      const core = !this.lane.size || this.isCore(c.ak);
      // Au cœur de l'ambiance, ou recommandé par plusieurs sources ET au moins au bord du couloir.
      const g = guess(c);
      if (!core && !(c.srcs.size >= 2 && c.lane >= this.cut * 0.6 && g.v > -0.05)) continue;
      if (g.v < -0.4 && g.sure > 1) continue; // tu passes cet artiste, ou ceux qui lui ressemblent
      c.known = known.has(c.ak);
      c.guess = g.v;
      let rankSim = 0.5;
      let durSim = 0.5;
      if (center && c.rank && c.duration) {
        const d1 = (Math.log10(c.rank + 1) - center.lr) / 0.35; // même « niveau » : confidentiel ou très connu
        const d2 = (c.duration - center.dur) / 70000;
        rankSim = Math.exp(-(d1 * d1) / 2);
        durSim = Math.exp(-(d2 * d2) / 2);
      }
      c.x = learner.features({ sources: c.srcs.size, lane: c.lane, rankSim, durSim, affinity: taste.artist(c.artist), viaFeat: !!c.viaFeat, logRank: c.rank ? Math.log10(c.rank + 1) : 5.5, ownTrack: !!c.ownTrack, known: c.known, guess: g.v, lists: c.lists });
      c.p = learner.predict(c.x);
      // Un peu de curiosité pour les artistes sur lesquels on ne sait encore rien.
      const bet = c.p + (Math.random() - 0.5) * 0.22 / Math.sqrt(1 + g.sure);
      const style = genreFit(this.profile, cachedGenre(c.artistId));
      c.score = Math.max(0.02, bet) ** 5 * (core ? 1 : 0.4) * style * mind.freshness(c.ak) * (0.65 + 0.35 * rankSim * durSim) * (0.7 + 0.3 * Math.min(1, c.pull / 2));
      if (this.wide) c.score /= (1 + this.lastSeeds.filter((l) => l.some((k) => c.seeds.has(k))).length) ** 1.5;
      out.push(c);
    }
    return out.sort((a, b) => b.score - a.score);
  }

  /**
   * Titres d'un même artiste : deux, puis un de plus tous les quarante titres. Quand le couloir n'a plus
   * rien de neuf, on creuse les artistes qui y sont déjà : jamais on n'en sort pour remplir.
   */
  perArtist() {
    return PER_ARTIST + this.loose + Math.floor(this.count / 40);
  }

  /** Des titres jamais entendus, choisis un par un dans la réserve (remplie au besoin). */
  async discover(n, opts = {}) {
    const out = [];
    this.loose = 0;
    for (let round = 0; round < 5 && out.length < n; round++) {
      let list = this.ranking();
      if (list.length < (opts.fast ? 12 : RESERVE)) {
        await this.harvest(opts.fast ? 3 : 5);
        list = this.ranking();
      }
      if (list.length < 6 && round >= 1) this.loose++;
      if (!list.length) continue;
      // « Plus comme ça » : les prochains viennent de ce titre-là, ou de son artiste.
      if (this.focus?.left > 0) {
        const near = list.filter((c) => c.seeds.has(this.focus.key) || c.seeds.has(this.focus.artist) || c.ak === this.focus.artist);
        if (near.length) list = near;
      }
      let top = list.slice(0, 20);
      if (this.profile?.size) {
        const genres = await Promise.all(top.map((c) => artistGenre(c.artistId)));
        // Un genre absent de l'ambiance : on ne le garde que s'il n'y a rien d'autre.
        const fits = top.filter((c, i) => (c.fit = genreFit(this.profile, genres[i])) >= 0.5);
        if (fits.length >= 3) top = fits;
      }
      // Claude choisit et ordonne parmi les meilleurs candidats (sauf quand il faut aller vite).
      if (!opts.fast && !opts.noAi && this.h.aiReady?.() && top.length > n) {
        const picks = await this.h.curate?.(top.map((c) => ({
          title: c.title,
          artist: c.artist,
          duration: c.duration,
          tier: c.rank > 700000 ? "très connu" : c.rank > 400000 ? "connu" : "confidentiel",
          note: [c.known ? "artiste qu'il écoute déjà" : "", c.guess > 0.35 ? "il garde les artistes voisins" : "", c.srcs.size >= 2 ? `recommandé par ${c.srcs.size} de ses sons` : ""].filter(Boolean).join(", "),
        })), Math.min(n + 2, top.length), this.aiContext()).catch(() => null);
        for (const pk of picks ?? []) {
          const c = top[pk.index];
          if (out.length < n && c && !this.lastKeys.slice(-2).includes(c.ak)) await this.take(c, out, pk.reason);
        }
      }
      while (out.length < n && top.length) {
        const c = top.splice(pickBy(top, (x) => x.score), 1)[0];
        if (!this.lastKeys.slice(-APART).includes(c.ak)) await this.take(c, out);
      }
    }
    // Vraiment plus rien dans la réserve : on fouille la discographie des artistes du couloir.
    while (out.length < n) {
      const uri = await this.laneTrack(new Set(out));
      if (!uri) break;
      out.push(uri);
    }
    this.count += out.length;
    return out;
  }

  /** Retrouve un candidat sur Spotify et l'ajoute au Radar, s'il est vraiment nouveau pour toi. */
  async take(c, out, reason = "") {
    if (this.usedTracks.has(c.key)) return false;
    this.usedTracks.add(c.key);
    const tr = await sp.findTrack(cleanTitle(c.title), c.artist).catch(() => null);
    if (!tr || this.tracks.has(tr.uri) || out.includes(tr.uri) || this.likedUris.has(tr.uri) || this.recent.has(tr.uri) || !mind.isNew(tr.uri, songKey(tr.name, tr.artists?.[0]?.name))) return false;
    const mine = this.h.playlistOf?.(tr.uri);
    if (mine && !mind.rested(tr.uri, c.key)) return false;
    if (this.focus?.left > 0) this.focus.left--;
    this.noteArtist(c.ak);
    this.lastSeeds = [...(this.lastSeeds ?? []), [...c.seeds]].slice(-8);
    mind.show(c.key);
    this.tracks.set(tr.uri, { id: c.artistId, name: c.artist, key: c.ak, from: [...c.seeds][0], seeds: [...c.seeds], x: c.x, p: c.p, song: c.key, ai: !!reason, familiar: !!mine, playlist: mine });
    if (reason) this.reasons.set(tr.uri, reason);
    this.objects.set(tr.uri, tr);
    out.push(tr.uri);
    if (!mine) this.h.onFound?.(tr.uri); // étiquette « Suggestion » seulement pour une vraie découverte
    return true;
  }

  noteArtist(ak) {
    this.artistCount.set(ak, (this.artistCount.get(ak) ?? 0) + 1);
    this.lastKeys.push(ak);
    if (this.lastKeys.length > 20) this.lastKeys.shift();
  }

  /** Ce que Claude doit savoir de la session pour bien choisir. */
  aiContext() {
    const loved = this.log.filter((e) => e.kind === "full").slice(-8).map((e) => e.label);
    if (loved.length < 3) for (const s of [...this.trackSeeds.values()].slice(0, 6)) loved.push(`${s.artist} – ${s.title}`);
    return {
      anchor: this.anchor,
      vibe: this.vibe,
      request: this.request,
      loved,
      skipped: this.log.filter((e) => e.kind === "quick" || e.kind === "skip").slice(-8).map((e) => `${e.label} (passé à ${Math.round(e.ms / 1000)} s)`),
      recent: this.log.slice(-6).map((e) => e.label.split(" – ")[0]),
    };
  }

  /**
   * Qui sert de départ cette fois. Tes artistes du moment, ceux que tu gardes et ceux que tu écoutes depuis
   * longtemps, tirés au sort selon leur poids : le premier est l'ancre, et une ancre récente laisse son tour.
   */
  lineUp(opts) {
    if (opts.fixed) return opts.seedArtists ?? [];
    const pool = new Map();
    const add = (list, part) => {
      const max = Math.max(1e-6, ...list.map((c) => c.w ?? 1));
      for (const c of list) {
        const k = norm(c.name);
        if (!k) continue;
        const prev = pool.get(k);
        const w = (part * (c.w ?? 1)) / max;
        if (prev) prev.w += w;
        else pool.set(k, { name: c.name, w });
      }
    };
    if (opts.seedArtists) add(opts.seedArtists, 1);
    else {
      add(this.h.seedArtists?.() ?? [], 1);
      add(mind.loved(16), 0.7);
      add((this.h.styleCandidates?.() ?? []).slice(0, 30), 0.6);
    }
    const drawn = shuffleBy([...pool.values()], (c) => c.w * Math.exp(mind.guess(c.name).v) * mind.anchorRest(norm(c.name)));
    return drawn.slice(0, 10).map((c, i) => ({ name: c.name, w: 0.8 + 1.4 * c.w - i * 0.04 }));
  }

  /** seeds = artistes Deezer { id, name, pic } ; opts = { anchors: [noms], styleFrom: [{ id, w }], seedArtists: [{ name, w }] } */
  async start(seeds, opts = {}) {
    this.reset();
    this.active = true;
    const session = ++this.session; // un arrêt (ou un nouveau départ) pendant le lancement annule celui-ci
    const alive = () => this.active && this.session === session;
    if (opts.direction) {
      this.direction = { id: opts.direction.id, label: opts.direction.label, vibe: opts.vibe ?? "" };
      this.dirVisited.add(opts.direction.id);
    }
    this.recent = this.h.recentUris?.() ?? new Set(); // déjà entendus récemment, Radar ou pas (exclus des découvertes)
    // Tes sons à remettre dans la séance : likés, dans tes playlists, ou souvent écoutés dans Opale.
    this.familiar = this.h.familiarTracks?.() ?? null;
    // Artistes que tu connais (tes écoutes, tes likes, tes playlists) : leurs nouveaux sons passent avant les inconnus.
    this.knownSet = new Set([...(this.h.knownArtists?.() ?? []), ...(this.familiar ?? []).flatMap((t) => t.a ?? [])]);
    this.liked = this.h.likedTracks?.() ?? [];
    this.likedUris = new Set(this.liked.map((t) => t.u));
    this.lastFamiliar = "";
    // Graines : ce que tu écoutes vraiment (ou le son en cours), réduites à une seule ambiance.
    const cands = this.lineUp(opts);
    this.vibe = opts.vibe ?? "";
    this.request = opts.request ?? "";
    this.cands = cands; // tes artistes du moment : réserve d'ambiances pour « Changer d'ambiance »
    this.tried = new Set();
    this.trackSeeds.clear();
    // Cap fait d'une playlist : ses titres à toi reviennent plus volontiers que le reste de ta bibliothèque.
    if (opts.favor?.length && this.familiar) {
      const favor = new Set(opts.favor);
      this.familiar = this.familiar.map((t) => (favor.has(t.u) ? { ...t, fav: true } : t));
    }
    await this.buildLane(cands, { keepAll: !!opts.wide }).catch(() => cands.forEach((s) => this.addSeed(s.name, s.w)));
    if (!alive()) return;
    // Graines-titres : les titres que tu as écoutés jusqu'au bout récemment, s'ils sont dans l'ambiance.
    for (const t of opts.seedTracks ?? this.h.seedTracks?.() ?? []) {
      const artist = t.artists?.[0]?.name;
      if (!this.lane.size || this.inLane(artist) > 0 || norm(artist) === norm(this.anchor)) this.addTrackSeed(t, t.w ?? 1);
    }
    // On laisse le temps aux fiches Deezer d'arriver (featurings, popularité) avant le premier choix.
    const sds = [...this.trackSeeds.values()].sort((a, b) => b.w - a.w).map((sd) => () => this.enrichTrack(sd.title, sd.artist).catch(() => null));
    await Promise.all(sds.slice(0, 4).map((f) => f()));
    if (!alive()) return;
    // Profil de style : d'abord les artistes de départ, complété ensuite par tes artistes les plus likés.
    this.styleFrom = opts.styleFrom ?? [];
    const style = [...this.styleFrom, ...[...this.seeds].map(([k, s]) => ({ id: radioIds.get(k), w: s.w })).filter((s) => s.id)];
    genreProfile(style).then((p) => alive() && p?.size && (this.profile = p)).catch(() => {});
    this.h.onChange?.();
    // On démarre vite avec quelques titres, le reste arrive en arrière-plan.
    const first = await this.batch(3, true, { fast: true });
    if (!alive()) return;
    if (!first.length) {
      this.active = false;
      this.h.onChange?.();
      throw new Error("Le Radar n'a pas trouvé de découverte pour l'instant.");
    }
    this.ahead = new Set(first);
    this.busy = true; // pas de complément pendant le lancement
    try {
      await sp.playUris(this.h.deviceId(), first);
    } finally {
      this.busy = false;
    }
    if (!alive()) return;
    this.h.onChange?.();
    setTimeout(() => this.refill(), 2500); // puis la suite, prévue dans « À suivre »
    setTimeout(() => this.refill(), 4000);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.session++;
    // Les titres prévus disparaissent ; ceux déjà envoyés à Spotify seront sautés s'ils arrivent.
    const pending = [...this.ahead];
    this.ahead.clear();
    this.h.onUnplan?.(pending);
    this.h.onOrphans?.(pending.filter((u) => this.h.isSent?.(u)));
    this.h.onChange?.();
  }

  /**
   * Quand la réserve est à sec : un titre jamais entendu d'un artiste du couloir, pris dans toute sa
   * discographie (pas toujours le même tube).
   */
  async laneTrack(exclude) {
    const lately = new Set(this.lastKeys.slice(-APART));
    const pool = [...this.lane.entries()].filter(([k]) => this.isCore(k) && !this.penalized.has(k) && !lately.has(k) && (this.artistCount.get(k) ?? 0) < 4 + Math.floor(this.count / 40));
    const order = shuffleBy(pool, ([k, w]) => (w * Math.exp(2 * mind.guess(k).v) * mind.freshness(k)) / (1 + (this.artistCount.get(k) ?? 0)));
    for (const [k] of order.slice(0, 6)) {
      try {
        const id = await this.idFor(k);
        const top = (id ? await this.topOf(id) : []).filter((t) => norm(t.artist) === k);
        for (const t of shuffleBy(top, (x) => 1 / (4 + top.indexOf(x))).slice(0, 5)) {
          const key = songKey(t.title, t.artist);
          if (this.usedTracks.has(key) || !mind.isNew("", key)) continue;
          this.usedTracks.add(key);
          const tr = await sp.findTrack(cleanTitle(t.title), t.artist).catch(() => null);
          if (!tr || this.tracks.has(tr.uri) || exclude.has(tr.uri) || this.likedUris.has(tr.uri) || !mind.isNew(tr.uri, key)) continue;
          this.noteArtist(k);
          mind.show(key);
          this.tracks.set(tr.uri, { id, name: t.artist, key: k, seeds: [], song: key });
          this.objects.set(tr.uri, tr);
          this.h.onFound?.(tr.uri);
          return tr.uri;
        }
      } catch {}
    }
    return null;
  }

  /**
   * Un de tes sons, de l'ambiance du moment, que tu n'as pas entendu depuis longtemps. Le nombre d'écoutes
   * ne joue plus : c'est ce qui faisait revenir toujours les mêmes.
   */
  async pickFamiliar(exclude, minDays = 0) {
    const source = this.familiar?.length ? this.familiar : this.liked ?? [];
    const lately = new Set(this.lastKeys.slice(-APART));
    const fits = (t) => t.a.some((k) => this.isCore(k) || this.seeds.has(k));
    let pool = source.filter((t) => {
      if (!t?.u || !t.a?.length || exclude.has(t.u) || this.tracks.has(t.u) || lately.has(t.a[0]) || this.penalized.has(t.a[0])) return false;
      if (!(minDays ? mind.daysSince(t.u) >= minDays : mind.rested(t.u))) return false;
      return !this.lane.size || t.a.some((k) => this.lane.has(k) || this.seeds.has(k));
    });
    const core = pool.filter(fits);
    if (core.length || !minDays) pool = core; // rien de cette ambiance : une découverte prendra la place
    for (const t of shuffleBy(pool, (x) => taste.track(x.u) ** 2 * (1 + Math.min(3, this.lane.get(x.a[0]) ?? 0)) * Math.min(1.5, 0.4 + mind.daysSince(x.u) / 40) * mind.freshness(x.a[0]) * (x.fav ? 3 : 1)).slice(0, 6)) {
      const tr = this.objects.get(t.u) ?? (await sp.track(t.u.split(":").pop()).catch(() => null));
      if (!tr) continue;
      // Le même son sous une autre version a pu passer hier : on vérifie aussi à son titre.
      const key = songKey(tr.name, tr.artists?.[0]?.name);
      if (!(minDays ? mind.daysSince(t.u, key) >= minDays : mind.rested(t.u, key))) continue;
      this.objects.set(t.u, tr);
      this.noteArtist(t.a[0]);
      this.tracks.set(t.u, { familiar: true, name: t.n, key: t.a[0], song: key });
      return t.u;
    }
    return null;
  }

  async batch(n, first = false, opts = {}) {
    this.updateCut();
    const out = [];
    for (let i = 0; i < n; i++) {
      let mine = first && i === 0 && this.share < 0.95; // un son à toi pose l'ambiance
      if (!mine) {
        this.debt += 1 - this.share;
        if (this.debt >= 1) {
          this.debt--;
          mine = true;
        }
      }
      const uri = mine ? await this.pickFamiliar(new Set(out)) : null;
      if (uri) out.push(uri);
      else out.push(null); // une découverte prendra cette place
    }
    const holes = out.filter((u) => !u).length;
    const fresh = holes ? await this.discover(holes, opts) : [];
    const list = out.map((u) => u ?? fresh.shift()).filter(Boolean);
    // Pas assez de neuf dans cette ambiance : d'abord tes sons reposés, puis ceux d'il y a au moins trois jours.
    for (const days of [0, 3]) {
      while (list.length < n) {
        const uri = await this.pickFamiliar(new Set(list), days);
        if (!uri) break;
        list.push(uri);
      }
    }
    // Presque tout a été entendu ou passé dans ce coin : on avance chez les voisins de ce que tu gardes.
    if (!list.length) for (let i = 0; i < 3 && !list.length && (await this.extend()); i++) list.push(...(await this.discover(Math.min(n, 4), { fast: true })));
    return list;
  }

  /** Agrandit le couloir autour de l'artiste qui te ressemble le plus et qui n'a pas encore servi. */
  async extend() {
    this.stepped ??= new Set();
    const list = [...this.lane.entries()].filter(([k]) => !this.stepped.has(k) && !this.seeds.has(k) && !this.penalized.has(k)).map(([k, w]) => ({ k, s: 3 * mind.guess(k).v + w / Math.max(1, this.cut) }));
    const next = list.sort((a, b) => b.s - a.s)[0];
    if (!next) return false;
    this.stepped.add(next.k);
    this.addSeed(next.k, 1);
    await this.widenLane(next.k, 1);
    await this.harvest(3, [{ key: next.k, name: next.k, w: 2 }]);
    return true;
  }

  async refill() {
    if (!this.active || this.busy || this.ahead.size >= AHEAD) return;
    this.busy = true;
    const session = this.session;
    const epoch = this.epoch;
    const stale = () => !this.active || this.session !== session || this.epoch !== epoch;
    try {
      const uris = await this.batch(AHEAD - this.ahead.size);
      // L'ambiance a changé pendant la préparation (Claude peut mettre quelques secondes) : on jette ce paquet.
      if (stale()) return;
      // Titres complets pour l'affichage (tes titres likés n'en ont qu'une fiche minimale).
      const tracks = [];
      for (const uri of uris) {
        let t = this.objects.get(uri);
        if (!t) {
          t = await sp.track(uri.split(":").pop()).catch(() => null);
          if (t) this.objects.set(uri, t);
        }
        if (t) tracks.push(t);
      }
      if (stale()) return;
      for (const t of tracks) this.ahead.add(t.uri);
      this.h.onPlan?.(tracks);
      this.h.onChange?.();
    } catch (e) {
      this.h.onError?.(e);
    } finally {
      if (this.session === session && this.epoch === epoch) this.busy = false;
    }
  }

  /**
   * File d'attente lue chez Spotify : une découverte qui n'y est plus (passée entre deux lectures de
   * l'état, ou remplacée par une autre version du titre) ne compte plus comme « à venir ».
   */
  syncQueue(data) {
    if (!this.active || !data) return;
    const live = new Set([data.currently_playing?.uri, ...(data.queue ?? []).map((t) => t?.uri), ...(this.h.plannedUris?.() ?? [])].filter(Boolean));
    let changed = false;
    for (const uri of this.ahead) {
      if (!live.has(uri)) {
        this.ahead.delete(uri);
        changed = true;
      }
    }
    if (changed) this.refill();
  }

  /**
   * Appelé à chaque changement de titre.
   * prev = { uri, listened } : le titre qui vient de se terminer (ou d'être passé) et combien de temps il a joué.
   */
  onTrack(track, prev, contextUri) {
    if (!this.active) return;
    const info = prev && !this.dropped.has(prev.uri) && this.tracks.get(prev.uri);
    // Passé par un bouton (« changer d'ambiance », « je m'en lasse ») : ce n'est pas un avis sur le son.
    if (info && !info.muted) {
      // Selon le moment où tu passes : tout de suite = non, tôt = bof, en partie = neutre, jusqu'au bout = oui.
      const kind = listenKind(prev.listened, prev.duration);
      // Le modèle apprend de cette écoute (jusqu'au bout = oui, passé tout de suite = non).
      if (info.x) learner.update(info.x, { full: 1, part: 0.6, skip: 0.2, quick: 0 }[kind] ?? 0.5);
      const obj0 = this.objects.get(prev.uri);
      this.log.push({ label: `${info.name} – ${obj0?.name ?? "?"}`, kind, ms: prev.listened });
      this.log = this.log.slice(-40);
      // Les graines suivent tes écoutes : jusqu'au bout = ce TITRE devient une graine, passé = ses graines faiblissent.
      const near = !this.lane.size || this.inLane(info.name) > 0;
      const obj = this.objects.get(prev.uri);
      if (obj && kind === "full" && near) this.addTrackSeed(obj, info.familiar ? 0.7 : 1);
      // Un titre passé veut dire « pas celui-là », pas « change d'ambiance » : ses graines baissent un peu,
      // jamais sous un plancher (sinon quelques skips suffisaient à faire dériver tout le Radar).
      const cool = (seed, floor) => {
        const k = kind === "skip" ? 0.9 : kind === "quick" ? 0.8 : 1;
        if (k < 1) seed.w = Math.max(Math.min(seed.w, floor), seed.w * k);
      };
      for (const k of info.seeds ?? []) {
        const ts = this.trackSeeds.get(k);
        if (!ts) continue;
        if (kind === "full") ts.w = Math.min(3, ts.w * 1.15);
        else cool(ts, 0.5);
      }
      if (kind === "full") {
        const fresh = !this.seeds.has(info.key);
        // L'artiste compte un peu (on ne suppose pas que tu aimes toute sa discographie).
        this.addSeed(info.name, near ? (info.familiar ? 0.3 : 0.5) : 0.15);
        if (near && fresh) this.widenLane(info.name, this.wide ? 0.15 : 0.4).catch(() => {});
      } else if (kind === "part") this.addSeed(info.name, near ? 0.3 : 0.1);
      // Part de découvertes : elle monte quand tu les écoutes, baisse quand tu les passes.
      if (!info.familiar) {
        const delta = { full: 0.04, part: 0.01, skip: -0.05, quick: -0.08 }[kind] ?? 0;
        const wish = newShare();
        this.share = Math.max(wish - 0.15, Math.min(Math.min(1, wish + 0.15), this.share + delta));
      }
      for (const k of info.seeds ?? []) {
        const s = this.seeds.get(k);
        if (!s) continue;
        if (kind === "full") s.w = Math.min(3, s.w * 1.15);
        else cool(s, k === norm(this.anchor) ? 1.2 : 0.5); // l'ancre de la session reste l'ancre
      }
      if (kind === "skip" || kind === "quick") this.artistCount.set(info.key, this.perArtist() + (kind === "quick" ? 9 : 0)); // plus de titre de cet artiste
      if (kind === "quick") {
        this.penalized.add(info.key);
        this.tuneStyle(info, 0.6).catch(() => {});
      }
      if (kind === "skip" || kind === "quick") this.reconsider(info);
    }
    if (track?.uri) {
      const uri = this.identify(track);
      if (uri) {
        this.foreign = 0;
        this.heard.add(uri);
        this.ahead.delete(uri);
      } else if (contextUri || ++this.foreign >= 2) {
        // Tu as lancé une playlist, un album, le DJ… ou deux titres d'ailleurs à la suite : le Radar s'arrête
        // (et le dit, pour que tu ne te demandes pas pourquoi ses boutons ont disparu).
        this.stop();
        this.h.onAutoStop?.();
        return;
      } else {
        // Un titre d'ailleurs, sans playlist ni album derrière : c'est Spotify qui a enchaîné tout seul
        // (sa file s'est retrouvée vide un instant). Le Radar reprend la main tout de suite.
        this.h.onIntruder?.(track);
      }
    }
    this.h.onChange?.();
    this.refill();
  }

  /** « Plus comme ça » : on creuse autour de cet artiste, et son style compte davantage. */
  async moreLikeThis(uri) {
    const info = this.active && this.tracks.get(uri);
    if (!info) return;
    const key = info.key;
    await this.tuneStyle(info, 1.6);
    // Les 3 prochains choix viennent de CE titre (ses featurings, son artiste), et ce qui était prévu laisse la place.
    const obj = this.objects.get(uri);
    const tkey = obj ? this.addTrackSeed(obj, 3) : null;
    if (obj) await this.enrichTrack(obj.name, obj.artists?.[0]?.name).catch(() => null);
    this.addSeed(info.name, 1);
    this.focus = { key: tkey ?? key, artist: key, left: 3 };
    await this.widenLane(info.name, 0.6).catch(() => {});
    await this.harvest(3, [{ key: tkey ?? key, name: info.name, w: 3 }]).catch(() => {});
    this.retune();
  }

  /**
   * Les titres déjà envoyés à Spotify ne correspondent plus à l'ambiance voulue : on les met de côté
   * (ils seront sautés) et on en choisit d'autres tout de suite.
   */
  retune() {
    this.epoch++;
    this.busy = false;
    const old = [...this.ahead];
    this.ahead.clear();
    // Prévus : retirés de « À suivre ». Déjà chez Spotify (au plus un) : sauté quand il arrive.
    this.h.onUnplan?.(old);
    const sent = old.filter((u) => this.h.isSent?.(u));
    sent.forEach((u) => this.dropped.add(u));
    this.h.onDrop?.(sent);
    this.refill();
  }

  /** « Pas mon mood » : on s'éloigne de cet artiste, de ce qu'il a amené, de ses voisins et de son style. */
  async notMyMood(uri) {
    const info = this.active && this.tracks.get(uri);
    if (!info) return false;
    info.muted = true;
    this.epoch++; // ce qui était en préparation pour l'ancienne ambiance ne sera pas ajouté
    const epoch = this.epoch;
    const session = this.session;
    this.penalized.add(info.key);
    this.focus = null;
    for (const k of info.seeds ?? []) {
      const s = this.seeds.get(k);
      if (s) s.w *= 0.3;
    }
    await this.tuneStyle(info, 0.35);
    // Une vraie autre ambiance, prise dans tes écoutes (si tu en as une).
    this.lastSwitch = await this.switchLane().catch(() => null);
    // Changement immédiat : un nouveau paquet dans l'autre direction démarre tout de suite,
    // et ce qui était prévu (dans l'ancienne ambiance) est mis de côté.
    const old = [...this.ahead];
    this.ahead.clear();
    this.h.onUnplan?.(old);
    const sent = old.filter((u) => this.h.isSent?.(u));
    sent.forEach((u) => this.dropped.add(u));
    this.h.onDrop?.(sent);
    this.busy = true;
    try {
      const next = await this.batch(3, false, { fast: true });
      if (!this.active || this.session !== session || this.epoch !== epoch || !next.length) return false;
      this.ahead = new Set(next);
      await sp.playUris(this.h.deviceId(), next);
      return true;
    } finally {
      if (this.session === session) this.busy = false;
      setTimeout(() => this.refill(), 2500);
    }
  }

  /**
   * Changer d'ambiance : nouvelle ancre prise dans TES artistes, mais d'un autre style (hors du couloir
   * actuel, et dont la radio ne recoupe presque pas la sienne), puis couloir reconstruit autour d'elle.
   * Renvoie le nom de la nouvelle ancre, ou null s'il n'y a pas d'autre ambiance dans tes écoutes.
   */
  /**
   * « Changer d'ambiance » quand un cap est choisi : on reste d'abord dans le cap, autour d'un autre de
   * ses artistes (deux fois), puis on passe à un cap voisin, et ainsi de suite sans jamais revenir sur
   * un cap déjà essayé pendant la séance.
   */
  async switchInCap() {
    if (++this.dirSwitches <= 2) {
      this.tried ??= new Set();
      if (this.anchor) this.tried.add(norm(this.anchor));
      const list = this.cands ?? [];
      const c = list.find((x) => !this.tried.has(norm(x.name)) && !this.penalized.has(norm(x.name)));
      if (c) {
        this.tried.add(norm(c.name));
        await this.buildLane([c, ...list.filter((x) => x !== c)]);
        this.afterSwitch(0);
        if (this.direction.vibe) this.vibe = `${this.direction.vibe}, dans l'univers de ${c.name}`; // on reste dans le cap
        return `${this.direction.label} — autour de ${c.name}`;
      }
    }
    const next = this.h.nextCap?.(this.direction.id, [...this.dirVisited]);
    if (!next) return null;
    this.direction = { id: next.id, label: next.label, vibe: next.vibe ?? "" };
    this.dirVisited.add(next.id);
    this.dirSwitches = 0;
    this.cands = next.seedArtists;
    this.tried = new Set();
    await this.buildLane(next.seedArtists);
    this.afterSwitch(0);
    this.vibe = next.vibe;
    return `${next.label} — autour de ${this.anchor}`;
  }

  async switchLane() {
    if (this.direction) {
      const moved = await this.switchInCap().catch(() => null);
      if (moved) return moved;
    }
    // Tous les artistes que tu écoutes (stats, historique, likes), pas seulement ceux du moment.
    const seen = new Set();
    const list = [...(this.h.styleCandidates?.() ?? []), ...(this.cands ?? []), ...(this.h.topArtists?.() ?? []).map((name) => ({ name, w: 0.8 }))].filter((c) => {
      const k = norm(c.name);
      if (!k || seen.has(k) || this.penalized.has(k)) return false;
      seen.add(k);
      return true;
    }).slice(0, 60);
    // Genre de chacun (Deezer, gardé en mémoire), quelques-uns à la fois pour ne pas saturer Deezer.
    const genres = new Map();
    for (let i = 0; i < list.length; i += 6) {
      await Promise.all(list.slice(i, i + 6).map(async (c) => {
        await this.radioFor(c.name).catch(() => null); // donne aussi son identifiant Deezer
        const id = radioIds.get(norm(c.name));
        const g = id ? await artistGenre(id).catch(() => 0) : 0;
        if (g) genres.set(norm(c.name), g);
      }));
    }
    // Genre de l'ambiance actuelle : celui qui domine parmi ses graines.
    const count = new Map();
    for (const k of this.seeds.keys()) {
      const g = genres.get(k) ?? cachedGenre(radioIds.get(k));
      if (g) count.set(g, (count.get(g) ?? 0) + (this.seeds.get(k)?.w ?? 1));
    }
    const current = [...count.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? 0;
    this.visitedGenres ??= new Set();
    if (current) this.visitedGenres.add(current);
    // Tes genres, du plus écouté au moins écouté.
    const byGenre = new Map();
    for (const c of list) {
      const g = genres.get(norm(c.name));
      if (!g) continue;
      const e = byGenre.get(g) ?? { g, w: 0, artists: [] };
      e.w += c.w ?? 1;
      e.artists.push(c);
      byGenre.set(g, e);
    }
    const order = [...byGenre.values()].sort((x, y) => y.w - x.w);
    let target = order.find((e) => e.g !== current && !this.visitedGenres.has(e.g));
    if (!target) {
      // Tous tes genres ont été parcourus : on refait le tour (sauf celui qu'on quitte).
      this.visitedGenres = new Set(current ? [current] : []);
      target = order.find((e) => e.g !== current);
    }
    if (!target) return this.switchWithinGenre(list); // un seul genre dans tes écoutes : autre scène du même genre
    this.visitedGenres.add(target.g);
    const anchors = target.artists.sort((x, y) => (y.w ?? 1) - (x.w ?? 1));
    await this.buildLane([...anchors, ...list.filter((c) => !anchors.includes(c))]);
    this.afterSwitch(target.g);
    return `${genreName(target.g)} — autour de ${anchors[0].name}`;
  }

  /** Après un changement d'ambiance : graines-titres, style de référence et consigne pour Claude. */
  afterSwitch(genre) {
    this.trackSeeds.clear(); // les titres de l'ancienne ambiance ne guident plus
    for (const t of this.h.seedTracks?.() ?? []) if (this.inLane(t.artists?.[0]?.name) > 0) this.addTrackSeed(t, t.w ?? 1);
    this.focus = null;
    this.profile = genre ? new Map([[genre, 1]]) : null;
    if (!genre) {
      const ids = [...this.seeds.keys()].map((sk) => radioIds.get(sk)).filter(Boolean);
      genreProfile(ids.map((id) => ({ id }))).then((p) => p?.size && (this.profile = p)).catch(() => {});
    }
    this.vibe = genre ? `${genreName(genre)}, dans l'univers de ${this.anchor}` : `dans l'univers de ${this.anchor}`;
    this.request = "";
  }

  /** Un seul genre dans tes écoutes : on passe à une autre scène de ce genre (radio qui ne recoupe pas l'actuelle). */
  async switchWithinGenre(list) {
    this.tried ??= new Set();
    this.visited ??= [];
    if (this.anchor) this.tried.add(norm(this.anchor));
    this.visited.push(new Set(this.lane.keys()));
    for (const c of list) {
      const k = norm(c.name);
      if (this.tried.has(k) || this.visited.some((v) => v.has(k))) continue;
      this.tried.add(k);
      const radio = await this.radioFor(c.name).catch(() => []);
      const artists = new Set(radio.map((t) => norm(t.artist)));
      const overlaps = this.visited.some((v) => {
        let shared = 0;
        for (const x of artists) if (v.has(x)) shared++;
        return artists.size && shared / artists.size > 0.3;
      });
      if (overlaps) continue;
      await this.buildLane([c, ...list.filter((x) => x !== c)]);
      this.afterSwitch(0);
      return `autour de ${c.name}`;
    }
    this.visited = [];
    this.tried = new Set();
    return null;
  }

  /**
   * Un titre vient d'être passé : ce qui était prévu et lui ressemble trop est retiré tout de suite,
   * au lieu d'attendre que les huit titres de « À suivre » soient passés un par un.
   */
  reconsider(skipped) {
    const out = [...this.ahead].filter((u) => {
      const t = this.tracks.get(u);
      if (!t || t.familiar || this.h.isSent?.(u)) return false;
      if (this.penalized.has(t.key) || t.key === skipped.key) return true;
      const g = mind.guess(t.name);
      return g.v < -0.25 && g.sure > 0.6;
    });
    if (!out.length) return;
    out.forEach((u) => this.ahead.delete(u));
    this.h.onUnplan?.(out);
  }

  /** « Je m'en lasse » : ce son se repose trois mois, et on passe au suivant. L'ambiance ne change pas. */
  weary(uri) {
    const info = this.active && this.tracks.get(uri);
    if (!info) return false;
    const o = this.objects.get(uri);
    mind.weary({ uri, title: o?.name ?? "", artist: o?.artists?.[0]?.name ?? info.name });
    info.muted = true;
    this.artistCount.set(info.key, this.perArtist() + 9);
    this.reconsider(info);
    return true;
  }

  /** Renforce (×k > 1) ou affaiblit (k < 1) le genre de cet artiste dans le profil de style. */
  async tuneStyle(info, k) {
    if (!info.id || info.familiar) return;
    const g = await artistGenre(info.id).catch(() => 0);
    if (!g || !this.profile) return;
    const share = this.profile.get(g) ?? 0;
    // Le style principal de la session ne se rejette pas pour un titre passé (seulement les styles à côté).
    if (k < 1 && (share > 0.7 || share >= Math.max(...this.profile.values()))) return;
    this.profile.set(g, Math.min(1, share * k + (k > 1 ? 0.1 : 0)));
  }

  /** Un titre du Radar liké : on creuse fort de ce côté. */
  onLike(uri) {
    const info = this.active && this.tracks.get(uri);
    if (!info) return;
    this.addSeed(info.name, 1.5);
    const o = this.objects.get(uri);
    if (o) this.addTrackSeed(o, 2);
    this.widenLane(info.name, 0.5).catch(() => {});
  }
}
