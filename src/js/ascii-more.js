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
    else if (this.view === "stats") this.renderStats();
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

  P.renderStats = function () {
    const v = this.$("vStats");
    const st = this.a.stats;
    v.innerHTML = "";
    v.scrollTop = 0;
    const p = el("div", "panel stats");
    v.append(p);
    if (!st?.store) {
      p.append(el("div", "none", "[--] les stats ne sont pas disponibles."));
      return;
    }
    st.prepare?.();
    const S = st.store;
    const scope = (this.statScope ??= "month");
    const tot = S.totals(scope);
    const prof = st.profile?.() ?? {};
    const month = new Date().toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
    const sinceText = new Date(S.d.since).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });

    // en-tête + onglets
    const head = el("div", "sth", `<div><div class="kind">// TES STATS · ${esc(scope === "month" ? month : `depuis le ${sinceText}`).toUpperCase()}</div><h1 class="glow">${esc((prof.name ?? "toi").toLowerCase())}</h1></div>`);
    const tabs = el("div", "tabs2");
    for (const [key, label] of [["month", "ce mois-ci"], ["all", "depuis le début"]]) {
      const b = el("button", `tab${scope === key ? " on" : ""}`, label);
      b.onclick = () => {
        if (this.statScope === key) return;
        this.statScope = key;
        this.renderStats();
      };
      tabs.append(b);
    }
    head.append(tabs);
    p.append(head);

    // grands chiffres
    const hours = Math.floor(tot.ms / 3600000);
    const mins = Math.round((tot.ms % 3600000) / 60000);
    const num = (val, label) => `<div class="num"><b class="glow">${esc(val)}</b><span>${esc(label)}</span></div>`;
    p.append(
      el(
        "div",
        "nums",
        num(hours ? `${hours} h ${pad2(mins)}` : `${mins} min`, "d'écoute") +
          num(String(tot.n), tot.n > 1 ? "écoutes" : "écoute") +
          num(String(tot.artists), tot.artists > 1 ? "artistes" : "artiste") +
          num(String(tot.tracks), tot.tracks > 1 ? "titres différents" : "titre"),
      ),
    );

    // ta façon d'écouter
    const hb = st.summary?.(scope);
    if (hb && hb.n >= 5) {
      const pct = Math.round(hb.fullShare * 100);
      const when = hb.skips ? `quand tu passes un titre, c'est en moyenne au bout de ${Math.max(1, Math.round(hb.avgSkip / 1000))} s.` : "tu ne passes presque jamais un titre.";
      p.append(el("div", "habit", `${bar(hb.fullShare, 30)} <b>${pct} %</b> de tes titres écoutés jusqu'au bout. <span class="dim">${when}</span>`));
    }

    const tracks = S.top(scope, "t");
    const artists = S.top(scope, "a");
    const albums = S.top(scope, "al");
    if (!tracks.length && !artists.length) {
      p.append(el("div", "none", scope === "month" ? "[0] rien d'écouté ce mois-ci pour l'instant.<br>lance un titre : il compte à partir de 30 secondes." : "[0] pas encore d'écoute comptée.<br>lance un titre : il compte à partir de 30 secondes."));
    }

    const openArtist = async (a) => {
      let id = a.sid;
      if (!id && a.name) id = (await sp.search(a.name).catch(() => null))?.artists?.items?.[0]?.id;
      if (id) this.show("coll", { type: "artist", id, name: a.name });
    };
    const artistThumb = (a, cols, rows) => {
      const node = this.thumb(a.img ?? S.artistImage?.(a.id), cols, rows, "round");
      node.dataset.artist = a.id;
      return node;
    };

    // artiste n°1
    if (artists[0]) {
      const a = artists[0];
      const hero = el("div", "hero");
      hero.append(artistThumb(a, 30, 21));
      hero.append(el("div", "htx", `<div class="kind">// TON ARTISTE N°1</div><div class="hn glow">${esc(a.name ?? "")}</div><div class="sub">${plays(a.count)} · ${fmtDuration(a.ms)}</div><div class="hb">${bar(1, 34)}</div>`));
      hero.title = "Ouvrir l'artiste";
      hero.onclick = () => openArtist(a);
      p.append(hero);
    }

    // tops : titres | artistes
    const row = (i, thumb, name, sub, x, max, title, go) => {
      const r = el("div", "trow");
      r.append(el("span", "rk", pad2(i + 1)), thumb);
      r.append(el("div", "tx", `<div class="tn">${esc(name ?? "")}${sub ? `<small>${esc(sub)}</small>` : ""}</div><div class="tb">${bar(max ? x.count / max : 0, 18)}<span>${plays(x.count)} · ${fmtDuration(x.ms)}</span></div>`));
      r.title = title;
      r.onclick = go;
      return r;
    };
    const cols = el("div", "tcols");
    if (tracks.length) {
      const col = el("div", "tcol", `<h4>// TOP 5 TITRES</h4>`);
      const max = tracks[0].count;
      tracks.forEach((t, i) =>
        col.append(
          row(i, this.thumb(sharp(t.img), 8, 6), t.name, t.artists, t, max, "Écouter ce titre", () => {
            st.play?.(t.id);
            this.show("play");
          }),
        ),
      );
      cols.append(col);
    }
    if (artists.length > 1) {
      const col = el("div", "tcol", `<h4>// TOP 5 ARTISTES</h4>`);
      const max = artists[0].count;
      artists.forEach((a, i) => col.append(row(i, artistThumb(a, 8, 6), a.name, "", a, max, "Ouvrir l'artiste", () => openArtist(a))));
      cols.append(col);
    }
    if (cols.children.length) p.append(cols);

    // top albums
    if (albums.length) {
      p.append(el("h4", "", "// TOP 5 ALBUMS"));
      const cs = el("div", "cards");
      const max = albums[0].count;
      albums.forEach((a, i) => {
        const c = el("div", "card");
        c.append(this.thumb(sharp(a.img), 26, 19));
        c.insertAdjacentHTML("beforeend", `<div class="ct"><span class="acc">${pad2(i + 1)}</span> ${esc(a.name ?? "")}</div><div class="cs">${esc(a.artist ?? "")}</div><div class="cs">${bar(max ? a.count / max : 0, 10)} ${plays(a.count)}</div>`);
        c.title = "Ouvrir l'album";
        c.onclick = () => this.show("coll", { type: "album", id: idOf(a.id), name: a.name });
        cs.append(c);
      });
      p.append(cs);
    }

    // mois par mois
    const months = Object.entries(S.d.months ?? {})
      .filter(([, m]) => m?.n)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .slice(-12);
    if (months.length) {
      p.append(el("h4", "", "// MOIS PAR MOIS"));
      const max = Math.max(...months.map(([, m]) => m.ms), 1);
      const box = el("div", "months");
      for (const [key, m] of months) {
        const [yy, mm] = key.split("-").map(Number);
        const label = new Date(yy, (mm || 1) - 1, 1).toLocaleDateString("fr-FR", { month: "short", year: "2-digit" });
        box.append(el("div", "mrow2", `<span class="ml">${esc(label)}</span>${bar(m.ms / max, 36)}<span class="mv">${fmtDuration(m.ms)} · ${plays(m.n)}</span>`));
      }
      p.append(box);
    }

    p.append(el("div", "foot", `-- compté par opale depuis le ${esc(sinceText)} · une écoute compte à partir de 30 s --`));
    this.fillStatImages(S, artists, v);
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
      c.onclick = () => this.show("coll", { type: "album", id: idOf(a.uri), name: a.name });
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

  P.radarBlock = function (fy) {
    const b = el("section", "radar");
    b.innerHTML = `<pre class="rdr"></pre><div class="rtx"><div class="kind">// RADAR OPALE</div><div class="rt glow">tes sons, et ceux que tu vas aimer</div><div class="rs">une radio sans fin qui mêle tes favoris et des découvertes, et qui apprend de toi : ce que tu écoutes jusqu'au bout l'emmène plus loin, ce que tu passes l'en éloigne.</div><div class="rst"></div><div class="racts"><button class="btn pri rgo"></button><button class="btn ralt" title="Lance le Radar dans l'ambiance du titre que tu écoutes">depuis le son en cours</button></div><label class="filter rask"><span>&gt;</span><input placeholder="demande au radar… « un truc posé pour bosser », « de la drill UK »" spellcheck="false" autocomplete="off"><button class="lt">ok</button></label></div>`;
    this.radarEl = b;
    this.radarFy = fy;
    this.radarSeeds = fy.data?.radar ?? null;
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

  /** Met le bloc Radar à jour (lancé ou non, nombre de découvertes). */
  P.paintRadar = function () {
    const b = this.radarEl;
    const fy = this.radarFy;
    if (!b || !fy) return;
    const r = fy.h.radar;
    const live = !!r?.active;
    const ready = !!this.radarSeeds?.length;
    b.classList.toggle("live", live);
    const go = b.querySelector(".rgo");
    go.textContent = live ? "■ arrêter le radar" : "|> lancer le radar";
    go.disabled = !ready && !live;
    b.querySelector(".ralt").hidden = live || !fy.h.canStartFromCurrent?.();
    b.querySelector(".rask").hidden = !fy.h.aiReady?.();
    const names = (this.radarSeeds ?? []).slice(0, 3).map((x) => x.name);
    b.querySelector(".rst").innerHTML = live
      ? `<span class="acc">[on]</span> en écoute · ${r.count} découverte${r.count > 1 ? "s" : ""} jusqu'ici`
      : ready
        ? `<span class="acc">[ok]</span> pour commencer : ${esc(names.join(", "))}…`
        : `<span class="dim">[..] le radar repère des artistes pour toi…</span>`;
  };

  /** L'appli signale que le Radar a changé (lancé, arrêté, nouvelle découverte). */
  P.onRadar = function () {
    if (this.active && this.radarEl?.isConnected) this.paintRadar();
  };

  /** Écran radar en caractères : un faisceau qui tourne, et les artistes repérés qui s'allument à son passage. */
  P.drawRadar = function () {
    const b = this.radarEl;
    if (!b?.isConnected) return;
    const pre = b.querySelector(".rdr");
    const live = b.classList.contains("live");
    const t = performance.now() / 1000;
    const beam = (t * (live ? 2.6 : 1.1)) % (Math.PI * 2);
    const Wc = 23;
    const Hc = 11;
    const cx = 11;
    const cy = 5;
    const R = 5.2;
    const blips = (this.radarSeeds ?? []).slice(0, 7).map((s) => {
      const h = hashStr(s.name ?? "");
      const a = ((h % 628) / 100) % (Math.PI * 2);
      const d = 1.4 + ((h >>> 9) % 34) / 10;
      return { x: Math.round(cx + Math.cos(a) * d * 2), y: Math.round(cy + Math.sin(a) * d), a };
    });
    let out = "";
    for (let y = 0; y < Hc; y++) {
      for (let x = 0; x < Wc; x++) {
        const dx = (x - cx) / 2;
        const dy = y - cy;
        const d = Math.hypot(dx, dy);
        if (d > R + 0.3) {
          out += " ";
          continue;
        }
        let ang = Math.atan2(dy, dx);
        if (ang < 0) ang += Math.PI * 2;
        let lag = beam - ang; // retard sur le faisceau : 0 = dessous, plus grand = passé depuis longtemps
        if (lag < 0) lag += Math.PI * 2;
        const bl = blips.find((q) => q.x === x && q.y === y);
        if (x === cx && y === cy) out += "<b>o</b>";
        else if (bl) out += lag < 2.4 ? "<b>*</b>" : "<i>·</i>";
        else if (lag < 0.2 && d <= R) out += "<b>#</b>";
        else if (lag < 0.55 && d <= R) out += "+";
        else if (lag < 1.1 && d <= R) out += "<i>-</i>";
        else if (Math.abs(d - R) < 0.36) out += "<i>:</i>";
        else if (Math.abs(d - R * 0.5) < 0.3) out += "<i>.</i>";
        else out += " ";
      }
      out += "\n";
    }
    pre.innerHTML = out;
  };

  /** Appelé dix fois par seconde par le thème : petites animations de ces pages. */
  P.tickMore = function () {
    if (this.view === "search" && this.radarEl?.isConnected) this.drawRadar();
    if (this.$("thw").classList.contains("open")) this.renderMenuState();
  };
}
