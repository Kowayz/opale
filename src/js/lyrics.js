// Paroles synchronisées, façon karaoké doux.
// Source : LRCLIB (lrclib.net), une base de paroles libre et gratuite, sans compte ni clé.

const API = "https://lrclib.net/api";
const LEAD_MS = 150; // affiche chaque ligne un poil en avance, ça paraît plus naturel
const cache = new Map();

const clamp = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

// ---------- Récupération ----------

function parseLrc(lrc) {
  const out = [];
  for (const raw of lrc.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d+(?:[.:]\d+)?)\]/g)];
    if (!stamps.length) continue;
    const text = raw.replace(/\[[^\]]*\]/g, "").trim();
    for (const m of stamps) out.push({ t: (Number(m[1]) * 60 + Number(m[2].replace(":", "."))) * 1000, text });
  }
  return out.sort((a, b) => a.t - b.t);
}

/** « Titre - Remastered 2011 (feat. X) » → « Titre » pour la recherche de secours. */
export function cleanTitle(name) {
  return name
    .replace(/\s*[-–]\s*(\d{4}\s*)?(remaster|live|radio edit|mono|stereo|version|edit|single).*$/i, "")
    .replace(/\s*[([](feat|ft|with)\.?\s[^)\]]*[)\]]/i, "")
    .trim();
}

async function get(path, query) {
  const url = new URL(API + path);
  for (const [k, v] of Object.entries(query)) if (v) url.searchParams.set(k, v);
  const res = await fetch(url);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`LRCLIB ${res.status}`);
  return res.json();
}

/** track = { id, name, artist, album, duration (ms) } */
export function fetchLyrics(track) {
  if (cache.has(track.id)) return cache.get(track.id);
  const job = (async () => {
    const dur = Math.round((track.duration ?? 0) / 1000);
    let hit = await get("/get", { track_name: track.name, artist_name: track.artist, album_name: track.album, duration: dur });
    if (!hit?.syncedLyrics && !hit?.instrumental) {
      const list = (await get("/search", { track_name: cleanTitle(track.name), artist_name: track.artist })) ?? [];
      // La version la plus proche en durée du morceau joué (même intro, mêmes couplets) : c'est elle qui sera calée.
      const gapOf = (r) => (dur ? Math.abs((r.duration ?? 0) - dur) : 0);
      const close = list.filter((r) => gapOf(r) <= 6).sort((a, b) => gapOf(a) - gapOf(b));
      hit = close.find((r) => r.syncedLyrics) ?? (hit?.plainLyrics ? hit : null) ?? close.find((r) => r.plainLyrics || r.instrumental) ?? null;
    }
    if (!hit) return { kind: "none" };
    if (hit.syncedLyrics) return { kind: "synced", lines: parseLrc(hit.syncedLyrics) };
    if (hit.instrumental) return { kind: "instrumental" };
    if (hit.plainLyrics) return { kind: "plain", lines: hit.plainLyrics.split(/\r?\n/) };
    return { kind: "none" };
  })();
  cache.set(track.id, job);
  job.catch(() => cache.delete(track.id));
  return job;
}


// ---------- Rythme du chant ----------
// Les paroles ne donnent que le début de chaque ligne : pour faire avancer le surlignage mot par mot au bon
// rythme, on mesure le débit du morceau lui-même (lettres par seconde entre deux débuts de ligne).

const letters = (s) => (s.match(/[\p{L}\p{N}]/gu) ?? []).length;

/** Débit du morceau en lettres par seconde (plutôt le rythme des lignes enchaînées que celui des pauses). */
export function deliveryRate(items) {
  const rates = [];
  for (const it of items) {
    if (it.gap || !it.text) continue;
    const secs = (it.end - it.t) / 1000;
    const n = letters(it.text);
    if (secs >= 0.8 && secs <= 7 && n >= 6) rates.push(n / secs);
  }
  if (rates.length < 3) return 13;
  rates.sort((a, b) => a - b);
  // 70e centile : les lignes suivies d'une pause font baisser la moyenne, on garde le rythme « chanté ».
  const r = rates[Math.min(rates.length - 1, Math.floor(rates.length * 0.7))];
  return Math.max(7, Math.min(32, r));
}

/** Durée réellement chantée d'une ligne : son nombre de lettres au débit du morceau, sans dépasser la ligne suivante. */
export function singDuration(it, cps) {
  const room = Math.max(300, it.end - it.t - 120);
  const sung = (letters(it.text) / cps) * 1000;
  return Math.min(room, Math.max(450, sung));
}
// ---------- Affichage ----------

