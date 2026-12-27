// Radar Opale : une radio de découvertes sans fin, qui apprend pendant que tu écoutes.
//
// Point de départ : ce que tu écoutes vraiment (tes écoutes récentes, surtout celles que tu vas au
// bout, et tes artistes les plus likés). Pour ces « graines », on récupère leurs radios Deezer, et
// on propose des titres que tu n'as jamais entendus (ni likés, ni dans ton historique), en priorité
// ceux qui reviennent dans les radios de PLUSIEURS de tes graines. Chaque écoute ajuste les graines :
// un titre écouté jusqu'au bout fait de son artiste une graine, un titre passé affaiblit les graines
// qui l'ont amené.
//
// Une seule ambiance par session (le « couloir ») : un artiste d'ancrage (ta dernière écoute forte,
// ou le son en cours), et seulement tes artistes dont la radio recoupe la sienne. Découvertes ET
// titres que tu connais sont tirés de ce couloir, qui n'évolue que vers des artistes proches.
// Environ un titre sur deux vient de tes likes (le premier aussi, pour poser l'ambiance) ; la part
// de découvertes monte si tu les écoutes en entier, et baisse si tu les passes.
//
// Le Radar ne quitte jamais le couloir tout seul : passer un titre veut dire « pas celui-là », pas
// « change d'ambiance ». Et quand il n'a plus de découverte en réserve dans l'ambiance, il remet des
// titres phares de ses artistes (laneTrack) plutôt que d'aller piocher dans tes autres styles.
// Changer d'ambiance, c'est le bouton « Pas mon mood ».
//
// - Les découvertes viennent d'abord des « radios » Deezer des artistes que tu apprécies pendant
//   l'écoute (des titres de la même ambiance, choisis titre par titre) ; un titre présent dans
//   plusieurs de ces radios passe en premier.
// - On part d'artistes proches de tes goûts que tu n'as pas encore likés, et on explore aussi autour
//   de tes artistes les plus likés (des ancres, pour ne jamais trop s'éloigner de ce que tu aimes).
// - Un artiste proche de PLUSIEURS de tes artistes passe en priorité : c'est lui qui a le plus de
//   chances de te plaire. Les artistes trop confidentiels passent après, et on prend surtout leurs
//   titres les plus connus.
// - Et ils doivent être du même style que toi : le genre de leurs albums (Deezer) est comparé à celui
//   de tes artistes ; un artiste d'un autre style est presque toujours écarté.
// - L'ambiance se règle en direct : « Plus comme ça » pousse le Radar vers le son en cours,
//   « Pas mon mood » le passe et éloigne le Radar de cet artiste, de ses voisins et de son style.
//   On peut aussi lancer le Radar à partir du son en cours (startFrom).
// - Chaque titre écouté jusqu'au bout (ou presque) « ouvre » son artiste : ses artistes proches
//   rejoignent la liste des pistes à explorer. Un titre liké compte beaucoup plus.
// - Un titre passé en moins de 30 s fait baisser son artiste et ceux qui lui ressemblent.
// - Dès qu'il reste moins de 4 découvertes devant toi, on en ajoute d'autres à la file.
// - Un artiste n'est proposé qu'une fois par session, et un titre déjà entendu sur le Radar ne revient pas.
// - Environ un titre sur trois vient de tes likes, choisi du côté où le Radar t'emmène : des repères
//   au milieu des surprises. Le tout premier titre est toujours une découverte.

import * as sp from "./api.js";
import { cleanTitle } from "./lyrics.js";
import { artistGenre, cachedGenre, genreProfile, genreFit, genreName } from "./genre.js";
import { taste, listenKind } from "./taste.js";
import { learner } from "./learn.js";

const { invoke } = window.__TAURI__.core;
const PLAYED_KEY = "radarPlayed";
const ARTISTS_KEY = "radarArtists"; // artistes proposés lors des dernières sessions
const KEEP = 400;
const SKIP_MS = 30000;
// Le Radar prévoit 8 titres (affichés dans « À suivre ») mais ne les envoie à Spotify qu'un par un,
// juste avant leur tour : la liste est longue, et un changement d'ambiance remplace ceux qui suivent.
const AHEAD = 8;
const DECAY = 0.85; // à chaque nouveau paquet, les anciennes pistes pèsent un peu moins : on suit la direction du moment

