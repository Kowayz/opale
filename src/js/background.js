// Fond d'écran vivant : à chaque titre, un nouveau « tableau » peint à partir de la pochette.
//
// Trois styles, choisis selon la pochette (et qui changent d'un titre à l'autre) :
//  - orbite    : des nappes de la pochette, aux bords fondus, qui tournent lentement chacune à son rythme ;
//  - panorama  : la pochette en grand, à peine floutée, qui glisse et zoome doucement (effet « photo ») ;
//  - nébuleuse : les couleurs vives de la pochette en nuages lumineux qui dérivent.
// Aucune forme nette : tout ce qui bouge a des bords fondus, on ne voit jamais d'angle ni de ligne.
// Au changement de titre, le nouveau tableau s'ouvre en cercle depuis la pochette.
// Tout est dessiné dans un petit canvas puis agrandi : le flou est très doux et ne coûte presque rien.

export const STYLES = {
  auto: "Varie à chaque titre",
  orbit: "Orbite",
  panorama: "Panorama",
  nebula: "Nébuleuse",
};
const SCENES = ["orbit", "panorama", "nebula"];
// Réglages par style : flou (en fraction de la largeur), saturation, luminosité.
const LOOK = {
  orbit: { blur: 0.04, sat: 1.55, bri: 1.05, glow: 0.35 },
  panorama: { blur: 0.014, sat: 1.35, bri: 1, glow: 0.4 },
  nebula: { blur: 0.05, sat: 1.3, bri: 1, glow: 0.2 },
};
// Orbite : position (fraction de l'écran), taille (fraction du plus grand côté), rotation, opacité, dérive.
const ORBIT = [
  { x: 0.5, y: 0.5, size: 1.9, spin: 0.05, alpha: 1, drift: 0 },
  { x: 0.22, y: 0.28, size: 1.15, spin: -0.08, alpha: 0.9, drift: 0.06 },
  { x: 0.8, y: 0.72, size: 1.0, spin: 0.11, alpha: 0.85, drift: 0.06 },
  { x: 0.78, y: 0.2, size: 0.7, spin: -0.14, alpha: 0.75, drift: 0.05 },
  { x: 0.25, y: 0.82, size: 0.6, spin: 0.17, alpha: 0.6, drift: 0.05 },
];
const REVEAL = 1.6; // durée de l'ouverture du nouveau tableau (s)