export class LyricsView {
  /**
   * anchor() : hauteur (px, dans le panneau) où placer le milieu de la ligne chantée.
   * onAvailability(v) : null = recherche en cours, true = paroles trouvées, false = pas de paroles.
   * L'appli s'en sert pour revenir à la grande pochette quand un titre n'a pas de paroles.
   */
  constructor(root, { getPosition, onSeek, anchor, onAvailability }) {
    this.root = root;
    this.getPosition = getPosition;
    this.onSeek = onSeek;
    this.anchor = anchor;
    this.onAvailability = onAvailability ?? (() => {});
    this.list = Object.assign(document.createElement("div"), { className: "ly-track" });
    this.status = Object.assign(document.createElement("div"), { className: "ly-status" });
    // Le fondu haut/bas s'applique à cette zone ; le réglage de synchro reste au-dessus, bien net.
    this.viewport = Object.assign(document.createElement("div"), { className: "ly-viewport" });
    this.viewport.append(this.list, this.status);
    root.append(this.viewport, this.buildSync());
    this.offsets = (() => {
      try {
        return JSON.parse(localStorage.getItem("lyricsOffsets") || "{}");
      } catch {
        return {};
      }
    })();
    this.offset = 0;

    this.items = [];
    this.kind = null;
    this.active = -1;
    this.manual = 0;
    this.visible = false;
    this.want = null;
    this.loadedId = null;

    root.addEventListener("wheel", (e) => this.onWheel(e), { passive: true });
    new ResizeObserver(() => this.place(true)).observe(root);
    this.gen = 0; // numéro de la boucle d'animation en cours (une seule à la fois)
  }

  /** Petit réglage « − Synchro + » : décale les paroles de ¼ s, mémorisé pour chaque titre. */
  buildSync() {
    const box = Object.assign(document.createElement("div"), { className: "ly-sync", hidden: true });
    const minus = Object.assign(document.createElement("button"), { className: "ly-sync-btn", textContent: "−", title: "Paroles plus tôt" });
    const plus = Object.assign(document.createElement("button"), { className: "ly-sync-btn", textContent: "+", title: "Paroles plus tard" });
    this.syncLabel = Object.assign(document.createElement("button"), { className: "ly-sync-label", title: "Remettre la synchro d'origine" });
    minus.addEventListener("click", () => this.setOffset(this.offset + 250)); // en avance = on avance la position lue
    plus.addEventListener("click", () => this.setOffset(this.offset - 250));
    this.syncLabel.addEventListener("click", () => this.setOffset(0));
    box.append(minus, this.syncLabel, plus);
    this.syncBox = box;
    return box;
  }

  setOffset(ms, save = true) {
    this.offset = Math.max(-5000, Math.min(5000, ms));
    const s = -this.offset / 1000; // affiché comme un décalage des paroles : + = plus tard
    this.syncLabel.textContent = this.offset ? `${s > 0 ? "+" : "−"}${Math.abs(s).toLocaleString("fr-FR")} s` : "Synchro";
    this.syncBox.classList.toggle("shifted", !!this.offset);
    if (!save || !this.loadedId) return;
    if (this.offset) this.offsets[this.loadedId] = this.offset;
    else delete this.offsets[this.loadedId];
    localStorage.setItem("lyricsOffsets", JSON.stringify(this.offsets));
  }

  /** Mode paroles activé : on cherche les paroles de chaque titre (l'affichage est géré par l'appli). */  setVisible(on) {
    if (on === this.visible) return;
    this.visible = on;
    if (on) {
      this.load();
      this.place(true);
      const g = ++this.gen; // une nouvelle boucle remplace l'ancienne (évite les doublons si on bascule vite)
      requestAnimationFrame(() => this.loop(g));
    }
  }

  setTrack(track) {
    this.want = track;
    if (this.visible) this.load();
  }

  async load() {
    const t = this.want;
    if (!t?.id || t.id === this.loadedId) return;
    this.loadedId = t.id;
    this.setOffset(this.offsets[t.id] ?? 0, false);
    this.syncBox.hidden = true;
    this.kind = null;
    this.items = [];
    this.active = -1;
    this.list.replaceChildren();
    this.root.classList.remove("plain");
    this.showStatus("Recherche des paroles…", true);
    this.onAvailability(null);
    let res;
    try {
      res = await fetchLyrics(t);
    } catch {
      if (this.loadedId !== t.id) return;
      this.loadedId = null; // on réessaiera au prochain titre / à la prochaine ouverture
      this.showStatus("Impossible de récupérer les paroles. Vérifie ta connexion.");
      return this.onAvailability(false);
    }
    if (this.loadedId !== t.id) return;
    this.build(res, t);
    this.onAvailability(res.kind === "synced" || res.kind === "plain");
  }

  showStatus(text, busy = false) {
    this.status.textContent = text;
    this.status.hidden = !text;
    this.status.classList.toggle("busy", busy);
  }

