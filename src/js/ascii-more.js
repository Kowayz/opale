// Thème ASCII — suite : menu, réglage « pochette », export, tes stats, « Pour toi », son réel.
//
// Tout passe par ce que l'appli prête déjà au thème (this.a) ou par les boutons du thème Verre,
// qui reste en place, caché : rien n'est dupliqué, les deux thèmes font exactement la même chose.

import * as sp from "./api.js";

const tauri = () => window.__TAURI__;
const invoke = (cmd, args) => (tauri()?.core?.invoke ? tauri().core.invoke(cmd, args) : Promise.reject(new Error("hors appli")));
const glass = (sel) => document.querySelector(sel);

const AUDIO_TRY = "asciiAudioTry";
const DAY = 86400000;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const hashStr = (s) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};
const greeting = () => {
  const hr = new Date().getHours();
  return hr < 5 ? "bonne nuit" : hr < 12 ? "bonjour" : hr < 18 ? "bon après-midi" : "bonsoir";
};
const since = (date) => {
  const d = Math.floor((Date.now() - new Date(date).getTime()) / DAY);
  if (!(d >= 0)) return "";
  if (d <= 0) return "aujourd'hui";
  if (d === 1) return "hier";
  if (d < 7) return `il y a ${d} jours`;
  if (d < 14) return "la semaine dernière";
  if (d < 60) return `il y a ${Math.round(d / 7)} semaines`;
  return `il y a ${Math.round(d / 30)} mois`;
};
const fmtDuration = (ms) => {
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${String(m).padStart(2, "0")}` : `${h} h`;
};
const plays = (n) => `${n} écoute${n > 1 ? "s" : ""}`;
// Les pochettes Spotify existent en 64, 300 et 640 px à la même adresse (seul un code change).
const sharp = (url) => (url ? url.replace("ab67616d00004851", "ab67616d00001e02") : url);
/** Copie du texte, avec l'ancienne méthode en secours si le presse-papiers moderne est refusé. */
const copyText = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;left:-9999px;top:0";
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    if (!ok) throw new Error("presse-papiers indisponible");
  }
};
const blobOf = (canvas) => new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("image vide"))), "image/png"));
const base64Of = (blob) =>
  new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(",")[1] ?? "");
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });

/** Ajoute les pages et réglages au thème. `u` = petits outils de ascii.js (el, esc, pad2, idOf, likedCover, MONO). */
export function installMore(Theme, u) {
  const { el, esc, pad2, idOf, likedCover, MONO } = u;
  const P = Theme.prototype;

  /** Barre en caractères : ████░░░░ (part pleine animée à l'apparition). */
  const bar = (frac, n = 22) => {
    const k = clamp(Math.round(frac * n), frac > 0 ? 1 : 0, n);
    return `<span class="bars"><span class="bf">${"█".repeat(k)}</span><span class="be">${"░".repeat(n - k)}</span></span>`;
  };

  /** Recopie l'état d'un élément du thème Verre (attributs, texte) à chaque fois qu'il change. */
  P.mirror = function (sel, render) {
    const src = typeof sel === "string" ? glass(sel) : sel;
    if (!src) return null;
    const sync = () => render(src);
    new MutationObserver(sync).observe(src, { attributes: true, childList: true, subtree: true, characterData: true });
    sync();
    return src;
  };

  // ───────────────────────── petit message en bas de l'écran ─────────────────────────

  P.notice = function (html, ms = 5200) {
    const n = this.$("note");
    if (!n) return;
    n.innerHTML = html;
    n.classList.add("on");
    clearTimeout(this.noteTimer);
    this.noteTimer = setTimeout(() => n.classList.remove("on"), ms);
  };

  // ───────────────────────── menu : compte, affichage, son, Opale ─────────────────────────

  P.buildMenu = function () {
    const $ = (id) => this.$(id);

    // -- pochette : de « très ASCII » à « très image »
    const saved = Number(localStorage.getItem("asciiCover"));
    this.coverMix = localStorage.getItem("asciiCover") != null && Number.isFinite(saved) ? clamp(saved, 0, 100) : 50;
    this.eng.setCoverMix(this.coverMix / 100);
    const sl = $("covBar");
    const fromX = (x) => {
      const r = sl.getBoundingClientRect();
      const cw = r.width / (COV_N + 2); // les deux crochets ne comptent pas
      this.setCoverMix((clamp(Math.round((x - r.left - cw) / cw), 0, COV_N) / COV_N) * 100);
    };
    sl.onpointerdown = (e) => {
      sl.setPointerCapture(e.pointerId);
      fromX(e.clientX);
      sl.onpointermove = (m) => fromX(m.clientX);
    };
    sl.onpointerup = sl.onpointercancel = () => (sl.onpointermove = null);
    $("mCov").onwheel = (e) => {
      e.preventDefault();
      this.setCoverMix(Math.round(this.coverMix / 5) * 5 + (e.deltaY < 0 ? 5 : -5));
    };
    $("mCov").ondblclick = () => this.setCoverMix(50);
    this.renderCoverSlider();

    // -- son réel
    // Garde-fou : si Opale s'est arrêtée net deux fois de suite juste après avoir lancé l'écoute,
    // on la coupe (elle se réactive d'un clic dans ce menu) plutôt que de risquer un plantage à chaque lancement.
    if (Number(localStorage.getItem(AUDIO_TRY)) >= 2) {
      localStorage.removeItem(AUDIO_TRY);
      localStorage.setItem("asciiAudio", "off");
      setTimeout(() => this.notice(`<span class="hot">[!]</span> « son réel » a été désactivé : Opale s'est fermée brutalement en l'activant.<br><span class="dim">tu peux le réessayer dans menu → son réel.</span>`, 12000), 2500);
    }
    addEventListener("pagehide", () => localStorage.removeItem(AUDIO_TRY));
    this.audioOn = localStorage.getItem("asciiAudio") !== "off";
    this.audioRun = false;
    this.audioState = null;
    this.eng.setAudioEnabled(this.audioOn);
    const ev = tauri()?.event;
    ev?.listen?.("audio", (e) => this.active && this.eng.setAudio(e.payload))?.catch?.(() => {});
    ev?.listen?.("audio-state", (e) => (this.audioState = e.payload))?.catch?.(() => {});
    document.addEventListener("visibilitychange", () => this.audioSync());
    $("mAud").onclick = () => {
      this.audioOn = !this.audioOn;
      localStorage.setItem("asciiAudio", this.audioOn ? "on" : "off");
      this.eng.setAudioEnabled(this.audioOn);
      this.audioSync();
      this.renderMenuState();
    };

    // -- fond vivant (même réglage que le bouton « fond » du bas)
    $("mBg").onclick = () => this.setBg(!this.bgOn);

    // -- pages
    $("mStats").onclick = () => {
      this.closeMenu();
      this.show("stats");
    };
    $("mExp").onclick = () => {
      this.closeMenu();
      this.openExport();
    };

    // -- qualité du son : les mêmes deux choix que le thème Verre (changer relance l'appli)
    this.sr.querySelectorAll(".ti[data-sound]").forEach((b) => {
      const src = this.mirror(`.menu-item.sound[data-sound="${b.dataset.sound}"]`, (s) => b.classList.toggle("on", s.classList.contains("selected")));
      b.onclick = () => src?.click();
    });

    // -- Opale : IA, clé Spotify, fenêtre de l'appli Spotify, déconnexion
    const link = (id, sel, after) => {
      const src = glass(sel);
      $(id).onclick = () => {
        this.closeMenu();
        src?.click();
        after?.();
      };
      return src;
    };
    link("mAi", "#menu-ai");
    link("mKey", "#menu-key");
    link("mOut", "#logout");
    this.mirror("#menu-ai-kind", (s) => ($("mAiK").textContent = s.textContent.trim().toLowerCase()));
    this.mirror("#menu-key-kind", (s) => ($("mKeyK").textContent = s.textContent.trim().toLowerCase()));
    const spo = link("mSpo", "#spotify-window");
    if (spo)
      this.mirror(spo, (s) => {
        $("mSpo").hidden = s.hidden;
        $("mSpoT").textContent = (s.textContent.trim() || "afficher l'appli spotify").toLowerCase();
      });
    this.mirror("#account-name", (s) => ($("mName").textContent = s.textContent.trim().toLowerCase() || "opale"));
    tauri()
      ?.app?.getVersion?.()
      .then((v) => ($("mVer").textContent = `v${v}`))
      .catch(() => {});
  };

  const COV_N = 16;
  P.renderCoverSlider = function () {
    const k = Math.round((this.coverMix / 100) * COV_N);
    this.$("covBar").innerHTML = `[${"<i class=\"on\">■</i>".repeat(k)}${"<i>□</i>".repeat(COV_N - k)}]`;
    this.$("covPct").textContent = `${String(Math.round(this.coverMix)).padStart(3, " ")}%`;
  };

  /** 0 = que des glyphes · 100 = presque l'image. Les miniatures suivent une fois le réglage posé. */
  P.setCoverMix = function (v) {
    v = clamp(Math.round(v), 0, 100);
    if (v === this.coverMix) return;
    this.coverMix = v;
    localStorage.setItem("asciiCover", String(v));
    this.eng.setCoverMix(v / 100);
    this.renderCoverSlider();
    clearTimeout(this.thumbTimer);
    this.thumbTimer = setTimeout(() => this.refreshThumbs(), 450);
  };

  P.refreshThumbs = function () {
    this.tcache.clear();
    this.renderQueue();
    this.renderPlaylists();
    if (this.view === "coll" && this.curArg) this.renderColl(this.curArg);
    else if (this.view === "stats") this.renderStats(true);
    else if (this.view === "search" && !this.$("sq").value.trim()) this.renderSearch();
  };

  /** L'écoute de la sortie son ne tourne que si le thème est affiché, visible, et le réglage coché. */
  P.audioSync = function () {
    if (!this.built) return;
    const want = !!this.active && !!this.audioOn && !document.hidden;
    if (want === this.audioRun) return;
    this.audioRun = want;
    clearTimeout(this.audioGuard);
    if (want) {
      // compté comme « lancement risqué » tant que l'appli n'a pas tenu quelques secondes avec l'écoute en route
      localStorage.setItem(AUDIO_TRY, String((Number(localStorage.getItem(AUDIO_TRY)) || 0) + 1));
      this.audioGuard = setTimeout(() => localStorage.removeItem(AUDIO_TRY), 10000);
    } else localStorage.removeItem(AUDIO_TRY);
    invoke(want ? "audio_start" : "audio_stop").catch(() => {});
  };

  P.renderMenuState = function () {
    if (!this.built) return;
    const $ = (id) => this.$(id);
    $("mAud").classList.toggle("on", this.audioOn);
    $("mBg").classList.toggle("on", this.bgOn);
    const st = this.audioState;
    $("mAudS").textContent = !this.audioOn
      ? "désactivé : la pulsation suit un tempo fixe"
      : this.eng.audioLive()
        ? "● capté : l'univers suit ta musique"
        : st && !st.on && st.error
          ? `indisponible (${st.error})`
          : "○ en attente de son";
    $("mAudS").classList.toggle("live", this.audioOn && this.eng.audioLive());
  };

  P.closeMenu = function () {
    this.$("thw").classList.remove("open");
  };

  // ───────────────────────── export de la pochette ─────────────────────────

  P.openExport = function () {
    const d = this.$("dlg");
    const tr = this.cur;
    const st = tr ? this.eng.still({ cols: 64, px: 2 }) : null;
    const prev = this.$("dPrev");
    prev.replaceChildren();
    this.$("dMsg").innerHTML = "";
    if (!st) {
      prev.append(el("div", "none", "[--] rien en lecture :<br>lance un titre pour exporter sa pochette."));
    } else {
      st.canvas.className = "dcv";
      prev.append(st.canvas, el("div", "dcap", `<b>${esc(tr.name)}</b><span>${esc(tr.artists)}</span>`));
    }
    d.querySelectorAll(".dopt").forEach((b) => {
      b.disabled = !st;
      b.onclick = () => this.doExport(b.dataset.x, b);
    });
    d.classList.add("on");
  };

  P.closeExport = function () {
    this.$("dlg").classList.remove("on");
  };

  P.exportName = function (suffix = "") {
    const tr = this.cur;
    const base = tr ? `${tr.artists.split(",")[0].trim()} - ${tr.name}` : "pochette";
    return `Opale - ${base}${suffix}`.replace(/\s+/g, " ").slice(0, 110);
  };

  P.doExport = async function (kind, btn) {
    const msg = this.$("dMsg");
    const say = (html) => (msg.innerHTML = html);
    const box = this.$("dlg");
    if (box.classList.contains("working")) return;
    box.classList.add("working");
    btn.classList.add("busy");
    say(`<span class="dim">[..] préparation<span class="dots"></span></span>`);
    await new Promise((r) => setTimeout(r, 30)); // laisse l'affichage se mettre à jour avant le calcul
    try {
      if (kind === "text") {
        const text = this.eng.text(72);
        await copyText(text);
        say(`<span class="acc">[ok]</span> pochette copiée en texte (${text.split("\n").length} lignes) : colle-la où tu veux.<br><span class="dim">dans Discord, entoure-la de \`\`\` pour garder l'alignement.</span>`);
        return;
      }
      let canvas;
      let suffix = "";
      if (kind === "poster") {
        canvas = this.posterCanvas();
        suffix = " (affiche)";
      } else if (kind === "scene") {
        canvas = this.eng.scene();
        suffix = " (scène)";
      } else {
        canvas = this.eng.still({ cols: 120, px: 3 })?.canvas;
      }
      if (!canvas) throw new Error("rien à exporter");
      const blob = await blobOf(canvas);
      if (kind === "copy") {
        if (!navigator.clipboard?.write || !window.ClipboardItem) throw new Error("copie d'image indisponible ici : utilise « pochette .png »");
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        say(`<span class="acc">[ok]</span> image copiée (${canvas.width}×${canvas.height}) : colle-la où tu veux.`);
        return;
      }
      const name = `${this.exportName(suffix)}.png`;
      let path = null;
      try {
        path = await invoke("save_export", { name, data: await base64Of(blob) });
      } catch (e) {
        if (tauri()?.core?.invoke) throw e;
        // hors de l'appli (essais dans un navigateur) : téléchargement classique
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      }
      const shown = path ? path.split(/[\\/]/).slice(-3).join("\\") : name;
      say(`<span class="acc">[ok]</span> enregistré (${canvas.width}×${canvas.height}) :<br><b>${esc(shown)}</b>${path ? ` <button class="lt" id="dOpen">ouvrir le dossier</button>` : ""}`);
      const open = this.$("dOpen");
      if (open) open.onclick = () => tauri()?.opener?.revealItemInDir?.(path)?.catch?.(() => {});
    } catch (e) {
      say(`<span class="hot">[err]</span> export impossible : ${esc(String(e?.message ?? e))}`);
    } finally {
      btn.classList.remove("busy");
      box.classList.remove("working");
    }
  };

  /** Affiche : la pochette en glyphes, le titre, l'artiste, l'album, sur fond de signes et de prairie. */
  P.posterCanvas = function () {
    const tr = this.cur;
    const st = this.eng.still({ cols: 120, px: 3 });
    if (!tr || !st) return null;
    const W = 2160;
    const H = 3060;
    const M = (W - st.canvas.width) / 2;
    const top = 250;
    const acc = this.eng.accent().join(",");
    const c = document.createElement("canvas");
    c.width = W;
    c.height = H;
    const x = c.getContext("2d");
    x.fillStyle = "#050308";
    x.fillRect(0, 0, W, H);
    // nappe de couleur derrière la pochette
    const g = x.createRadialGradient(W / 2, top + st.canvas.height / 2, 100, W / 2, top + st.canvas.height / 2, 1700);
    g.addColorStop(0, `rgba(${acc},.2)`);
    g.addColorStop(1, `rgba(${acc},0)`);
    x.fillStyle = g;
    x.fillRect(0, 0, W, H);
    // champ de signes (toujours le même pour un titre donné)
    const RAMP = " .·:;-=+*x%#&$@";
    let seed = hashStr(tr.uri || tr.name);
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    x.font = `400 30px ${MONO}`;
    x.textAlign = "center";
    x.textBaseline = "middle";
    for (let gy = 40; gy < H; gy += 42) {
      for (let gx = 30; gx < W; gx += 30) {
        const n = Math.sin(gx * 0.004 + gy * 0.0021) * Math.sin(gy * 0.0052 - gx * 0.0013) * 0.5 + 0.5;
        const v = n * n * (0.55 + 0.45 * rnd());
        if (v < 0.16) continue;
        x.fillStyle = `rgba(${acc},${(0.05 + v * 0.26).toFixed(3)})`;
        x.fillText(RAMP[Math.min(RAMP.length - 1, (v * RAMP.length) | 0)], gx, gy);
      }
    }
    // la prairie du moment, en bas (reprise de la scène affichée)
    const sc = this.eng.scene();
    if (sc?.width > 0) {
      const sh = Math.min(sc.height, Math.round(sc.height * 0.3));
      const dh = Math.round((sh * W) / sc.width);
      const tmp = document.createElement("canvas");
      tmp.width = W;
      tmp.height = dh;
      const tx = tmp.getContext("2d");
      tx.imageSmoothingQuality = "high";
      tx.drawImage(sc, 0, sc.height - sh, sc.width, sh, 0, 0, W, dh);
      const fade = tx.createLinearGradient(0, 0, 0, dh);
      fade.addColorStop(0, "rgba(0,0,0,0)");
      fade.addColorStop(0.45, "rgba(0,0,0,1)");
      tx.globalCompositeOperation = "destination-in";
      tx.fillStyle = fade;
      tx.fillRect(0, 0, W, dh);
      x.drawImage(tmp, 0, H - dh);
    }
    // plaque sombre sous la pochette, puis la pochette
    x.fillStyle = "rgba(5,3,8,.86)";
    x.fillRect(M - 36, top - 36, st.canvas.width + 72, st.canvas.height + 72);
    x.drawImage(st.canvas, M, top);
    // coins du cadre
    x.strokeStyle = `rgb(${acc})`;
    x.lineWidth = 5;
    const L = 70;
    const x0 = M - 36;
    const y0 = top - 36;
    const x1 = M + st.canvas.width + 36;
    const y1 = top + st.canvas.height + 36;
    for (const [cx, cy, dx, dy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]]) {
      x.beginPath();
      x.moveTo(cx + dx * L, cy);
      x.lineTo(cx, cy);
      x.lineTo(cx, cy + dy * L);
      x.stroke();
    }
    // étiquettes
    const slug = (tr.album?.name || tr.name).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40);
    x.textBaseline = "alphabetic";
    x.fillStyle = "rgba(233,228,245,.5)";
    x.font = `400 34px ${MONO}`;
    x.textAlign = "left";
    x.fillText(`cover.asc — ${slug}`, x0, y0 - 26);
    x.textAlign = "right";
    x.fillText(`${st.cols}×${st.rows} · ${st.glyphs} glyphes`, x1, y1 + 56);
    // titre (réduit jusqu'à tenir), artiste, album
    const fit = (text, size, weight, max) => {
      do x.font = `${weight} ${size}px ${MONO}`;
      while (x.measureText(text).width > max && (size -= 4) > 40);
      return size;
    };
    x.textAlign = "left";
    let y = y1 + 250;
    fit(tr.name, 150, 700, x1 - x0);
    x.shadowColor = `rgba(${acc},.85)`;
    x.shadowBlur = 46;
    x.fillStyle = "#fff";
    x.fillText(tr.name, x0, y);
    x.shadowBlur = 0;
    y += 110;
    fit(tr.artists, 76, 400, x1 - x0);
    x.fillStyle = "rgba(233,228,245,.62)";
    x.fillText(tr.artists, x0, y);
    const year = this.details.get(tr.id)?.year;
    if (tr.album?.name) {
      y += 96;
      const line = `album  ${tr.album.name}${year ? `  (${year})` : ""}`;
      fit(line, 50, 400, x1 - x0);
      x.fillStyle = `rgb(${acc})`;
      x.fillText(line, x0, y);
    }
    // signature
    x.font = `700 44px ${MONO}`;
    x.fillStyle = "#fff";
    x.textAlign = "left";
    x.fillText("O P A L E", x0, H - 120);
    x.font = `400 34px ${MONO}`;
    x.fillStyle = "rgba(233,228,245,.5)";
    x.textAlign = "right";
    x.fillText(new Date().toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" }), x1, H - 120);
    return c;
  };

  // ───────────────────────── tes stats ─────────────────────────

  // Chiffres géants du compteur : chaque « pixel » allumé est fait de deux glyphes qui scintillent.
  const BIG = {
    0: ["11111", "10001", "10001", "10001", "11111"],
    1: ["00100", "01100", "00100", "00100", "01110"],
    2: ["11111", "00001", "11111", "10000", "11111"],
    3: ["11111", "00001", "01111", "00001", "11111"],
    4: ["10001", "10001", "11111", "00001", "00001"],
    5: ["11111", "10000", "11111", "00001", "11111"],
    6: ["11111", "10000", "11111", "10001", "11111"],
    7: ["11111", "00001", "00010", "00100", "00100"],
    8: ["11111", "10001", "11111", "10001", "11111"],
    9: ["11111", "10001", "11111", "00001", "11111"],
    h: ["1000", "1000", "1110", "1001", "1001"],
    m: ["00000", "00000", "11111", "10101", "10101"],
    i: ["1", "0", "1", "1", "1"],
    n: ["0000", "0000", "1110", "1001", "1001"],
    " ": ["00", "00", "00", "00", "00"],
  };
  const DENSE = "@#%&$8";
  // un « pixel » du chiffre = 3 glyphes de large sur 2 lignes : des traits épais, en matière de glyphes comme la pochette
  const BIG_X = 3;
  const BIG_Y = 2;
  const bigHtml = (text, t) => {
    let out = "";
    for (let r = 0; r < 5 * BIG_Y; r++) {
      const gr = Math.floor(r / BIG_Y);
      let line = "";
      let x = 0;
      for (const ch of text) {
        const g = BIG[ch] ?? BIG[" "];
        let cell = "";
        for (const px of g[gr] + "0") {
          for (let k = 0; k < BIG_X; k++, x++) {
            if (px !== "1") cell += " ";
            else {
              // chaque glyphe change à son rythme (toutes les 1 à 2 s), pas tous en même temps
              const h0 = Math.imul((x * 73856093) ^ (r * 19349663), 2654435761) >>> 0;
              const step = Math.floor(t / (1 + (h0 % 100) / 90) + (h0 % 977) / 977);
              cell += DENSE[(Math.imul(h0 ^ step, 2246822519) >>> 0) % DENSE.length];
            }
          }
        }
        cell = cell.replace(/&/g, "&amp;");
        line += /[a-z]/.test(ch) ? `<i>${cell}</i>` : cell;
      }
      out += `<span style="--k:${Math.round((r / (5 * BIG_Y - 1)) * 100)}%">${line}</span>\n`;
    }
    return out;
  };
  /** Durée pour le compteur : « 47 min », « 2 h 33 », « 212 h ». */
  const bigTime = (ms) => {
    const min = Math.round(ms / 60000);
    if (min < 60) return `${min} min`;
    const h = Math.floor(min / 60);
    return h >= 100 ? `${h} h` : `${h} h ${pad2(min % 60)}`;
  };
  const monthKeyOf = (t) => {
    const d = new Date(t);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
  };
  const monthDate = (key) => {
    const [y, m] = key.split("-").map(Number);
    return new Date(y, (m || 1) - 1, 1);
  };
  const RAMP_UP = ".:-=+*";
  /** Colonne en caractères, de bas en haut : lignes pleines puis un sommet plus léger. */
  const column = (frac, rows, width, full = "#") => {
    const level = clamp(frac, 0, 1) * rows;
    const lines = [];
    for (let r = rows - 1; r >= 0; r--) {
      const v = level - r;
      const ch = v >= 1 ? full : v > 0.08 ? RAMP_UP[Math.min(RAMP_UP.length - 1, Math.floor(v * RAMP_UP.length))] : " ";
      lines.push(ch.repeat(width));
    }
    return lines.join("\n");
  };
  const TICKET_W = 40;
  const center = (s) => " ".repeat(Math.max(0, Math.floor((TICKET_W - s.length) / 2))) + s;
  const lr = (a, b) => {
    const room = TICKET_W - b.length - 1;
    const left = a.length > room ? a.slice(0, Math.max(0, room - 1)) + "…" : a;
    return left + " ".repeat(Math.max(1, TICKET_W - left.length - b.length)) + b;
  };
  const barcode = (seed) => {
    let h = hashStr(seed);
    let s = "";
    while (s.length < TICKET_W - 4) {
      h = (Math.imul(h, 1664525) + 1013904223) >>> 0;
      s += ["|", "||", "|||", "| |", "|| |"][h % 5] + " ";
    }
    return center(s.slice(0, TICKET_W - 4).trimEnd());
  };

  P.renderStats = function (keepScroll = false) {
    const v = this.$("vStats");
    const st = this.a.stats;
    const top0 = keepScroll ? v.scrollTop : 0;
    v.innerHTML = "";
    const p = el("div", "panel stats");
    v.append(p);
    this.statBig = null;
    if (!st?.store) {
      p.append(el("div", "none", "[--] les stats ne sont pas disponibles."));
      return;
    }
    st.prepare?.();
    const S = st.store;
    const nowKey = monthKeyOf(Date.now());
    // vue affichée : un mois (« 2026-12 ») ou tout (« all ») ; on retient « ce mois-ci » ou « tout » d'une fois sur l'autre
    const key = (this.statKey ??= localStorage.getItem("asciiStatScope") === "all" ? "all" : nowKey);
    const pick = (k) => {
      if (k === this.statKey) return;
      this.statKey = k;
      if (k === "all" || k === nowKey) localStorage.setItem("asciiStatScope", k === "all" ? "all" : "month");
      this.renderStats(true);
    };
    const blank = { n: 0, ms: 0, t: {}, a: {}, al: {} };
    const bucketOf = (k) => (k === "all" ? S.d.all : S.d.months?.[k]) ?? blank;
    const topOf = (b, kind, n) =>
      Object.entries(b[kind] ?? {})
        .map(([id, val]) => ({ id, count: val[0], ms: val[1], ...(S.d.meta?.[kind]?.[id] ?? {}) }))
        .sort((x, y) => y.count - x.count || y.ms - x.ms)
        .slice(0, n);
    const B = bucketOf(key);
    const all = bucketOf("all");
    const prof = st.profile?.() ?? {};
    const who = (prof.name ?? "toi").toLowerCase();
    const sinceDate = new Date(S.d.since);
    const sinceText = sinceDate.toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });
    const scopeName = key === "all" ? `depuis le ${sinceText}` : monthDate(key).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
    const tracks = topOf(B, "t", 10);
    const artists = topOf(B, "a", 5);
    const albums = topOf(B, "al", 5);
    const nTracks = Object.keys(B.t ?? {}).length;
    const nArtists = Object.keys(B.a ?? {}).length;

    // ── en-tête
    p.append(el("div", "sth", `<span class="kind">// TES STATS · ${esc(who.toUpperCase())}</span><span class="swhen glow">${esc(scopeName)}</span>`));

    // ── compteur géant + relevé
    const s1 = el("div", "s1");
    const count = el("div", "count", `<pre class="big"></pre><div class="bsub">d'écoute <span class="dim">· ${esc(key === "all" ? scopeName : "en " + scopeName)}</span></div>`);
    const facts = el("div", "facts");
    const fact = (label, value, onClick) => {
      const f = el(onClick ? "button" : "div", "fl", `<span>${esc(label)}</span><i></i><b>${esc(value)}</b>`);
      if (onClick) {
        f.classList.add("go");
        f.onclick = onClick;
      }
      facts.append(f);
    };
    fact("écoutes", String(B.n));
    fact("titres différents", String(nTracks));
    fact("artistes", String(nArtists));
    const days =
      key === "all" ? Math.max(1, Math.ceil((Date.now() - S.d.since) / DAY)) : key === nowKey ? new Date().getDate() : new Date(monthDate(key).getFullYear(), monthDate(key).getMonth() + 1, 0).getDate();
    if (B.ms > 0) fact("par jour, en moyenne", fmtDuration(B.ms / days));
    const hb = st.habit?.(key);
    if (hb && hb.n >= 5) {
      fact("écoutés jusqu'au bout", `${Math.round(hb.fullShare * 100)} %`);
      if (hb.skips) fact("quand tu zappes, c'est après", `${Math.max(1, Math.round(hb.avgSkip / 1000))} s`);
    }
    // l'autre vue, toujours sous les yeux : rien n'est perdu quand un nouveau mois commence
    if (key === "all") {
      const cur = bucketOf(nowKey);
      fact("ce mois-ci", `${fmtDuration(cur.ms)} · ${plays(cur.n)}`, () => pick(nowKey));
    } else fact("depuis le début", `${fmtDuration(all.ms)} · ${plays(all.n)}`, () => pick("all"));
    s1.append(count, facts);
    p.append(s1);
    this.statBig = { pre: count.querySelector(".big"), to: B.ms, t0: performance.now(), done: false };
    this.drawBig();
    const step = () => {
      const b = this.statBig;
      if (!b || b.done || !b.pre.isConnected) return;
      this.drawBig();
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);

    // ── mois par mois : chaque colonne est un bouton
    const keys = Object.keys(S.d.months ?? {})
      .filter((k) => S.d.months[k]?.n)
      .sort();
    if (!keys.includes(nowKey)) keys.push(nowKey);
    const shown = keys.slice(-12);
    const maxMs = Math.max(1, ...shown.map((k) => bucketOf(k).ms));
    const sky = el("div", "sky");
    const mo = (k, label, ms, frac, title, cls = "") => {
      const b = el("button", `mo ${cls}${k === key ? " on" : ""}`, `<span class="mv">${ms > 0 ? esc(fmtDuration(ms)) : "·"}</span><pre class="mb">${column(frac, 7, 5, cls ? ":" : "#")}</pre><span class="ml">${esc(label)}</span>`);
      b.title = title;
      b.onclick = () => pick(k);
      sky.append(b);
    };
    mo("all", "tout", all.ms, 1, `Depuis le ${sinceText} : ${fmtDuration(all.ms)}, ${plays(all.n)}`, "all");
    sky.append(el("span", "msep", "|\n|\n|\n|\n|\n|\n|"));
    shown.forEach((k, i) => {
      const d = monthDate(k);
      const m = bucketOf(k);
      const withYear = i === 0 || d.getMonth() === 0;
      const label = d.toLocaleDateString("fr-FR", withYear ? { month: "short", year: "2-digit" } : { month: "short" }).replace(/\./g, "");
      mo(k, label, m.ms, m.ms / maxMs, `${d.toLocaleDateString("fr-FR", { month: "long", year: "numeric" })} : ${fmtDuration(m.ms)}, ${plays(m.n)}`);
    });
    p.append(el("h4", "", `// MOIS PAR MOIS <span class="hnote">clique un mois pour voir ses tops</span>`), sky);

    if (!B.n) {
      p.append(el("div", "none", key === nowKey ? "[0] rien d'écouté ce mois-ci pour l'instant.<br>lance un titre : il compte à partir de 30 secondes." : "[0] pas d'écoute comptée sur cette période."));
      p.append(el("div", "foot", `-- compté par opale depuis le ${esc(sinceText)} · une écoute compte à partir de 30 s --`));
      v.scrollTop = top0;
      return;
    }

    const openArtist = async (a) => {
      let id = a.sid;
      if (!id && a.name) id = (await sp.search(a.name).catch(() => null))?.artists?.items?.[0]?.id;
      if (id) this.show("coll", { type: "artist", id, name: a.name });
    };

    const s3 = el("div", "s3");
    const left = el("div", "sl3");
    s3.append(left);
    p.append(s3);

    // ── podium : tes artistes en colonnes de glyphes, la photo au sommet
    if (artists.length) {
      left.append(el("h4", "", "// PODIUM · TES ARTISTES"));
      const pod = el("div", "pod");
      const max = artists[0].count;
      const TOWER = "@#%*+=-:.";
      [3, 1, 0, 2, 4]
        .filter((i) => i < artists.length)
        .forEach((i) => {
          const a = artists[i];
          const size = i === 0 ? [22, 16, 13] : i < 3 ? [16, 11, 11] : [12, 9, 9];
          const c = el("button", `pc p${i}`);
          const im = this.thumb(a.img ?? S.artistImage?.(a.id), size[0], size[1], "round");
          im.dataset.artist = a.id;
          const rows = Math.max(1, Math.round((a.count / max) * 9));
          let tower = "";
          for (let r = 0; r < rows; r++) tower += `<span style="--d:${rows - 1 - r}">${TOWER[Math.min(TOWER.length - 1, r)].repeat(size[2])}</span>`;
          c.append(im, el("pre", "tw", tower), el("div", "pr", pad2(i + 1)), el("div", "pn", esc(a.name ?? "")), el("div", "pp", `${plays(a.count)} · ${fmtDuration(a.ms)}`));
          c.title = `Ouvrir ${a.name ?? "l'artiste"}`;
          c.onclick = () => openArtist(a);
          pod.append(c);
        });
      left.append(pod);
    }

    // ── albums
    if (albums.length) {
      left.append(el("h4", "", "// TES ALBUMS"));
      const cs = el("div", "sal");
      albums.forEach((a, i) => {
        const c = el("button", "sac");
        const art = el("div", "sart");
        art.append(this.thumb(sharp(a.img), 22, 16), el("span", "ctag", `#${i + 1}`));
        c.append(art, el("div", "ct", esc(a.name ?? "")), el("div", "cs", `${esc(a.artist ?? "")}`), el("div", "cs", plays(a.count)));
        c.title = "Ouvrir l'album";
        c.onclick = () => this.show("coll", { type: "album", id: idOf(a.id), name: a.name, img: a.img });
        cs.append(c);
      });
      left.append(cs);
    }

    // ── tes heures (comptées depuis que cette version est installée)
    const hours = B.h;
    const hSum = (hours ?? []).reduce((x, y) => x + (y || 0), 0);
    left.append(el("h4", "", "// TES HEURES"));
    if (hSum >= 600) {
      const hMax = Math.max(...hours);
      const peak = hours.indexOf(hMax);
      const cols = hours.map((sec) => column(sec / hMax, 5, 2).split("\n"));
      let grid = "";
      for (let r = 0; r < 5; r++) grid += cols.map((c, hh) => (hh === peak ? `<b>${c[r]}</b>` : c[r])).join(" ") + "\n";
      grid += Array.from({ length: 24 }, (_, hh) => (hh % 3 === 0 ? pad2(hh) : hh === peak ? "^^" : "··")).join(" ");
      const from = S.d.hSince ? new Date(S.d.hSince).toLocaleDateString("fr-FR", { day: "numeric", month: "long" }) : "";
      left.append(el("div", "hrs", `<pre>${grid}</pre><div class="hx"><b class="glow">${pad2(peak)} h</b><span>ton heure de pointe</span>${from ? `<small>heures comptées depuis le ${esc(from)}</small>` : ""}</div>`));
    } else {
      left.append(el("div", "hrs0", `<span class="dim">[..] opale note maintenant à quelle heure tu écoutes : ton horloge apparaîtra ici après quelques écoutes.</span>`));
    }

    // ── le ticket : tes titres les plus écoutés
    const right = el("div", "sr3");
    s3.append(right);
    right.append(el("h4", "", "// LE TICKET · TES TITRES"));
    const tk = el("div", "tk");
    const zig = "/\\".repeat(40);
    const dash = "-".repeat(60);
    tk.append(el("div", "tz", zig));
    tk.append(el("div", "th1", "O P A L E"), el("div", "th2", "ticket d'écoute"), el("div", "th3", `${esc(scopeName)} · ${esc(who)}`));
    tk.append(el("div", "td0", dash), el("div", "tcol3", `<span>qté</span><span>titre</span><span>durée</span>`), el("div", "td0", dash));
    tracks.forEach((t) => {
      const r = el("button", "trw", `<span class="tq">${t.count}×</span><span class="tt"><b>${esc(t.name ?? "")}</b><small>${esc(t.artists ?? "")}</small></span><span class="tdu">${fmtDuration(t.ms)}</span>`);
      r.title = "Écouter ce titre";
      r.onclick = () => {
        st.play?.(t.id);
        this.show("play");
      };
      tk.append(r);
    });
    tk.append(el("div", "td0", dash));
    const tot = (a, b, cls = "") => tk.append(el("div", `tto ${cls}`, `<span>${esc(a)}</span><b>${esc(b)}</b>`));
    tot("titres différents", String(nTracks));
    tot("écoutes", String(B.n));
    tot("total", fmtDuration(B.ms), "big");
    tk.append(el("div", "td0", dash));
    const code = barcode(`${key}${who}${B.n}`);
    const serial = `${key === "all" ? "0000 00" : key.replace("-", " ")} ${String(B.n).padStart(5, "0")} ${String(Math.round(B.ms / 60000)).padStart(6, "0")}`;
    tk.append(el("pre", "tbc", `${code}\n${code}`), el("div", "tsn", serial), el("div", "tth", "merci d'avoir écouté"));
    tk.append(el("div", "tz", zig));
    right.append(tk);

    // texte du ticket (pour le copier ou l'enregistrer en image)
    const lines = [center("O P A L E"), center("ticket d'écoute"), center(`${scopeName} · ${who}`), "-".repeat(TICKET_W), lr("QTÉ  TITRE", "DURÉE"), "-".repeat(TICKET_W)];
    tracks.forEach((t) => {
      lines.push(lr(`${String(t.count).padStart(3, " ")}× ${(t.name ?? "").toUpperCase()}`, fmtDuration(t.ms)));
      if (t.artists) lines.push(`     ${t.artists.toLowerCase()}`.slice(0, TICKET_W));
    });
    lines.push("-".repeat(TICKET_W), lr("TITRES DIFFÉRENTS", String(nTracks)), lr("ÉCOUTES", String(B.n)), lr("TOTAL", fmtDuration(B.ms)), "-".repeat(TICKET_W), code, center(serial), center("merci d'avoir écouté"));
    const acts = el("div", "tka", `<button class="lt" data-k="text">copier en texte</button><button class="lt" data-k="png">enregistrer en image</button><span class="tkm"></span>`);
    const msg = acts.querySelector(".tkm");
    acts.querySelector("[data-k=text]").onclick = async () => {
      try {
        await copyText(lines.join("\n"));
        msg.innerHTML = `<span class="acc">[ok]</span> copié`;
      } catch (e) {
        msg.innerHTML = `<span class="hot">[err]</span> ${esc(String(e?.message ?? e))}`;
      }
    };
    acts.querySelector("[data-k=png]").onclick = async (e) => {
      const btn = e.currentTarget;
      if (btn.classList.contains("busy")) return;
      btn.classList.add("busy");
      msg.innerHTML = `<span class="dim">[..] préparation<span class="dots"></span></span>`;
      try {
        const canvas = this.ticketCanvas(lines, tracks.length);
        const blob = await blobOf(canvas);
        const name = `Opale - ticket ${key === "all" ? "depuis le début" : scopeName}.png`;
        let path = null;
        try {
          path = await invoke("save_export", { name, data: await base64Of(blob) });
        } catch (err) {
          if (tauri()?.core?.invoke) throw err;
          const a = document.createElement("a");
          a.href = URL.createObjectURL(blob);
          a.download = name;
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        }
        msg.innerHTML = `<span class="acc">[ok]</span> dans Images\\Opale${path ? ` <button class="lt">ouvrir</button>` : ""}`;
        const open = msg.querySelector("button");
        if (open) open.onclick = () => tauri()?.opener?.revealItemInDir?.(path)?.catch?.(() => {});
      } catch (err) {
        msg.innerHTML = `<span class="hot">[err]</span> ${esc(String(err?.message ?? err))}`;
      } finally {
        btn.classList.remove("busy");
      }
    };
    right.append(acts);

    p.append(el("div", "foot", `-- compté par opale depuis le ${esc(sinceText)} · une écoute compte à partir de 30 s --`));
    v.scrollTop = top0;
    this.fillStatImages(S, artists, v);
  };

  /** Compteur géant : monte de zéro à la valeur en une seconde, puis scintille doucement. */
  P.drawBig = function () {
    const b = this.statBig;
    if (!b?.pre?.isConnected) return;
    const now = performance.now();
    const k = clamp((now - b.t0) / 1000, 0, 1);
    b.done = k >= 1;
    const text = bigTime(b.to * (1 - Math.pow(1 - k, 3)));
    b.pre.classList.toggle("long", text.length > 6);
    b.pre.innerHTML = bigHtml(text, now / 1000);
  };

  /** Le ticket en image : mêmes lignes que le texte, sur fond sombre, bords en dents de scie. */
  P.ticketCanvas = function (lines, nTracks) {
    const F = 30;
    const LH = 44;
    const c = document.createElement("canvas");
    const x = c.getContext("2d");
    x.font = `400 ${F}px ${MONO}`;
    const cw = x.measureText("M").width;
    const padX = 60;
    const padY = 90;
    c.width = Math.ceil(cw * TICKET_W + padX * 2);
    c.height = padY * 2 + lines.length * LH;
    const acc = this.eng.accent().join(",");
    x.fillStyle = "#050308";
    x.fillRect(0, 0, c.width, c.height);
    const g = x.createLinearGradient(0, 0, 0, c.height);
    g.addColorStop(0, `rgba(${acc},.16)`);
    g.addColorStop(0.5, `rgba(${acc},.05)`);
    g.addColorStop(1, `rgba(${acc},.14)`);
    x.fillStyle = g;
    x.fillRect(0, 0, c.width, c.height);
    // dents de scie en haut et en bas
    x.fillStyle = "#000";
    const tooth = 22;
    for (const [y0, dir] of [[0, 1], [c.height, -1]]) {
      x.beginPath();
      x.moveTo(0, y0);
      for (let px = 0; px <= c.width; px += tooth) {
        x.lineTo(px + tooth / 2, y0 + dir * tooth * 0.8);
        x.lineTo(px + tooth, y0);
      }
      x.closePath();
      x.fill();
    }
    x.textBaseline = "middle";
    const sepAt = lines.reduce((a, l, i) => (/^-+$/.test(l) ? [...a, i] : a), []);
    const firstRow = (sepAt[1] ?? 5) + 1;
    const lastRow = sepAt[2] ?? lines.length;
    lines.forEach((l, i) => {
      const y = padY + i * LH + LH / 2;
      const isSep = /^-+$/.test(l);
      const inRows = i >= firstRow && i < lastRow;
      const isArtist = inRows && l.startsWith("     ");
      const isCode = /^[\s|]+$/.test(l) && l.includes("|");
      x.shadowBlur = 0;
      x.font = `${i === 0 || (inRows && !isArtist) || l.startsWith("TOTAL") ? 700 : 400} ${F}px ${MONO}`;
      if (i === 0 || l.startsWith("TOTAL")) {
        x.fillStyle = "#fff";
        x.shadowColor = `rgba(${acc},.9)`;
        x.shadowBlur = 18;
      } else if (isSep || isArtist) x.fillStyle = "rgba(233,228,245,.42)";
      else if (isCode) x.fillStyle = `rgb(${acc})`;
      else if (inRows) x.fillStyle = "#f2eefb";
      else x.fillStyle = `rgb(${acc})`;
      if (isCode) {
        // code-barres : de vraies barres, plus hautes qu'une ligne
        for (let k = 0; k < l.length; k++) if (l[k] === "|") x.fillRect(padX + k * cw + cw * 0.2, y - LH * 0.55, cw * 0.6, LH * 1.1);
      } else x.fillText(l, padX, y);
    });
    return c;
  };

  /** Photos d'artistes manquantes : retrouvées chez Spotify, puis gardées pour la prochaine fois. */
  P.fillStatImages = async function (S, artists, root) {
    for (const a of artists) {
      if (a.img || S.artistImage?.(a.id)) continue;
      try {
        const full = a.sid ? await sp.artist(a.sid) : (await sp.search(a.name))?.artists?.items?.[0];
        const pic = sp.pickImage(full?.images, 300);
        if (!pic) continue;
        S.setArtistImage?.(a.id, pic, a.sid ?? full?.id);
        if (!a.sid && full?.id) a.sid = full.id;
        a.img = pic;
        if (!root.isConnected) return;
        for (const n of root.querySelectorAll("img[data-artist]")) {
          if (n.dataset.artist !== a.id) continue;
          const fresh = this.thumb(pic, Math.round(n.width / 5), Math.round(n.height / 7), "round");
          fresh.dataset.artist = a.id;
          n.replaceWith(fresh);
        }
      } catch {}
    }
  };

  // ───────────────────────── « Pour toi » (accueil de la recherche) ─────────────────────────

  P.renderHome = function (p) {
    const fy = this.a.forYou;
    const name = (glass("#account-name")?.textContent ?? "").trim().split(" ")[0];
    p.append(el("div", "hello", `<b class="glow">${esc(greeting())}${name ? `, ${esc(name.toLowerCase())}` : ""}</b><span>tape pour chercher · <b>entrée</b> lance le meilleur résultat · <b>échap</b> ferme</span>`));

    const recq = this.recentSearches();
    if (recq.length) {
      const line = el("div", "recq");
      recq.forEach((q) => {
        const b = el("button", "", esc(q));
        b.title = `Rechercher « ${q} »`;
        b.onclick = () => {
          this.$("sq").value = q;
          this.show("search");
        };
        line.append(b);
      });
      p.append(line);
    }

    this.radarEl = null;
    if (fy?.h?.radar) p.append(this.radarBlock(fy));

    const dj = el("div", "", u.DJ_CARD).firstChild;
    dj.onclick = () => this.launchDj();
    p.append(dj);

    const recent = fy?.h?.recentContexts?.() ?? [];
    if (recent.length) {
      p.append(el("h4", "", "// REPRENDRE"));
      const grid = el("div", "quick");
      recent.slice(0, 6).forEach((it) => {
        const t = el("button", "qk");
        if (it.glyph === "dj") t.append(el("span", "qg", "|.:|"));
        else t.append(this.thumb(it.glyph === "heart" ? likedCover() : it.img, 8, 6));
        t.append(el("span", "qn", esc(it.name)), el("span", "qp", "|>"));
        t.title = `Écouter « ${it.name} »`;
        t.onclick = () => {
          fy.h.onPlayContext(it.uri, it.name);
          this.show("play");
        };
        grid.append(t);
      });
      p.append(grid);
    }

    const slot = el("div", "fyslot");
    p.append(slot);
    if (fy) {
      const show = (d) => {
        if (!slot.isConnected) return;
        this.radarSeeds = d.radar ?? [];
        this.paintRadar();
        this.fillHome(slot, d, fy);
      };
      const d = fy.data;
      if (d && !fy.stale?.(d) && (d.mixes?.length || d.specials?.length)) show(d);
      else {
        slot.append(el("h4", "", "// TES MIX DU JOUR"), el("div", "skel", `<span class="acc">[..]</span> opale prépare tes mix<span class="dots"></span>`));
        fy.load()
          .then(show)
          .catch(() => slot.isConnected && slot.replaceChildren());
      }
    }

    const pls = this.libraryList().slice(0, 18);
    if (pls.length) p.append(this.shelf("tes playlists", "", pls.map((pl) => this.playlistCard(pl))));
  };

  P.fillHome = function (slot, d, fy) {
    const parts = [];
    const spotify = fy.h.spotifyMixes?.() ?? [];
    const tip = (hasSome) => {
      const c = el("div", "card tip", `<div class="tipart"><pre>  .-""-.\n /  ()  \\\n \\  ''  /\n  '-..-'</pre><span>ouvrir spotify</span></div><div class="ct">${hasSome ? "il en manque ?" : "tes daily mix spotify"}</div><div class="cs">à lancer une fois dans spotify</div>`);
      c.title = "Spotify garde ses Daily Mix pour son appli. Lances-en un une fois là-bas : Opale s'en souviendra et le mettra ici.";
      c.onclick = () => fy.h.onShowSpotify?.();
      return c;
    };
    const cards = [...(d.mixes ?? []).map((m) => this.mixCard(m, fy)), ...(d.specials ?? []).map((s) => this.mixCard(s, fy))];
    if (!spotify.length) cards.push(tip(false));
    parts.push(this.shelf("tes mix du jour", "faits par opale à partir de tes likes · nouveaux chaque jour", cards));
    if (spotify.length) {
      const sc = spotify.map((m) => {
        const artists = Object.keys(m.artists ?? {});
        const c = el("div", "card mix");
        const art = el("div", "cart");
        if (m.covers?.length >= 4) art.append(this.collage(m.covers));
        else art.append(this.thumb(m.covers?.[0], 26, 19));
        art.append(el("span", "cplay", "|>"));
        c.append(art);
        c.insertAdjacentHTML("beforeend", `<div class="ct">${esc(artists[0] ? `mix ${artists[0]}` : "mix spotify")}</div><div class="cs">${esc(artists.length > 1 ? `avec ${artists.slice(1, 4).join(", ")}…` : "fait par spotify")}</div>`);
        c.title = "Mix fait par Spotify";
        c.onclick = () => {
          fy.h.onPlayContext(m.uri, "ce mix Spotify");
          this.show("play");
        };
        return c;
      });
      parts.push(this.shelf("tes daily mix", "faits par spotify · ceux que tu as déjà lancés", [...sc, tip(true)]));
    }
    const albumCard = (a, sub) => {
      const c = el("div", "card");
      c.append(this.thumb(a.img, 26, 19));
      c.insertAdjacentHTML("beforeend", `<div class="ct">${esc(a.name)}</div><div class="cs">${esc(sub)}</div>`);
      c.title = a.artist ? `${a.name} — ${a.artist}` : a.name;
      c.onclick = () => this.show("coll", { type: "album", id: idOf(a.uri), name: a.name, img: a.img });
      return c;
    };
    if (d.releases?.length) parts.push(this.shelf("nouveautés de tes artistes", "", d.releases.map((r) => albumCard(r, `${since(r.date)} · ${r.type === "single" ? "single" : "album"} · ${r.artist ?? ""}`))));
    if (d.albums?.length >= 3) parts.push(this.shelf("tes albums", "", d.albums.map((a) => albumCard(a, a.artist ?? ""))));
    slot.replaceChildren(...parts);
  };

  /** Quatre pochettes en mosaïque (mix faits de plusieurs albums). */
  P.collage = function (urls) {
    const g = el("div", "coll4");
    urls.slice(0, 4).forEach((url) => g.append(this.thumb(url, 13, 9)));
    return g;
  };

  P.mixCard = function (m, fy) {
    const c = el("div", "card mix");
    const art = el("div", "cart");
    if (m.kind !== "mix" && m.covers?.length >= 4) art.append(this.collage(m.covers));
    else art.append(this.thumb(m.picture || m.covers?.[0], 26, 19));
    if (m.kind === "mix") art.append(el("span", "ctag", esc(m.title.toLowerCase())));
    art.append(el("span", "cplay", "|>"));
    c.append(art);
    const others = (m.artists ?? []).slice(1);
    const sub = m.kind !== "mix" ? m.sub : others.length ? `avec ${others.slice(0, 3).join(", ")}${others.length > 3 ? " et plus" : ""}` : "ses titres que tu aimes, et des artistes proches";
    const title = m.kind === "mix" ? (m.artists?.[0] ?? m.title) + (m.artists?.length > 1 ? " & co" : "") : m.title;
    c.insertAdjacentHTML("beforeend", `<div class="ct">${esc(title)}</div><div class="cs">${esc((sub ?? "").toLowerCase())}</div>`);
    c.title = m.kind === "mix" ? `${m.title} : ${(m.artists ?? []).join(", ")}` : m.title;
    c.onclick = async () => {
      if (c.classList.contains("busy")) return;
      c.classList.add("busy");
      try {
        await fy.h.onPlayMix(m);
        this.show("play");
      } finally {
        c.classList.remove("busy");
      }
    };
    return c;
  };

  /** Rangée de cartes qui défile de côté, avec ses deux flèches. */
  P.shelf = function (title, note, cards) {
    const s = el("section", "shelf");
    const head = el("div", "shh", `<h4>// ${esc(title.toUpperCase())}</h4>${note ? `<span class="shn">${esc(note)}</span>` : ""}<span class="fill"></span><button class="lt pv" title="Précédents">&lt;</button><button class="lt nx" title="Suivants">&gt;</button>`);
    const row = el("div", "srow");
    cards.forEach((c) => row.append(c));
    const prev = head.querySelector(".pv");
    const next = head.querySelector(".nx");
    const step = () => Math.max(200, row.clientWidth * 0.8);
    prev.onclick = () => row.scrollBy({ left: -step(), behavior: "smooth" });
    next.onclick = () => row.scrollBy({ left: step(), behavior: "smooth" });
    const update = () => {
      prev.disabled = row.scrollLeft < 4;
      next.disabled = row.scrollLeft + row.clientWidth > row.scrollWidth - 4;
      const none = prev.disabled && next.disabled;
      prev.style.visibility = next.style.visibility = none ? "hidden" : "";
    };
    row.addEventListener("scroll", update, { passive: true });
    requestAnimationFrame(update);
    setTimeout(update, 400);
    s.append(head, row);
    return s;
  };

  // -- Radar

  // Le Radar : un vortex de milliers de petits glyphes (une galaxie vue en perspective, balayée par un
  // faisceau, avec un cœur « opale »), et dessous les caps : une carte ronde par idée de mix (rap fr,
  // latino, r&b…), à l'effigie de ton artiste du coin. Viser une carte « accorde » le vortex sur elle.
  const SCN = { cw: 4.5, ch: 6.8, data: "01+*=<>/\\#%$&@?:;xo", fps: 28 };
  const hash2 = (x, y) => {
    let h = (x * 374761393 + y * 668265263) | 0;
    h = (h ^ (h >>> 13)) * 1274126177;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const capHue = (i) => ((i * 47) % 68) - 34; // teinte d'un cap, en écart à la couleur de la pochette
  const hueOf = ([r0, g0, b0]) => {
    const mx = Math.max(r0, g0, b0), mn = Math.min(r0, g0, b0);
    let h = 0;
    if (mx !== mn) h = mx === r0 ? ((g0 - b0) / (mx - mn)) % 6 : mx === g0 ? (b0 - r0) / (mx - mn) + 2 : (r0 - g0) / (mx - mn) + 4;
    return (h * 60 + 360) % 360;
  };

  P.radarBlock = function (fy) {
    const b = el("div", "rwrap");
    b.innerHTML = `<section class="radar"><div class="scn"><canvas class="rdg"></canvas><canvas class="rdr"></canvas></div><div class="rtx"><div class="kind">// RADAR OPALE</div><div class="rt"><span class="rcap">cap &gt;</span> <b class="rname glow"></b></div><div class="rs"></div><div class="rst"></div><div class="racts"><button class="btn pri rgo"></button><button class="btn ralt" title="Lance le Radar dans l'ambiance du titre que tu écoutes">depuis le son en cours</button></div><label class="filter rask"><span>&gt;</span><input placeholder="demande au radar… « un truc posé pour bosser », « de la drill UK »" spellcheck="false" autocomplete="off"><button class="lt">ok</button></label></div></section>`;
    this.radarEl = b;
    this.radarFy = fy;
    this.radarSeeds = fy.data?.radar ?? null;
    this.radarHover = null;
    this.radarPick = null;
    this.radarOrder = "";
    this.radarFx = { t: 0, at: 0, beam: 0, tune: 0, hue: 0, word: "opale", parts: [] };
    const go = b.querySelector(".rgo");
    const alt = b.querySelector(".ralt");
    const busy = async (btn, fn) => {
      if (btn.classList.contains("busy")) return;
      btn.classList.add("busy");
      try {
        await fn();
      } finally {
        btn.classList.remove("busy");
        this.paintRadar();
      }
    };

    // Les caps : une carte par idée de mix (voir radarCard), et au bout « + » pour en faire un d'une playlist.
    this.radarCapEls = new Map();
    this.radarBusy = busy;
    if ((fy.h.radarCaps?.() ?? []).length) {
      const shelf = this.shelf("où on va aujourd'hui ?", "choisis un cap : le radar part direct dans ce style, en partant de tes artistes du coin", []);
      shelf.classList.add("capsh");
      if (fy.h.radarCapLists) {
        const add = el("button", "capc add", `<span class="cpl"><span class="cring"></span><span class="cplus">+</span></span><span class="ct">une playlist</span><span class="cs">en faire un cap</span>`);
        add.title = "Choisir une de tes playlists : le Radar en fera un cap, dans son esprit";
        add.onclick = () => this.openCapLists(add);
        shelf.querySelector(".srow").append(add);
      }
      b.append(shelf);
      fy.h.loadRadarCaps?.();
    }

    go.onclick = () => {
      const r = fy.h.radar;
      if (r?.active) {
        r.stop();
        return this.paintRadar();
      }
      if (!this.radarSeeds?.length) return;
      busy(go, async () => {
        await fy.h.onStartRadar(this.radarSeeds);
        if (fy.h.radar?.active) this.show("play");
      });
    };
    alt.onclick = () =>
      busy(alt, async () => {
        await fy.h.onStartRadar(this.radarSeeds, true);
        if (fy.h.radar?.active) this.show("play");
      });
    const ask = b.querySelector(".rask");
    const input = ask.querySelector("input");
    const send = () => {
      const text = input.value.trim();
      if (!text) return;
      busy(ask, async () => {
        await fy.h.onRadarRequest(text);
        input.value = "";
        if (fy.h.radar?.active) this.show("play");
      });
    };
    ask.querySelector("button").onclick = (e) => {
      e.preventDefault();
      send();
    };
    input.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === "Enter") send();
      else if (e.key === "Escape") input.blur();
    };
    this.paintRadar();
    this.drawRadar();
    return b;
  };

  /** La carte d'un cap. Survol = le vortex s'accorde dessus, clic = le Radar s'y rend. */
  P.radarCard = function (c) {
    const fy = this.radarFy;
    const card = el("button", "capc", `<span class="cpl"><span class="cring"></span><span class="cgo">|&gt;</span></span><span class="ct"></span><span class="cs"></span>`);
    card.dataset.id = c.id;
    card.dataset.i = hashStr(c.id) % 14;
    const over = (on) => {
      this.radarHover = on ? c.id : this.radarHover === c.id ? null : this.radarHover;
      this.paintRadar();
    };
    card.onmouseenter = card.onfocus = () => over(true);
    card.onmouseleave = card.onblur = () => over(false);
    card.onclick = () => {
      if (fy.h.radar?.active && fy.h.radarCap?.()?.id === c.id) return this.show("play");
      this.radarBusy(card, async () => {
        this.radarPick = c.id;
        try {
          await fy.h.onStartRadarCap(c.id);
        } finally {
          this.radarPick = null;
        }
        if (fy.h.radar?.active) this.show("play");
      });
    };
    return card;
  };

  /** Choisir les playlists dont on fait un cap (petit panneau ancré sur la carte « + »). */
  P.openCapLists = function (anchor) {
    const fy = this.radarFy;
    const same = this.pickEl && this.pickUri === "caps";
    this.closePicker?.();
    if (same || !fy?.h.radarCapLists) return;
    const box = el("div", "pick");
    box.innerHTML = `<div class="pkh"><span class="sh">// UN CAP DEPUIS UNE PLAYLIST</span><button class="lt" title="Fermer (Échap)">x</button></div><div class="pkt"><span style="margin:0">le radar part de ses artistes et cherche ce qui leur ressemble</span></div>`;
    box.querySelector(".pkh button").onclick = () => this.closePicker();
    const listEl = el("div", "pkl");
    let filter = null;
    const draw = () => {
      const lists = fy.h.radarCapLists();
      const q = (filter?.value ?? "").trim().toLowerCase();
      const shown = lists.filter((p) => !q || p.name.toLowerCase().includes(q));
      listEl.replaceChildren(
        ...shown.map((p) => {
          const r = el("button", `pkr${p.on ? " on" : ""}`);
          r.append(this.thumb(p.img, 6, 4));
          r.insertAdjacentHTML("beforeend", `<span class="kn">${esc(p.name)}</span><span class="kc">${p.total ?? ""}</span><span class="ks">${p.on ? "[ok]" : p.ready ? "[+]" : "[..]"}</span>`);
          r.title = p.on ? `Retirer « ${p.name} » des caps` : p.ready ? `Faire un cap de « ${p.name} »` : "Opale n'a pas encore fini de lire cette playlist : réessaie dans un instant";
          r.onclick = () => {
            if (!p.on && !p.ready) return;
            fy.h.toggleRadarCapList(p.id);
            draw();
          };
          return r;
        }),
      );
      if (!shown.length) listEl.append(el("div", "none", lists.length ? "[0] aucune playlist ne correspond." : "[0] pas de playlist trouvée."));
    };
    if ((fy.h.radarCapLists() ?? []).length > 6) {
      const lab = el("label", "filter", `<span>&gt;</span><input placeholder="filtrer tes playlists" spellcheck="false" autocomplete="off">`);
      filter = lab.querySelector("input");
      filter.oninput = draw;
      filter.onkeydown = (e) => {
        e.stopPropagation();
        if (e.key === "Escape") this.closePicker();
      };
      box.append(lab);
    }
    box.append(listEl, el("div", "pkf", "clique pour ajouter ou retirer · échap ferme"));
    draw();
    this.root.append(box);
    this.pickEl = box;
    this.pickUri = "caps";
    const a = anchor.getBoundingClientRect();
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    box.style.left = `${Math.max(10, Math.min(innerWidth - w - 10, a.left + a.width / 2 - w / 2))}px`;
    box.style.top = `${a.top - h - 8 >= 50 ? a.top - h - 8 : Math.max(50, Math.min(innerHeight - h - 10, a.bottom + 8))}px`;
    box.classList.add("on");
    filter?.focus();
    this.pickOutside = (e) => {
      const path = e.composedPath();
      if (!path.includes(box) && !path.includes(anchor)) this.closePicker();
    };
    addEventListener("pointerdown", this.pickOutside, true);
  };

  /** Met le bloc Radar à jour : le cap affiché (survolé, ou celui en cours), les cartes des caps, les boutons. */
  P.paintRadar = function () {
    const b = this.radarEl;
    const fy = this.radarFy;
    if (!b || !fy) return;
    const r = fy.h.radar;
    const live = !!r?.active;
    const ready = !!this.radarSeeds?.length;
    const caps = fy.h.radarCaps?.() ?? [];
    const capsReady = !!fy.h.radarCapsReady?.();
    const cur = live ? fy.h.radarCap?.() ?? null : null;
    b.classList.toggle("live", live);
    this.radarCaps = caps;
    this.radarCur = cur?.id ?? null;

    // Les cartes : tes caps d'abord (du plus au moins écouté), puis ceux à explorer.
    const hue0 = hueOf(this.eng.accent());
    const list = (a, n) => esc(a.slice(0, n).join(", "));
    const row = b.querySelector(".capsh .srow");
    if (row) {
      for (const [id, card] of this.radarCapEls) {
        if (caps.some((c) => c.id === id)) continue;
        card.remove(); // playlist retirée des caps
        this.radarCapEls.delete(id);
        if (this.radarHover === id) this.radarHover = null;
      }
      for (const c of caps) {
        let card = this.radarCapEls.get(c.id);
        if (!card) this.radarCapEls.set(c.id, (card = this.radarCard(c)));
        card.classList.toggle("on", cur?.id === c.id);
        card.classList.toggle("mine", !!c.count);
        card.classList.toggle("list", !!c.list);
        card.classList.toggle("new", capsReady && !c.count);
        card.style.setProperty("--ch", `${(hue0 + capHue(+card.dataset.i) + 360) % 360}`);
        card.querySelector(".ct").textContent = c.label;
        card.querySelector(".cs").innerHTML = c.list ? `ta playlist · ${list(c.mine, 2)}` : !capsReady ? list(c.refs, 2) : c.count ? list(c.mine, 3) : `à explorer · ${list(c.refs, 2)}`;
        card.title = cur?.id === c.id ? "Cap en cours : retour au lecteur" : `Lancer le Radar, cap sur : ${c.label}`;
        if ((card.dataset.pic ?? "-") !== (c.pic ?? "")) {
          card.dataset.pic = c.pic ?? "";
          card.querySelector(".th")?.remove();
          card.querySelector(".cpl").prepend(this.thumb(c.pic || null, 18, 13, "round"));
        }
      }
      const order = [...caps].sort((x, y) => y.share - x.share).map((c) => c.id);
      if (order.join() !== this.radarOrder && !this.radarHover) {
        this.radarOrder = order.join();
        const add = row.querySelector(".capc.add");
        order.forEach((id) => row.insertBefore(this.radarCapEls.get(id), add));
      }
      row.dispatchEvent(new Event("scroll")); // les flèches de la rangée se remettent à jour
    }

    const go = b.querySelector(".rgo");
    go.textContent = live ? "■ arrêter le radar" : "|> lancer le radar";
    go.title = live ? "" : "Lance le Radar sur tes goûts du moment";
    go.disabled = !ready && !live;
    b.querySelector(".ralt").hidden = live || !fy.h.canStartFromCurrent?.();
    b.querySelector(".rask").hidden = !fy.h.aiReady?.();

    // La console : le cap survolé d'abord, sinon celui en cours, sinon « tes goûts du moment ».
    const focus = caps.find((c) => c.id === (this.radarHover ?? this.radarPick)) ?? null;
    const count = live ? `${r.count} découverte${r.count > 1 ? "s" : ""} jusqu'ici` : "";
    let name = "tes goûts du moment";
    let text;
    let state;
    if (focus && focus.id !== cur?.id) {
      name = focus.label;
      text = focus.list
        ? `ta playlist, avec <b>${list(focus.mine, 4)}</b>${focus.count > 4 ? "…" : ""} — le radar part de ses artistes, tous ensemble, et va chercher ce qui leur ressemble.`
        : !capsReady
        ? `départ autour de ${list(focus.refs, 3)}. opale regarde encore lesquels de tes artistes sont de ce coin-là<span class="dots"></span>`
        : focus.count
          ? `chez toi : <b>${list(focus.mine, 4)}</b>${focus.count > 4 ? "…" : ""} — le radar part de tes artistes du coin, puis va chercher autour.`
          : `à explorer : tu n'écoutes encore personne par là. départ autour de <b>${list(focus.refs, 3)}</b>.`;
      state = this.radarPick === focus.id ? `<span class="acc">[..]</span> le radar met le cap dessus<span class="dots"></span>` : `<span class="acc">[clic]</span> ${live ? "changer de cap" : "lancer le radar sur ce cap"}`;
    } else if (live) {
      const anchor = fy.h.radarAnchor?.() ?? "";
      if (cur) name = cur.label;
      text = cur
        ? `${anchor ? `autour de <b>${esc(anchor)}</b>. ` : ""}« changer d'ambiance », dans le lecteur, essaie un autre coin de ce cap, puis les caps voisins.`
        : `${anchor ? `autour de <b>${esc(anchor)}</b>. ` : ""}envie d'autre chose ? choisis un cap juste en dessous, le radar s'y rend tout de suite.`;
      state = `<span class="acc">[on]</span> en écoute · ${count}`;
    } else {
      text = caps.length
        ? `une radio sans fin qui mêle tes favoris et des découvertes, et qui apprend de toi. une envie précise aujourd'hui ? choisis un cap juste en dessous.`
        : `une radio sans fin qui mêle tes favoris et des découvertes, et qui apprend de toi : ce que tu écoutes jusqu'au bout l'emmène plus loin, ce que tu passes l'en éloigne.`;
      const names = (this.radarSeeds ?? []).slice(0, 3).map((x) => x.name);
      state = ready ? `<span class="acc">[ok]</span> pour commencer : ${esc(names.join(", "))}…` : `<span class="dim">[..] le radar repère des artistes pour toi…</span>`;
    }
    b.querySelector(".rname").textContent = name;
    b.querySelector(".rs").innerHTML = text;
    b.querySelector(".rst").innerHTML = state;
  };

  /** L'appli signale que le Radar a changé (lancé, arrêté, nouvelle découverte, caps repérés). */
  P.onRadar = function () {
    if (this.active && this.radarEl?.isConnected) this.paintRadar();
  };

  /** Dessine le vortex (voir SCN) : les bras en spirale, le faisceau, le cœur, la poussière qui y tombe. */
  P.drawRadar = function (now = performance.now()) {
    const b = this.radarEl;
    const fx = this.radarFx;
    if (!b?.isConnected || !fx) return;
    const cv = b.querySelector(".rdr");
    if (!cv.offsetParent || now - fx.at < (this.eng.busy() ? 70 : SCN.fps)) return;
    const dt = Math.min(0.1, (now - (fx.at || now)) / 1000);
    fx.at = now;
    const W = cv.clientWidth;
    const H = cv.clientHeight;
    if (W < 40 || H < 40) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
    }
    const live = b.classList.contains("live");
    const caps = this.radarCaps ?? [];
    const aimId = this.radarHover ?? this.radarPick ?? this.radarCur;
    const aimAt = caps.findIndex((c) => c.id === aimId);
    const picking = !!this.radarPick;
    fx.t += dt;
    const t = fx.t;
    fx.beam = (fx.beam + dt * (picking ? 4.2 : live ? 1.9 : 0.8)) % (Math.PI * 2);
    const k = parseFloat(this.$("logo").style.getPropertyValue("--k")) || 0; // le battement du son

    // Accord sur le cap visé : la teinte glisse vers la sienne, les bras s'écrivent avec les lettres de son nom.
    const hue0 = hueOf(this.eng.accent());
    fx.tune += ((aimAt >= 0 ? 1 : 0) - fx.tune) * Math.min(1, dt * 5);
    if (aimAt >= 0) {
      fx.hue += (capHue(aimAt) * 1.6 - fx.hue) * Math.min(1, dt * 5);
      fx.word = caps[aimAt].label.replace(/[^a-zà-ÿ&]/gi, "") || "opale";
    } else fx.hue += (0 - fx.hue) * Math.min(1, dt * 3);
    const tune = fx.tune;
    const hueB = hue0 + fx.hue;
    const word = fx.word;

    // Géométrie : une ellipse (disque couché), décalée vers la droite pour laisser le texte respirer.
    const wide = W > 760;
    const cx = wide ? W * 0.64 : W / 2;
    const cy = H / 2;
    const rx = Math.max(110, Math.min(wide ? W * 0.33 : W / 2 - 16, 430));
    const ry = Math.max(56, Math.min(H / 2 - 14, rx * 0.4));

    // La poussière : des grains qui spiralent du bord vers le cœur ; plus vite quand on vise un cap.
    const want = live ? 190 : 150;
    while (fx.parts.length < want) fx.parts.push({ a: Math.random() * 6.283, r: 0.2 + Math.random() * 0.95, v: 0.04 + Math.random() * 0.1 });
    const rush = 1 + tune * 2.4 + (live ? 0.8 : 0) + (picking ? 3 : 0);
    const pmap = new Map();
    for (const p of fx.parts) {
      p.r -= p.v * dt * rush;
      p.a += dt * (0.3 + (1.1 - p.r) * 0.9) * (1 + tune);
      if (p.r < 0.05) {
        p.r = 1 + Math.random() * 0.18;
        p.a = Math.random() * 6.283;
      }
      pmap.set(Math.floor((cx + Math.cos(p.a) * p.r * rx) / SCN.cw) + Math.floor((cy + Math.sin(p.a) * p.r * ry) / SCN.ch) * 4096, 1);
    }

    const g = cv.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    g.font = `700 7.4px ${u.MONO}`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    const cols = Math.floor(W / SCN.cw);
    const rows = Math.floor(H / SCN.ch);
    const coreR = 30 + k * 9 + 3 * Math.sin(t * 1.6) + tune * 5;
    const twist = 2.6 + tune * 0.5;
    const spin = t * 0.25 + (fx.spin = (fx.spin ?? 0) + dt * (tune * 0.9 + (picking ? 2.5 : 0)));
    const DATA = SCN.data;
    for (let yy = 0; yy < rows; yy++) {
      const py = (yy + 0.5) * SCN.ch;
      const v = (py - cy) / ry;
      for (let xx = 0; xx < cols; xx++) {
        const px = (xx + 0.5) * SCN.cw;
        const uu = (px - cx) / rx;
        const r = Math.hypot(uu, v);
        const n = hash2(xx, yy);
        let lum = 0;
        let hue = hueB;
        let sat = 84;
        let chr = "";
        let solid = 0; // 1 = matière pleine (cœur, faisceau) ; 2 = points nets ; 0 = semis d'autant plus serré que c'est lumineux
        if (r < 1.12) {
          let ang = Math.atan2(v, uu);
          if (ang < 0) ang += Math.PI * 2;
          let lag = fx.beam - ang;
          if (lag < 0) lag += Math.PI * 2;
          // deux bras en spirale qui tournent, plus denses vers le cœur ; le bord s'effiloche
          const arm = 0.5 + 0.5 * Math.cos(2 * (ang - Math.log(r + 0.06) * twist) - spin);
          const edge = Math.min(1, Math.max(0, (1.12 - r) * 4));
          const a4 = arm * arm * arm * arm;
          lum = (0.02 + (0.34 + tune * 0.16) * a4 * (1 - r * 0.45) + (1 - r) * (1 - r) * 0.24) * edge;
          hue = hueB + (arm - 0.5) * 34 - r * 14;
          if (tune > 0.3 && a4 > 0.35) chr = word[(xx + yy * 3) % word.length];
          // le faisceau : un trait net, puis une traîne qui s'éteint
          if (r < 1.02) {
            const sweep = Math.exp(-lag * 2.2) * Math.min(1, r * 5);
            lum += sweep * 0.5;
            sat -= sweep * 30;
            if (lag * r * rx < 3.2) {
              lum += 0.7;
              solid = 1;
            }
          }
        } else if (n > 0.982) {
          lum = 0.1 + 0.26 * (0.5 + 0.5 * Math.sin(t * 0.9 + n * 90)); // quelques étoiles autour
          solid = 2;
        }
        // le cœur
        const dc = Math.hypot(px - cx, (py - cy) * 1.2);
        if (dc < coreR * 2.4) {
          const c = Math.exp(-(dc * dc) / (coreR * coreR * 0.7));
          lum += c * (1.25 + k * 0.3);
          sat -= c * 50;
          if (c > 0.3) {
            solid = 1;
            chr = (tune > 0.5 ? word : "opale")[(xx + yy * 2) % (tune > 0.5 ? word.length : 5)];
          }
        }
        if (pmap.has(xx + yy * 4096)) {
          lum = Math.max(lum, 0.72 + tune * 0.25);
          chr = tune > 0.5 ? "*" : "+";
          solid = 1;
        }
        if (lum < 0.03) continue;
        if (!solid && n > lum * 2.3 + 0.04) continue;
        lum = Math.min(1, solid ? lum : 0.2 + lum * 1.1);
        const tw = solid === 1 ? 1 : 0.72 + 0.28 * Math.sin(t * 2.2 + n * 50);
        const m = (n * 7919) % 1;
        const ch = (chr && lum > 0.36 ? chr : "") || (solid === 2 || lum < 0.4 ? (m < 0.5 ? "." : "·") : lum < 0.62 ? ":+*"[(m * 3) | 0] : DATA[(m * DATA.length) | 0]);
        g.fillStyle = lum > 0.94 ? "#fff" : `hsl(${((hue | 0) + 720) % 360} ${Math.max(0, sat) | 0}% ${(14 + lum * tw * 66) | 0}%)`;
        g.fillText(ch, px, py);
      }
    }
    // le halo : la même image, floue, glissée dessous (c'est lui qui fait « briller » les glyphes)
    const glow = b.querySelector(".rdg");
    if (glow) {
      if (glow.width !== cv.width || glow.height !== cv.height) {
        glow.width = cv.width;
        glow.height = cv.height;
      }
      const g2 = glow.getContext("2d");
      g2.clearRect(0, 0, glow.width, glow.height);
      g2.drawImage(cv, 0, 0);
    }
  };

  /** Appelé dix fois par seconde par le thème : petites animations de ces pages. */
  // ───────────────────────── l'emblème : une opale en glyphes ─────────────────────────
  // Une petite sphère dessinée en caractères (comme les pochettes) : la lumière tourne autour, les
  // reflets glissent entre les teintes de la pochette, et elle bat avec le son.
  const ORB = { cols: 10, rows: 7, cw: 3.9, ch: 5.3, ramp: " .:-=+*#%@" };
  P.drawOrb = function (now = performance.now()) {
    const cv = this.$("orb");
    if (!cv) return;
    if (this.orbAt && now - this.orbAt < 66) return; // ~15 images/s suffisent
    this.orbAt = now;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const W = 40;
    if (cv.width !== W * dpr) cv.width = cv.height = W * dpr;
    const g = cv.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, W);
    g.font = `700 6.6px ${u.MONO}`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    // la sphère ne tourne que pendant la lecture (elle garde sa pose en pause)
    if (!this.paused) this.orbT = (this.orbT ?? 0) + 0.066;
    const t = this.orbT ?? 0;
    const k = parseFloat(this.$("logo").style.getPropertyValue("--k")) || 0;
    const [r0, g0, b0] = this.eng.accent();
    const mx = Math.max(r0, g0, b0), mn = Math.min(r0, g0, b0);
    let h = 0;
    if (mx !== mn) h = mx === r0 ? ((g0 - b0) / (mx - mn)) % 6 : mx === g0 ? (b0 - r0) / (mx - mn) + 2 : (r0 - g0) / (mx - mn) + 4;
    h = (h * 60 + 360) % 360;
    const lx = Math.cos(t * 0.9) * 0.75, ly = -0.45 + Math.sin(t * 0.5) * 0.2, lz = 0.6;
    const ll = Math.hypot(lx, ly, lz);
    const x0 = (W - ORB.cols * ORB.cw) / 2, y0 = (W - ORB.rows * ORB.ch) / 2;
    for (let y = 0; y < ORB.rows; y++) {
      for (let x = 0; x < ORB.cols; x++) {
        const nx = (x + 0.5 - ORB.cols / 2) / (ORB.cols / 2), ny = (y + 0.5 - ORB.rows / 2) / (ORB.rows / 2);
        const rr = nx * nx + ny * ny;
        if (rr > 1.02) continue;
        const nz = Math.sqrt(Math.max(0, 1 - rr));
        const dif = Math.max(0, (nx * lx + ny * ly + nz * lz) / ll);
        // « feu » de l'opale : des veines de couleur qui glissent à l'intérieur
        const fire = 0.5 + 0.5 * Math.sin(nx * 4.2 + t * 1.1 + Math.sin(ny * 5.1 - t * 0.7) * 1.6);
        const lum = Math.min(1, 0.12 + dif * 0.75 + fire * 0.22 * nz + (1 - nz) * 0.1 + k * 0.18);
        const ch = ORB.ramp[Math.min(ORB.ramp.length - 1, Math.floor(lum * ORB.ramp.length))];
        if (ch === " ") continue;
        // teintes voisines de celle de la pochette (reflets d'opale), blanc au point de lumière
        const hue = (h + (fire - 0.5) * 64 + (1 - nz) * 22 + 360) % 360;
        g.fillStyle = dif > 0.9 ? "#fff" : `hsl(${hue} ${92 - dif * 45}% ${40 + lum * 44}%)`;
        g.fillText(ch, x0 + (x + 0.5) * ORB.cw, y0 + (y + 0.5) * ORB.ch);
      }
    }
  };

  P.tickMore = function () {
    this.drawOrb();
    if (this.view === "stats" && this.statBig?.done) this.drawBig();
    if (this.$("thw").classList.contains("open")) this.renderMenuState();
  };
}
