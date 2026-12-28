// Thème ASCII d'Opale : toute l'interface de la maquette « opale-ascii-maquette.html »
// (lecteur, paroles avec balayage, page album / playlist / artiste, recherche Ctrl+K, panneau
// « à suivre » / playlists, dock, logo), branchée sur les vraies données Spotify de l'appli.
//
// Le thème vit dans un Shadow DOM : ses styles et ses identifiants ne touchent jamais au thème Verre.
// app.js lui envoie l'état (onState, onQueue, onLibrary, onVolume, onLyricsWanted) et lui prête ses
// commandes (lecture, file, volume…) : aucune logique de lecture n'est dupliquée ici.

import * as sp from "./api.js";
import { fetchLyrics } from "./lyrics.js";
import { createOpaleAscii } from "./ascii-engine.js";
import { installMore } from "./ascii-more.js";
import { installQueue } from "./ascii-queue.js";
import { installPages } from "./ascii-pages.js";
import { installPlay } from "./ascii-play.js";

const THEME_KEY = "uiTheme";
export const THEMES = { glass: "Verre", ascii: "ASCII" };
export const currentTheme = () => (localStorage.getItem(THEME_KEY) === "ascii" ? "ascii" : "glass");

const MONO = '"JetBrains Mono","Cascadia Mono","Cascadia Code",Consolas,"DejaVu Sans Mono",monospace';
const LEAD_MS = 150; // comme les paroles du thème Verre : chaque ligne arrive un poil en avance
const BLANK = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const SCRC = "01$#@%&/\\?<>[]{}=+*";

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const norm = (s) => String(s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ø/g, "o");
const fmt = (ms = 0) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${(s / 60) | 0}:${String(s % 60).padStart(2, "0")}`;
};
const total = (list) => {
  const s = list.reduce((a, t) => a + (t.dur || 0), 0) / 1000;
  return s >= 3600 ? `${(s / 3600) | 0} h ${Math.round((s % 3600) / 60)} min` : `${Math.round(s / 60)} min`;
};
const pad2 = (n) => String(n ?? 0).padStart(2, "0");
const yearOf = (d) => (d || "").slice(0, 4);
const idOf = (uri) => (uri || "").split(":").pop();
// Spotify ne donne plus le nombre d'abonnés aux applis en mode développement (0 ou absent) : on l'omet alors.
const followers = (a) => (a?.followers?.total > 0 ? `${a.followers.total.toLocaleString("fr-FR")} abonnés` : "");
const el = (tag, cls, html) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
};

/** Titre Spotify (Web API ou état du lecteur) → modèle simple pour les listes. */
function T(t, album) {
  if (!t) return null;
  const al = t.album ?? album ?? null;
  return {
    uri: t.uri,
    id: t.id,
    name: t.name ?? "",
    artists: (t.artists ?? []).map((a) => a.name).filter(Boolean).join(", ") || t.show?.name || "",
    artistList: t.artists ?? [],
    album: al ? { name: al.name, uri: al.uri, images: al.images ?? [] } : null,
    dur: t.duration_ms ?? 0,
    explicit: !!t.explicit,
    img: sp.pickImage(al?.images ?? t.images, 64),
    playable: t.is_playable !== false,
  };
}

// ---------- Images ----------

const imgCache = new Map();
function loadImg(url) {
  if (!imgCache.has(url)) {
    const p = new Promise((res, rej) => {
      const im = new Image();
      im.crossOrigin = "anonymous";
      im.decoding = "async";
      im.onload = () => res(im);
      im.onerror = rej;
      im.src = url;
    });
    imgCache.set(url, p);
    p.catch(() => imgCache.delete(url));
  }
  return imgCache.get(url);
}

/** Pochette des Titres likés (ils n'en ont pas chez Spotify) : un cœur sur un dégradé. */
let likedArt = "";
function likedCover() {
  if (!likedArt) {
    const c = document.createElement("canvas");
    c.width = c.height = 96;
    const x = c.getContext("2d");
    const g = x.createLinearGradient(0, 0, 96, 96);
    g.addColorStop(0, "#5b2bd8");
    g.addColorStop(1, "#e04fb0");
    x.fillStyle = g;
    x.fillRect(0, 0, 96, 96);
    x.fillStyle = "#fff";
    x.font = "bold 62px sans-serif";
    x.textAlign = "center";
    x.textBaseline = "middle";
    x.fillText("♥", 48, 52);
    likedArt = c.toDataURL();
  }
  return likedArt;
}

// ---------- Paroles ----------

/** Résultat de fetchLyrics → lignes { t, end, text, gap } (même découpage que le thème Verre). */
function buildLyrics(res, track) {
  if (res.kind === "plain") return { kind: "plain", items: res.lines.map((text) => ({ text })) };
  if (res.kind !== "synced") return { kind: res.kind, items: [] };
  const src = res.lines;
  const items = [];
  if ((src[0]?.t ?? 0) > 4000) items.push({ t: 0, gap: true });
  src.forEach((l, i) => {
    const next = src[i + 1]?.t ?? track.duration ?? l.t + 5000;
    if (!l.text) {
      if (next - l.t > 3500) items.push({ t: l.t, gap: true });
      return;
    }
    items.push({ t: l.t, text: l.text });
  });
  items.forEach((it, i) => (it.end = items[i + 1]?.t ?? Math.max(it.t + 5000, track.duration ?? 0)));
  return { kind: "synced", items };
}

// ---------- Gabarit (repris de la maquette) ----------

const TEMPLATE = `
<link rel="stylesheet" href="ascii.css">
<div class="root" data-view="play" style="visibility:hidden">
<canvas id="scene"></canvas>
<div class="app" id="app">
  <header class="bar" id="bar">
    <div class="logo" id="logo" title="Opale — retour au lecteur">
      <canvas class="orb" id="orb" width="40" height="40"></canvas>
      <span class="wm" id="wm">OPALE</span><span class="wcur"></span>
      <span class="lst" id="lst">// pause</span>
    </div>
    <button class="nav off" id="bBack" title="Page précédente (Échap)">&lt;-</button>
    <label class="search"><span class="acc">&gt;</span><input id="sq" placeholder="rechercher un titre, un album, un artiste" spellcheck="false" autocomplete="off"><kbd>ctrl+k</kbd></label>
    <button class="upd" id="bUpd" hidden>[↑ mettre à jour]</button>
    <div class="thw" id="thw">
      <button class="thm" id="bTheme" title="Menu : stats, thème, affichage, son, compte">menu ▾</button>
      <div class="tmenu" id="tmenu">
        <div class="mhead"><span id="mName">opale</span><span class="dim" id="mVer"></span></div>
        <button class="mi go" id="mStats"><b>tes stats</b><small>tes tops, tes écoutes, ton temps d'écoute</small><i>-&gt;</i></button>
        <div class="sh">// THÈME</div>
        <button class="ti" data-theme="glass"><span class="rd"></span>verre<small>verre dépoli aux couleurs de la pochette</small></button>
        <button class="ti on" data-theme="ascii"><span class="rd"></span>ascii<small>glyphes, prairie, lanterne</small></button>
        <div class="sh">// AFFICHAGE</div>
        <div class="mrow" id="mCov" title="Pochette : de très ASCII à très image (glisser, molette, double-clic pour revenir au milieu)">
          <span class="mk">pochette</span><span class="dim">ascii</span><span class="sl" id="covBar"></span><span class="dim">image</span><span class="mp" id="covPct"></span>
        </div>
        <button class="ck" id="mAud" title="Écoute la sortie son du PC pour battre sur la vraie musique. Rien n'est enregistré."><span class="bx"></span>son réel<small id="mAudS"></small></button>
        <button class="ck" id="mBg"><span class="bx"></span>fond vivant<small>le champ de signes derrière la pochette</small></button>
        <button class="mi go" id="mFull"><b>plein écran ambiance</b><small>tout s'efface sauf la musique · f, ou double-clic sur la pochette</small><i>-&gt;</i></button>
        <button class="mi go" id="mExp"><b>exporter la pochette</b><small>image, affiche, texte à coller</small><i>-&gt;</i></button>
        <div class="sh">// QUALITÉ DU SON</div>
        <button class="ti" data-sound="hq"><span class="rd"></span>haute qualité<small>l'appli spotify joue en arrière-plan</small></button>
        <button class="ti" data-sound="light"><span class="rd"></span>léger<small>lecteur intégré, son plus compressé</small></button>
        <div class="sh">// OPALE</div>
        <button class="mi" id="mAi"><b>ia claude</b><em id="mAiK"></em></button>
        <button class="mi" id="mKey"><b>ma clé spotify</b><em id="mKeyK"></em></button>
        <button class="mi" id="mSpo" hidden><b id="mSpoT">afficher l'appli spotify</b></button>
        <button class="mi out" id="mOut"><b>se déconnecter</b></button>
      </div>
    </div>
    <div class="win"><button id="wMin" title="Réduire">_</button><button id="wMax" title="Agrandir">□</button><button id="wClose" title="Fermer">×</button></div>
  </header>

  <main class="main">
    <div class="view v-play">
      <section class="left">
        <div class="frame" id="slot">
          <span class="tag tl" id="tagTL">cover.asc</span>
          <span class="tag br" id="tagBR"></span>
        </div>
        <div class="meta">
          <div class="title glow" id="title"></div>
          <div class="artist" id="artist"></div>
          <div class="stat" id="stat"></div>
          <div class="acts" id="acts">
            <button class="act" id="bDjSw" title="Le DJ change de sélection" hidden>[dj · choisis pour moi]</button>
            <button class="act" id="bMore" title="Le Radar t'emmène plus loin dans cette ambiance" hidden>[+<i> plus</i> comme ça]</button>
            <button class="act" id="bLess" title="Le Radar passe à une autre ambiance, prise dans tes écoutes" hidden>[~<i> changer d'</i><i class="sp"> </i>ambiance]</button>
            <button class="act" id="bWeary" title="Je m'en lasse : le Radar range ce son pour trois mois et passe au suivant, sans changer d'ambiance" hidden>[z lassé]</button>
          </div>
        </div>
      </section>
      <section class="lyrics" id="lyrics"><div class="lyr-in" id="lyrIn"></div></section>
    </div>
    <div class="view v-coll" id="vColl"></div>
    <div class="view v-search" id="vSearch"></div>
    <div class="view v-stats" id="vStats"></div>

    <aside class="side">
      <div class="tabs"><button class="tab on" data-tab="pQueue">à suivre</button><button class="tab" data-tab="pPl">playlists</button></div>
      <div class="pane on" id="pQueue"></div>
      <div class="pane" id="pPl">
        <button class="dj" title="Lancer le DJ Spotify"><span class="eq"><i>|</i><i>|</i><i>|</i><i>|</i><i>|</i></span><span class="qt"><span class="t">DJ</span><span class="a">ton DJ perso, choisi par Spotify</span></span><span class="go"></span></button>
        <label class="filter">&gt;<input id="plq" placeholder="filtrer les playlists" spellcheck="false" autocomplete="off"></label>
        <div id="pllist"></div>
      </div>
      <div class="hint">ctrl+k chercher · espace lecture · ←/→ titres · ↑/↓ volume · l paroles · f plein écran · clic droit : plus · échap retour</div>
    </aside>
  </main>

  <footer class="dock">
    <div class="prog">
      <span id="tcur">0:00</span>
      <div class="track" id="track"><canvas id="wave"></canvas><div class="trk" id="trk"></div></div>
      <span id="tdur">0:00</span>
    </div>
    <div class="log" id="log" title="Ouvrir le lecteur"></div>
    <div class="ctl">
      <button class="cb tg" id="bShuf" title="Aléatoire">shuf</button>
      <button class="cb" id="bPrev" title="Précédent (ou retour au début après 3 s)">|&lt;&lt;</button>
      <button class="cb play" id="bPlay" title="Lecture / pause (Espace)">|&gt;</button>
      <button class="cb" id="bNext" title="Suivant">&gt;&gt;|</button>
      <button class="cb tg" id="bLyr" title="Paroles (L)">lyr</button>
    </div>
    <div class="right">
      <button class="cb tg" id="bLike" title="Ajouter à tes Titres likés" hidden>&lt;3</button>
      <button class="cb" id="bAddPl" title="Ajouter ce titre à une playlist (sans le liker)" hidden>+pl</button>
      <button class="cb tg" id="bRep" title="Répéter">rep</button>
      <div class="vol" id="vol" title="Volume (molette)"></div>
      <button class="cb tg" id="bBg" title="Fond vivant / noir pur">fond</button>
      <button class="cb tg" id="bQueue" title="Panneau latéral : à suivre / playlists">file</button>
    </div>
  </footer>
</div>
<div class="stip" id="stip"></div>
<div class="note" id="note"></div>
<div class="dlg" id="dlg">
  <div class="dbox">
    <div class="dhd"><span class="sh">// EXPORTER LA POCHETTE</span><button class="lt" id="dClose" title="Fermer (Échap)">x</button></div>
    <div class="dbody">
      <div class="dprev" id="dPrev"></div>
      <div class="dopts">
        <button class="dopt" data-x="cover"><b>pochette .png</b><small>la pochette en glyphes, carrée, grand format</small></button>
        <button class="dopt" data-x="poster"><b>affiche .png</b><small>pochette, titre et artiste, format portrait</small></button>
        <button class="dopt" data-x="scene"><b>scène .png</b><small>ce qu'il y a derrière : fond, pochette, prairie</small></button>
        <button class="dopt" data-x="copy"><b>copier l'image</b><small>dans le presse-papiers, prête à coller</small></button>
        <button class="dopt" data-x="text"><b>copier en texte</b><small>la pochette en caractères, pour un message</small></button>
      </div>
    </div>
    <div class="dmsg" id="dMsg"></div>
    <div class="dfoot">les fichiers vont dans Images\\Opale · échap ferme</div>
  </div>
</div>
<div class="crt"></div>
</div>`;

const DJ_CARD = `<button class="dj" title="Lancer le DJ Spotify"><span class="eq"><i>|</i><i>|</i><i>|</i><i>|</i><i>|</i></span><span class="qt"><span class="t">DJ</span><span class="a">ton DJ perso, choisi par Spotify</span></span><span class="go"></span></button>`;

// ---------- Thème ----------

export class AsciiTheme {
  /**
   * a = commandes prêtées par app.js : position(), engineLabel(), contextLine(), isSuggestion(uri),
   * togglePlay(), previous(), next(), resumeHere(), seek(ms), setVolume(v), toggleShuffle(), smartOn(),
   * toggleLyrics(), playQueueEntry(idx), playContext(uri, label, fromUri), shufflePlay(uri, label),
   * playTracks(uris, label), addToQueue(track), window(kind), startDragging(), onActive(on)
   */
  constructor(a) {
    this.a = a;
    this.started = false;
    this.active = false;
    this.built = false;
    this.state = null;
    this.trackKey = undefined;
    this.cur = null;
    this.queue = { now: null, entries: [] };
    this.lib = { playlists: [], liked: 0, userId: null };
    this.vol = 50;
    this.lyrWanted = false;
    this.ly = { id: null, kind: null, items: [] };
    this.lyOffset = 0;
    this.activeLn = -1;
    this.details = new Map();
    this.colls = new Map();
    this.tcache = new Map();
    this.view = "play";
    this.curArg = null;
    this.hist = [];
    this.bgOn = localStorage.getItem("asciiBg") !== "off";
    this.sideOn = localStorage.getItem("asciiSide") === "on";
    this.collSeq = 0;
    this.searchSeq = 0;
  }

  // ----- activation -----

  setTheme(name) {
    localStorage.setItem(THEME_KEY, THEMES[name] ? name : "glass");
    this.apply();
  }
  onStarted() {
    this.started = true;
    this.apply();
  }
  onStopped() {
    this.started = false;
    this.apply();
  }

  apply() {
    const on = currentTheme() === "ascii" && this.started;
    if (on === this.active) return;
    this.active = on;
    document.body.classList.toggle("theme-ascii", on);
    if (on) {
      if (!this.built) this.build();
      this.host.hidden = false;
      this.eng.start();
      this.syncAll();
      this.renderMenuState();
      this.timer = setInterval(() => this.tick(), 100);
    } else if (this.built) {
      this.host.hidden = true;
      this.eng.stop();
      clearInterval(this.timer);
      this.$("sq").blur();
    }
    this.audioSync();
    this.a.onActive?.(on);
  }

  build() {
    this.built = true;
    const host = document.createElement("div");
    host.id = "ascii-theme";
    host.hidden = true;
    document.body.append(host);
    const sr = host.attachShadow({ mode: "open" });
    sr.innerHTML = TEMPLATE;
    this.host = host;
    this.sr = sr;
    this.root = sr.querySelector(".root");
    const reveal = () => (this.root.style.visibility = "");
    const link = sr.querySelector("link");
    link.addEventListener("load", reveal);
    link.addEventListener("error", reveal);
    setTimeout(reveal, 1500);
    // Le balayage karaoké anime une propriété typée : elle doit être déclarée au niveau du document.
    try {
      CSS.registerProperty({ name: "--ax-p", syntax: "<percentage>", inherits: false, initialValue: "-8%" });
    } catch {}
    this.eng = createOpaleAscii({
      canvas: this.$("scene"),
      slot: this.$("slot"),
      logo: this.$("logo"),
      tagBR: this.$("tagBR"),
      root: this.root,
      fontFamily: MONO,
      onFrame: (now, kick) => this.onFrame(now, kick),
    });
    window.OpaleAscii = this.eng;
    this.eng.setBackground(this.bgOn);
    this.wire();
  }

  $(id) {
    return this.sr.getElementById(id);
  }

  syncAll() {
    this.$("bBg").classList.toggle("on", this.bgOn);
    this.$("bQueue").classList.toggle("on", this.sideOn);
    this.root.classList.toggle("q", this.sideOn);
    this.$("bLyr").classList.toggle("on", this.lyrWanted);
    this.renderVol();
    this.renderPlaylists();
    this.renderQueue();
    this.paused = undefined;
    this.onState(this.state, true);
    this.show((this.view === "coll" && this.curArg) || this.view === "stats" ? this.view : "play", this.curArg, false);
  }

  // ----- données venues de l'appli -----

  onState(state, force = false) {
    this.state = state;
    if (!this.active) return;
    const paused = !state || state.paused;
    if (paused !== this.paused) {
      this.paused = paused;
      this.$("bPlay").textContent = paused ? "|>" : "||";
      this.root.classList.toggle("paused", paused);
      this.eng.setPlaying(!paused);
      this.$("lst").textContent = !state ? "// à l'arrêt" : paused ? "// pause" : "// lecture";
    }
    const shuf = !!state?.shuffle;
    const smart = shuf && this.a.smartOn();
    const b = this.$("bShuf");
    b.classList.toggle("on", shuf);
    b.textContent = smart ? "shuf~" : "shuf";
    b.title = smart ? "Aléatoire intelligent (cliquer pour désactiver)" : shuf ? "Aléatoire (cliquer pour l'aléatoire intelligent)" : "Aléatoire";
    const rm = state?.repeat_mode ?? 0; // 0 non · 1 la liste · 2 le titre
    const rb = this.$("bRep");
    rb.classList.toggle("on", rm > 0);
    rb.textContent = rm === 2 ? "rep1" : "rep";
    rb.title = rm === 2 ? "Répète ce titre (cliquer pour arrêter)" : rm === 1 ? "Répète la liste (cliquer pour répéter le titre)" : "Répéter";

    const tr = state?.track_window?.current_track ?? null;
    const key = tr ? tr.id ?? tr.uri ?? tr.name : null;
    if (key !== this.trackKey || force) this.loadTrack(tr, state, key);
    else this.renderStat();
  }

  onQueue(now, entries) {
    this.queue = { now, entries: entries ?? [] };
    if (this.active) this.renderQueue();
  }

  onLibrary(playlists, liked, userId) {
    this.lib = { playlists: playlists ?? [], liked: liked ?? 0, userId };
    if (!this.active) return;
    this.renderPlaylists();
    if (this.view === "search" && !this.$("sq").value.trim()) this.renderSearch();
  }

  onVolume(v) {
    this.vol = Number(v) || 0;
    if (this.active) this.renderVol();
  }

  onLyricsWanted(on) {
    this.lyrWanted = !!on;
    if (!this.active) return;
    this.$("bLyr").classList.toggle("on", this.lyrWanted);
    this.layoutLyrics();
    this.renderLog();
  }

  // ----- lecteur -----

  loadTrack(tr, state, key) {
    this.trackKey = key;
    this.cur = tr ? T(tr) : null;
    this.activeLn = -1;
    const ti = this.$("title");
    if (!tr) {
      this.idleCover();
      this.ly = { id: null, kind: "none", items: [] };
      this.root.classList.add("nolyrics");
      this.renderLyrics();
      const booting = document.body.classList.contains("booting");
      clearInterval(this.$("artist")._s); // le nom d'avant finissait parfois de se déchiffrer par-dessus
      this.$("artist").classList.remove("lnk");
      this.$("artist").textContent = booting ? this.bootText : "";
      this.root.classList.add("idle");
      if (booting || ti.textContent === "opale") clearInterval(ti._s);
      if (booting) {
        if (ti.textContent !== "opale") this.scramble(ti, "opale");
        this.$("stat").innerHTML = "";
        this.statHtml = "";
        this.$("tagTL").textContent = "cover.asc — démarrage";
        this.renderLog();
        return;
      }
      this.scramble(ti, "rien en lecture ici");
      this.$("stat").innerHTML = `<b class="lnk" id="lkResume">|&gt; reprendre ici</b> <span class="dim">· ou <b class="lnk" id="lkFind">choisis quelque chose</b></span>`;
      this.$("lkFind").onclick = () => this.show("search");
      this.idleStart(this.$("stat"));
      this.$("lkResume").onclick = () => this.a.resumeHere();
      this.statHtml = "";
      this.$("tagTL").textContent = "cover.asc — en veille";
      this.$("tdur").textContent = "0:00";
      this.$("tcur").textContent = "0:00";
      this.renderLog();
      this.markRows();
      return;
    }

    this.root.classList.remove("idle");

    // Paroles (même source et même cache que le thème Verre, avec le même réglage de synchro).
    const lt = {
      id: tr.id ?? `${tr.name}|${tr.artists?.[0]?.name}`,
      name: tr.name,
      artist: tr.artists?.[0]?.name ?? "",
      album: tr.album?.name ?? "",
      duration: state.duration,
    };
    this.ly = { id: lt.id, kind: null, items: [] };
    try {
      this.lyOffset = JSON.parse(localStorage.getItem("lyricsOffsets") || "{}")[lt.id] ?? 0;
    } catch {
      this.lyOffset = 0;
    }
    fetchLyrics(lt)
      .then((res) => {
        if (this.ly.id !== lt.id) return;
        this.ly = { id: lt.id, ...buildLyrics(res, lt) };
        if (this.swapped) this.layoutLyrics();
        this.renderLog();
      })
      .catch(() => {
        if (this.ly.id !== lt.id) return;
        this.ly = { id: lt.id, kind: "error", items: [] };
        if (this.swapped) this.layoutLyrics();
        this.renderLog();
      });

    // Pochette : la nouvelle se reconstitue en glyphes ; la mise en page bascule au même moment.
    this.swapped = false;
    const swap = () => {
      if (this.trackKey !== key || this.swapped) return;
      this.swapped = true;
      this.layoutLyrics();
    };
    const big = sp.pickImage(tr.album?.images, 300);
    if (!big) swap();
    else if (big === this.curCover) {
      swap();
      this.eng.glitch();
    } else {
      this.curCover = big;
      this.eng.setCover(big, swap);
      setTimeout(swap, 2500); // pochette illisible : on n'attend pas indéfiniment
    }

    ti.classList.remove("gl");
    void ti.offsetWidth;
    ti.classList.add("gl");
    this.scramble(ti, tr.name ?? "");
    const ar = this.$("artist");
    this.scramble(ar, this.cur.artists);
    const firstArtist = tr.artists?.find((x) => x.uri);
    ar.classList.toggle("lnk", !!firstArtist);
    ar.title = firstArtist ? `Voir ${firstArtist.name}` : "";
    ar.onclick = firstArtist ? () => this.openArtist(firstArtist) : null;
    const wm = this.$("wm");
    wm.classList.remove("gl");
    void wm.offsetWidth;
    wm.classList.add("gl");
    this.scramble(wm, "OPALE");
    this.$("tagTL").textContent = `cover.asc — ${(tr.album?.name ?? tr.name ?? "").toLowerCase().replace(/\s+/g, "_")}`;
    this.$("tdur").textContent = fmt(state.duration);
    this.statHtml = "";
    this.renderStat();
    this.renderLog();
    this.markRows();

    // Année, numéro de piste : l'état du lecteur ne les donne pas, on les demande une fois par titre.
    if (tr.id && !this.details.has(tr.id)) {
      this.details.set(tr.id, {});
      sp.track(tr.id)
        .then((full) => {
          this.details.set(tr.id, { year: yearOf(full?.album?.release_date), n: full?.track_number, total: full?.album?.total_tracks });
          if (this.cur?.id === tr.id) this.renderStat();
        })
        .catch(() => this.details.delete(tr.id));
    }
  }

  renderStat() {
    const tr = this.cur;
    if (!tr) return;
    const d = this.details.get(tr.id) ?? {};
    const sug = this.a.isSuggestion(tr.uri);
    const ctx = this.a.contextLine();
    let h = "";
    if (tr.album?.name) h += `album <b class="lnk" id="lkAl">${esc(tr.album.name)}</b>${d.year ? ` <span class="dim">(${d.year})</span>` : ""}<br>`;
    h += `flux&nbsp; <b>${esc(this.a.engineLabel().toLowerCase())}</b><br>`;
    const parts = [];
    if (d.n) parts.push(`piste <b>${pad2(d.n)}/${pad2(d.total)}</b>`);
    if (sug) parts.push("<b>~suggestion aléatoire intelligent</b>");
    else if (ctx) parts.push(`<span class="dim">${esc(ctx.toLowerCase())}</span>`);
    h += parts.join(" · ");
    if (h === this.statHtml) return;
    this.statHtml = h;
    this.$("stat").innerHTML = h;
    const lk = this.$("lkAl");
    if (lk && tr.album?.uri) lk.onclick = () => this.openAlbumOf(tr);
  }

  renderLog() {
    if (!this.active) return;
    const log = this.$("log");
    const tr = this.cur;
    if (!tr) {
      log.innerHTML = `<span class="hot">[--]</span> rien en lecture ici <span class="dim">| espace pour reprendre</span>`;
      return;
    }
    const k = this.ly.kind;
    const n = this.ly.items.filter((i) => !i.gap).length;
    const lyr = !this.lyrWanted
      ? `<span class="dim">paroles masquées (l)</span>`
      : k === null
        ? `<span class="dim">[..] recherche des paroles</span>`
        : k === "synced"
          ? `${n} lignes synchronisées`
          : k === "plain"
            ? `${n} lignes · non synchronisées`
            : k === "instrumental"
              ? `<span class="hot">[--]</span> instrumental → pochette seule`
              : `<span class="hot">[--]</span> pas de paroles → pochette seule`;
    log.innerHTML = `<span class="ok">[ok]</span> ${esc(tr.name)} — ${esc(tr.artists)} <span class="dim">|</span> ${lyr}`;
  }

  /** Pas de paroles → pochette seule ; dès qu'un titre en a → retour aux paroles. Pendant la recherche, on ne bouge pas. */
  layoutLyrics() {
    const k = this.ly.kind;
    if (!this.lyrWanted) this.root.classList.add("nolyrics");
    else if (k !== null) this.root.classList.toggle("nolyrics", k !== "synced" && k !== "plain");
    this.renderLyrics();
  }

  renderLyrics() {
    const box = this.$("lyrIn");
    const panel = this.$("lyrics");
    box.innerHTML = "";
    this.activeLn = -1;
    const k = this.ly.kind;
    panel.classList.toggle("plain", k === "plain");
    if (k === null) {
      box.append(el("div", "ln gap", "<span class=\"kx\">recherche des paroles…</span>"));
    } else if (k === "plain") {
      for (const it of this.ly.items) {
        const d = el("div", "ln plain");
        d.textContent = it.text || " ";
        box.append(d);
      }
      box.append(el("div", "ln gap", "<span class=\"kx\">-- paroles non synchronisées --</span>"));
      box.style.transform = "";
      panel.scrollTop = 0;
      return;
    } else if (k === "synced") {
      for (const it of this.ly.items) {
        const d = el("div", "ln" + (it.gap ? " gap" : ""));
        const kx = el("span", "kx");
        kx.textContent = it.gap ? "···" : it.text;
        d.append(kx);
        d.onclick = () => this.a.seek(it.t + 10);
        box.append(d);
      }
    }
    box.style.transform = `translateY(${panel.clientHeight * 0.38}px)`;
  }

  /** Progression, temps et paroles : 10 fois par seconde tant que le thème est affiché. */
  tick() {
    this.tickMore();
    const st = this.state;
    if (!st) return;
    const d = st.duration || 0;
    const real = Math.min(this.a.position(), d || Infinity);
    const pos = this.seekAt ?? real; // barre tirée à la main : elle suit la souris
    this.waveListen(real, d);
    const sec = Math.floor(pos / 1000);
    if (sec !== this.lastSec) {
      this.lastSec = sec;
      this.$("tcur").textContent = fmt(pos);
      this.$("tdur").textContent = fmt(d);
    }
    const e = this.$("track");
    if (!this.cw) {
      const s = el("span");
      s.style.cssText = "position:absolute;visibility:hidden;font:12px var(--mono)";
      s.textContent = "━".repeat(50);
      this.root.append(s);
      const w = s.getBoundingClientRect().width / 50;
      s.remove();
      if (w > 0 && this.root.style.visibility !== "hidden") this.cw = w;
    }
    const n = Math.max(10, Math.floor(e.clientWidth / (this.cw || 7.8)));
    const f2 = d ? Math.round((2 * n * pos) / d) : 0; // précision au demi-caractère
    if (f2 !== this.lastF2 || n !== this.lastN) {
      this.lastF2 = f2;
      this.lastN = n;
      const f = f2 >> 1;
      this.$("trk").innerHTML = `<span class="f">${"━".repeat(f)}</span><span class="h">${f2 & 1 ? "╸" : ""}</span><span class="r">${"─".repeat(Math.max(0, n - f - (f2 & 1)))}</span>`;
    }

    this.drawWave(pos, d);
    if (this.view !== "play") this.$("app").style.setProperty("--pp", `${d ? ((100 * pos) / d).toFixed(1) : 0}%`); // filet sous le titre en cours, dans les listes

    if (this.ly.kind !== "synced" || this.view !== "play") return;
    const items = this.ly.items;
    const p = pos + LEAD_MS + this.lyOffset;
    let a = -1;
    for (let i = 0; i < items.length && items[i].t <= p; i++) a = i;
    const ls = this.$("lyrIn").children;
    if (a !== this.activeLn) {
      this.activeLn = a;
      for (let i = 0; i < ls.length; i++) {
        ls[i].classList.toggle("on", i === a);
        ls[i].classList.toggle("past", i < a);
      }
      if (a >= 0 && ls[a]) {
        this.$("lyrIn").style.transform = `translateY(${this.$("lyrics").clientHeight * 0.38 - ls[a].offsetTop}px)`;
        if (!items[a].gap) this.decode(ls[a].firstChild, items[a].text);
      }
    }
    // Balayage karaoké : la ligne active se remplit de gauche à droite jusqu'à la suivante.
    const la = ls[a];
    if (la) {
      const t0 = items[a].t;
      const t1 = items[a].end ?? t0 + 5000;
      const r = Math.max(0, Math.min(1, (p - t0 + 150) / Math.max(300, t1 - t0 - 400)));
      la.firstChild.style.setProperty("--ax-p", r * 108 - 8 + "%");
    }
  }

  scramble(e, text) {
    let f = 0;
    const n = 16;
    clearInterval(e._s);
    e._s = setInterval(() => {
      f++;
      let o = "";
      for (let i = 0; i < text.length; i++) o += i < (text.length * f) / n || text[i] === " " ? text[i] : SCRC[(Math.random() * SCRC.length) | 0];
      e.textContent = o;
      if (f >= n) {
        clearInterval(e._s);
        e.textContent = text;
      }
    }, 32);
  }

  /** La ligne se « déchiffre » en arrivant. */
  decode(e, text) {
    let f = 0;
    const n = 9;
    clearInterval(e._s);
    e._s = setInterval(() => {
      f++;
      let o = "";
      for (let i = 0; i < text.length; i++) o += i < (text.length * f) / n || text[i] === " " ? text[i] : SCRC[(Math.random() * SCRC.length) | 0];
      e.textContent = o;
      if (f >= n) {
        clearInterval(e._s);
        e.textContent = text;
      }
    }, 28);
  }

  // ----- miniatures en glyphes (mises en cache) -----

  thumbUrl(url, cols, rows) {
    const k = `${url}|${cols}x${rows}`;
    let p = this.tcache.get(k);
    if (!p) {
      p = loadImg(url).then((img) => this.eng.thumb(img, cols, rows).toDataURL());
      this.tcache.set(k, p);
      p.catch(() => this.tcache.delete(k));
      if (this.tcache.size > 500) this.tcache.delete(this.tcache.keys().next().value);
    }
    return p;
  }

  thumb(url, cols, rows, cls = "") {
    const im = new Image();
    im.src = BLANK;
    im.width = cols * 5;
    im.height = rows * 7;
    im.className = `th ${cls}`;
    im.draggable = false;
    im.alt = "";
    if (url) this.thumbUrl(url, cols, rows).then((s) => (im.src = s)).catch(() => im.classList.add("miss"));
    else im.classList.add("miss");
    return im;
  }

  // ----- navigation entre vues -----

  show(v, arg, push = true) {
    // chaque étape retient sa recherche et son défilement : « retour » ramène exactement où on était
    const pane = { coll: "vColl", search: "vSearch", stats: "vStats" }[this.view];
    if (push && !(v === "search" && this.view === "search")) this.hist.push({ v: this.view, arg: this.curArg, q: this.view === "search" ? this.lastQuery ?? "" : "", top: pane ? this.$(pane).scrollTop : 0 });
    if (this.hist.length > 40) this.hist.shift();
    this.closePicker();
    this.closeMenuCtx();
    if (v === "play" || v === "stats") this.clearScene();
    this.view = v;
    this.curArg = arg || null;
    this.root.dataset.view = v;
    const sq = this.$("sq");
    if (v !== "search" && this.sr.activeElement !== sq) sq.value = "";
    this.lastQuery = v === "search" ? sq.value.trim() : "";
    if (v === "coll") this.renderColl(arg);
    if (v === "search") this.renderSearch();
    if (v === "stats") this.renderStats();
    if (v === "play") {
      this.activeLn = -1;
      this.lastF2 = -1;
      this.tick();
    }
    this.$("bBack").classList.toggle("off", !this.hist.length);
  }

  back() {
    const h = this.hist.pop();
    this.backTop = h?.top ?? 0;
    if (h?.v === "search") this.$("sq").value = h.q ?? "";
    this.show(h ? h.v : "play", h && h.arg, false);
    if (h?.v !== "coll" && h?.v !== "search") this.backTop = null;
  }

  /** DJ Spotify : lancé par le même chemin que la carte DJ du thème Verre, puis retour sur la pochette. */
  launchDj() {
    document.getElementById("dj-card")?.click();
    this.show("play");
  }

  libraryList() {
    const out = [];
    if (this.lib.userId) out.push({ liked: true, name: "Titres likés" });
    return out.concat(this.lib.playlists.filter(Boolean));
  }

  // ----- panneau latéral : playlists (la file elle-même : voir ascii-queue.js) -----

  renderPlaylists() {
    if (!this.built) return;
    const q = norm(this.$("plq").value.trim());
    const box = this.$("pllist");
    box.innerHTML = "";
    const l = this.libraryList().filter((p) => norm(p.name).includes(q));
    for (const pl of l) {
      const d = el("div", "qi");
      d.append(this.thumb(pl.liked ? likedCover() : sp.pickImage(pl.images, 64), 8, 6));
      const n = pl.liked ? this.lib.liked : pl.tracks?.total ?? pl.items?.total;
      const who = pl.liked ? "ta bibliothèque" : pl.owner?.display_name ?? "playlist";
      d.insertAdjacentHTML("beforeend", `<div class="qt"><div class="t">${esc(pl.name)}</div><div class="a">${esc(who)}${n != null ? ` · ${n} titres` : ""}</div></div>`);
      d.title = "Ouvrir la playlist";
      d.onclick = () => this.openPlaylist(pl);
      box.append(d);
    }
    if (!l.length) box.append(el("div", "none", this.lib.playlists.length || !q ? "[0] aucune playlist ne correspond." : "[..] chargement des playlists…"));
  }

  renderVol() {
    if (!this.built) return;
    const v = this.$("vol");
    const lvl = this.vol / 10;
    let h = `<span class="vm" title="${this.vol > 0 ? "Couper le son" : "Remettre le son"}">vol</span> [`;
    for (let i = 1; i <= 10; i++) h += i <= lvl ? '<i class="on">■</i>' : i - lvl <= 0.5 ? '<i class="on hf">■</i>' : "<i>□</i>";
    v.innerHTML = `${h}] <span class="vp">${String(this.vol | 0).padStart(3, " ")}%</span>`;
  }

  // ----- commandes -----

  wire() {
    const $ = (id) => this.$(id);
    $("bPlay").onclick = () => this.a.togglePlay();
    $("bNext").onclick = () => this.a.next();
    $("bPrev").onclick = () => {
      if (this.state && this.a.position() > 3000) {
        this.eng.glitch();
        this.eng.pulse();
      }
      this.a.previous();
    };
    $("bShuf").onclick = () => this.a.toggleShuffle();
    $("bLyr").onclick = () => this.a.toggleLyrics();
    // « fond vivant » : même réglage depuis le bouton du bas et depuis le menu
    this.setBg = (on) => {
      this.bgOn = on;
      $("bBg").classList.toggle("on", on);
      localStorage.setItem("asciiBg", on ? "on" : "off");
      this.eng.setBackground(on);
      this.renderMenuState();
    };
    $("bBg").onclick = () => this.setBg(!this.bgOn);
    $("bQueue").onclick = (e) => {
      this.sideOn = e.currentTarget.classList.toggle("on");
      localStorage.setItem("asciiSide", this.sideOn ? "on" : "off");
      this.root.classList.toggle("q", this.sideOn);
      setTimeout(() => {
        this.activeLn = -1;
        this.lastF2 = -1;
        this.tick();
      }, 380);
    };
    $("bBack").onclick = () => this.back();
    // Menu de thème : verre / ascii (le choix est mémorisé par setTheme).
    const thw = $("thw");
    $("bTheme").onclick = (e) => {
      e.stopPropagation();
      if (thw.classList.toggle("open")) this.renderMenuState();
    };
    this.sr.querySelectorAll(".ti[data-theme]").forEach(
      (b) =>
        (b.onclick = () => {
          thw.classList.remove("open");
          this.setTheme(b.dataset.theme);
        }),
    );
    this.buildMenu(); // stats, réglage « pochette », son réel, export, qualité du son, compte (ascii-more.js)
    $("dClose").onclick = () => this.closeExport();
    $("dlg").onclick = (e) => e.target === $("dlg") && this.closeExport();
    this.root.addEventListener("click", (e) => !thw.contains(e.target) && thw.classList.remove("open"));

    // Boutons repris du thème Verre (caché mais toujours vivant) : même état, même action, rien n'est dupliqué.
    const mirror = (id, render) => {
      const src = document.getElementById(id);
      if (!src) return null;
      const sync = () => render(src);
      new MutationObserver(sync).observe(src, { attributes: true, childList: true, subtree: true, characterData: true });
      sync();
      return src;
    };
    // Mise à jour d'Opale : la bulle apparaît ici aussi dès qu'une nouvelle version est disponible.
    const upd = $("bUpd");
    const updSrc = mirror("update-btn", (src) => {
      upd.hidden = src.hidden;
      upd.disabled = src.disabled;
      upd.title = src.title;
      upd.textContent = `[↑ ${(src.querySelector("#update-label")?.textContent || "Mettre à jour").trim().toLowerCase()}]`;
    });
    upd.onclick = () => updSrc?.click();
    // J'aime : <3 allumé si le titre est dans tes Titres likés.
    const like = $("bLike");
    const addPl = $("bAddPl");
    const likeSrc = mirror("like-btn", (src) => {
      like.hidden = src.hidden;
      like.classList.toggle("on", src.classList.contains("on"));
      like.title = src.title;
      addPl.hidden = src.hidden;
    });
    like.onclick = () => likeSrc?.click();
    // +pl : ranger le titre en cours dans une playlist, sans passer par le like (clic droit sur <3 aussi).
    const openPl = () => this.cur && this.openPicker(this.cur, addPl);
    addPl.onclick = openPl;
    like.oncontextmenu = (e) => {
      e.preventDefault();
      openPl();
    };
    $("bRep").onclick = () => document.getElementById("repeat")?.click();
    // DJ Spotify : carte dans les playlists ; pendant qu'il joue, « choisis pour moi » lui fait changer de sélection.
    this.sr.querySelector("#pPl .dj").onclick = () => this.launchDj();
    const djSw = $("bDjSw");
    mirror("dj-actions", (src) => {
      djSw.hidden = src.hidden;
      this.root.classList.toggle("dj-on", !src.hidden);
      djSw.disabled = !!src.querySelector(".busy");
    });
    djSw.onclick = () => document.getElementById("dj-switch")?.click();
    // Radar : « plus comme ça » / « changer d'ambiance » (mêmes boutons que le thème Verre).
    mirror("mood-actions", (src) => ($("bMore").hidden = $("bLess").hidden = $("bWeary").hidden = src.hidden));
    $("bMore").onclick = () => document.getElementById("mood-more")?.click();
    $("bLess").onclick = () => document.getElementById("mood-less")?.click();
    $("bWeary").onclick = () => document.getElementById("mood-weary")?.click();
    $("wMin").onclick = () => this.a.window("min");
    $("wMax").onclick = () => this.a.window("max");
    $("wClose").onclick = () => this.a.window("close");
    // Barre de titre : on déplace la fenêtre en la tirant (le Shadow DOM masque data-tauri-drag-region).
    const bar = $("bar");
    bar.addEventListener("mousedown", (e) => {
      if (e.button === 0 && e.target === bar && e.detail === 1) this.a.startDragging();
    });
    bar.addEventListener("dblclick", (e) => e.target === bar && this.a.window("max"));
    $("logo").onmouseenter = () => this.scramble($("wm"), "OPALE");
    $("logo").onclick = $("log").onclick = () => this.view !== "play" && this.show("play");
    this.wireSeek();
    this.wireVolume();
    this.wireFull();
    this.wireMenuCtx();
    $("mFull").onclick = () => {
      this.closeMenu();
      this.toggleFull();
    };
    // bouton « précédent » de la souris
    addEventListener("mouseup", (e) => {
      if (e.button !== 3 || !this.active || !this.hist.length) return;
      e.preventDefault();
      this.back();
    });
    this.sr.querySelectorAll(".tab").forEach(
      (t) =>
        (t.onclick = () => {
          this.sr.querySelectorAll(".tab").forEach((x) => x.classList.toggle("on", x === t));
          this.sr.querySelectorAll(".pane").forEach((x) => x.classList.toggle("on", x.id === t.dataset.tab));
        }),
    );
    $("plq").oninput = () => this.renderPlaylists();
    const sq = $("sq");
    sq.onfocus = () => this.view !== "search" && this.show("search");
    sq.oninput = () => this.show("search");
    sq.onkeydown = (e) => {
      const go = { ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowRight: [0, 1], ArrowLeft: [0, -1] }[e.key];
      if (go && !e.ctrlKey && !e.shiftKey && this.navMove(...go)) {
        e.preventDefault();
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        if (this.navEnter(e.ctrlKey)) {
          if (!e.ctrlKey) sq.blur();
          return;
        }
        clearTimeout(this.searchTimer);
        const raw = sq.value.trim();
        if (!raw) return;
        // résultats pas encore là : on les attend, puis on lance le meilleur
        const go = () => this.bestAct && (this.bestAct(), sq.blur());
        if (this.bestAct) go();
        else this.runSearch(raw).then(go);
      }
    };
    sq.addEventListener("input", () => ((this.bestAct = null), (this.nav = null)));

    addEventListener("keydown", (e) => {
      if (!this.active) return;
      if (document.querySelector(".key-guide:not([hidden])")) return; // fenêtre « IA Claude » ou « clé Spotify » ouverte par-dessus : elle gère son clavier
      const t = e.composedPath()[0];
      const typing = t?.tagName === "INPUT";
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && (k === "k" || k === "f")) {
        e.preventDefault();
        sq.focus();
        sq.select();
        return;
      }
      if ($("dlg").classList.contains("on")) {
        if (e.key === "Escape") this.closeExport();
        return; // fenêtre d'export ouverte : le clavier ne pilote pas la lecture
      }
      if (e.key === "F11" && typing) {
        e.preventDefault();
        this.toggleFull();
        return;
      }
      if (e.key === "Escape" && this.menuEl) {
        this.closeMenuCtx();
        return;
      }
      if (e.key === "Escape" && this.pickEl) {
        this.closePicker();
        return;
      }
      if (e.key === "Escape" && $("thw").classList.contains("open")) {
        $("thw").classList.remove("open");
        return;
      }
      if (e.key === "Escape") {
        if (typing) t.blur();
        if (this.view === "search") sq.value = "";
        if (this.view !== "play") this.back();
        else if (this.full) this.toggleFull();
        return;
      }
      if (typing) return;
      if (e.code === "Space") {
        if (t?.closest?.("button")) return; // espace sur un bouton : le bouton réagit lui-même
        e.preventDefault();
        this.a.togglePlay();
      } else if (e.key === "ArrowRight") this.a.next();
      else if (e.key === "ArrowLeft") $("bPrev").click();
      else if (e.key === "ArrowUp") {
        e.preventDefault();
        this.nudgeVolume(5);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        this.nudgeVolume(-5);
      } else if (!e.ctrlKey && !e.altKey && k === "l") this.a.toggleLyrics();
      else if (e.key === "F11" || (!e.ctrlKey && !e.altKey && k === "f")) {
        e.preventDefault();
        this.toggleFull();
      }
      else if (e.key === "/") {
        e.preventDefault();
        sq.focus();
      }
    });
    addEventListener("resize", () => {
      if (!this.active) return;
      this.activeLn = -1;
      this.lastF2 = -1;
      this.tick();
    });
  }
}

// Menu, réglage « pochette », export, stats, « Pour toi », son réel : voir ascii-more.js.
installMore(AsciiTheme, { el, esc, pad2, idOf, likedCover, MONO, DJ_CARD });
// La file (déplacer, retirer, déjà joués) et « ajouter à une playlist » : voir ascii-queue.js.
installQueue(AsciiTheme, { el, esc, pad2, fmt, T });
// Pages album / playlist / artiste et résultats de recherche : voir ascii-pages.js.
installPages(AsciiTheme, { el, esc, pad2, fmt, total, norm, idOf, yearOf, followers, likedCover, loadImg, T, MONO });
// Barre de lecture, volume, plein écran, clic droit, écran vide : voir ascii-play.js.
installPlay(AsciiTheme, { el, esc, fmt, idOf });