export class CoverBackground {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.a = makeCanvas(); // tableau courant (net)
    this.b = makeCanvas(); // tableau précédent (net)
    this.m = makeCanvas(); // nouveau tableau flouté, découpé en cercle pendant l'ouverture
    this.cur = null;
    this.prev = null;
    this.mix = 1;
    this.t = 0;
    this.speed = 0.2;
    this.targetSpeed = 0.2;
    this.lastDraw = 0;
    this.style = localStorage.getItem("bgStyle") || "auto";
    this.anchor = () => [0.5, 0.45];
    this.reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.resize();
    addEventListener("resize", () => this.resize());
    this.frame = this.frame.bind(this);
    requestAnimationFrame(this.frame);
  }

  resize() {
    // Plus l'écran est grand, plus le canvas a de pixels (le panorama garde ainsi du détail en plein écran).
    const W = Math.round(Math.min(420, Math.max(220, innerWidth / 5.5)));
    const H = Math.max(80, Math.round((W * innerHeight) / Math.max(1, innerWidth)));
    for (const c of [this.canvas, this.a, this.b, this.m]) {
      c.width = W;
      c.height = H;
    }
    this.vignette = null;
    this.dirty = true;
  }

  /** Style choisi dans le menu (« auto » = un style différent selon la pochette). */
  setStyle(style) {
    this.style = STYLES[style] ? style : "auto";
    localStorage.setItem("bgStyle", this.style);
    if (this.cur) {
      // On repeint tout de suite avec le nouveau style, avec la même ouverture qu'au changement de titre.
      this.prev = this.cur;
      this.cur = this.layer(this.cur.img, this.cur.url, this.cur.pal);
      this.startReveal();
    }
  }

  setCover(url) {
    if (!url || url === this.url) return;
    this.url = url;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (this.url !== url) return;
      this.prev = this.cur;
      this.cur = this.layer(img, url, readPalette(img));
      this.startReveal();
      this.canvas.classList.add("on");
    };
    img.src = url;
  }

  layer(img, url, pal) {
    const seed = hash(url);
    let scene = this.style;
    if (scene === "auto") {
      // Pochette sans couleurs (noir et blanc, sépia…) : pas de nébuleuse, elle serait grise.
      const choices = pal.colorful ? SCENES : SCENES.filter((s) => s !== "nebula");
      scene = choices[seed % choices.length];
      // Jamais deux fois de suite le même style.
      if (this.cur && scene === this.cur.scene) scene = choices[(seed + 1) % choices.length];
    }
    // Pochette très claire : on l'assombrit pour que le texte reste lisible ; très sombre : on l'éclaire un peu.
    const dim = Math.min(1.15, Math.max(0.4, 0.34 / Math.max(0.01, pal.lum)));
    return { img, soft: softCover(img), url, pal, scene, dim, seed: (seed % 1000) / 100 };
  }

  startReveal() {
    this.mix = this.prev ? 0 : 1;
    const [x, y] = this.anchor() ?? [0.5, 0.45];
    this.origin = [x, y];
  }

  /** Tourne pendant la lecture ; en pause il ralentit doucement jusqu'à l'arrêt (et ne calcule plus rien). */
  setPlaying(on) {
    this.targetSpeed = this.reduced ? 0 : on ? 1 : 0;
  }

  /** Voile sombre (plus marqué en mode paroles), dessiné dans le canvas plutôt qu'en calque à part. */
  setShade(alpha) {
    this.shadeTarget = alpha;
  }

  frame(ts) {
    requestAnimationFrame(this.frame);
    const moving = this.speed > 0.005 || this.targetSpeed > 0.005;
    const shading = Math.abs((this.shade ?? 0.3) - (this.shadeTarget ?? 0.3)) > 0.004;
    const animating = this.mix < 1 || this.dirty || shading;
    if (!moving && !animating) return;
    // 24 images/s : largement assez pour un mouvement aussi lent et aussi flou.
    if (ts - this.lastDraw < 41) return;
    const dt = Math.min(0.1, (ts - (this.lastDraw || ts)) / 1000);
    this.lastDraw = ts;

    this.speed += (this.targetSpeed - this.speed) * Math.min(1, dt * 1.2);
    if (this.targetSpeed === 0 && this.speed < 0.005) this.speed = 0;
    this.t += dt * this.speed;
    this.shade = (this.shade ?? 0.3) + ((this.shadeTarget ?? 0.3) - (this.shade ?? 0.3)) * Math.min(1, dt * 3);
    if (this.mix < 1) this.mix = Math.min(1, this.mix + dt / REVEAL);
    if (this.mix >= 1) this.prev = null;
    this.dirty = false;
    this.draw();
  }

  draw() {
    if (!this.cur) return;
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);

    if (this.prev) {
      paint(this.b, this.prev, this.t);
      blit(ctx, this.b, this.prev);
      // Le nouveau tableau s'ouvre en cercle depuis la pochette, avec un bord très doux.
      const m = this.m.getContext("2d");
      m.globalCompositeOperation = "source-over";
      m.clearRect(0, 0, W, H);
      paint(this.a, this.cur, this.t);
      blit(m, this.a, this.cur);
      const e = easeInOut(this.mix);
      const [ox, oy] = this.origin;
      const cx = ox * W;
      const cy = oy * H;
      const far = Math.hypot(Math.max(cx, W - cx), Math.max(cy, H - cy));
      const r = e * far * 1.35;
      const soft = far * 0.45;
      const g = m.createRadialGradient(cx, cy, Math.max(0, r - soft), cx, cy, Math.max(1, r));
      g.addColorStop(0, "rgba(0,0,0,1)");
      g.addColorStop(1, "rgba(0,0,0,0)");
      m.globalCompositeOperation = "destination-in";
      m.fillStyle = g;
      m.fillRect(0, 0, W, H);
      m.globalCompositeOperation = "source-over";
      ctx.drawImage(this.m, 0, 0);
    } else {
      paint(this.a, this.cur, this.t);
      blit(ctx, this.a, this.cur);
    }

    // Reflet de lumière qui traverse lentement l'écran (seulement pendant la lecture).
    if (this.speed > 0.05) {
      const p = (this.t * 0.035) % 1;
      const x = (p * 2.2 - 0.6) * W;
      const sweep = ctx.createLinearGradient(x - W * 0.35, 0, x + W * 0.35, H);
      sweep.addColorStop(0, "rgba(255,255,255,0)");
      sweep.addColorStop(0.5, `rgba(255,255,255,${(0.05 * this.speed).toFixed(3)})`);
      sweep.addColorStop(1, "rgba(255,255,255,0)");
      ctx.globalCompositeOperation = "screen";
      ctx.fillStyle = sweep;
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = "source-over";
    }

    // Voile + vignette directement dans l'image : deux calques plein écran de moins à superposer.
    ctx.fillStyle = `rgba(6, 6, 10, ${(this.shade ?? 0.3).toFixed(3)})`;
    ctx.fillRect(0, 0, W, H);
    if (!this.vignette) {
      const v = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.max(W, H) * 0.72);
      v.addColorStop(0, "rgba(0,0,0,0)");
      v.addColorStop(1, "rgba(0,0,0,0.42)");
      this.vignette = v;
    }
    ctx.fillStyle = this.vignette;
    ctx.fillRect(0, 0, W, H);
  }
}

