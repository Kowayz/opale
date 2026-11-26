// Page « collection » : un album / single, une playlist ou tes Titres likés.
// Grande pochette, infos, et la liste des titres. Les couleurs viennent de la pochette elle-même.

import * as sp from "./api.js";
import { coverColors } from "./theme.js";

const fmt = (ms = 0) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
const MAX_TRACKS = 1000; // au-delà, la page deviendrait lourde

function kindOf(a) {
  if (a.album_type === "compilation") return "Compilation";
  if (a.album_type === "single") return a.total_tracks >= 4 ? "EP" : "Single";
  return "Album";
}

function totalDuration(ms) {
  const m = Math.round(ms / 60000);
  return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min` : `${m} min`;
}

function releaseDate(a) {
  const d = new Date(a.release_date);
  if (Number.isNaN(d.getTime())) return a.release_date ?? "";
  if (a.release_date_precision === "day") return d.toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });
  if (a.release_date_precision === "month") return d.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  return String(d.getFullYear());
}

/** Les descriptions de playlist contiennent parfois du HTML (liens, entités) : on garde juste le texte. */
function plainText(html) {
  if (!html) return "";
  return new DOMParser().parseFromString(html, "text/html").body.textContent.trim();
}

function node(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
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

/** Un élément de playlist / de titres likés → le titre lui-même (l'API a changé de nom de champ selon les versions). */
const trackOf = (it) => it?.track ?? it?.item ?? null;
const playable = (t) => t && t.uri && !t.is_local;

export class AlbumPage {
  /** handlers = { onPlay(contextUri, trackUri?), onShuffle(contextUri), currentUri(), onOpenArtist(id), onOpenAlbum(uri) } */
  constructor(root, handlers) {
    this.root = root;
    this.h = handlers;
    this.key = null;
    this.coll = null;
    root.innerHTML = `
      <div class="al-hero">
        <div class="al-glow"></div>
        <button class="icon-btn al-back" title="Retour (Échap)"><svg><use href="#i-back"/></svg></button>
        <div class="al-cover-shell">
          <img class="al-cover" alt="" />
          <div class="al-liked" hidden><svg><use href="#i-heart"/></svg></div>
        </div>
        <div class="al-head">
          <p class="al-kind"></p>
          <h1 class="al-title"></h1>
          <p class="al-desc" hidden></p>
          <p class="al-meta"></p>
          <div class="al-actions">
            <button class="play-btn al-play" title="Lecture"><svg><use href="#i-play"/></svg></button>
            <button class="icon-btn al-shuffle" title="Lecture aléatoire"><svg><use href="#i-shuffle"/></svg></button>
          </div>
        </div>
      </div>
      <div class="al-list-head"><span>#</span><span>Titre</span><span>Durée</span></div>
      <ol class="al-tracks"></ol>
      <p class="al-more" hidden>Chargement des titres suivants…</p>
      <div class="al-extra" hidden></div>
      <p class="al-foot"></p>
      <div class="al-status" hidden></div>`;
    this.q = (sel) => root.querySelector(sel);
    this.q(".al-back").addEventListener("click", () => this.close());
    this.q(".al-play").addEventListener("click", () => this.coll && this.h.onPlay(this.coll.uri, this.coll.playFrom));
    this.q(".al-shuffle").addEventListener("click", () => this.coll && this.h.onShuffle(this.coll.uri));
  }

  get isOpen() {
    return !this.root.hidden;
  }

  open(id) {
    if (id) return this.show(`album:${id}`, (key) => this.loadAlbum(id, key));
  }

  openPlaylist(id) {
    if (id) return this.show(`playlist:${id}`, (key) => this.loadPlaylist(id, key));
  }

  openLiked(userId) {
    return this.show("liked", (key) => this.loadLiked(userId, key));
  }

  /** Page d'un titre : ses infos en grand, et l'album dont il est extrait (lui en surbrillance). */
  openTrack(id) {
    if (id) return this.show(`track:${id}`, (key) => this.loadTrack(id, key));
  }

  /** Page d'un artiste : ses titres populaires et ses albums / singles. */
  openArtist(id) {
    if (id) return this.show(`artist:${id}`, (key) => this.loadArtist(id, key));
  }

  async show(key, loader) {
    this.root.hidden = false;
    document.body.classList.add("album-open");
    this.root.scrollTop = 0;
    this.root.classList.remove("enter");
    void this.root.offsetWidth;
    this.root.classList.add("enter");
    if (key === this.key && this.coll) return this.highlight(this.h.currentUri());

    this.key = key;
    this.coll = null;
    this.root.classList.add("loading");
    this.status("");
    try {
      await loader(key);
    } catch (e) {
      if (this.key !== key) return;
      this.key = null;
      this.status(`Impossible d'ouvrir cette page : ${e.message}`);
    } finally {
      if (this.key === key || !this.key) this.root.classList.remove("loading");
    }
  }

  close() {
    this.root.hidden = true;
    document.body.classList.remove("album-open");
  }

  status(text) {
    const s = this.q(".al-status");
    s.textContent = text;
    s.hidden = !text;
  }

  // ---------- Chargement ----------

  async loadAlbum(id, key) {
    const a = await sp.album(id);
    const tracks = [...(a.tracks?.items ?? [])];
    while (tracks.length < (a.tracks?.total ?? 0)) {
      const page = await sp.albumTracks(id, tracks.length);
      if (!page?.items?.length) break;
      tracks.push(...page.items);
    }
    if (this.key !== key) return;
    const date = releaseDate(a);
    this.render({
      mode: "album",
      uri: a.uri,
      label: kindOf(a),
      name: a.name,
      images: a.images,
      artists: a.artists,
      extra: a.release_date?.slice(0, 4),
      total: tracks.length,
      albumArtists: new Set((a.artists ?? []).map((x) => x.id)),
      foot: `Sorti le ${date}${a.label ? ` · ${a.label}` : ""}${a.copyrights?.[0]?.text ? `\n${a.copyrights[0].text}` : ""}`,
    }, tracks);
  }

  async loadPlaylist(id, key) {
    const p = await sp.playlist(id);
    // Selon la version de l'API, la liste est dans « tracks » ou dans « items ».
    const paging = p.tracks && !Array.isArray(p.tracks) ? p.tracks : p.items && !Array.isArray(p.items) ? p.items : null;
    const first = (paging?.items ?? []).map(trackOf).filter(playable);
    const total = paging?.total ?? first.length;
    if (this.key !== key) return;
    this.render({
      mode: "playlist",
      uri: p.uri,
      label: p.collaborative ? "Playlist collaborative" : "Playlist",
      name: p.name,
      images: p.images,
      desc: plainText(p.description),
      lead: p.owner?.display_name ?? "",
      total,
      foot: "",
    }, first);
    // Les titres suivants arrivent par paquets, sans bloquer l'affichage.
    await this.loadMore(key, total, first.length, (offset) => sp.playlistItems(id, offset));
  }

  async loadTrack(id, key) {
    const t = await sp.track(id);
    const a = t.album ? await sp.album(t.album.id).catch(() => null) : null;
    if (this.key !== key) return;
    const tracks = (a?.tracks?.items ?? [t]).map((x) => ({ ...x, album: x.album ?? t.album }));
    this.render({
      mode: "album",
      uri: t.album?.uri ?? t.uri,
      playFrom: t.uri, // « Lecture » lance l'album à partir de ce titre
      label: "Titre",
      name: t.name,
      images: t.album?.images,
      artists: t.artists,
      albumLink: t.album,
      extra: t.album?.release_date?.slice(0, 4),
      total: tracks.length,
      listTitle: t.album ? `Extrait de « ${t.album.name} »` : "",
      foot: "",
    }, tracks);
  }

  async loadArtist(id, key) {
    const a = await sp.artist(id);
    const [top, releases] = await Promise.all([
      sp.artistTopTracks(id, a.name).catch(() => []),
      sp.artistReleases(id, a.name).catch(() => ({ albums: [], singles: [], latest: null })),
    ]);
    if (this.key !== key) return;
    const followers = a.followers?.total;
    const counts = [
      releases.albums.length && `${releases.albums.length} album${releases.albums.length > 1 ? "s" : ""}`,
      releases.singles.length && `${releases.singles.length} single${releases.singles.length > 1 ? "s" : ""}`,
    ].filter(Boolean);
    this.render({
      mode: "artist",
      uri: a.uri,
      label: "Artiste",
      name: a.name,
      images: a.images,
      lead: (a.genres ?? []).slice(0, 2).join(", ") || "Artiste",
      extra: [followers ? `${followers.toLocaleString("fr-FR")} abonnés` : "", ...counts].filter(Boolean).join(" · "),
      total: top.length,
      listTitle: "Titres populaires",
      foot: "",
    }, top);
    this.collapseTop(5);
    this.renderDiscography(releases);
  }

  /** Titres populaires : 5 affichés, un bouton pour voir les suivants. */
  collapseTop(n) {
    this.q(".al-toggle")?.remove();
    const rows = [...this.q(".al-tracks").children];
    if (rows.length <= n) return;
    rows.slice(n).forEach((li) => li.classList.add("collapsed"));
    const b = node("button", "al-toggle", "Afficher plus");
    b.addEventListener("click", () => {
      const open = b.classList.toggle("open");
      rows.slice(n).forEach((li, i) => {
        li.classList.toggle("collapsed", !open);
        if (open) li.style.animationDelay = `${i * 30}ms`;
      });
      b.textContent = open ? "Afficher moins" : "Afficher plus";
    });
    this.q(".al-tracks").after(b);
  }

  /** Discographie : dernière sortie mise en avant, puis albums et singles en rangées qui défilent. */
  renderDiscography({ albums, singles, latest }) {
    const box = this.q(".al-extra");
    box.replaceChildren();
    box.hidden = !latest;
    if (!latest) return;

    // Dernière sortie : une grande carte.
    const card = node("div", "al-latest enter");
    const art = node("img", "al-latest-art");
    art.alt = "";
    art.src = sp.pickImage(latest.images, 300);
    const txt = node("div", "al-latest-txt");
    const kind = latest.album_type === "single" ? (latest.total_tracks >= 4 ? "EP" : "Single") : "Album";
    txt.append(
      node("span", "al-latest-tag", "Dernière sortie"),
      node("b", "", latest.name),
      node("small", "", [kind, releaseDate(latest), latest.total_tracks ? `${latest.total_tracks} titre${latest.total_tracks > 1 ? "s" : ""}` : ""].filter(Boolean).join(" · ")),
    );
    card.append(art, txt, this.fab(() => this.h.onPlay(latest.uri), `Écouter « ${latest.name} »`));
    card.addEventListener("click", () => this.h.onOpenAlbum?.(latest.uri));
    box.append(card);

    // Les rangées (sans répéter la dernière sortie si c'est la seule de sa catégorie).
    if (albums.length) box.append(this.shelf("Albums", albums));
    if (singles.length) box.append(this.shelf("Singles et EP", singles));
  }

  /** Bouton lecture rond qui apparaît au survol d'une carte. */
  fab(onClick, title) {
    const b = node("button", "sr-fab");
    b.title = title;
    b.append(svgUse("i-play"));
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick();
    });
    return b;
  }

  /** Rangée horizontale de pochettes, avec flèches pour défiler. */
  shelf(title, items) {
    const sec = node("section", "al-shelf-sec");
    const head = node("div", "al-shelf-head");
    const prev = node("button", "icon-btn al-shelf-nav");
    const next = node("button", "icon-btn al-shelf-nav");
    prev.title = "Précédents";
    next.title = "Suivants";
    prev.append(svgUse("i-back"));
    next.append(svgUse("i-back"));
    next.classList.add("next");
    head.append(node("h2", "sr-h", title), node("span", "al-shelf-count", String(items.length)), node("span", "al-shelf-fill"), prev, next);
    const row = node("div", "al-shelf");
    items.forEach((al, i) => {
      const card = node("div", "sr-card enter");
      card.style.animationDelay = `${120 + Math.min(i, 8) * 35}ms`;
      const artBox = node("div", "sr-card-art");
      const img = node("img");
      img.alt = "";
      img.loading = "lazy";
      img.src = sp.pickImage(al.images, 300);
      artBox.append(img, this.fab(() => this.h.onPlay(al.uri), `Écouter « ${al.name} »`));
      card.append(artBox, node("div", "sr-card-name", al.name), node("div", "sr-card-sub", al.release_date?.slice(0, 4) ?? ""));
      card.title = al.name;
      card.addEventListener("click", () => this.h.onOpenAlbum?.(al.uri));
      row.append(card);
    });
    const step = () => Math.max(200, row.clientWidth * 0.8);
    prev.addEventListener("click", () => row.scrollBy({ left: -step(), behavior: "smooth" }));
    next.addEventListener("click", () => row.scrollBy({ left: step(), behavior: "smooth" }));
    // Flèches grisées quand on est au bout.
    const update = () => {
      prev.disabled = row.scrollLeft < 4;
      next.disabled = row.scrollLeft + row.clientWidth > row.scrollWidth - 4;
    };
    row.addEventListener("scroll", update, { passive: true });
    requestAnimationFrame(update);
    // Molette verticale = défilement horizontal, pour la souris classique.
    row.addEventListener("wheel", (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && row.scrollWidth > row.clientWidth) {
        const atEdge = (e.deltaY < 0 && row.scrollLeft <= 0) || (e.deltaY > 0 && row.scrollLeft + row.clientWidth >= row.scrollWidth - 1);
        if (!atEdge) {
          e.preventDefault();
          row.scrollBy({ left: e.deltaY });
        }
      }
    }, { passive: false });
    sec.append(head, row);
    return sec;
  }
  async loadLiked(userId, key) {
    const page = await sp.likedTracks(0);
    const first = (page?.items ?? []).map(trackOf).filter(playable);
    if (this.key !== key) return;
    this.render({
      mode: "liked",
      uri: `spotify:user:${userId}:collection`,
      label: "Playlist",
      name: "Titres likés",
      images: [],
      lead: "Tous les titres que tu as aimés",
      total: page?.total ?? first.length,
      foot: "",
    }, first);
    await this.loadMore(key, page?.total ?? 0, page?.items?.length ?? 0, (offset) => sp.likedTracks(offset));
  }

  async loadMore(key, total, offset, fetchPage) {
    const more = this.q(".al-more");
    while (offset < Math.min(total, MAX_TRACKS) && this.key === key) {
      more.hidden = false;
      const page = await fetchPage(offset).catch(() => null);
      if (!page?.items?.length || this.key !== key) break;
      offset += page.items.length;
      this.appendRows(page.items.map(trackOf).filter(playable));
    }
    if (this.key === key) {
      more.hidden = true;
      this.updateMeta();
    }
  }

  // ---------- Affichage ----------

  async render(c, tracks) {
    this.coll = c;
    c.tracks = [];
    const cover = sp.pickImage(c.images, 600);
    this.q(".al-cover").hidden = !cover;
    this.q(".al-liked").hidden = c.mode !== "liked";
    if (cover) this.q(".al-cover").src = cover;
    this.q(".al-kind").textContent = c.label;
    this.q(".al-title").textContent = c.name;
    const desc = this.q(".al-desc");
    desc.textContent = c.desc ?? "";
    desc.hidden = !c.desc;
    this.root.classList.toggle("thumbs", c.mode !== "album");
    this.root.classList.toggle("artist-mode", c.mode === "artist");
    this.q(".al-list-head span:nth-child(2)").textContent = c.listTitle || "Titre";
    this.q(".al-toggle")?.remove();
    if (c.mode !== "artist") {
      this.q(".al-extra").hidden = true;
      this.q(".al-extra").replaceChildren();
    }

    this.q(".al-tracks").replaceChildren();
    this.disc = 0;
    this.appendRows(tracks);
    this.updateMeta();
    this.q(".al-foot").textContent = c.foot;

    // Couleurs propres à cette pochette pour l'en-tête (Titres likés : couleurs de l'appli).
    const t = cover ? await coverColors(sp.pickImage(c.images, 250)) : null;
    if (this.coll !== c) return;
    for (const [k, v] of [["--al1", t?.c1], ["--al2", t?.c3], ["--al-accent", t?.accent]]) {
      if (v) this.root.style.setProperty(k, v);
      else this.root.style.removeProperty(k);
    }
  }

  updateMeta() {
    const c = this.coll;
    if (!c) return;
    const n = Math.max(c.total ?? 0, c.tracks.length);
    const dur = c.tracks.reduce((s, t) => s + (t.duration_ms ?? 0), 0);
    const parts = [c.extra, `${n} titre${n > 1 ? "s" : ""}`].filter(Boolean);
    const meta = this.q(".al-meta");
    meta.replaceChildren();
    // Artistes cliquables (→ page de l'artiste), sinon simple texte.
    if (c.artists?.length) {
      c.artists.forEach((ar, i) => {
        if (i) meta.append(", ");
        const link = node("button", "al-link", ar.name);
        link.addEventListener("click", () => this.h.onOpenArtist?.(ar.id));
        meta.append(link);
      });
    } else meta.append(node("b", "", c.lead ?? ""));
    if (c.albumLink) {
      meta.append(" · ");
      const link = node("button", "al-link al-link-soft", c.albumLink.name);
      link.addEventListener("click", () => this.h.onOpenAlbum?.(c.albumLink.uri));
      meta.append(link);
    }
    const tail = c.mode === "artist" ? [c.extra].filter(Boolean).join("") : `${parts.join(" · ")}${c.tracks.length >= n ? `, ${totalDuration(dur)}` : ""}`;
    if (tail) meta.append(` · ${tail}`);
  }

  appendRows(tracks) {
    const c = this.coll;
    if (!c) return;
    const list = this.q(".al-tracks");
    const multiDisc = c.mode === "album" && tracks.some((t) => t.disc_number > 1);
    const current = this.h.currentUri();
    for (const t of tracks) {
      const idx = c.tracks.length;
      c.tracks.push(t);
      if (multiDisc && t.disc_number !== this.disc) {
        this.disc = t.disc_number;
        list.append(node("li", "al-disc", `Disque ${this.disc}`));
      }
      const row = node("button", "al-row");
      row.dataset.uri = t.uri;
      if (t.uri === current) row.classList.add("current");
      if (c.playFrom && t.uri === c.playFrom) row.classList.add("focus"); // le titre de la page

      const num = node("span", "al-num");
      const eq = node("span", "eq");
      eq.append(node("i"), node("i"), node("i"));
      num.append(node("span", "n", String(c.mode === "album" ? t.track_number : idx + 1)), svgUse("i-play", "p"), eq);

      const txt = node("span", "al-txt");
      if (c.mode !== "album") {
        const img = node("img", "al-thumb");
        img.alt = "";
        img.loading = "lazy";
        img.decoding = "async";
        img.src = sp.pickImage(t.album?.images ?? t.images, 64);
        txt.append(img);
      }
      const words = node("span", "al-words");
      const sub = node("span", "al-a");
      if (t.explicit) sub.append(node("span", "al-e", "E"));
      // Chaque artiste est cliquable (→ sa page / sa discographie) ; le reste de la ligne lance le titre.
      if (t.artists?.length) {
        t.artists.forEach((ar, i) => {
          if (i) sub.append(", ");
          if (!ar.id) return sub.append(ar.name);
          const link = node("span", "al-artist", ar.name);
          link.title = `Voir la page de ${ar.name}`;
          link.addEventListener("click", (e) => {
            e.stopPropagation();
            this.h.onOpenArtist?.(ar.id);
          });
          sub.append(link);
        });
      } else sub.append(t.show?.name || "");
      if (c.albumArtists && (t.artists ?? []).some((x) => !c.albumArtists.has(x.id))) sub.classList.add("feat");
      words.append(node("span", "al-t", t.name), sub);
      txt.append(words);

      row.append(num, txt, node("span", "al-dur", fmt(t.duration_ms)));
      row.addEventListener("click", () => this.h.onPlay(c.uri, t.uri));
      if (idx < 16) {
        row.classList.add("enter");
        row.style.animationDelay = `${120 + idx * 22}ms`;
      }
      const li = node("li");
      li.append(row);
      list.append(li);
    }
  }

  /** Met en avant le titre en cours s'il fait partie de la page. */
  highlight(uri) {
    for (const r of this.root.querySelectorAll(".al-row")) r.classList.toggle("current", !!uri && r.dataset.uri === uri);
  }
}