const radioCache = new Map(); // artiste → titres de sa radio Deezer (partagé entre les sessions)
const picCache = new Map(); // artiste → photo (promesse)
const nearCache = new Map(); // artiste → artistes proches
const radioIds = new Map(); // artiste → identifiant Deezer (pour son genre)
const trackInfo = new Map(); // titre → fiche Deezer (popularité, durée, artistes en featuring)
const norm = (s) => (s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
const deezer = async (path) => {
  const j = JSON.parse(await invoke("deezer", { path }));
  if (j?.error) throw new Error(j.error.message || "Deezer indisponible"); // refus « poli » de Deezer
  return j;
};
const readSet = (key) => {
  try {
    return new Set(JSON.parse(localStorage.getItem(key) || "[]"));
  } catch {
    return new Set();
  }
};

export class RadarStation {
  /** h = { deviceId(), knownArtists() → Set de noms normalisés, likedTracks() → [{ u, a, n }], topArtists() → [noms], recentUris() → Set, onFound(uri), onDrop(uris), onChange(), onError(e) } */
  constructor(h) {
    this.h = h;
    this.active = false;
    this.played = readSet(PLAYED_KEY);
    this.lastArtists = readSet(ARTISTS_KEY);
    this.session = 0;
    this.reset();
  }

  reset() {
    this.tracks = new Map(); // uri → artiste qui l'a amené { id, name, key }
    this.frontier = new Map(); // artistes à explorer : clé → { id, name, pic, w, from }
    this.used = new Set(); // artistes déjà proposés pendant cette session
    this.opened = new Set(); // artistes dont on a déjà récupéré les proches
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
    this.share = 0.3; // part de découvertes (le reste : tes sons de la même ambiance) — on reste surtout sur ce que tu aimes
    this.pool = new Map(); // titres des radios Deezer : clé → { title, artist, artistId, w, from, froms }
    this.usedTracks = new Set();
    this.artistCount = new Map(); // titres déjà proposés par artiste (2 au plus par session)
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

  /** Radio Deezer d'un artiste (gardée en mémoire tant qu'Opale est ouvert). */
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

  async radioFor(name) {
    const k = norm(name);
    if (radioCache.has(k)) return radioCache.get(k);
    const job = (async () => {
      const found = await deezer(`/search/artist?q=${encodeURIComponent(name)}&limit=1`);
      const a = found?.data?.[0];
      if (!a) return [];
      radioIds.set(k, a.id);
      const r = await deezer(`/artist/${a.id}/radio?limit=50`);
      return (r?.data ?? []).filter((t) => t?.title && t.artist?.name).map((t) => ({ title: t.title, artist: t.artist.name, artistId: t.artist.id, rank: t.rank ?? 0, duration: (t.duration ?? 0) * 1000 }));
    })();
    radioCache.set(k, job);
    job.catch(() => radioCache.delete(k));
    return job;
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

  /**
   * Des titres jamais entendus, choisis TITRE PAR TITRE : autour des titres que tu aimes (les radios
   * de leurs artistes en featuring comptent plus que celle de l'artiste principal), complétés par les
   * artistes du couloir d'ambiance. Un titre recommandé par plusieurs sources, et qui ressemble à ce
   * que tu aimes en ce moment (même « niveau » de popularité, durée proche), passe en premier.
   */
  async discoverFromSeeds(n, opts = {}) {
    const sources = [];
    const tracks = [...this.trackSeeds.values()].filter((s) => s.w > 0.05).sort((a, b) => b.w - a.w).slice(0, 6);
    for (const t of tracks) {
      sources.push({ key: t.key, name: t.artist, w: t.w * 0.6 });
      for (const f of t.feats.slice(0, 3)) sources.push({ key: t.key, name: f, w: t.w * 1.0, feat: true });
    }
    for (const s of [...this.seeds.values()].filter((x) => x.w > 0.05).sort((a, b) => b.w - a.w).slice(0, 6)) {
      sources.push({ key: norm(s.name), name: s.name, w: s.w * (tracks.length ? 0.5 : 1) });
    }
    if (!sources.length) return [];
    const radios = await Promise.all(sources.map((src) => this.radioFor(src.name).catch(() => [])));
    const pool = new Map();
    radios.forEach((list, si) => {
      const src = sources[si];
      const srcArtist = norm(src.name);
      list.forEach((t, i) => {
        const ak = norm(t.artist);
        const key = `${ak}|${norm(cleanTitle(t.title))}`;
        if (this.usedTracks.has(key) || this.trackSeeds.has(key) || this.penalized.has(ak) || (this.artistCount.get(ak) ?? 0) >= 2) return;
        const c = pool.get(key) ?? { ...t, key, ak, score: 0, seeds: new Set(), srcs: new Set() };
        c.lane = this.lane.size ? this.lane.get(ak) ?? 0 : 1;
        c.score += src.w * (1 - i / 70) * (ak === srcArtist ? 0.6 : 1);
        c.seeds.add(src.key);
        c.srcs.add(srcArtist); // radios DIFFÉRENTES qui le recommandent (un titre et son artiste = la même radio, comptée une fois)
        if (src.feat) c.viaFeat = true;
        if (ak === srcArtist) c.ownTrack = true;
        pool.set(key, c);
      });
    });
    const center = this.centroid();
    // Cohérence : hors du couloir d'ambiance, seulement si plusieurs sources s'accordent dessus.
    // Et un artiste que tu ne connais pas doit être recommandé par plusieurs de tes sons (moins de « paris »).
    const knownArtists = this.knownSet ?? new Set();
    const coherent = [...pool.values()].filter((c) => {
      c.known = knownArtists.has(c.ak);
      // Dans le cœur de l'ambiance, ou recommandé par plusieurs de tes sons ET au moins au bord du couloir.
      return this.lane.size ? this.isCore(c.ak) || (c.srcs.size >= 2 && c.lane > 0) : true;
    });
    let list = coherent.filter((c) => c.known || c.srcs.size >= 2 || c.lane >= 1.5);
    // Trop peu de candidats « sûrs » (peu d'artistes connus dans ce style) : on élargit un peu.
    if (list.length < n * 3) list = coherent;
    for (const c of list) {
      let sim = 1;
      let rankSim = 0.5;
      let durSim = 0.5;
      if (center && c.rank && c.duration) {
        const d1 = (Math.log10(c.rank + 1) - center.lr) / 0.35; // même « niveau » : underground ou très connu
        const d2 = (c.duration - center.dur) / 70000; // durée proche (un plugg de 2 min ≠ une ballade de 5 min)
        rankSim = Math.exp(-(d1 * d1) / 2);
        durSim = Math.exp(-(d2 * d2) / 2);
        sim = rankSim * durSim;
      }
      const affinity = taste.artist(c.artist);
      // Au bord du couloir (croisé dans une seule radio de l'ambiance) : possible, mais loin derrière le cœur.
      if (this.lane.size && !this.isCore(c.ak)) c.score *= 0.35;
      c.score *= (1 + 0.8 * (c.srcs.size - 1)) * (1 + Math.min(1, c.lane * 0.35)) * (0.45 + 0.55 * sim) * affinity * (this.lastArtists.has(c.ak) ? 0.6 : 1) * (c.known ? 1.6 : 0.8);
      // Le modèle entraîné sur tes écoutes ajuste le classement selon les indices qui marchent pour toi.
      c.x = learner.features({ sources: c.srcs.size, lane: c.lane, rankSim, durSim, affinity, viaFeat: !!c.viaFeat, logRank: c.rank ? Math.log10(c.rank + 1) : 5.5, ownTrack: !!c.ownTrack, known: c.known });
      c.p = learner.predict(c.x);
      c.score *= 0.4 + 1.2 * c.p;
    }
    // « Plus comme ça » : les prochains viennent de ce titre-là (ou de son artiste).
    if (this.focus?.left > 0) {
      const near = list.filter((c) => c.seeds.has(this.focus.key) || c.ak === this.focus.artist);
      if (near.length) list = near;
    }
    // Les bords du couloir ne sont qu'une épice : s'il reste peu de titres au cœur de l'ambiance, on ne prend
    // que ceux-là, et le reste viendra des titres phares de ses artistes (voir laneTrack), pas d'à côté.
    if (this.lane.size) {
      const core = list.filter((c) => this.isCore(c.ak));
      if (core.length < n * 2) list = core;
    }
    if (list.filter((c) => c.srcs.size >= 2).length >= n * 3) list = list.filter((c) => c.srcs.size >= 2);
    list = list.sort((a, b) => b.score - a.score).slice(0, 24);
    if (this.profile?.size) {
      const genres = await Promise.all(list.map((c) => artistGenre(c.artistId)));
      list.forEach((c, i) => (c.score *= genreFit(this.profile, genres[i])));
      list.sort((a, b) => b.score - a.score);
    }
    const likedUris = new Set((this.liked ?? []).map((t) => t.u));
    // Claude choisit et ordonne parmi les meilleurs candidats (sauf quand il faut aller vite).
    let ordered = null;
    if (!opts.fast && this.h.aiReady?.() && list.length > n) {
      const shortlist = list.slice(0, 20);
      const picks = await this.h.curate?.(shortlist.map((c) => ({
        title: c.title,
        artist: c.artist,
        duration: c.duration,
        tier: c.rank > 700000 ? "très connu" : c.rank > 400000 ? "connu" : "confidentiel",
        note: [c.known ? "artiste qu'il écoute déjà" : "", c.srcs.size >= 2 ? `recommandé par ${c.srcs.size} de ses sons` : ""].filter(Boolean).join(", "),
      })), Math.min(n + 2, shortlist.length), this.aiContext()).catch(() => null);
      if (picks?.length) ordered = picks.map((pk) => ({ ...shortlist[pk.index], reason: pk.reason }));
    }
    const top = ordered ?? list.slice(0, 12);
    const out = [];
    for (let tries = 0; out.length < n && top.length && tries < n * 4; tries++) {
      let c;
      if (ordered) {
        c = top.shift();
        // Jamais deux fois le même artiste d'affilée : on le décale un peu plus loin.
        const last = out.length ? this.tracks.get(out[out.length - 1])?.key : null;
        if (last && c.ak === last && top.length) {
          top.push(c);
          c = top.shift();
        }
      }
      else {
        const total = top.reduce((sum, x) => sum + x.score, 0);
        let r = Math.random() * total;
        c = top.splice(Math.max(0, top.findIndex((x) => (r -= x.score) <= 0)), 1)[0];
      }
      this.usedTracks.add(c.key);
      const tr = await sp.findTrack(cleanTitle(c.title), c.artist).catch(() => null);
      // Jamais entendu : ni dans tes likes, ni écouté récemment, ni déjà passé sur le Radar.
      if (!tr || likedUris.has(tr.uri) || this.played.has(tr.uri) || this.recent.has(tr.uri) || this.tracks.has(tr.uri)) continue;
      if (this.focus?.left > 0) this.focus.left--;
      this.artistCount.set(c.ak, (this.artistCount.get(c.ak) ?? 0) + 1);
      const inPlaylist = this.h.playlistOf?.(tr.uri);
      this.tracks.set(tr.uri, { id: c.artistId, name: c.artist, key: c.ak, from: [...c.seeds][0], seeds: [...c.seeds], x: c.x, ai: !!c.reason, familiar: !!inPlaylist, playlist: inPlaylist });
      if (c.reason) this.reasons.set(tr.uri, c.reason);
      this.objects.set(tr.uri, tr);
      out.push(tr.uri);
      if (!inPlaylist) this.h.onFound?.(tr.uri); // étiquette « Suggestion » seulement pour une vraie découverte
    }
    return out;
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
    this.known = this.h.knownArtists?.() ?? new Set();
    this.recent = this.h.recentUris?.() ?? new Set(); // déjà entendus récemment, Radar ou pas (exclus des découvertes)
    this.veryRecent = this.h.recentUris?.(12) ?? new Set(); // les tout derniers : pas remis tout de suite
    // Tes sons à remettre dans la session : likés, les plus écoutés dans Opale, et ceux que tu écoutes en ce moment.
    this.familiar = this.h.familiarTracks?.() ?? null;
    // Artistes que tu connais (tes écoutes, tes likes, tes playlists) : leurs nouveaux sons passent avant les inconnus.
    this.knownSet = new Set([...(this.h.knownArtists?.() ?? []), ...(this.familiar ?? []).flatMap((t) => t.a ?? [])]);
    this.liked = this.h.likedTracks?.() ?? [];
    this.lastFamiliar = "";
    // Graines : ce que tu écoutes vraiment (ou le son en cours), réduites à une seule ambiance.
    const cands = opts.seedArtists ?? this.h.seedArtists?.() ?? [];
    this.vibe = opts.vibe ?? "";
    this.request = opts.request ?? "";
    this.cands = cands; // tes artistes du moment : réserve d'ambiances pour « Changer d'ambiance »
    this.tried = new Set();
    this.trackSeeds.clear();
    // Cap fait d'une playlist : ses titres à toi reviennent plus volontiers que le reste de ta bibliothèque.
    if (opts.favor?.length && this.familiar) {
      const favor = new Set(opts.favor);
      this.familiar = this.familiar.map((t) => (favor.has(t.u) ? { ...t, w: (t.w ?? 1) * 3 + 1 } : t));
    }
    await this.buildLane(cands, { keepAll: !!opts.wide }).catch(() => cands.forEach((s) => this.addSeed(s.name, s.w)));
    if (!alive()) return;
    // Graines-titres : les titres que tu as écoutés jusqu'au bout récemment, s'ils sont dans l'ambiance.
    for (const t of opts.seedTracks ?? this.h.seedTracks?.() ?? []) {
      const artist = t.artists?.[0]?.name;
      if (!this.lane.size || this.inLane(artist) > 0 || norm(artist) === norm(this.anchor)) this.addTrackSeed(t, t.w ?? 1);
    }
    // On laisse le temps aux fiches Deezer d'arriver (featurings, popularité) avant le premier choix.
    await Promise.all([...this.trackSeeds.values()].map((sd) => this.enrichTrack(sd.title, sd.artist).catch(() => null)));
    if (!alive()) return;
    seeds.forEach((s, i) => this.addArtist(s, 1 - i / (seeds.length * 2), null));
    // Profil de style : d'abord les artistes de départ, complété ensuite par tes artistes les plus likés.
    this.styleFrom = opts.styleFrom ?? [];
    genreProfile([...this.styleFrom, ...seeds.map((s) => ({ id: s.id }))]).then((p) => alive() && (this.profile = p)).catch(() => {});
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
    // Les proches des artistes de départ, pour avoir de quoi tenir longtemps.
    for (const s of seeds.slice(0, 4)) this.open(s, 0.6).catch(() => {});
    // Ancres : les proches de tes artistes les plus likés. Un artiste proche de plusieurs d'entre eux
    // (et des découvertes) devient prioritaire.
    Promise.all((opts.anchors ?? this.h.topArtists?.() ?? []).slice(0, 6).map((name) => this.openFamiliar({ name }, 0.9).catch(() => null)))
      .then(() => genreProfile([...this.styleFrom, ...seeds.map((s) => ({ id: s.id })), ...this.anchorIds.map((id) => ({ id, w: 1.5 }))]))
      .then((p) => alive() && p?.size && (this.profile = p))
      .catch(() => {});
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

  addArtist(a, w, from) {
    if (!a?.id || !a.name) return;
    const key = norm(a.name);
    if (this.used.has(key)) return;
    // Tes artistes déjà likés restent possibles, mais rarement : le Radar sert à découvrir.
    // Et un artiste déjà proposé lors d'une session récente passe après les nouveaux.
    const weight = w * (this.known.has(key) ? 0.15 : 1) * (this.lastArtists.has(key) ? 0.3 : 1);
    const prev = this.frontier.get(key);
    if (prev) {
      // Proche de plusieurs artistes que tu aimes : c'est un excellent candidat.
      prev.w = Math.max(prev.w, weight);
      if (from) prev.froms.add(from);
    } else {
      this.frontier.set(key, { id: a.id, name: a.name, pic: a.pic ?? "", w: weight, from, froms: new Set(from ? [from] : []), fans: a.fans ?? 0 });
    }
  }

  /** Ajoute les artistes proches de `a` à explorer. */
  async open(a, w) {
    const key = norm(a.name);
    if (this.opened.has(key)) {
      for (const f of this.frontier.values()) if (f.from === key) f.w *= 1 + w; // déjà ouvert : on renforce
      return;
    }
    this.opened.add(key);
    let rel;
    try {
      rel = await deezer(`/artist/${a.id}/related?limit=20`);
    } catch (e) {
      this.opened.delete(key); // on pourra réessayer plus tard
      throw e;
    }
    (rel?.data ?? []).forEach((r, i) => this.addArtist({ id: r.id, name: r.name, pic: r.picture_medium, fans: r.nb_fan }, w * (1 - i / 24), key));
    // Sa radio Deezer : des titres de la même ambiance, d'autres artistes.
    const radio = await deezer(`/artist/${a.id}/radio?limit=40`).catch(() => null);
    (radio?.data ?? []).forEach((t, i) => {
      if (!t?.title || !t.artist?.name) return;
      const ak = norm(t.artist.name);
      if (ak === key) return; // ses propres titres : on cherche à découvrir autour de lui
      const tk = `${ak}|${norm(cleanTitle(t.title))}`;
      const prev = this.pool.get(tk);
      const weight = w * (1 - i / 50);
      if (prev) {
        prev.w = Math.max(prev.w, weight);
        prev.froms.add(key);
      } else {
        this.pool.set(tk, { title: t.title, artist: t.artist.name, artistId: t.artist.id, w: weight, from: key, froms: new Set([key]) });
      }
    });
  }

  /** Un titre des radios : présent dans plusieurs radios, du bon style, d'un artiste pas encore trop entendu. */
  pickPoolTrack() {
    let list = [...this.pool.entries()].filter(([k, t]) => {
      const ak = norm(t.artist);
      return !this.usedTracks.has(k) && !this.penalized.has(ak) && !this.known.has(ak) && (this.artistCount.get(ak) ?? 0) < 2;
    });
    // Toujours dans le couloir d'ambiance.
    if (this.lane.size) {
      list = list.filter(([, t]) => this.isCore(t.artist));
    }
    if (!list.length) return null;
    if (this.focus?.left > 0) {
      const near = list.filter(([, t]) => t.from === this.focus.key || t.froms.has(this.focus.key));
      if (near.length) list = near;
    }
    const weights = list.map(([, t]) => Math.max(t.w, 0.01) * (1 + 0.8 * (t.froms.size - 1)) * genreFit(this.profile, cachedGenre(t.artistId)) * taste.artist(t.artist));
    let r = Math.random() * weights.reduce((a, b) => a + b, 0);
    const i = Math.max(0, weights.findIndex((w) => (r -= w) <= 0));
    const [k, t] = list[i];
    this.usedTracks.add(k);
    return t;
  }

  pickArtist() {
    let list = [...this.frontier.entries()].filter(([k]) => !this.used.has(k) && !this.penalized.has(k));
    // Toujours dans l'ambiance : seulement des artistes du cœur du couloir.
    // (Avant, à court d'idées, le Radar piochait autour de TOUS tes artistes préférés, tous styles confondus.)
    if (this.lane.size) {
      list = list.filter(([k]) => this.isCore(k));
    }
    if (!list.length) return null;
    // « Plus comme ça » : les prochains viennent des voisins directs de l'artiste choisi.
    if (this.focus?.left > 0) {
      const near = list.filter(([, a]) => a.from === this.focus.key || a.froms?.has(this.focus.key));
      if (near.length) {
        this.focus.left--;
        list = near;
      }
    }
    // Cohérence : s'il y a des artistes proches de plusieurs de tes artistes, ils passent en premier (3 fois sur 4).
    const strong = list.filter(([, a]) => a.froms?.size >= 2);
    if (strong.length >= 2 && Math.random() < 0.75) list = strong;
    const pick = (k, a) => {
      this.used.add(k);
      this.lastArtists.add(k);
      localStorage.setItem(ARTISTS_KEY, JSON.stringify([...this.lastArtists].slice(-60)));
      return { ...a, key: k };
    };
    const weights = list.map(([, a]) => this.appeal(a));
    let r = Math.random() * weights.reduce((n, w) => n + w, 0);
    const i = weights.findIndex((w) => (r -= w) <= 0);
    return pick(...list[Math.max(0, i)]);
  }

  /** Chances qu'un artiste te plaise : proximité, nombre de tes artistes dont il est proche, notoriété. */
  appeal(a) {
    const overlap = 1 + 0.8 * Math.max(0, a.froms.size - 1) ** 1.2;
    const fame = a.fans ? Math.min(1.25, Math.max(0.35, Math.log10(a.fans + 10) / 5)) : 0.8;
    const style = genreFit(this.profile, cachedGenre(a.id)); // genre déjà connu : on en tient compte
    return Math.max(a.w, 0.01) * overlap * fame * style * taste.artist(a.name); // et ce que tes « passer » ont appris
  }

  /** Un titre de cet artiste (surtout ses plus connus), retrouvé sur Spotify. */
  async trackFor(a) {
    const top = await deezer(`/artist/${a.id}/top?limit=8`);
    const list = (top?.data ?? []).filter((t) => t.title);
    // Ses titres phares d'abord (ceux qui ont le plus de chances de plaire), avec un peu de variété.
    const order = list.map((t, i) => ({ t, s: Math.random() * (1 - i / 9) ** 2 })).sort((x, y) => y.s - x.s);
    for (const { t } of order.slice(0, 3)) {
      const tr = await sp.findTrack(cleanTitle(t.title), a.name).catch(() => null);
      if (tr && !this.played.has(tr.uri) && !this.recent.has(tr.uri) && !this.tracks.has(tr.uri)) return tr;
    }
    return null;
  }

  /**
   * Dernier secours quand l'ambiance n'a plus de découverte en réserve : un titre phare d'un artiste du
   * couloir (un « classique » de l'ambiance, même déjà connu), plutôt que de partir dans un autre style.
   */
  async laneTrack(exclude) {
    // Les artistes du cœur de l'ambiance ; 3 titres chacun au plus, puis jusqu'à 6 s'il n'y a plus que ça.
    const pool = [...this.lane.entries()].filter(([k]) => this.isCore(k) && !this.penalized.has(k));
    let cands = pool.filter(([k]) => (this.artistCount.get(k) ?? 0) < 3);
    if (!cands.length) cands = pool.filter(([k]) => (this.artistCount.get(k) ?? 0) < 6);
    for (let tries = 0; tries < 6 && cands.length; tries++) {
      const weights = cands.map(([k, w]) => w * w * taste.artist(k) / (1 + (this.artistCount.get(k) ?? 0)));
      let r = Math.random() * weights.reduce((a, b) => a + b, 0);
      const [k] = cands.splice(Math.max(0, weights.findIndex((w) => (r -= w) <= 0)), 1)[0];
      try {
        const a = (await deezer(`/search/artist?q=${encodeURIComponent(k)}&limit=1`))?.data?.[0];
        if (!a || norm(a.name) !== k) continue;
        const top = ((await deezer(`/artist/${a.id}/top?limit=10`))?.data ?? []).filter((t) => t.title);
        // Pas encore joué par le Radar d'abord ; sinon un titre des séances d'avant peut revenir.
        for (const fresh of [true, false]) {
          for (const t of top) {
            const tr = await sp.findTrack(cleanTitle(t.title), a.name).catch(() => null);
            if (!tr || this.tracks.has(tr.uri) || exclude.has(tr.uri) || this.veryRecent?.has(tr.uri) || (fresh && this.played.has(tr.uri))) continue;
            this.artistCount.set(k, (this.artistCount.get(k) ?? 0) + 1);
            this.tracks.set(tr.uri, { id: a.id, name: a.name, key: k, familiar: true, lane: true });
            this.objects.set(tr.uri, tr);
            return tr.uri;
          }
        }
      } catch {}
    }
    return null;
  }

  /** Un de tes titres likés, de préférence d'un artiste proche de là où le Radar explore. */
  pickFamiliar(exclude) {
    const source = this.familiar?.length ? this.familiar : this.liked ?? [];
    const veryRecent = this.veryRecent ?? new Set();
    const ok = (t) => t?.u && t.a?.length && !exclude.has(t.u) && !veryRecent.has(t.u) && !this.tracks.has(t.u) && t.a[0] !== this.lastFamiliar;
    // D'abord tes sons d'artistes du couloir d'ambiance (pas un titre d'un tout autre style).
    const laneOf = (t) => Math.max(0, ...t.a.map((k) => this.lane.get(k) ?? 0), ...t.a.map((k) => (this.seeds.has(k) ? 2 : 0)));
    let pool = source.filter((t) => ok(t) && !this.played.has(t.u));
    // Tous tes sons de cette ambiance sont déjà passés sur le Radar (séances d'avant) : ils peuvent revenir,
    // plutôt que de laisser la place à un autre style.
    if (this.lane.size && pool.filter((t) => t.a.some((k) => this.isCore(k) || this.seeds.has(k))).length < 3) pool = source.filter(ok);
    if (!pool.length) return null;
    let inMood = this.lane.size ? pool.filter((t) => laneOf(t) > 0) : pool;
    // Le cœur du couloir (artistes présents dans plusieurs radios, ou graines) passe avant ses bords.
    const core = inMood.filter((t) => t.a.some((k) => this.isCore(k) || this.seeds.has(k)));
    if (this.lane.size && core.length >= 3) inMood = core;
    // Pas d'ambiance définie : tes sons du moment. Sinon, mieux vaut une découverte dans l'ambiance qu'un son d'un autre style.
    if (!inMood.length && !this.lane.size) inMood = [...pool].sort((a, b) => (b.w ?? 1) - (a.w ?? 1)).slice(0, 15);
    if (!inMood.length) return null;
    const score = (t) => {
      const like = taste.track(t.u) ** 2; // un son que tu passes souvent revient rarement
      return like * (1 + laneOf(t)) * (t.w ?? 1) * (t.a.some((k) => this.opened.has(k)) ? 1.5 : 1);
    };
    const weights = inMood.map(score);
    let r = Math.random() * weights.reduce((a, b) => a + b, 0);
    const t = inMood[Math.max(0, weights.findIndex((w) => (r -= w) <= 0))];
    this.lastFamiliar = t.a[0];
    return t;
  }

  async batch(n, first = false, opts = {}) {
    this.updateCut();
    // Combien de tes titres dans ce paquet : selon la part de découvertes du moment (environ moitié-moitié),
    // avec toujours au moins une découverte.
    let want = first ? 1 : 0;
    for (let i = first ? 1 : 0; i < n; i++) if (Math.random() > this.share) want++;
    want = Math.min(want, n - 1);
    const picks = [];
    const taken = new Set();
    for (let i = 0; i < want; i++) {
      const t = this.pickFamiliar(taken);
      if (!t) break;
      taken.add(t.u);
      picks.push(t);
      this.tracks.set(t.u, { familiar: true, name: t.n, key: t.a[0] });
    }
    // Le reste en découvertes (y compris s'il y a peu de tes titres dans cette ambiance).
    const fresh = await this.discover(n - picks.length, opts);
    // Mélange : au démarrage, un de tes titres ouvre la session (il pose l'ambiance) ; les autres se glissent au milieu.
    const out = [...fresh];
    picks.forEach((t, i) => {
      if (first && i === 0) out.unshift(t.u);
      else out.splice(Math.max(first ? 1 : 0, Math.floor(Math.random() * (out.length + 1))), 0, t.u);
    });
    return out;
  }

  async discover(n, opts = {}) {
    for (const f of this.frontier.values()) f.w *= DECAY;
    for (const t of this.pool.values()) t.w *= DECAY;
    // D'abord à partir de tes graines (ce que tu écoutes vraiment) ; les anciennes pistes en secours.
    const out = await this.discoverFromSeeds(n, opts).catch(() => []);
    if (out.length >= n) {
      this.count += out.length;
      return out;
    }
    // D'abord des titres des radios Deezer (l'ambiance de ce que tu apprécies en ce moment).
    let guard = 0;
    while (out.length < n && guard++ < n * 3) {
      const t = this.pickPoolTrack();
      if (!t) break;
      if (this.focus?.left > 0 && (t.from === this.focus.key || t.froms.has(this.focus.key))) this.focus.left--;
      if (this.profile?.size && genreFit(this.profile, await artistGenre(t.artistId)) < 0.5 && Math.random() < 0.85) continue;
      const tr = await sp.findTrack(cleanTitle(t.title), t.artist).catch(() => null);
      if (!tr || this.played.has(tr.uri) || this.recent.has(tr.uri) || this.tracks.has(tr.uri) || out.includes(tr.uri)) continue;
      const ak = norm(t.artist);
      this.artistCount.set(ak, (this.artistCount.get(ak) ?? 0) + 1);
      this.tracks.set(tr.uri, { id: t.artistId, name: t.artist, key: ak, from: t.from });
      out.push(tr.uri);
      this.h.onFound?.(tr.uri);
    }
    let tries = 0;
    while (out.length < n && tries < n * 3) {
      const artists = [];
      for (let i = 0; i < Math.min(3, n - out.length); i++) {
        const a = this.pickArtist();
        if (a) artists.push(a);
      }
      if (!artists.length) break;
      tries += artists.length;
      // Style : un artiste d'un autre genre que les tiens est presque toujours laissé de côté.
      if (this.profile?.size) {
        const genres = await Promise.all(artists.map((a) => artistGenre(a.id)));
        for (let i = artists.length - 1; i >= 0; i--) {
          if (genreFit(this.profile, genres[i]) < 0.5 && Math.random() < 0.85) artists.splice(i, 1);
        }
        if (!artists.length) continue;
      }
      const found = await Promise.all(artists.map((a) => this.trackFor(a).catch(() => null)));
      found.forEach((tr, i) => {
        if (!tr || out.includes(tr.uri)) return;
        this.tracks.set(tr.uri, { id: artists[i].id, name: artists[i].name, key: artists[i].key, from: artists[i].from });
        out.push(tr.uri);
        this.h.onFound?.(tr.uri);
      });
    }
    // Plus rien de neuf dans l'ambiance : des titres phares de ses artistes, plutôt qu'un autre style.
    if (this.lane.size) {
      const taken = new Set(out);
      while (out.length < n) {
        const uri = await this.laneTrack(taken);
        if (!uri) break;
        taken.add(uri);
        out.push(uri);
      }
    }
    this.count += out.length;
    return out;
  }

  /** Un titre liké écouté en entier : on explore aussi autour de son artiste. */
  async openFamiliar(info, w = 0.7) {
    const found = await deezer(`/search/artist?q=${encodeURIComponent(info.name)}&limit=1`);
    const a = found?.data?.[0];
    if (!a) return null;
    if (w >= 0.9) this.anchorIds.push(a.id); // tes artistes les plus likés servent aussi de référence de style
    await this.open({ id: a.id, name: a.name }, w);
    return a;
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
    if (info) {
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
        if (near && fresh) this.widenLane(info.name, 0.4).catch(() => {});
      } else if (kind === "part") this.addSeed(info.name, near ? 0.3 : 0.1);
      // Part de découvertes : elle monte quand tu les écoutes, baisse quand tu les passes.
      if (!info.familiar) {
        const delta = { full: 0.04, part: 0.01, skip: -0.05, quick: -0.08 }[kind] ?? 0;
        this.share = Math.max(0.15, Math.min(0.5, this.share + delta));
      }
      for (const k of info.seeds ?? []) {
        const s = this.seeds.get(k);
        if (!s) continue;
        if (kind === "full") s.w = Math.min(3, s.w * 1.15);
        else cool(s, k === norm(this.anchor) ? 1.2 : 0.5); // l'ancre de la session reste l'ancre
      }
      if (kind === "skip" || kind === "quick") this.artistCount.set(info.key, 2); // plus de titre de cet artiste
      if (info.familiar) {
        if ((kind === "full" || kind === "part") && info.name) this.openFamiliar(info, kind === "full" ? 0.9 : 0.5).catch(() => {});
      } else if (kind === "quick") {
        // Passé tout de suite : cet artiste, ce qu'il a amené et son style baissent nettement.
        this.penalized.add(info.key);
        for (const f of this.frontier.values()) if (f.from === info.key || f.froms?.has(info.key)) f.w *= 0.2;
        for (const t of this.pool.values()) if (t.from === info.key || t.froms.has(info.key)) t.w *= 0.2;
        this.tuneStyle(info, 0.6).catch(() => {});
      } else if (kind === "skip") {
        for (const f of this.frontier.values()) if (f.from === info.key) f.w *= 0.5;
        for (const t of this.pool.values()) if (t.from === info.key) t.w *= 0.5;
      } else {
        this.open(info, kind === "full" ? 1.2 : 0.6).catch(() => {});
      }
    }
    if (track?.uri) {
      const uri = this.identify(track);
      if (uri) {
        this.foreign = 0;
        this.heard.add(uri);
        this.ahead.delete(uri);
        this.played.add(track.uri);
        const list = [...this.played].slice(-KEEP);
        this.played = new Set(list);
        localStorage.setItem(PLAYED_KEY, JSON.stringify(list));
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
    let key = info.key;
    if (info.familiar) {
      // Titre liké : on retrouve l'artiste sur Deezer pour explorer ses voisins.
      const a = await this.openFamiliar(info, 3).catch(() => null);
      if (a?.name) key = norm(a.name);
    } else {
      await this.open(info, 3).catch(() => {});
    }
    for (const f of this.frontier.values()) if (info.from && f.from === info.from) f.w *= 1.5; // ses « frères » aussi
    await this.tuneStyle(info, 1.6);
    // Les 3 prochains choix viennent de CE titre (ses featurings, son artiste), et ce qui était prévu laisse la place.
    const obj = this.objects.get(uri);
    const tkey = obj ? this.addTrackSeed(obj, 3) : null;
    if (obj) await this.enrichTrack(obj.name, obj.artists?.[0]?.name).catch(() => null);
    this.addSeed(info.name, 1);
    this.focus = { key: tkey ?? key, artist: key, left: 3 };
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
    this.epoch++; // ce qui était en préparation pour l'ancienne ambiance ne sera pas ajouté
    const epoch = this.epoch;
    const session = this.session;
    this.penalized.add(info.key);
    this.focus = null;
    for (const k of info.seeds ?? []) {
      const s = this.seeds.get(k);
      if (s) s.w *= 0.3;
    }
    for (const f of this.frontier.values()) {
      if (f.from === info.key || f.froms?.has(info.key)) f.w *= 0.1;
      else if (info.from && f.from === info.from) f.w *= 0.4;
    }
    for (const t of this.pool.values()) {
      if (norm(t.artist) === info.key || t.from === info.key || t.froms.has(info.key)) t.w *= 0.1;
      else if (info.from && (t.from === info.from || t.froms.has(info.from))) t.w *= 0.4;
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
    if (info) this.open(info, 2.5).catch(() => {});
  }
}
