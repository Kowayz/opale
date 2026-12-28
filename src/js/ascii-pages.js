// Thème ASCII — les pages : album, playlist, titres likés, artiste, et les résultats de recherche.
//
// Chaque page s'ouvre sur une scène vivante (voir ascii-scene.js) et prend les couleurs de sa pochette,
// décor compris. Elle s'affiche tout de suite avec ce qu'on sait déjà (nom, image), le reste arrive ensuite ;
// les longues playlists se chargent au fil du défilement.

import * as sp from "./api.js";
import { createCoverScene } from "./ascii-scene.js";

const COLL_TTL = 120000; // une page déjà ouverte se rouvre sans rien redemander à Spotify
const MAX_ROWS = 1500; // au-delà, on ne charge plus la suite d'une playlist
const FILTER_FROM = 12; // nombre de titres à partir duquel on propose de filtrer
const SPARK = "▁▂▃▄▅▆▇█";
const RECENT = "recentSearches"; // partagé avec le thème Verre

const statKey = (name) => (name ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim(); // comme stats.js
const plays = (n) => `${n} écoute${n > 1 ? "s" : ""}`;
const hours = (ms) => {
  const min = Math.round(ms / 60000);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`;
};

/** `u` = petits outils de ascii.js (el, esc, pad2, fmt, total, norm, idOf, yearOf, followers, likedCover, loadImg, T, MONO). */
export function installPages(Theme, u) {
  const { el, esc, pad2, fmt, total, norm, idOf, yearOf, followers, likedCover, loadImg, T, MONO } = u;
  const P = Theme.prototype;

  // ───────────────────────── la scène ─────────────────────────

  /** Installe la scène d'une page dans son bloc de tête, et teinte la page (et le décor) avec la pochette. */
  P.setScene = function (page, hero, { url, kind, word }) {
    const cv = hero.querySelector(".hcv");
    const slot = hero.querySelector(".hslot");
    const text = hero.querySelector(".htx");
    if (!url) {
      hero.classList.add("noimg");
      return;
    }
    hero.classList.remove("noimg");
    if (this.scene?.url === url && this.scene.cv === cv) return;
    const mine = (this.scene = { url, cv, kind, draw: null });
    loadImg(url)
      .then((image) => {
        if (this.scene !== mine || !cv.isConnected) return;
        const sc = createCoverScene(this.eng, { canvas: cv, slot, image, kind, word, mono: MONO, text });
        mine.draw = sc.draw;
        mine.rebind = sc.rebind;
        const a = (mine.tint = sc.tint);
        this.tintPage(page, a);
        this.eng.ambient(image);
      })
      .catch(() => {
        if (this.scene === mine) this.scene = null;
        hero.classList.add("noimg");
      });
  };

  P.tintPage = function (page, a) {
    if (!a) return;
    page.style.setProperty("--acc", `rgb(${a.rgb})`);
    page.style.setProperty("--acc-rgb", a.rgb.join(","));
  };

  P.clearScene = function () {
    this.scene = null;
    this.eng.ambient(null);
  };

  /** Appelé par le moteur à chaque image : la scène de la page et la forêt du Radar suivent sa cadence. */
  P.onFrame = function (now, kick) {
    if (this.view !== "coll" && this.view !== "search") return;
    const top = this.$(this.view === "coll" ? "vColl" : "vSearch").scrollTop;
    if (this.scene?.draw && this.scene.cv.isConnected && top < 380) this.scene.draw(now, kick);
    if (this.view === "search" && this.radarEl?.isConnected && top < 480) this.drawRadar(now, kick);
  };

  // ───────────────────────── lignes de titres ─────────────────────────

  /** Miniature dessinée seulement quand elle arrive à l'écran (longues listes). */
  P.lazyThumb = function (url, cols, rows, cls = "") {
    const im = this.thumb(null, cols, rows, cls);
    if (!url) return im;
    im.classList.remove("miss");
    this.thumbIO ??= new IntersectionObserver((list) => {
      for (const e of list) {
        if (!e.isIntersecting) continue;
        const t = e.target;
        this.thumbIO.unobserve(t);
        this.thumbUrl(...t._lazy).then((s) => (t.src = s)).catch(() => t.classList.add("miss"));
      }
    });
    im._lazy = [url, cols, rows];
    this.thumbIO.observe(im);
    return im;
  };

  /** Combien de fois tu as écouté ce titre dans Opale : [écoutes, temps] ou null. */
  P.heard = function (uri) {
    return this.a.stats?.store?.d?.all?.t?.[uri] ?? null;
  };

  /** play = ce que fait un clic ; mixed = titres de plusieurs albums (pochette, artiste et album sur chaque ligne). */
  P.trackRow = function (tr, i, play, mixed) {
    const r = el("div", `row${tr.playable ? "" : " off"}${mixed ? " mx" : ""}`);
    const h = this.heard(tr.uri);
    const al = tr.album?.uri && tr.album.name ? ` · <span class="lnk" data-go="album">${esc(tr.album.name)}</span>` : "";
    const arts = tr.artistList
      .map((a, k) => (a.uri ? `<span class="lnk" data-go="${k}">${esc(a.name)}</span>` : esc(a.name)))
      .join(", ") || esc(tr.artists);
    r.append(el("span", "n", `<span>${pad2(i + 1)}</span>`));
    if (mixed) r.append(this.lazyThumb(tr.img, 7, 5));
    r.insertAdjacentHTML(
      "beforeend",
      `<span class="t"><b>${esc(tr.name)}</b>${mixed ? `<small>${arts}${al}</small>` : tr.feat ? `<small>${esc(tr.feat)}</small>` : ""}</span>` +
        `<span class="ex">${h ? `<span class="hc" title="Écouté ${h[0]} fois dans Opale (${esc(hours(h[1]))})">×${h[0]}</span>` : ""}${tr.explicit ? '<span class="lt">E</span>' : ""}</span><span class="d">${fmt(tr.dur)}</span>` +
        `<span class="ract"><button class="lt" data-a="add" title="Ajouter à la file">+file</button><button class="lt" data-a="pl" title="Ajouter à une playlist">+pl</button><button class="lt" data-a="more" title="Plus (clic droit)">···</button></span><span class="rp"></span>`,
    );
    r._uri = tr.uri;
    r._tr = tr;
    r.onclick = (e) => {
      const a = e.target.closest?.("[data-a]");
      if (a) {
        if (a.dataset.a === "add") this.a.addToQueue(tr);
        else if (a.dataset.a === "pl") this.openPicker(tr, a);
        else this.openMenu(tr, a);
        return;
      }
      const go = e.target.closest?.("[data-go]")?.dataset.go;
      if (go === "album") return this.openAlbumOf(tr);
      if (go != null) return this.openArtist(tr.artistList[+go]);
      play(tr, i);
    };
    r.oncontextmenu = (e) => {
      e.preventDefault();
      this.openMenu(tr, { x: e.clientX, y: e.clientY });
    };
    return r;
  };

  P.markRows = function () {
    if (!this.built) return;
    const uri = this.cur?.uri;
    this.sr.querySelectorAll(".row").forEach((r) => r.classList.toggle("cur", !!uri && r._uri === uri));
    this.jumpBtn?.();
  };

  // ───────────────────────── aller quelque part ─────────────────────────

  P.openAlbumOf = function (tr) {
    if (tr.album?.uri) this.show("coll", { type: "album", id: idOf(tr.album.uri), name: tr.album.name, img: sp.pickImage(tr.album.images, 300) });
  };
  P.openArtist = function (a) {
    if (a?.uri || a?.id) this.show("coll", { type: "artist", id: a.id ?? idOf(a.uri), name: a.name, img: sp.pickImage(a.images, 300) });
  };
  /** Artiste connu seulement par son nom (proposé par Deezer) : on retrouve sa page Spotify. */
  P.openArtistNamed = async function (name, card) {
    if (card?.classList.contains("busy")) return;
    card?.classList.add("busy");
    try {
      const list = ((await sp.search(name))?.artists?.items ?? []).filter(Boolean);
      const hit = list.find((a) => norm(a.name) === norm(name)) ?? list[0];
      if (hit) this.openArtist(hit);
      else this.notice(`<span class="hot">[0]</span> « ${esc(name)} » est introuvable sur Spotify.`);
    } catch (e) {
      this.notice(`<span class="hot">[err]</span> ${esc(e?.message ?? "Spotify ne répond pas.")}`);
    } finally {
      card?.classList.remove("busy");
    }
  };

  P.albumCard = function (al, sub) {
    const c = el("div", "card");
    c.append(this.lazyThumb(sp.pickImage(al.images, 64), 26, 19));
    c.insertAdjacentHTML("beforeend", `<div class="ct">${esc(al.name)}</div><div class="cs">${esc(sub ?? `${yearOf(al.release_date)} · ${(al.artists ?? []).map((a) => a.name).join(", ")}`)}</div>`);
    c.title = al.name;
    c.onclick = () => this.show("coll", { type: "album", id: al.id, name: al.name, img: sp.pickImage(al.images, 300) });
    return c;
  };

  P.artistCard = function (a) {
    const c = el("div", "card art");
    c.append(this.lazyThumb(sp.pickImage(a.images, 64), 26, 19, "round"));
    const h = this.a.stats?.store?.d?.all?.a?.[statKey(a.name)];
    c.insertAdjacentHTML("beforeend", `<div class="ct">${esc(a.name)}</div><div class="cs">${h ? plays(h[0]) : "artiste"}</div>`);
    c.onclick = () => this.openArtist(a);
    return c;
  };

  P.playlistCard = function (pl) {
    const c = el("div", "card");
    c.append(this.lazyThumb(pl.liked ? likedCover() : sp.pickImage(pl.images, 64), 26, 19));
    const n = pl.liked ? this.lib.liked : pl.tracks?.total ?? pl.items?.total;
    c.insertAdjacentHTML("beforeend", `<div class="ct">${esc(pl.name)}</div><div class="cs">playlist${n != null ? ` · ${n} titres` : ""}</div>`);
    c.title = pl.name ?? "";
    c.onclick = () => this.openPlaylist(pl);
    return c;
  };

  P.openPlaylist = function (pl) {
    if (pl.liked) this.show("coll", { type: "liked", id: "me", name: "Titres likés", img: likedCover() });
    else this.show("coll", { type: "playlist", id: pl.id, name: pl.name, img: sp.pickImage(pl.images, 300) });
  };

  // ───────────────────────── données d'une page ─────────────────────────

  /** Liste paginée : `page(offset)` renvoie { items, total, next }. Pose c.tracks et c.more() (charge la suite). */
  const paged = async (c, step, page) => {
    let off = 0;
    let done = false;
    let job = null;
    c.tracks = [];
    c.more = () =>
      (job ??= (async () => {
        if (done) return [];
        const pg = await page(off);
        off += step;
        const add = (pg?.items ?? []).filter((t) => t?.uri && t.type !== "episode").map((t) => T(t));
        c.tracks.push(...add);
        c.totalN = pg?.total ?? c.totalN;
        done = !pg?.next || c.tracks.length >= MAX_ROWS;
        c.whole = !pg?.next;
        c.done = done;
        return add;
      })().finally(() => (job = null)));
    await c.more();
    return c;
  };

  P.fetchColl = async function (arg) {
    const key = `${arg.type}:${arg.id}`;
    const hit = this.colls.get(key);
    if (hit && Date.now() - hit.at < COLL_TTL) return hit.c;
    let c;
    if (arg.type === "album") {
      const al = await sp.album(arg.id);
      const items = [...(al.tracks?.items ?? [])];
      for (let off = items.length, next = al.tracks?.next; next && off < 300; off += 50) {
        const page = await sp.albumTracks(arg.id, off);
        items.push(...(page?.items ?? []));
        next = page?.next;
      }
      const main = new Set((al.artists ?? []).map((a) => a.id));
      c = {
        kind: { single: "SINGLE", compilation: "COMPILATION" }[al.album_type] ?? "ALBUM",
        year: yearOf(al.release_date),
        t: al.name,
        artists: al.artists ?? [],
        img: sp.pickImage(al.images, 300),
        tracks: items.filter(Boolean).map((t) => {
          const tr = T(t, al);
          const guests = (t.artists ?? []).filter((a) => !main.has(a.id)).map((a) => a.name);
          if (guests.length) tr.feat = `avec ${guests.join(", ")}`;
          return tr;
        }),
        uri: al.uri,
        mode: "context",
        label: al.label ? `© ${al.label}` : "",
      };
    } else if (arg.type === "playlist") {
      const pl = await sp.playlist(arg.id);
      c = { kind: "PLAYLIST", t: pl.name, owner: pl.owner?.display_name ?? "", img: sp.pickImage(pl.images, 300), totalN: pl.tracks?.total ?? pl.items?.total ?? 0, mixed: true, uri: pl.uri, mode: "context" };
      await paged(c, 100, async (off) => {
        const pg = await sp.playlistItems(arg.id, off);
        return { ...pg, items: (pg?.items ?? []).map((it) => it?.track ?? it?.item) };
      });
    } else if (arg.type === "liked") {
      c = { kind: "TITRES LIKÉS", t: "Titres likés", owner: "ta bibliothèque", img: likedCover(), totalN: 0, mixed: true, uri: `spotify:user:${this.lib.userId}:collection`, mode: "context" };
      await paged(c, 50, async (off) => {
        const pg = await sp.likedTracks(off);
        return { ...pg, items: (pg?.items ?? []).map((it) => it?.track) };
      });
    } else {
      const ar = await sp.artist(arg.id);
      const top = await sp.artistTopTracks(arg.id, ar.name).catch(() => []);
      c = {
        kind: "ARTISTE",
        t: ar.name,
        info: [followers(ar), ar.genres?.length ? ar.genres.slice(0, 3).join(", ") : ""].filter(Boolean).join(" · "),
        img: sp.pickImage(ar.images, 300),
        tracks: top.map((t) => T(t)),
        mixed: true,
        round: true,
        releases: sp.artistReleases(arg.id, ar.name).catch(() => null), // la discographie arrive après : la page n'attend pas
        uri: ar.uri,
        mode: "tracks",
      };
    }
    c.type = arg.type;
    c.id = arg.id;
    this.colls.set(key, { at: Date.now(), c });
    return c;
  };

  // ───────────────────────── la page ─────────────────────────

  const HERO = `<canvas class="hcv"></canvas><div class="hslot"></div><div class="htx"><div class="kind"></div><h1 class="glow"></h1><div class="sub"></div><div class="hyou"></div><div class="acts"></div></div>`;
  const KIND = { album: "ALBUM", playlist: "PLAYLIST", liked: "TITRES LIKÉS", artist: "ARTISTE" };

  P.renderColl = async function (arg) {
    const v = this.$("vColl");
    const seq = ++this.collSeq;
    const back = this.backTop ?? 0;
    this.backTop = null;
    v.scrollTop = 0;
    // tout de suite : le nom et l'image qu'on connaît déjà
    const page = el("div", "page");
    const hero = el("div", `hero ${arg?.type === "artist" ? "artist" : ""}`, HERO);
    page.append(hero);
    v.replaceChildren(page);
    hero.querySelector(".kind").textContent = `// ${KIND[arg?.type] ?? ""}`;
    this.heroTitle(hero, arg?.name ?? "");
    hero.querySelector(".sub").innerHTML = `<span class="acc">[..]</span> chargement<span class="dots"></span>`;
    const scene = (img, name) => this.setScene(page, hero, { url: img, kind: arg?.type === "liked" ? "playlist" : arg?.type, word: arg?.type === "liked" ? "♥" : name });
    if (arg?.img) scene(arg.img, arg.name);
    let c;
    try {
      c = await this.fetchColl(arg);
    } catch (e) {
      if (seq !== this.collSeq) return;
      hero.querySelector(".sub").innerHTML = `<span class="hot">[err]</span> impossible de charger cette page. ${esc(e?.message ?? "")}`;
      const again = el("button", "btn", "réessayer");
      again.onclick = () => this.renderColl(arg);
      hero.querySelector(".acts").replaceChildren(again);
      return;
    }
    if (seq !== this.collSeq || this.view !== "coll") return;
    if (!arg?.img || !this.scene) scene(c.img, c.t);
    this.drawColl(c, page, hero);
    if (back) v.scrollTop = back;
  };

  P.heroTitle = function (hero, text) {
    const h = hero.querySelector("h1");
    if (h.textContent === text) return;
    h.textContent = text;
    h.classList.toggle("long", text.length > 24);
    h.classList.toggle("xlong", text.length > 46);
    if (text) this.scramble(h, text);
  };

  P.playFrom = function (c, tr, i) {
    if (c.mode === "tracks") this.a.playTracks(c.tracks.slice(i).map((t) => t.uri), c.t);
    else this.a.playContext(c.uri, c.t, tr?.uri);
  };

  /** « toi ▂▅▇ 42 écoutes · 2 h 13 » : ce que tu as vécu avec cette page, d'après tes stats. */
  P.yourStory = function (c) {
    const d = this.a.stats?.store?.d;
    if (!d?.all) return "";
    let n = 0;
    let ms = 0;
    let part = "";
    let series = [];
    const months = Object.keys(d.months ?? {}).sort().slice(-9);
    if (c.type === "artist" || c.type === "album") {
      const [k, id] = c.type === "artist" ? ["a", statKey(c.t)] : ["al", c.uri];
      [n, ms] = d.all[k]?.[id] ?? [0, 0];
      series = months.map((m) => d.months[m]?.[k]?.[id]?.[0] ?? 0);
    } else {
      let known = 0;
      for (const t of c.tracks) {
        const h = d.all.t?.[t.uri];
        if (!h) continue;
        known++;
        n += h[0];
        ms += h[1];
      }
      if (known) part = ` · ${known} titre${known > 1 ? "s" : ""} déjà joué${known > 1 ? "s" : ""}`;
    }
    if (!n) return "";
    const max = Math.max(...series, 1);
    const sp0 = series.filter(Boolean).length > 1 ? `<span class="spk" title="Tes écoutes, mois par mois">${series.map((x) => SPARK[x ? Math.max(1, Math.round((x / max) * 7)) : 0]).join("")}</span> ` : "";
    return `<span class="dim">toi</span> ${sp0}<b>${plays(n)}</b> · ${hours(ms)}${part}`;
  };

  P.drawColl = function (c, page, hero) {
    const $h = (s) => hero.querySelector(s);
    const setHead = () => {
      const n = c.totalN ?? c.tracks.length;
      const count = `${n} titre${n > 1 ? "s" : ""}${c.tracks.length && c.tracks.length >= n ? ` · ${total(c.tracks)}` : ""}`;
      $h(".kind").textContent = `// ${c.kind}${c.year ? ` · ${c.year}` : ""}`;
      $h(".sub").innerHTML =
        c.type === "album"
          ? `${c.artists.map((a, i) => `<span class="lnk by" data-art="${i}">${esc(a.name)}</span>`).join(", ")} · ${count}`
          : c.type === "artist"
            ? esc(c.info) || "artiste"
            : `${esc(c.owner)} · ${count}`;
      $h(".hyou").innerHTML = this.yourStory(c);
    };
    this.heroTitle(hero, c.t);
    setHead();
    $h(".sub").onclick = (e) => {
      const i = e.target.closest?.("[data-art]")?.dataset.art;
      if (i != null) this.openArtist(c.artists[+i]);
    };

    // -- les commandes
    const acts = $h(".acts");
    const b1 = el("button", "btn pri", "|&gt; lire");
    const b2 = el("button", "btn", "shuf");
    b1.onclick = () => (c.mode === "tracks" ? this.a.playContext(c.uri, c.t) : this.playFrom(c, null, 0));
    b2.onclick = () => this.a.shufflePlay(c.uri, c.t);
    b2.title = "Lire dans le désordre";
    acts.replaceChildren(b1, b2);
    const radar = this.a.forYou?.h?.onStartRadarFrom;
    if (radar && c.tracks.length) {
      const b3 = el("button", "btn", "(•) radar");
      b3.title = c.type === "artist" ? `Une radio sans fin autour de ${c.t}` : c.type === "album" ? "Une radio sans fin dans l'esprit de cet album" : "Une radio sans fin dans l'esprit de cette playlist";
      b3.onclick = async () => {
        if (b3.classList.contains("busy")) return;
        b3.classList.add("busy");
        try {
          await radar({ type: c.type, id: c.id, name: c.t, tracks: c.tracks });
          this.show("play");
        } finally {
          b3.classList.remove("busy");
        }
      };
      acts.append(b3);
    }

    // -- la liste
    const tools = el("div", "ltools");
    const list = el("div", "tl");
    const foot = el("div", "foot");
    const short = c.type === "artist" && c.tracks.length > 5; // artiste : les 5 premiers, le reste à la demande
    page.append(tools, list, foot);
    let q = "";
    let shownAll = !short;
    const add = (tracks, from) => tracks.forEach((tr, k) => {
      const i = from + k;
      if (q && !norm(`${tr.name} ${tr.artists} ${tr.album?.name ?? ""}`).includes(q)) return;
      const r = this.trackRow(tr, i, () => this.playFrom(c, tr, i), c.mixed);
      r.style.setProperty("--i", Math.min(14, i));
      list.append(r);
    });
    const setFoot = () => {
      if (!c.tracks.length) foot.textContent = "";
      else if (q) foot.textContent = list.childElementCount ? `-- ${list.childElementCount} titre${list.childElementCount > 1 ? "s" : ""} sur ${c.tracks.length} --` : `[0] rien ici ne correspond à « ${filter.value.trim()} »`;
      else if (c.more && !c.done) foot.innerHTML = `<span class="acc">[..]</span> la suite arrive<span class="dots"></span>`;
      else if (c.type === "artist") foot.textContent = "";
      else foot.textContent = `-- fin de liste${c.more && !c.whole ? ` · ${c.tracks.length} affichés sur ${c.totalN}` : ""}${c.label ? ` · ${c.label}` : ""} --`;
    };
    const redraw = () => {
      list.replaceChildren();
      add(shownAll || q ? c.tracks : c.tracks.slice(0, 5), 0);
      if (!c.tracks.length) list.append(el("div", "none", "[0] aucun titre lisible ici."));
      setFoot();
      this.markRows();
    };
    const grow = async () => {
      if (!c.more || c.done) return false;
      const from = c.tracks.length;
      const more = await c.more().catch(() => null);
      if (!more || !page.isConnected) return false;
      add(c.tracks.slice(from), from);
      setHead();
      setFoot();
      this.markRows();
      return true;
    };

    // -- filtrer, retrouver le titre en cours
    let filter = { value: "" };
    if ((c.totalN ?? c.tracks.length) > FILTER_FROM) {
      const lab = el("label", "lfil", `<span class="acc">&gt;</span><input placeholder="filtrer ces titres" spellcheck="false" autocomplete="off">`);
      filter = lab.querySelector("input");
      filter.oninput = () => {
        q = norm(filter.value.trim());
        redraw();
        if (q) (async () => { while (q && page.isConnected && (await grow())); })(); // on cherche aussi dans la suite
      };
      filter.onkeydown = (e) => {
        if (e.key === "Escape" && filter.value) {
          e.stopPropagation();
          filter.value = "";
          filter.oninput();
        } else if (e.key === "Enter") list.querySelector(".row")?.click();
      };
      tools.append(lab);
    } else if (c.type === "artist" && c.tracks.length) tools.append(el("h4", "", "// TITRES POPULAIRES"));
    tools.append(el("span", "fill"));
    const jump = el("button", "lt", "titre en cours");
    jump.title = "Aller au titre en cours dans la liste";
    jump.onclick = () => list.querySelector(".row.cur")?.scrollIntoView({ block: "center", behavior: "smooth" });
    tools.append(jump);
    this.jumpBtn = () => (jump.hidden = !(c.tracks.length > FILTER_FROM && list.querySelector(".row.cur")));
    if (short) {
      const all = el("button", "lt", `voir les ${c.tracks.length}`);
      all.onclick = () => {
        shownAll = !shownAll;
        all.textContent = shownAll ? "réduire" : `voir les ${c.tracks.length}`;
        redraw();
      };
      tools.append(all);
    }
    redraw();
    if (c.more) {
      const v = this.$("vColl");
      v.onscroll = () => {
        if (page.isConnected && !q && v.scrollTop + v.clientHeight > v.scrollHeight - 1200) grow();
      };
      v.onscroll(); // écran plus haut que la première page
    } else this.$("vColl").onscroll = null;

    if (c.type === "artist") this.drawArtist(c, page);
  };

  /** Page artiste : ses sorties, puis les artistes du même coin (d'après Deezer). */
  P.drawArtist = function (c, page) {
    const out = el("div", "fyslot", `<div class="skel"><span class="acc">[..]</span> ses sorties arrivent<span class="dots"></span></div>`);
    const near = el("div", "fyslot");
    page.append(out, near);
    const fresh = (d) => d && Date.now() - new Date(d).getTime() < 45 * 86400000;
    c.releases.then((rel) => {
      if (!page.isConnected) return;
      const parts = [];
      const card = (al) => {
        const k = this.albumCard(al, `${yearOf(al.release_date)}${al.total_tracks > 1 ? ` · ${al.total_tracks} titres` : ""}`);
        if (fresh(al.release_date)) k.append(el("span", "ctag", "nouveau"));
        return k;
      };
      if (rel?.albums?.length) parts.push(this.shelf("albums", `${rel.albums.length}`, rel.albums.map(card)));
      if (rel?.singles?.length) parts.push(this.shelf("singles et ep", `${rel.singles.length}`, rel.singles.map(card)));
      out.replaceChildren(...parts);
    });
    this.a.forYou?.h?.relatedArtists?.(c.t).then((list) => {
      if (!page.isConnected || !list?.length) return;
      near.append(
        this.shelf("dans le même coin", "", list.slice(0, 14).map((a) => {
          const k = el("div", "card art");
          k.append(this.lazyThumb(a.pic, 26, 19, "round"));
          const h = this.a.stats?.store?.d?.all?.a?.[statKey(a.name)];
          k.insertAdjacentHTML("beforeend", `<div class="ct">${esc(a.name)}</div><div class="cs">${h ? plays(h[0]) : "à découvrir"}</div>`);
          k.onclick = () => this.openArtistNamed(a.name, k);
          return k;
        })),
      );
    }).catch(() => {});
  };

  // ───────────────────────── recherche ─────────────────────────

  P.recentSearches = function () {
    try {
      return JSON.parse(localStorage.getItem(RECENT) || "[]").filter((x) => typeof x === "string");
    } catch {
      return [];
    }
  };
  P.rememberSearch = function (q) {
    q = (q ?? "").trim();
    if (q.length < 2) return;
    localStorage.setItem(RECENT, JSON.stringify([q, ...this.recentSearches().filter((x) => norm(x) !== norm(q))].slice(0, 6)));
  };

  P.renderSearch = function () {
    clearTimeout(this.searchTimer);
    const raw = this.$("sq").value.trim();
    const v = this.$("vSearch");
    if (!raw) {
      this.bestAct = null;
      this.nav = null;
      ++this.searchSeq;
      if (this.scene) this.clearScene();
      const p = el("div", "page home");
      v.replaceChildren(p);
      this.renderHome(p); // « Pour toi » : Radar, DJ, reprendre, mix du jour, nouveautés, playlists
      v.scrollTop = this.backTop ?? 0;
      this.backTop = null;
      return;
    }
    if (this.backTop != null && this.searchCache?.q === raw) return void this.runSearch(raw); // retour : résultats tout de suite
    this.searchTimer = setTimeout(() => this.runSearch(raw), 260);
  };

  P.runSearch = async function (raw) {
    const v = this.$("vSearch");
    const seq = ++this.searchSeq;
    const back = this.backTop;
    this.backTop = null;
    const bar = this.sr.querySelector(".search");
    let res;
    if (this.searchCache?.q === raw && Date.now() - this.searchCache.at < 300000) res = this.searchCache.res;
    else {
      if (!v.querySelector(".results")) v.replaceChildren(el("div", "page", `<div class="none"><span class="acc">[..]</span> recherche de « ${esc(raw)} »<span class="dots"></span></div>`));
      bar.classList.add("busy");
      try {
        res = await sp.search(raw);
        this.searchCache = { q: raw, res, at: Date.now() };
      } catch (e) {
        if (seq !== this.searchSeq) return;
        if (this.scene) this.clearScene();
        v.replaceChildren(el("div", "page", `<div class="none"><span class="hot">[err]</span> la recherche n'a pas abouti.<br>${esc(e?.message ?? "")}</div>`));
        return;
      } finally {
        if (seq === this.searchSeq) bar.classList.remove("busy");
      }
    }
    if (seq !== this.searchSeq || this.view !== "search") return;
    const q = norm(raw);
    const rank = (s) => {
      const n = norm(s);
      return n.startsWith(q) ? 0 : n.includes(q) ? 1 : 9;
    };
    const ts = (res?.tracks?.items ?? []).filter(Boolean).map((t) => T(t));
    const als = (res?.albums?.items ?? []).filter(Boolean);
    const ars = (res?.artists?.items ?? []).filter(Boolean);
    // tes playlists dont le nom correspond : trouvées sur place, sans rien demander à Spotify
    const pls = this.libraryList().filter((p) => rank(p.name) < 9).sort((a, b) => rank(a.name) - rank(b.name)).slice(0, 12);
    const count = ts.length + als.length + ars.length + pls.length;
    this.bestAct = null;
    this.nav = null;
    if (!count) {
      if (this.scene) this.clearScene();
      v.replaceChildren(el("div", "page", `<div class="none"><span class="hot">[404]</span> rien trouvé pour « ${esc(raw)} ».<br>essaie un autre titre, un album ou un artiste.</div>`));
      return;
    }
    const playTrack = (tr) => {
      this.rememberSearch(raw);
      if (tr.album?.uri) this.a.playContext(tr.album.uri, tr.name, tr.uri);
      else this.a.playTracks([tr.uri], tr.name);
    };

    // -- le meilleur résultat
    const art = (a) => ({ kind: "artist", k: "artiste", t: a.name, s: followers(a) || (a.genres ?? []).slice(0, 2).join(", "), img: sp.pickImage(a.images, 300), go: () => this.openArtist(a), lbl: "ouvrir", play: () => this.a.playContext(a.uri, a.name) });
    const alb = (a) => ({ kind: "album", k: "album", t: a.name, s: `${(a.artists ?? []).map((x) => x.name).join(", ")} · ${yearOf(a.release_date)}`, img: sp.pickImage(a.images, 300), go: () => this.show("coll", { type: "album", id: a.id, name: a.name, img: sp.pickImage(a.images, 300) }), lbl: "ouvrir", play: () => this.a.playContext(a.uri, a.name) });
    const pla = (p) => ({ kind: "playlist", k: "ta playlist", t: p.name, s: "", img: p.liked ? likedCover() : sp.pickImage(p.images, 300), go: () => this.openPlaylist(p), lbl: "ouvrir", play: () => this.a.playContext(p.liked ? `spotify:user:${this.lib.userId}:collection` : p.uri, p.name), word: p.liked ? "♥" : p.name });
    const son = (t) => ({ kind: "album", k: "titre", t: t.name, s: `${t.artists}${t.album?.name ? " · " + t.album.name : ""}`, img: sp.pickImage(t.album?.images, 300), go: () => playTrack(t), lbl: "|&gt; lire" });
    let best;
    const topSong = ts.length && rank(ts[0].name) === 0;
    if (pls.length && norm(pls[0].name) === q) best = pla(pls[0]);
    else if (ars.length && rank(ars[0].name) === 0 && !(topSong && norm(ts[0].name) === q)) best = art(ars[0]);
    else if (als.length && rank(als[0].name) === 0 && !topSong) best = alb(als[0]);
    else if (ts.length) best = son(ts[0]);
    else if (als.length) best = alb(als[0]);
    else if (ars.length) best = art(ars[0]);
    else best = pla(pls[0]);
    this.bestAct = () => {
      this.rememberSearch(raw);
      best.go();
    };

    const p = el("div", "page results");
    p.append(el("div", "sq", `<span>« <b>${esc(raw)}</b> » · ${count} résultat${count > 1 ? "s" : ""}</span><span class="skeys"><b>↑↓</b> choisir · <b>entrée</b> lancer · <b>ctrl+entrée</b> mettre dans la file</span>`));
    const g = el("div", `hero sgrid ${best.kind === "artist" ? "artist" : ""}`);
    g.innerHTML = `<canvas class="hcv"></canvas><div class="best" tabindex="-1"><div class="hslot"></div><div class="kind">// ${esc(best.k.toUpperCase())}</div><div class="bt glow">${esc(best.t)}</div><div class="sub">${esc(best.s)}</div><div class="acts"><button class="btn pri go">${best.lbl}</button>${best.play ? '<button class="btn pl" title="Lancer tout de suite">|&gt;</button>' : ""}</div></div><div class="htx"></div>`;
    const bx = g.querySelector(".best");
    bx.onclick = (e) => {
      if (e.target.closest(".pl")) {
        this.rememberSearch(raw);
        best.play();
      } else this.bestAct();
    };
    const tl = g.querySelector(".htx");
    const nav = [[bx]];
    if (ts.length) {
      ts.slice(0, 7).forEach((t, i) => {
        const r = this.trackRow(t, i, () => playTrack(t), true);
        r.style.setProperty("--i", i);
        tl.append(r);
        nav.push([r]);
      });
    } else tl.append(el("div", "none", "aucun titre."));
    p.append(g);
    const shelf = (title, note, cards) => {
      cards.forEach((k) => k.addEventListener("click", () => this.rememberSearch(raw), true));
      nav.push(cards);
      p.append(this.shelf(title, note, cards));
    };
    if (pls.length) shelf("tes playlists", "", pls.map((x) => this.playlistCard(x)));
    if (ars.length) shelf("artistes", "", ars.map((a) => this.artistCard(a)));
    if (als.length) shelf("albums", "", als.map((al) => this.albumCard(al)));
    const same = !!best.img && this.scene?.url === best.img && !!this.scene.rebind && this.scene.kind === best.kind; // même meilleur résultat : la scène continue sans se reformer
    if (same) {
      g.querySelector(".hcv").replaceWith(this.scene.cv);
      this.scene.rebind(g.querySelector(".hslot"), g.querySelector(".htx"));
    }
    v.replaceChildren(p);
    if (same) this.tintPage(p, this.scene.tint);
    else if (best.img) {
      this.setScene(p, g, { url: best.img, kind: best.kind, word: best.word ?? best.t });
    } else {
      g.classList.add("noimg");
      if (this.scene) this.clearScene();
    }
    this.nav = { rows: nav, r: -1, c: 0 };
    v.scrollTop = back ?? 0;
    this.markRows();
  };

  /** Choisir un résultat au clavier : haut/bas de ligne en ligne, gauche/droite dans une rangée de cartes. */
  P.navMove = function (dr, dc) {
    const n = this.nav;
    if (!n?.rows.length) return false;
    if (dc && !(n.r >= 0 && n.rows[n.r].length > 1)) return false;
    this.sr.querySelectorAll(".sel").forEach((x) => x.classList.remove("sel"));
    n.r = Math.max(-1, Math.min(n.rows.length - 1, n.r + dr));
    if (dr) n.c = 0;
    if (n.r < 0) {
      this.$("vSearch").scrollTo({ top: 0, behavior: "smooth" });
      return true;
    }
    const row = n.rows[n.r];
    n.c = Math.max(0, Math.min(row.length - 1, n.c + dc));
    row[n.c].classList.add("sel");
    row[n.c].scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
    return true;
  };
  P.navEnter = function (queue) {
    const n = this.nav;
    const x = n && n.r >= 0 ? n.rows[n.r]?.[n.c] : null;
    if (!x?.isConnected) return false;
    if (queue && x._tr) this.a.addToQueue(x._tr);
    else x.click();
    return true;
  };
}