  build(res, track) {
    if (res.kind === "none") return this.showStatus("Pas de paroles trouvées pour ce titre.");
    if (res.kind === "instrumental") return this.showStatus("♪  Morceau instrumental");
    this.showStatus("");
    this.kind = res.kind;
    this.syncBox.hidden = res.kind !== "synced"; // le réglage n'a de sens qu'avec des paroles minutées

    if (res.kind === "plain") {
      this.root.classList.add("plain");
      for (const line of res.lines) {
        this.list.append(Object.assign(document.createElement("p"), { className: "ly", textContent: line || " " }));
      }
      this.list.append(Object.assign(document.createElement("p"), { className: "ly-note", textContent: "Paroles non synchronisées pour ce titre." }));
      return;
    }

    // Lignes synchronisées, avec des « … » pendant les passages instrumentaux.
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
    // Débit propre à ce morceau (rap rapide ou ballade) : sert à faire avancer le surlignage au bon rythme.
    const cps = deliveryRate(items);

    for (const it of items) {
      const el = document.createElement(it.gap ? "div" : "p");
      el.className = it.gap ? "ly ly-gap" : "ly";
      if (it.gap) {
        it.dots = [0, 1, 2].map(() => el.appendChild(document.createElement("i")));
      } else {
        // Chaque mot s'illumine à son tour, au prorata de sa longueur.
        const words = it.text.split(/\s+/);
        const chars = words.reduce((n, w) => n + w.length + 1, 0);
        const singEnd = it.t + singDuration(it, cps);
        let acc = 0;
        it.words = words.map((w, k) => {
          const span = Object.assign(document.createElement("span"), { className: "ly-w", textContent: w });
          if (k) el.append(" ");
          el.append(span);
          const s = it.t + (acc / chars) * (singEnd - it.t);
          acc += w.length + 1;
          return { el: span, s, e: it.t + (acc / chars) * (singEnd - it.t), p: -1 };
        });
      }
      el.addEventListener("click", () => this.onSeek(it.t + 10));
      it.el = el;
      this.list.append(el);
    }
    this.items = items;
    this.active = -1;
    this.place(true);
  }

  loop(g) {
    if (!this.visible || g !== this.gen) return;
    // Paroles masquées (titre sans paroles) ou rien à animer : on vérifie juste de temps en temps.
    if (this.root.hidden || this.kind !== "synced" || !this.items.length) {
      setTimeout(() => requestAnimationFrame(() => this.loop(g)), 400);
      return;
    }
    requestAnimationFrame(() => this.loop(g));

    const pos = this.getPosition() + LEAD_MS + this.offset;
    let a = -1;
    for (let i = 0; i < this.items.length && this.items[i].t <= pos; i++) a = i;
    if (a !== this.active) {
      this.active = a;
      this.place();
    }
    const it = this.items[a];
    if (!it) return;
    if (it.gap) {
      const pr = clamp((pos - it.t) / Math.max(1, it.end - it.t - 400));
      it.dots.forEach((d, k) => d.style.setProperty("--p", clamp(pr * 3 - k).toFixed(3)));
    } else {
      for (const w of it.words) {
        const p = clamp((pos - w.s) / Math.max(1, w.e - w.s));
        if (Math.abs(p - w.p) < 0.004) continue;
        w.p = p;
        w.el.style.setProperty("--p", p.toFixed(3));
      }
    }
  }

  /** Aligne la ligne active vers le haut du panneau ; les lignes suivantes suivent en cascade. */
  place(instant = false) {
    if (this.kind !== "synced" || !this.items.length) return;
    const H = this.root.clientHeight;
    if (!H) return;
    const target = this.items[Math.max(this.active, 0)].el;
    const a = this.anchor?.();
    const at = a > H * 0.2 && a < H * 0.65 ? a : H * 0.36;
    const y = at - (target.offsetTop + target.offsetHeight / 2) - this.manual;
    this.root.classList.toggle("instant", instant);
    this.items.forEach((it, i) => {
      const d = i - this.active;
      const s = it.el.style;
      it.el.classList.toggle("active", d === 0);
      it.el.classList.toggle("past", d < 0);
      it.el.classList.toggle("near", d !== 0 && Math.abs(d) <= 4);
      it.el.classList.toggle("far", d < -6 || d > 12);
      s.setProperty("--d", Math.min(Math.abs(d), 5));
      s.setProperty("--delay", instant || this.manual ? "0ms" : `${Math.max(0, Math.min(d + 1, 9)) * 45}ms`);
      s.setProperty("--y", `${y.toFixed(1)}px`);
    });
    if (instant) requestAnimationFrame(() => requestAnimationFrame(() => this.root.classList.remove("instant")));
  }

  // Molette : on peut parcourir les paroles, elles se recalent toutes seules après 2,5 s.
  onWheel(e) {
    if (this.kind !== "synced") return;
    const max = this.list.scrollHeight;
    this.manual = Math.max(-max, Math.min(max, this.manual + e.deltaY));
    this.root.classList.add("manual");
    this.place();
    clearTimeout(this.wheelTimer);
    this.wheelTimer = setTimeout(() => {
      this.manual = 0;
      this.root.classList.remove("manual");
      this.place();
    }, 2500);
  }
}