// ---------- Peinture des styles ----------

/** Peint le tableau `L` (net) dans le canvas `c`. */
function paint(c, L, t) {
  const g = c.getContext("2d");
  const W = c.width;
  const H = c.height;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  g.globalCompositeOperation = "source-over";
  g.fillStyle = "#000";
  g.fillRect(0, 0, W, H);
  SCENE_PAINT[L.scene](g, W, H, L, t + L.seed * 10);
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  g.globalCompositeOperation = "source-over";
}

/** Copie le tableau net en le floutant (un peu plus grand, pour que les bords ne s'assombrissent pas). */
function blit(ctx, src, L) {
  const W = src.width;
  const H = src.height;
  const look = LOOK[L.scene];
  const blur = Math.max(2, W * look.blur);
  const pad = blur * 2;
  ctx.filter = `blur(${blur.toFixed(1)}px) saturate(${look.sat}) brightness(${(look.bri * L.dim).toFixed(3)})`;
  ctx.drawImage(src, -pad, -pad, W + pad * 2, H + pad * 2);
  // Halo : une copie très floue et lumineuse par-dessus, pour que les zones claires « brillent ».
  const big = W * 0.07;
  ctx.globalAlpha = look.glow * Math.min(1, L.dim) ** 2;
  ctx.globalCompositeOperation = "screen";
  ctx.filter = `blur(${big.toFixed(1)}px) saturate(1.6) brightness(1.15)`;
  ctx.drawImage(src, -big * 2, -big * 2, W + big * 4, H + big * 4);
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
  ctx.filter = "none";
}

const SCENE_PAINT = {
  orbit(g, W, H, L, t) {
    const M = Math.max(W, H);
    ORBIT.forEach((l, i) => {
      const x = l.x + l.drift * Math.sin(t * (0.21 + i * 0.05) + i);
      const y = l.y + l.drift * Math.cos(t * (0.17 + i * 0.04) + i * 2);
      const size = l.size * M;
      g.save();
      g.globalAlpha = l.alpha;
      g.translate(x * W, y * H);
      g.rotate(t * l.spin * 2 + i);
      g.drawImage(L.soft, -size / 2, -size / 2, size, size);
      g.restore();
    });
  },

  panorama(g, W, H, L, t) {
    const M = Math.max(W, H);
    // Un grand reflet tournant derrière, pour la profondeur…
    const back = M * 1.9;
    g.save();
    g.translate(W / 2, H / 2);
    g.rotate(t * 0.025);
    g.globalAlpha = 0.5;
    g.drawImage(L.soft, -back / 2, -back / 2, back, back);
    g.restore();
    // … et la pochette en grand qui glisse et zoome lentement (effet Ken Burns).
    const s = M * (1.22 + 0.1 * Math.sin(t * 0.06));
    const cx = W / 2 + W * 0.07 * Math.sin(t * 0.045);
    const cy = H / 2 + H * 0.12 * Math.cos(t * 0.038);
    g.globalAlpha = 0.92;
    g.drawImage(L.img, cx - s / 2, cy - s / 2, s, s);
  },

  nebula(g, W, H, L, t) {
    const M = Math.max(W, H);
    // Fond : la pochette très agrandie, assombrie.
    const s = M * 1.5;
    g.globalAlpha = 0.38;
    g.save();
    g.translate(W / 2, H / 2);
    g.rotate(-t * 0.02);
    g.drawImage(L.soft, -s / 2, -s / 2, s, s);
    g.restore();
    // Nuages de lumière aux couleurs vives de la pochette.
    g.globalAlpha = 1;
    g.globalCompositeOperation = "screen";
    L.pal.vivid.forEach((c, i) => {
      const k = i * 1.7;
      const x = W * (0.5 + 0.36 * Math.sin(t * (0.09 + i * 0.02) + k));
      const y = H * (0.5 + 0.34 * Math.cos(t * (0.07 + i * 0.015) + k * 1.3));
      const r = M * (0.42 + 0.08 * Math.sin(t * 0.11 + k));
      const grad = g.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, `rgba(${c[0]},${c[1]},${c[2]},0.85)`);
      grad.addColorStop(0.45, `rgba(${c[0]},${c[1]},${c[2]},0.3)`);
      grad.addColorStop(1, `rgba(${c[0]},${c[1]},${c[2]},0)`);
      g.fillStyle = grad;
      g.fillRect(0, 0, W, H);
    });
    g.globalCompositeOperation = "source-over";
  },

};

