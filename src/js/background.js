// Fond vivant : la pochette, floutée et découpée en plusieurs couches qui tournent lentement,
// chacune à son rythme. Tout est dessiné dans un tout petit canvas puis agrandi, ce qui donne
// un flou très doux pour presque rien en calcul.

const WIDTH = 160; // largeur interne du canvas (en pixels)

// Couches : position (x, y en fraction de l'écran), taille (fraction du plus grand côté),
// vitesse de rotation (radians / s), opacité, et amplitude de dérive.
const LAYERS = [
  { x: 0.5, y: 0.5, size: 1.9, spin: 0.05, alpha: 1, drift: 0 },
  { x: 0.22, y: 0.28, size: 1.15, spin: -0.08, alpha: 0.9, drift: 0.06 },
  { x: 0.8, y: 0.72, size: 1.0, spin: 0.11, alpha: 0.85, drift: 0.06 },
  { x: 0.78, y: 0.2, size: 0.7, spin: -0.14, alpha: 0.75, drift: 0.05 },
  { x: 0.25, y: 0.82, size: 0.6, spin: 0.17, alpha: 0.6, drift: 0.05 },
];

export class CoverBackground {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.off = document.createElement("canvas");
    this.octx = this.off.getContext("2d");
    this.cur = null;
    this.prev = null;
    this.mix = 1; // fondu entre l'ancienne et la nouvelle pochette (0 → 1)
    this.t = 0;
    this.speed = 0.2;
    this.targetSpeed = 0.2;
    this.lastDraw = 0;
    this.reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.resize();
    addEventListener("resize", () => this.resize());
    this.frame = this.frame.bind(this);
    requestAnimationFrame(this.frame);
  }

  resize() {
    const h = Math.max(60, Math.round((WIDTH * innerHeight) / Math.max(1, innerWidth)));
    for (const c of [this.canvas, this.off]) {
      c.width = WIDTH;
      c.height = h;
    }
    this.dirty = true;
  }

  setCover(url) {
    if (!url || url === this.url) return;
    this.url = url;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (this.url !== url) return;
      this.prev = this.cur;
      this.cur = img;
      this.mix = 0;
      this.canvas.classList.add("on");
    };
    img.src = url;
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
    const interval = 41;
    if (ts - this.lastDraw < interval) return;
    const dt = Math.min(0.1, (ts - (this.lastDraw || ts)) / 1000);
    this.lastDraw = ts;

    this.speed += (this.targetSpeed - this.speed) * Math.min(1, dt * 1.2);
    if (this.targetSpeed === 0 && this.speed < 0.005) this.speed = 0;
    this.t += dt * this.speed;
    this.shade = (this.shade ?? 0.3) + ((this.shadeTarget ?? 0.3) - (this.shade ?? 0.3)) * Math.min(1, dt * 3);
    if (this.mix < 1) this.mix = Math.min(1, this.mix + dt / 1.8);
    if (this.mix >= 1) this.prev = null;
    this.dirty = false;
    this.draw();
  }

  drawLayers(img, alpha) {
    const g = this.octx;
    const W = this.off.width;
    const H = this.off.height;
    const M = Math.max(W, H);
    const t = this.t;
    LAYERS.forEach((l, i) => {
      const x = l.x + l.drift * Math.sin(t * (0.21 + i * 0.05) + i);
      const y = l.y + l.drift * Math.cos(t * (0.17 + i * 0.04) + i * 2);
      const size = l.size * M;
      g.save();
      g.globalAlpha = alpha * l.alpha;
      g.translate(x * W, y * H);
      g.rotate(t * l.spin * 2 + i);
      g.drawImage(img, -size / 2, -size / 2, size, size);
      g.restore();
    });
  }

  draw() {
    if (!this.cur) return;
    const g = this.octx;
    const W = this.off.width;
    const H = this.off.height;
    g.globalAlpha = 1;
    g.fillStyle = "#000";
    g.fillRect(0, 0, W, H);
    if (this.prev) this.drawLayers(this.prev, 1);
    this.drawLayers(this.cur, this.prev ? easeInOut(this.mix) : 1);

    const ctx = this.ctx;
    ctx.clearRect(0, 0, W, H);
    ctx.filter = "blur(7px) saturate(1.5)";
    ctx.drawImage(this.off, -14, -14, W + 28, H + 28);
    ctx.filter = "none";
    // Voile + vignette directement dans l'image : deux calques plein écran de moins à superposer.
    ctx.fillStyle = `rgba(6, 6, 10, ${(this.shade ?? 0.3).toFixed(3)})`;
    ctx.fillRect(0, 0, W, H);
    if (!this.vignette || this.vignette.w !== W || this.vignette.h !== H) {
      const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.max(W, H) * 0.72);
      g.addColorStop(0, "rgba(0,0,0,0)");
      g.addColorStop(1, "rgba(0,0,0,0.45)");
      this.vignette = { w: W, h: H, g };
    }
    ctx.fillStyle = this.vignette.g;
    ctx.fillRect(0, 0, W, H);
  }
}

const easeInOut = (x) => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2);
