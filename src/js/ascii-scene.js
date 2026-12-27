// Thème ASCII — la scène en haut des pages (album, playlist, artiste, meilleur résultat).
//
// La pochette y est faite des mêmes glyphes que celle du lecteur, mais la matière ne tient pas en place :
//   album     le bord droit s'effrite, les signes partent dans le vent derrière le titre ;
//   playlist  elle perd ses lettres comme un arbre ses pétales (ce sont celles de son nom) ;
//   artiste   un portrait rond, avec son nom en orbite autour.
// Le curseur la disperse, et elle bat avec la musique.
//
// Une seule fonction : createCoverScene(eng, opts) → { draw(now, kick) }

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (v) => ((v = clamp(v, 0, 1)), v * v * (3 - 2 * v));
const hash = (x, y) => {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const PAD = 12; // colonnes de marge à droite de la pochette, pour les glyphes qui s'en détachent

/**
 * eng = le moteur (ascii-engine.js) ; opts = {
 *   canvas     le calque de la scène, plus large que la pochette
 *   slot       l'élément qui marque la place de la pochette (même parent positionné)
 *   image      la pochette chargée
 *   kind       "album" | "playlist" | "artist"
 *   word       le nom : lettres qui tombent (playlist) ou en orbite (artiste)
 *   mono       police
 *   text       élément à garder lisible (les signes passent derrière, atténués)
 * }
 */
export function createCoverScene(eng, { canvas, slot, image, kind, word, mono, text }) {
  const g = canvas.getContext("2d");
  const round = kind === "artist";
  const letters = [...(word || "opale").toUpperCase().replace(/\s+/g, " ").trim()];
  const petals = letters.filter((c) => c !== " ");
  const sky = eng.tint(image)?.rgb ?? eng.accent();
  const skyA = sky.join(",");
  const parts = [];
  const ly = document.createElement("canvas"); // les glyphes de la pochette
  const lx = ly.getContext("2d");
  const halo = document.createElement("canvas"); // la lueur : la scène en tout petit, floutée, ajoutée par-dessus
  const hx = halo.getContext("2d");
  let geo = null;
  let last = 0;
  let born = 0;
  let owed = 0;
  let odd = 0;

  /** Où est la pochette, quelle finesse, quelles cellules s'effritent : refait seulement si la place change. */
  function layout() {
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
    const w = slot.offsetWidth;
    if (W < 60 || H < 60 || w < 40) return false;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    // tout se mesure depuis le coin du calque (il déborde du bloc qui contient la pochette)
    const cr = canvas.getBoundingClientRect();
    const sr = slot.getBoundingClientRect();
    const tr = text?.getBoundingClientRect();
    const x = Math.round(sr.left - cr.left);
    const y = Math.round(sr.top - cr.top);
    const tx = tr ? Math.round(tr.left - cr.left) : W;
    const ty = tr ? Math.round(tr.top - cr.top) : 0;
    const mix = eng.coverMix();
    const key = [W, H, w, x, y, tx, ty, dpr, mix].join();
    if (geo?.key === key) return true;
    const at = eng.atlas();
    const cw = at.w / dpr;
    const ch = at.h / dpr;
    const cols = Math.round(w / cw);
    const rows = Math.round(slot.offsetHeight / ch);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    halo.width = Math.ceil(W / 7);
    halo.height = Math.ceil(H / 7);
    const cells = eng.cells(image, cols, rows);
    const n = cols * rows;
    const noise = new Float32Array(n);
    const ero = new Float32Array(n); // 0 = tient bien · 1 = déjà parti
    const edge = []; // les cellules d'où partent les particules
    for (let i = 0; i < n; i++) {
      const cx = i % cols;
      const cy = (i / cols) | 0;
      const u = (cx + 0.5) / cols;
      const v = (cy + 0.5) / rows;
      noise[i] = hash(cx, cy);
      let e;
      if (round) {
        const r = Math.hypot(u - 0.5, v - 0.5) * 2;
        e = r > 1 ? 9 : smooth((r - 0.86) / 0.2) * 0.85;
      } else if (kind === "playlist") e = smooth((u * 0.72 + v * 0.6 - 0.72) / 0.6);
      else e = smooth((u - 0.5) / 0.52);
      ero[i] = e;
      if (e > 0.12 && e < 2 && cells.lum[i] > 0.12) edge.push(i);
    }
    // couleurs : les colonnes de marge reprennent celles du bord
    const col = document.createElement("canvas");
    col.width = cols + PAD;
    col.height = rows;
    const cx2 = col.getContext("2d");
    cx2.drawImage(cells.canvas, 0, 0);
    cx2.drawImage(cells.canvas, cols - PAD, 0, PAD, rows, cols, 0, PAD, rows);
    ly.width = (cols + PAD) * at.w;
    ly.height = rows * at.h;
    // la vraie pochette, glissée dessous, qui s'efface avec les glyphes
    const gh = document.createElement("canvas");
    gh.width = cols * 8;
    gh.height = rows * 11;
    const gx = gh.getContext("2d");
    const iw = image.naturalWidth || image.width;
    const ih = image.naturalHeight || image.height;
    const s = Math.min(iw, ih);
    gx.imageSmoothingQuality = "high";
    gx.filter = "brightness(.74) saturate(1.12)";
    gx.drawImage(image, (iw - s) / 2, (ih - s) / 2, s, s, 0, 0, gh.width, gh.height);
    gx.filter = "none";
    const mk = document.createElement("canvas");
    mk.width = cols;
    mk.height = rows;
    const mx = mk.getContext("2d");
    const md = mx.createImageData(cols, rows);
    for (let i = 0; i < n; i++) md.data[i * 4 + 3] = 255 * clamp(1 - ero[i] * 1.5, 0, 1);
    mx.putImageData(md, 0, 0);
    gx.globalCompositeOperation = "destination-in";
    gx.drawImage(mk, 0, 0, gh.width, gh.height);
    geo = { key, W, H, dpr, x, y, cw, ch, cols, rows, n, lum: cells.lum, rgb: cells.rgb, noise, ero, edge, col, gh, at, tx, mix, ty };
    return true;
  }

  function spawn(burst) {
    const { edge, cols, cw, ch, x, y, rgb, at } = geo;
    if (!edge.length) return;
    const i = edge[(Math.random() * edge.length) | 0];
    const px = x + ((i % cols) + 0.5) * cw;
    const py = y + (((i / cols) | 0) + 0.5) * ch;
    // une couleur trop sombre ne se verrait pas en vol : on la tire vers celle de la page
    const r = rgb[i * 4], v = rgb[i * 4 + 1], b = rgb[i * 4 + 2];
    const k = Math.max(r, v, b) < 90 ? 0.7 : kind === "playlist" ? 0.35 : 0.12;
    const c = [r, v, b].map((q, j) => (q + (sky[j] - q) * k) | 0).join(",");
    const out = burst ? 30 + Math.random() * 90 : 0;
    parts.push({
      x: px,
      y: py,
      vx: round ? (px - (x + (cols * cw) / 2)) * 0.12 + out * 0.3 : 6 + out,
      vy: (Math.random() - 0.5) * (round ? 12 : 16),
      s: Math.random(),
      life: 1,
      rate: kind === "playlist" ? 0.16 + Math.random() * 0.14 : round ? 0.5 + Math.random() * 0.5 : 0.17 + Math.random() * 0.3,
      g: kind === "playlist" ? petals[(Math.random() * petals.length) | 0] : at.chars[(at.ramp - 9 + Math.random() * 9) | 0],
      c,
    });
  }

  function draw(now, kick = 0) {
    if (!layout()) return;
    const dt = Math.min(0.08, (now - (last || now)) / 1000);
    last = now;
    born += dt;
    odd ^= 1;
    const t = now / 1000;
    const { W, H, dpr, x, y, cw, ch, cols, rows, lum, noise, ero, at, tx, ty, mix } = geo;
    const w = cols * cw;
    const h = rows * ch;
    const m = eng.mouse();
    const box = canvas.getBoundingClientRect();
    const mxp = m.x - box.left;
    const myp = m.y - box.top;
    const lit = m.x > -999 && mxp > x - 90 && mxp < x + w + 90 && myp > y - 60 && myp < y + h + 60;
    const p = Math.min(1, born / 1.15); // arrivée : la pochette se reconstitue
    const tick = (t * 7) | 0;

    // ── les glyphes de la pochette (une image sur deux suffit, sauf quand on y touche) ──
    const front = [];
    if (odd || lit || p < 1) {
      const { w: aw, h: ah, ramp: RN, scr: SN } = at;
      const mcx = (mxp - x) / cw;
      const mcy = (myp - y) / ch;
      const beat = 1 + kick * 0.15;
      lx.setTransform(1, 0, 0, 1, 0, 0);
      lx.globalCompositeOperation = "source-over";
      lx.clearRect(0, 0, ly.width, ly.height);
      for (let i = 0; i < lum.length; i++) {
        const e = ero[i];
        if (e > 2) continue;
        const cx = i % cols;
        const cy = (i / cols) | 0;
        const nz = noise[i];
        // le bord vit : il avance et recule par vagues
        const gone = e * (1.06 + 0.16 * Math.sin(cy * 0.33 + t * 0.9) + 0.1 * Math.sin(cx * 0.21 - t * 0.6));
        if (nz < gone * 0.96) continue;
        let r = 1;
        if (p < 1) {
          const dx = cx / cols - (round ? 0.5 : 0.1);
          const dy = cy / rows - 0.5;
          r = (p * 1.9 - (Math.hypot(dx, dy) * 0.95 + nz * 0.35)) * 5;
          if (r <= 0) continue;
          if (r < 1) {
            if (lum[i] > 0.05 || nz > 0.8) front.push(cx, cy, RN + (((nz * 997 + tick * 7) | 0) % SN));
            continue;
          }
        }
        const l = lum[i] * (0.9 + 0.1 * Math.sin(cx * 0.22 + cy * 0.17 - t * 1.5)) * beat;
        let gi = (l * (RN - 0.01)) | 0;
        if (((nz * 9973 + tick * 13) | 0) % 100 < 4) gi++;
        let ox = e > 0.05 ? e * e * nz * (14 + 6 * Math.sin(t * 1.3 + nz * 9)) : 0;
        let oy = 0;
        if (lit) {
          // le curseur écarte la matière
          const dx = cx - mcx;
          const dy = (cy - mcy) * (ch / cw);
          const dd = Math.sqrt(dx * dx + dy * dy);
          if (dd < 9) {
            const s = 1 - dd / 9;
            ox += (dx / (dd + 0.6)) * s * s * 26;
            oy += (dy / (dd + 0.6)) * s * s * 20;
            if (s > 0.45 && nz > 0.45) gi = RN + (((nz * 997 + tick * 5) | 0) % SN);
          }
        }
        if (gi >= RN + SN || gi <= 0) continue;
        if (gi >= RN && !lit) gi = RN - 1;
        lx.drawImage(at.canvas, gi * aw, 0, aw, ah, (cx * aw + ox * dpr) | 0, (cy * ah + oy * dpr) | 0, aw, ah);
      }
      lx.globalCompositeOperation = "source-in";
      lx.imageSmoothingEnabled = false;
      lx.drawImage(geo.col, 0, 0, ly.width, ly.height);
    }

    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;
    g.clearRect(0, 0, W, H);

    // lueur de la page derrière la pochette
    const cxp = x + w / 2;
    const cyp = y + h / 2;
    const R = w * (0.95 + 0.06 * kick);
    const gr = g.createRadialGradient(cxp, cyp, w * 0.2, cxp, cyp, R);
    gr.addColorStop(0, `rgba(${skyA},${0.2 + 0.12 * kick})`);
    gr.addColorStop(1, `rgba(${skyA},0)`);
    g.fillStyle = gr;
    g.fillRect(cxp - R, 0, R * 2, H);

    if (round) orbit(false, t, kick, p);

    g.globalCompositeOperation = "screen";
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = "high";
    if (mix > 0.01) {
      g.globalAlpha = clamp(mix * 0.95, 0, 1) * smooth(p * 1.7 - 0.7);
      g.drawImage(geo.gh, x, y, w, h);
    }
    g.globalCompositeOperation = "lighter";
    g.globalAlpha = mix <= 0.6 ? 1 : 1 - (mix - 0.6) * 1.2;
    g.drawImage(ly, x, y, ly.width / dpr, ly.height / dpr);
    g.globalAlpha = 1;
    for (let k = 0; k < front.length; k += 3) g.drawImage(at.canvas, front[k + 2] * at.w, 0, at.w, at.h, x + front[k] * cw, y + front[k + 1] * ch, cw, ch);

    // ── ce qui s'envole ──
    const rate = (kind === "playlist" ? 26 : round ? 9 : 92) * smooth(p * 1.4 - 0.4) * (1 + kick * 1.6);
    owed += rate * dt;
    while (owed > 1) {
      owed--;
      if (parts.length < 380) spawn(kick > 0.7 && Math.random() < 0.3);
    }
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = `700 ${kind === "playlist" ? 11 : 9}px ${mono}`;
    for (let k = parts.length - 1; k >= 0; k--) {
      const q = parts[k];
      q.life -= q.rate * dt;
      if (q.life <= 0 || q.x > W + 20 || q.y > H + 20) {
        parts[k] = parts[parts.length - 1];
        parts.pop();
        continue;
      }
      if (kind === "playlist") {
        // un pétale : il tombe en se balançant, poussé par une brise
        q.vx += (30 + 34 * Math.sin(t * 1.5 + q.s * 40) - q.vx) * dt * 1.6;
        q.vy += (26 + 16 * Math.cos(t * 1.9 + q.s * 40) - q.vy) * dt * 1.6;
      } else if (!round) {
        // le vent : un courant qui ondule, plus rapide à mesure qu'on s'éloigne de la pochette
        const far = clamp((q.x - x - w * 0.6) / 260, 0, 1);
        q.vx += (30 + 165 * far + 55 * q.s - q.vx) * dt * 1.5;
        q.vy += (Math.sin(q.x * 0.014 + t * 0.8 + q.s * 2.4) * 30 * (0.4 + far) - q.vy) * dt * 2.2;
      }
      if (lit) {
        const dx = q.x - mxp;
        const dy = q.y - myp;
        const dd = dx * dx + dy * dy;
        if (dd < 4900) {
          const f = (1 - Math.sqrt(dd) / 70) * 420 * dt;
          q.vx += (dx / 70) * f * 3;
          q.vy += (dy / 70) * f * 3;
        }
      }
      q.x += q.vx * dt;
      q.y += q.vy * dt;
      const fade = Math.min(1, q.life * 1.8) * Math.min(1, (1 - q.life) * 9 + 0.25);
      const quiet = q.x > tx - 14 && q.y > ty - 8 ? 0.5 : 1; // derrière le texte : en sourdine
      g.fillStyle = `rgba(${q.c},${(fade * quiet).toFixed(2)})`;
      const gl = kind !== "playlist" && q.life < 0.55 && q.s > 0.5 ? (q.life < 0.3 ? "." : ":") : q.g;
      if (kind === "playlist") {
        const a = Math.sin(t * 1.7 + q.s * 30) * 0.9;
        const c = Math.cos(a) * dpr;
        const s = Math.sin(a) * dpr;
        g.setTransform(c, s, -s, c, q.x * dpr, q.y * dpr);
        g.fillText(gl, 0, 0);
      } else g.fillText(gl, q.x, q.y);
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (round) orbit(true, t, kick, p);

    // la lueur : tout ce qui vient d'être dessiné, en tout petit et flou, rajouté par-dessus
    hx.globalCompositeOperation = "source-over";
    hx.clearRect(0, 0, halo.width, halo.height);
    hx.imageSmoothingQuality = "high";
    hx.filter = "blur(1.3px)";
    hx.drawImage(canvas, 0, 0, halo.width, halo.height);
    hx.filter = "none";
    g.globalCompositeOperation = "lighter";
    g.globalAlpha = 0.24 + 0.22 * kick;
    g.drawImage(halo, 0, 0, W, H);
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;
  }

  /** Le nom de l'artiste, en deux anneaux inclinés autour du portrait ; il passe derrière puis devant. */
  function orbit(near, t, kick, p) {
    const { x, y, cw, ch, cols, rows, W } = geo;
    const r = (cols * cw) / 2;
    const cx = x + r;
    const cy = y + (rows * ch) / 2;
    const rx = Math.min(r * 1.42, cx - 8, W - cx - 8);
    const seq = [...letters, " ", "·", " "];
    const tilt = -0.27;
    const ct = Math.cos(tilt);
    const st = Math.sin(tilt);
    g.textAlign = "center";
    g.textBaseline = "middle";
    for (let ring = 0; ring < 2; ring++) {
      const a = rx * (ring ? 1 : 0.9);
      const b = a * (ring ? 0.3 : 0.25);
      const step = ring ? 10.5 : 9;
      const turns = Math.max(1, Math.round((TAU * a * 0.74) / step / seq.length));
      const n = turns * seq.length;
      g.font = `700 ${near ? (ring ? 12 : 10) : ring ? 9.5 : 8.5}px ${mono}`;
      for (let i = 0; i < n; i++) {
        const c = seq[i % seq.length];
        if (c === " ") continue;
        const th = -((i / n) * TAU) + t * (ring ? 0.2 : -0.14);
        const z = Math.sin(th);
        if (z > 0 !== near) continue;
        const ex = Math.cos(th) * a;
        const ey = z * b;
        const px = cx + ex * ct - ey * st;
        const py = cy + ex * st + ey * ct;
        if (!near && Math.hypot(px - cx, py - cy) < r * 0.94) continue; // caché par le portrait
        const al = (near ? 0.7 + 0.3 * z : 0.5 + 0.3 * z) * smooth(p * 2 - 0.9);
        const hot = near && z > 0.9;
        g.fillStyle = hot ? `rgba(255,255,255,${al})` : `rgba(${skyA},${Math.min(1, al + kick * 0.2)})`;
        g.fillText(c, px, py);
      }
    }
  }

  /** La page a été redessinée autour de la même pochette : la scène continue à sa nouvelle place. */
  function rebind(s, t) {
    slot = s;
    text = t;
    geo = null;
  }

  return { draw, rebind, tint: eng.tint(image) };
}
