// Thème ASCII — le confort du lecteur : barre de lecture qu'on tire (avec aperçu des paroles) et sa forme
// d'onde, volume au glisser, plein écran « ambiance », menu du clic droit, écran vide.

import * as sp from "./api.js";

const WAVES = "asciiWaves"; // titre → forme d'onde relevée pendant l'écoute (120 niveaux)
const WN = 120; // colonnes de la forme d'onde
const WMAX = 80; // titres gardés
const DIG = "0123456789abcdefghijklmnopqrstuvwxyz"; // un caractère par colonne : 0 = jamais entendu, z = au plus fort
const AMBIENT_MS = 3500;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** `u` = petits outils de ascii.js (el, esc, fmt, idOf, loadImg, T). */
export function installPlay(Theme, u) {
  const { el, esc, fmt, idOf } = u;
  const P = Theme.prototype;

  // ───────────────────────── forme d'onde ─────────────────────────
  // Quand « son réel » est actif, Opale entend le niveau de la musique : il pousse le long de la barre de
  // lecture, comme de l'herbe. Au passage suivant, la forme entière du titre est déjà là.

  P.waveLoad = function () {
    if (this.waves) return this.waves;
    try {
      this.waves = new Map(JSON.parse(localStorage.getItem(WAVES) || "[]"));
    } catch {
      this.waves = new Map();
    }
    return this.waves;
  };

  P.waveOf = function (id) {
    if (this.wave?.id === id) return this.wave;
    this.waveSave();
    const known = this.waveLoad().get(id) ?? "";
    const lv = new Float32Array(WN);
    for (let i = 0; i < WN; i++) lv[i] = Math.max(0, DIG.indexOf(known[i] ?? "0")) / 35;
    this.wave = { id, lv, dirty: false, at: -1 };
    return this.wave;
  };

  P.waveSave = function () {
    const w = this.wave;
    if (!w?.dirty || !w.id) return;
    w.dirty = false;
    const m = this.waveLoad();
    m.delete(w.id);
    m.set(w.id, Array.from(w.lv, (v) => DIG[Math.round(clamp(v, 0, 1) * 35)]).join(""));
    while (m.size > WMAX) m.delete(m.keys().next().value);
    try {
      localStorage.setItem(WAVES, JSON.stringify([...m]));
    } catch {}
  };

  /** Relève le niveau à l'endroit où en est la lecture (dix fois par seconde). */
  P.waveListen = function (pos, d) {
    const id = this.cur?.id ?? this.cur?.uri;
    if (!id || !d) return;
    const w = this.waveOf(id);
    const l = this.paused ? -1 : this.eng.level();
    if (l >= 0) {
      const i = clamp(Math.floor((pos / d) * WN), 0, WN - 1);
      if (i !== w.at) {
        w.at = i;
        w.sum = 0;
        w.n = 0;
      }
      w.sum += l;
      w.n++;
      w.lv[i] = Math.max(1 / 35, w.sum / w.n);
      w.dirty = true;
      this.waveNew = true;
    }
  };

  P.drawWave = function (pos, d) {
    const cv = this.$("wave");
    const w = this.wave;
    const W = cv.clientWidth;
    const H = cv.clientHeight;
    if (!W || !H) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cell = Math.max(5, Math.floor(W / WN));
    const n = Math.floor(W / cell);
    const at = d ? Math.floor((pos / d) * n) : 0;
    const key = `${w?.id}|${W}|${at}|${this.eng.accent()}`;
    if (key === this.waveKey && !this.waveNew) return;
    this.waveKey = key;
    this.waveNew = false;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
    }
    const g = cv.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    if (!w) return;
    // échelle propre au titre : le passage le plus fort touche le haut, quel que soit le volume
    const sorted = Array.from(w.lv).filter((v) => v > 0).sort((a, b) => a - b);
    if (sorted.length < 2) return;
    const hi = sorted[Math.floor(sorted.length * 0.97)] || 1;
    const lo = sorted[Math.floor(sorted.length * 0.05)] * 0.8;
    const acc = this.eng.accent().join(",");
    const step = 3;
    const max = Math.floor(H / step);
    for (let c = 0; c < n; c++) {
      const v = w.lv[Math.min(WN - 1, Math.floor(((c + 0.5) / n) * WN))];
      if (!v) continue;
      const h = Math.max(1, Math.round(clamp((v - lo) / Math.max(0.02, hi - lo), 0, 1) * max));
      const past = c <= at;
      for (let k = 0; k < h; k++) {
        g.fillStyle = past ? (at - c < 2 ? `rgba(255,255,255,${0.95 - k * 0.06})` : `rgba(${acc},${0.95 - (k / max) * 0.5})`) : `rgba(233,228,245,${0.2 - (k / max) * 0.1})`;
        g.fillRect(c * cell, H - (k + 1) * step + 1, cell - 2, step - 1);
      }
    }
  };

  // ───────────────────────── barre de lecture ─────────────────────────

  P.wireSeek = function () {
    const bar = this.$("track");
    const tip = this.$("stip");
    let drag = false;
    const at = (e) => {
      const r = bar.getBoundingClientRect();
      return { f: clamp((e.clientX - r.left) / r.width, 0, 1), r };
    };
    const show = (e) => {
      const d = this.state?.duration;
      if (!d) return;
      const { f, r } = at(e);
      const ms = f * d;
      // la parole chantée à cet endroit
      let line = "";
      if (this.ly.kind === "synced") {
        const p = ms + (this.lyOffset || 0);
        for (const it of this.ly.items) if (it.t <= p) line = it.gap ? "···" : it.text;
          else break;
      }
      tip.innerHTML = `<b>${fmt(ms)}</b>${line ? ` <span>${esc(line)}</span>` : ""}`;
      tip.classList.add("on");
      const w = tip.offsetWidth;
      tip.style.left = `${clamp(r.left + f * r.width - w / 2, 10, innerWidth - w - 10)}px`;
      tip.style.setProperty("--x", `${r.left + f * r.width - clamp(r.left + f * r.width - w / 2, 10, innerWidth - w - 10)}px`);
      if (drag) this.seekAt = ms; // la barre suit la main ; la lecture ne saute qu'au relâchement
    };
    bar.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !this.state?.duration) return;
      drag = true;
      bar.setPointerCapture(e.pointerId);
      this.root.classList.add("seeking");
      show(e);
      this.tick();
    });
    bar.addEventListener("pointermove", (e) => {
      show(e);
      if (drag) this.tick();
    });
    const stop = (go) => (e) => {
      if (!drag) return;
      drag = false;
      const ms = this.seekAt;
      this.seekAt = null;
      this.root.classList.remove("seeking");
      if (go && ms != null) this.a.seek(ms);
      this.tick();
      if (!bar.matches(":hover")) tip.classList.remove("on");
    };
    bar.addEventListener("pointerup", stop(true));
    bar.addEventListener("pointercancel", stop(false));
    bar.addEventListener("pointerleave", () => !drag && tip.classList.remove("on"));
  };

  // ───────────────────────── volume ─────────────────────────

  P.wireVolume = function () {
    const v = this.$("vol");
    const set = (e) => {
      const cells = v.querySelectorAll("i");
      if (!cells.length) return;
      const a = cells[0].getBoundingClientRect().left;
      const b = cells[cells.length - 1].getBoundingClientRect().right;
      this.a.setVolume(clamp(Math.round(((e.clientX - a) / (b - a)) * 20) * 5, 0, 100));
    };
    v.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      if (e.target.closest?.(".vm")) {
        // « vol » coupe le son, un second clic le remet comme avant
        if (this.vol > 0) this.volBack = this.vol;
        this.a.setVolume(this.vol > 0 ? 0 : this.volBack || 50);
        return;
      }
      v.setPointerCapture(e.pointerId);
      this.volDrag = true;
      set(e);
    });
    v.addEventListener("pointermove", (e) => this.volDrag && set(e));
    for (const ev of ["pointerup", "pointercancel"]) v.addEventListener(ev, () => (this.volDrag = false));
    v.onwheel = (e) => {
      e.preventDefault();
      this.nudgeVolume(e.deltaY < 0 ? 5 : -5);
    };
  };
  P.nudgeVolume = function (by) {
    this.a.setVolume(clamp(Math.round(this.vol / 5) * 5 + by, 0, 100));
  };

  // ───────────────────────── plein écran « ambiance » ─────────────────────────
  // F, F11 ou double-clic sur la pochette. Dès que la souris ne bouge plus, tout s'efface : il reste la
  // scène, la pochette, le titre et les paroles, avec la barre de lecture. Un mouvement fait tout revenir.

  P.toggleFull = function () {
    this.a.fullscreen?.toggle();
  };
  P.onFullscreen = function (on) {
    if (!this.built) return;
    this.full = on;
    this.root.classList.toggle("full", on);
    if (on && this.view !== "play") this.show("play");
    this.wake();
    this.renderMenuState();
  };
  P.wake = function () {
    clearTimeout(this.ambT);
    this.root.classList.remove("amb");
    if (!this.full || !this.active) return;
    this.ambT = setTimeout(() => {
      const busy = this.view !== "play" || this.pickEl || this.menuEl || this.paused || this.$("thw").classList.contains("open") || this.$("dlg").classList.contains("on") || this.sr.querySelector(".dock:hover,.side:hover,.bar:hover");
      if (busy) this.wake();
      else this.root.classList.add("amb");
    }, AMBIENT_MS);
  };
  P.wireFull = function () {
    let last = null;
    addEventListener("pointermove", (e) => {
      if (!this.full) return;
      // un effleurement de la souris ne réveille pas tout
      if (last && this.root.classList.contains("amb") && Math.hypot(e.screenX - last[0], e.screenY - last[1]) < 12) return;
      last = [e.screenX, e.screenY];
      this.wake();
    });
    for (const ev of ["pointerdown", "wheel", "keydown"]) addEventListener(ev, () => this.full && this.wake(), { passive: true });
    this.$("slot").ondblclick = () => this.toggleFull();
    this.$("slot").title = "Double-clic : plein écran · clic droit : plus";
  };

  // ───────────────────────── menu du clic droit ─────────────────────────

  P.closeMenuCtx = function () {
    this.menuEl?.remove();
    this.menuEl = null;
    removeEventListener("pointerdown", this.menuOutside, true);
  };

  /** Tout ce qu'on peut faire d'un titre. `at` = un point { x, y } ou le bouton cliqué. */
  P.openMenu = function (tr, at) {
    this.closeMenuCtx();
    this.closePicker?.();
    if (!tr?.uri) return;
    const box = el("div", "pick ctx");
    box.append(el("div", "pkt", `<b>${esc(tr.name)}</b>${tr.artists ? `<span>${esc(tr.artists)}</span>` : ""}`));
    const anchor = at.getBoundingClientRect ? at : { getBoundingClientRect: () => ({ left: at.x, right: at.x, top: at.y, bottom: at.y, height: 0 }) };
    const item = (sign, label, fn) => {
      const b = el("button", "cx", `<span class="cs0">${sign}</span><span>${label}</span>`);
      b.onclick = () => {
        this.closeMenuCtx();
        fn();
      };
      box.append(b);
    };
    const isCur = this.cur?.uri === tr.uri;
    if (!isCur) item("+", "ajouter à la file", () => this.a.addToQueue(tr));
    item("+", "ajouter à une playlist", () => this.openPicker(tr, anchor));
    const h = this.a.forYou?.h;
    const lead = tr.artistList?.[0];
    if (h?.onStartRadarFrom && lead?.name) {
      item("•", "radar dans cet esprit", async () => {
        await h.onStartRadarFrom({ type: "track", name: tr.name, tracks: [tr] });
        this.show("play");
      });
    }
    box.append(el("div", "cxs"));
    if (tr.album?.uri) item("->", "voir l'album", () => this.openAlbumOf(tr));
    (tr.artistList ?? []).filter((a) => a.uri).slice(0, 3).forEach((a) => item("->", `voir ${esc(a.name)}`, () => this.openArtist(a)));
    if (/^spotify:track:/.test(tr.uri)) {
      item("#", "copier le lien", async () => {
        try {
          await navigator.clipboard.writeText(`https://open.spotify.com/track/${idOf(tr.uri)}`);
          this.notice(`<span class="acc">[ok]</span> lien copié`, 2200);
        } catch {
          this.notice(`<span class="hot">[err]</span> pas pu copier le lien`, 3000);
        }
      });
    }
    this.root.append(box);
    this.menuEl = box;
    const a = anchor.getBoundingClientRect();
    const w = box.offsetWidth;
    const hh = box.offsetHeight;
    box.style.left = `${clamp(at.getBoundingClientRect ? a.right - w : a.left, 10, innerWidth - w - 10)}px`;
    box.style.top = `${a.bottom + 4 + hh < innerHeight - 10 ? a.bottom + 4 : Math.max(50, a.top - hh - 4)}px`;
    box.classList.add("on");
    this.menuOutside = (e) => !e.composedPath().includes(box) && this.closeMenuCtx();
    addEventListener("pointerdown", this.menuOutside, true);
  };

  P.wireMenuCtx = function () {
    const open = (e) => {
      e.preventDefault();
      if (this.cur) this.openMenu(this.cur, { x: e.clientX, y: e.clientY });
    };
    for (const id of ["slot", "title", "log"]) this.$(id).oncontextmenu = open;
    this.root.addEventListener("wheel", () => this.menuEl && this.closeMenuCtx(), { passive: true });
  };

  // ───────────────────────── rien en lecture ─────────────────────────

  /** Au lancement, le décor est déjà là : la dernière pochette écoutée, sinon une opale dessinée. */
  P.idleCover = function () {
    if (this.eng.source() || this.curCover) return;
    const last = localStorage.getItem("lastCover");
    if (last) {
      this.curCover = last;
      this.eng.setCover(last);
      return;
    }
    const c = document.createElement("canvas");
    c.width = c.height = 420;
    const g = c.getContext("2d");
    g.fillStyle = "#07040d";
    g.fillRect(0, 0, 420, 420);
    g.save();
    g.beginPath();
    g.arc(210, 210, 158, 0, 7);
    g.clip();
    const base = g.createRadialGradient(150, 130, 10, 210, 210, 175);
    base.addColorStop(0, "#fdf6ff");
    base.addColorStop(0.35, "#b79bff");
    base.addColorStop(1, "#241056");
    g.fillStyle = base;
    g.fillRect(0, 0, 420, 420);
    g.globalCompositeOperation = "screen";
    for (const [x, y, r, col] of [[270, 170, 95, "#22d3ee"], [165, 285, 110, "#ff5fc4"], [290, 290, 80, "#ffb35c"], [120, 180, 70, "#6ee7b7"], [225, 215, 60, "#8b5cf6"]]) {
      const b = g.createRadialGradient(x, y, 0, x, y, r);
      b.addColorStop(0, col);
      b.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = b;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    g.restore();
    this.eng.setCover(c);
  };

  /** Démarrage : la dernière pochette vit déjà au centre, avec une phrase dessous. `null` = c'est prêt. */
  P.bootText = "on prépare ta musique";
  P.onBoot = function (text) {
    if (text) P.bootText = text.toLowerCase();
    if (!this.built || !this.active || this.cur) return;
    if (text) this.$("artist").textContent = this.bootText;
    else this.loadTrack(null, this.state, null);
  };

  /** Sous « rien en lecture » : de quoi repartir en un clic. */
  P.idleStart = function (box) {
    const recent = (this.a.forYou?.h?.recentContexts?.() ?? []).slice(0, 4);
    if (!recent.length) return;
    const w = el("div", "irow");
    recent.forEach((it) => {
      const b = el("button", "act", `|&gt; ${esc(it.name.length > 26 ? it.name.slice(0, 25) + "…" : it.name)}`);
      b.title = `Écouter « ${it.name} »`;
      b.onclick = () => this.a.forYou.h.onPlayContext(it.uri, it.name);
      w.append(b);
    });
    box.append(w);
  };
}
