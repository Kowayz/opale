// Page de recherche : meilleur résultat, titres, albums et artistes.

import * as sp from "./api.js";

const RECENT_KEY = "recentSearches";
const fmt = (ms = 0) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
const KINDS = { album: "Album", single: "Single", compilation: "Compilation" };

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

/** Bouton lecture rond qui apparaît au survol d'une carte. */
function playFab(onClick, title = "Lecture") {
  const b = h("button", "sr-fab", svgUse("i-play"));
  b.title = title;
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    onClick();
  });
  return b;
}

const norm = (s) => (s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();

export class SearchPage {
  /** handlers = { onPlayTrack, onQueue, onOpenAlbum, onPlayAlbum, onPlayArtist, onPickRecent, currentUri } */
  constructor(root, handlers) {
    this.root = root;
    this.h = handlers;
    this.seq = 0;
    this.q = "";
    this.best = null;
    root.innerHTML = `<button class="icon-btn sr-back" title="Retour (Échap)"><svg><use href="#i-back"/></svg></button><div class="sr-body"></div>`;
    this.body = root.querySelector(".sr-body");
    root.querySelector(".sr-back").addEventListener("click", () => this.close());
  }

  get isOpen() {
    return !this.root.hidden;
  }

  open() {
    if (this.isOpen) return;
    this.root.hidden = false;
    document.body.classList.add("search-open");
    this.root.classList.remove("enter");
    void this.root.offsetWidth;
    this.root.classList.add("enter");
    if (!this.q) this.renderEmpty();
  }

  close() {
    this.root.hidden = true;
    document.body.classList.remove("search-open");
  }

  async search(q) {
    q = q.trim();
    this.q = q;
    const id = ++this.seq;
    if (!q) {
      this.best = null;
      return this.renderEmpty();
    }
    this.root.classList.add("loading");
    if (!this.body.querySelector(".sr-top")) this.renderSkeleton();
    try {
      const r = await sp.search(q);
      if (id !== this.seq) return;
      this.render(r, q);
      this.root.scrollTop = 0;
    } catch (e) {
      if (id !== this.seq) return;
      this.best = null; // Entrée ne doit pas lancer le résultat d'une recherche précédente
      this.renderMessage(`La recherche n'a pas marché : ${e.message}`);
    } finally {
      if (id === this.seq) this.root.classList.remove("loading");
    }
  }

  // ---------- Historique ----------

  recent() {
    try {
      return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    } catch {
      return [];
    }
  }

  remember(q = this.q) {
    if (!q) return;
    const list = [q, ...this.recent().filter((x) => norm(x) !== norm(q))].slice(0, 6);
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  }

  // ---------- États simples ----------

  renderEmpty() {
    if (this.h.forYou) return this.renderForYou();
    const recent = this.recent();
    const box = h("div", "sr-empty",
      h("div", "sr-empty-icon", svgUse("i-search")),
      h("h2", "sr-empty-title", "Qu'est-ce qu'on écoute ?"),
      h("p", "sr-empty-sub", "Cherche un titre, un album ou un artiste."),
    );
    if (recent.length) {
      const chips = h("div", "sr-chips");
      for (const q of recent) {
        const c = h("button", "sr-chip", q);
        c.addEventListener("click", () => this.h.onPickRecent(q));
        chips.append(c);
      }
      const clear = h("button", "sr-chip-clear", "Effacer");
      clear.addEventListener("click", () => {
        localStorage.removeItem(RECENT_KEY);
        this.renderEmpty();
      });
      box.append(h("div", "sr-recent", h("div", "sr-label", "Recherches récentes", clear), chips));
    }
    this.body.replaceChildren(box);
  }

  /** Page vide : bonjour, recherches récentes, puis les recommandations (voir foryou.js). */
  renderForYou() {
    const recent = this.recent();
    const head = h("div", "fy-hello",
      h("h1", "fy-hello-title", this.h.greeting?.() ?? "Qu'est-ce qu'on écoute ?"),
      h("p", "fy-hello-sub", "Cherche un titre, un album ou un artiste… ou laisse-toi tenter."),
    );
    if (recent.length) {
      const chips = h("div", "sr-chips fy-chips");
      for (const q of recent) {
        const c = h("button", "sr-chip", svgUse("i-history", "sr-chip-ico"), q);
        c.addEventListener("click", () => this.h.onPickRecent(q));
        chips.append(c);
      }
      const clear = h("button", "sr-chip-clear", "Effacer");
      clear.addEventListener("click", () => {
        localStorage.removeItem(RECENT_KEY);
        chips.remove();
        clear.remove();
      });
      chips.append(clear);
      head.append(chips);
    }
    const box = h("div", "fy-box");
    this.body.replaceChildren(h("div", "fy", head, box));
    this.h.forYou.render(box);
  }

  renderMessage(text) {
    this.body.replaceChildren(h("div", "sr-empty", h("p", "sr-empty-sub", text)));
  }

  renderSkeleton() {
    const rows = h("div", "sr-skel-rows");
    for (let i = 0; i < 4; i++) rows.append(h("div", "sr-skel sr-skel-row"));
    this.body.replaceChildren(
      h("div", "sr-top",
        h("section", "", h("h2", "sr-h", "Meilleur résultat"), h("div", "sr-skel sr-skel-best")),
        h("section", "", h("h2", "sr-h", "Titres"), rows)),
    );
  }

  // ---------- Résultats ----------

  pickBest(q, tracks, albums, artists) {
    const n = norm(q);
    const artist = artists.find((a) => norm(a.name) === n);
    if (artist) return { kind: "artist", item: artist };
    const album = albums.find((a) => norm(a.name) === n);
    if (album) return { kind: "album", item: album };
    if (tracks[0]) return { kind: "track", item: tracks[0] };
    if (artists[0]) return { kind: "artist", item: artists[0] };
    if (albums[0]) return { kind: "album", item: albums[0] };
    return null;
  }

  /** Lance le meilleur résultat (touche Entrée). */
  playBest() {
    const b = this.best;
    if (!b) return;
    this.remember();
    if (b.kind === "track") this.h.onPlayTrack(b.item);
    else if (b.kind === "album") this.h.onPlayAlbum(b.item.uri, b.item.name);
    else this.h.onPlayArtist(b.item);
  }

  render(r, q) {
    const tracks = (r?.tracks?.items ?? []).filter(Boolean);
    const albums = (r?.albums?.items ?? []).filter(Boolean);
    const artists = (r?.artists?.items ?? []).filter(Boolean);
    if (!tracks.length && !albums.length && !artists.length) {
      this.best = null;
      return this.renderMessage(`Aucun résultat pour « ${q} ».`);
    }
    this.best = this.pickBest(q, tracks, albums, artists);

    const top = h("div", "sr-top");
    if (this.best) top.append(h("section", "sr-best-wrap", h("h2", "sr-h", "Meilleur résultat"), this.bestCard(this.best)));
    if (tracks.length) {
      const list = h("ol", "sr-tracks");
      tracks.slice(0, 5).forEach((t, i) => list.append(h("li", "", this.trackRow(t, i))));
      top.append(h("section", "sr-tracks-wrap", h("h2", "sr-h", "Titres"), list));
    }
    const parts = [top];

    if (albums.length) {
      const grid = h("div", "sr-grid");
      albums.forEach((a, i) => grid.append(this.albumCard(a, i)));
      parts.push(h("section", "sr-section", h("h2", "sr-h", "Albums et singles"), grid));
    }
    if (artists.length) {
      const grid = h("div", "sr-grid sr-artists");
      artists.forEach((a, i) => grid.append(this.artistCard(a, i)));
      parts.push(h("section", "sr-section", h("h2", "sr-h", "Artistes"), grid));
    }
    this.body.replaceChildren(...parts);
    this.highlight(this.h.currentUri());
  }

  bestCard({ kind, item }) {
    const isArtist = kind === "artist";
    const images = kind === "track" ? item.album?.images : item.images;
    const pill = kind === "artist" ? "Artiste" : kind === "album" ? KINDS[item.album_type] ?? "Album" : "Titre";
    const by = isArtist ? "" : (item.artists ?? []).map((a) => a.name).join(", ");
    const card = h("div", `sr-best${isArtist ? " artist" : ""}`,
      img(sp.pickImage(images, 300), "sr-best-img"),
      h("div", "sr-best-name", item.name),
      h("div", "sr-best-sub", h("span", "sr-pill", pill), by),
    );
    const play = () => {
      this.remember();
      if (kind === "track") this.h.onPlayTrack(item);
      else if (kind === "album") this.h.onPlayAlbum(item.uri, item.name);
      else this.h.onPlayArtist(item);
    };
    card.append(playFab(play));
    card.addEventListener("click", () => {
      this.remember();
      if (kind === "album") this.h.onOpenAlbum(item.uri);
      else play();
    });
    return card;
  }

  trackRow(t, i) {
    const cover = h("span", "sr-t-cover", img(sp.pickImage(t.album?.images, 64), ""), svgUse("i-play", "sr-t-play"));
    const eq = h("span", "eq", h("i"), h("i"), h("i"));
    const sub = h("span", "sr-t-sub");
    if (t.explicit) sub.append(h("span", "al-e", "E"));
    sub.append((t.artists ?? []).map((a) => a.name).join(", "));
    const add = h("button", "icon-btn sr-t-add", svgUse("i-queue-add"));
    add.title = "Ajouter à la file d'attente";
    add.addEventListener("click", (e) => {
      e.stopPropagation();
      this.remember();
      this.h.onQueue(t);
    });
    const row = h("div", "sr-t enter",
      cover,
      h("span", "sr-t-txt", h("span", "sr-t-name", t.name), sub),
      eq,
      h("span", "sr-t-dur", fmt(t.duration_ms)),
      add,
    );
    row.dataset.uri = t.uri;
    row.style.animationDelay = `${60 + i * 35}ms`;
    row.tabIndex = 0;
    row.addEventListener("click", () => {
      this.remember();
      this.h.onPlayTrack(t);
    });
    row.addEventListener("keydown", (e) => e.key === "Enter" && row.click());
    return row;
  }

  albumCard(a, i) {
    const year = a.release_date?.slice(0, 4);
    const card = h("div", "sr-card enter",
      h("div", "sr-card-art", img(sp.pickImage(a.images, 300), ""), playFab(() => {
        this.remember();
        this.h.onPlayAlbum(a.uri, a.name);
      }, "Lire l'album")),
      h("div", "sr-card-name", a.name),
      h("div", "sr-card-sub", [year, KINDS[a.album_type] ?? "Album"].filter(Boolean).join(" · ")),
    );
    card.title = `${a.name} — ${(a.artists ?? []).map((x) => x.name).join(", ")}`;
    card.style.animationDelay = `${120 + i * 30}ms`;
    card.addEventListener("click", () => {
      this.remember();
      this.h.onOpenAlbum(a.uri);
    });
    return card;
  }

  artistCard(a, i) {
    const pic = sp.pickImage(a.images, 300);
    const card = h("div", "sr-card artist enter",
      h("div", "sr-card-art", pic ? img(pic, "") : h("span", "sr-noimg", svgUse("i-note")), playFab(() => {
        this.remember();
        this.h.onPlayArtist(a);
      }, `Écouter ${a.name}`)),
      h("div", "sr-card-name", a.name),
      h("div", "sr-card-sub", "Artiste"),
    );
    card.style.animationDelay = `${160 + i * 30}ms`;
    // Clic : page de l'artiste (le bouton lecture, lui, lance ses titres).
    card.addEventListener("click", () => {
      this.remember();
      if (this.h.onOpenArtist) this.h.onOpenArtist(a);
      else this.h.onPlayArtist(a);
    });
    return card;
  }

  /** Met en avant le titre en cours dans les résultats. */
  highlight(uri) {
    for (const r of this.root.querySelectorAll(".sr-t")) r.classList.toggle("current", !!uri && r.dataset.uri === uri);
  }
}