// ---------- Outils ----------

function makeCanvas() {
  return document.createElement("canvas");
}

/** La pochette dans un disque aux bords très fondus : en tournant, elle ne dessine aucun angle ni aucune ligne. */
function softCover(img) {
  const c = makeCanvas();
  const S = 256;
  c.width = c.height = S;
  const g = c.getContext("2d");
  g.drawImage(img, 0, 0, S, S);
  const m = g.createRadialGradient(S / 2, S / 2, S * 0.12, S / 2, S / 2, S / 2);
  m.addColorStop(0, "rgba(0,0,0,1)");
  m.addColorStop(0.55, "rgba(0,0,0,0.75)");
  m.addColorStop(1, "rgba(0,0,0,0)");
  g.globalCompositeOperation = "destination-in";
  g.fillStyle = m;
  g.fillRect(0, 0, S, S);
  return c;
}

/** Couleurs vives de la pochette (pour la nébuleuse) et si elle est colorée ou non. */
function readPalette(img) {
  const c = document.createElement("canvas");
  c.width = c.height = 24;
  const g = c.getContext("2d", { willReadFrequently: true });
  let data;
  try {
    g.drawImage(img, 0, 0, 24, 24);
    data = g.getImageData(0, 0, 24, 24).data;
  } catch {
    return { colorful: false, vivid: [], lum: 0.3 };
  }
  const buckets = new Map();
  let satSum = 0;
  let lumSum = 0;
  let n = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const gg = data[i + 1];
    const b = data[i + 2];
    const max = Math.max(r, gg, b);
    const min = Math.min(r, gg, b);
    const l = (max + min) / 510;
    const s = max === min ? 0 : (max - min) / 255 / (1 - Math.abs(2 * l - 1) || 1);
    n++;
    satSum += s;
    lumSum += (0.2126 * r + 0.7152 * gg + 0.0722 * b) / 255;
    if (s < 0.25 || l < 0.12 || l > 0.92) continue;
    let h = 0;
    if (max === r) h = ((gg - b) / (max - min) + 6) % 6;
    else if (max === gg) h = (b - r) / (max - min) + 2;
    else h = (r - gg) / (max - min) + 4;
    const key = Math.round(h * 2) % 12; // 12 familles de teintes (le rouge en une seule)
    const e = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0, s: 0 };
    e.n++;
    e.r += r;
    e.g += gg;
    e.b += b;
    e.s += s;
    buckets.set(key, e);
  }
  const vivid = [...buckets.values()]
    .filter((e) => e.n >= 4)
    .sort((x, y) => y.n * (y.s / y.n) - x.n * (x.s / x.n))
    .slice(0, 4)
    .map((e) => brighten([e.r / e.n, e.g / e.n, e.b / e.n]));
  return { colorful: satSum / Math.max(1, n) > 0.22 && vivid.length >= 1, vivid, lum: lumSum / Math.max(1, n) };
}

/** Éclaircit une couleur pour qu'elle brille sur le fond sombre. */
function brighten([r, g, b]) {
  const max = Math.max(r, g, b, 1);
  const k = Math.min(2.2, 235 / max);
  return [r, g, b].map((v) => Math.round(Math.min(255, v * k)));
}

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const easeInOut = (x) => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2);
