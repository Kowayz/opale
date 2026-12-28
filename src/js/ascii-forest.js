// La scène du Radar (thème ASCII) : une forêt de nuit et un cerf-esprit, faits de milliers de caractères.
//
// Le cerf est le Radar : ses bois sont l'antenne. À l'arrêt, il respire, bouge les oreilles et suit ta
// souris du regard. Quand le Radar tourne, il se met en marche et la forêt défile. Chaque sabot posé et
// chaque battement envoient une onde qui éclaire les troncs et l'herbe. Viser un cap fait fleurir ses bois
// à la couleur de ce cap, et son pelage s'écrit alors avec le nom du cap (sinon : tes artistes).
//
// Technique : le cerf est dessiné en formes pleines dans une petite image cachée (un point par caractère),
// puis chaque case de la grille devient un caractère, éclairé par le cerf, la lune, les ondes et la souris.

const TAU = Math.PI * 2;
const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const mix = (a, b, k) => a + (b - a) * k;
const smooth = (a, b, v) => {
  const k = clamp((v - a) / (b - a));
  return k * k * (3 - 2 * k);
};
const hash = (x, y) => {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const noise = (x, y) => {
  const xi = Math.floor(x), yi = Math.floor(y);
  const fx = x - xi, fy = y - yi;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  return mix(mix(hash(xi, yi), hash(xi + 1, yi), u), mix(hash(xi, yi + 1), hash(xi + 1, yi + 1), u), v);
};

// Le bruit, calculé une fois : le relire coûte bien moins cher que de le refaire à chaque image.
const NW = 256, NH = 128;
const noiseTable = (sx, sy, seed) => {
  const a = new Float32Array(NW * NH);
  for (let y = 0; y < NH; y++) for (let x = 0; x < NW; x++) {
    // raccord sans couture : on fond le bord droit avec le gauche
    const v = noise(x * sx + seed, y * sy + seed), w = noise((x - NW) * sx + seed, y * sy + seed);
    a[y * NW + x] = mix(v, w, smooth(NW * 0.8, NW, x));
  }
  return a;
};
const at2 = (a, x, y) => a[(y & (NH - 1)) * NW + (x & (NW - 1))];

const BARK = "|!Il1tfj:;|";
const LEAF = "&%8*oxsce;,";
const DUST = ".·:'";
const MOON = "·+c*oO0@";
const BLOOM = "*&%@xo";

// Couleurs : teinte, saturation, lumière → un nombre prêt à écrire dans l'image (bleu, vert, rouge).
const inks = new Map();
function rgb(h, s, l) {
  const a = s * Math.min(l, 1 - l);
  const f = (n) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return (f(4) << 16) | (f(8) << 8) | f(0);
}
const ink = (h, s, l) => {
  const H = ((Math.round(h / 4) % 90) + 90) % 90, S = clamp((s / 10) | 0, 0, 10), L = clamp((l / 2) | 0, 0, 50);
  const k = H * 1000 + S * 60 + L;
  let c = inks.get(k);
  if (c === undefined) inks.set(k, (c = rgb(H * 4, S / 10, L / 50)));
  return c;
};

/** Les caractères, rangés sous forme de pixels pour une taille de case donnée. */
function typeset(w, h, px) {
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  const g = cv.getContext("2d", { willReadFrequently: true });
  const all = new Map();
  return (ch) => {
    let m = all.get(ch);
    if (m) return m;
    g.clearRect(0, 0, w, h);
    g.font = `700 ${px}px "JetBrains Mono","Cascadia Mono","Cascadia Code",Consolas,"DejaVu Sans Mono",monospace`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = "#fff";
    g.fillText(ch, w / 2, h / 2 + px * 0.04);
    const d = g.getImageData(0, 0, w, h).data;
    const full = new Uint8Array(w * h); // toutes les cases : l'encre de chaque pixel
    const dots = []; // seulement les pixels encrés : position, encre
    for (let i = 0; i < w * h; i++) if ((full[i] = Math.min(255, d[i * 4 + 3] * 1.25)) > 24) dots.push(i % w, (i / w) | 0, full[i]);
    all.set(ch, (m = { full, dots: new Uint8Array(dots) }));
    return m;
  };
}

/** Forme pleine et arrondie passant par une suite de points [x, y, rayon]. */
function limb(g, pts) {
  for (let i = 0; i < pts.length; i++) {
    const [x, y, r] = pts[i];
    g.beginPath();
    g.arc(x, y, r, 0, TAU);
    g.fill();
    if (!i) continue;
    const [x0, y0, r0] = pts[i - 1];
    const a = Math.atan2(y - y0, x - x0) + Math.PI / 2;
    const c = Math.cos(a), s = Math.sin(a);
    g.beginPath();
    g.moveTo(x0 + c * r0, y0 + s * r0);
    g.lineTo(x + c * r, y + s * r);
    g.lineTo(x - c * r, y - s * r);
    g.lineTo(x0 - c * r0, y0 - s * r0);
    g.fill();
  }
}

/** Contour fermé et lisse passant par les points. */
function blob(g, p) {
  const n = p.length;
  g.beginPath();
  g.moveTo((p[n - 1][0] + p[0][0]) / 2, (p[n - 1][1] + p[0][1]) / 2);
  for (let i = 0; i < n; i++) {
    const a = p[i], b = p[(i + 1) % n];
    g.quadraticCurveTo(a[0], a[1], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
  }
  g.closePath();
  g.fill();
}

/** Articulation à deux os : où tombe le genou entre a et b (side = de quel côté il plie). */
function joint(ax, ay, bx, by, l1, l2, side) {
  const dx = bx - ax, dy = by - ay;
  const d = Math.min(l1 + l2 - 0.01, Math.max(Math.abs(l1 - l2) + 0.01, Math.hypot(dx, dy)));
  const a = Math.atan2(dy, dx) + side * Math.acos(clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1));
  return [ax + Math.cos(a) * l1, ay + Math.sin(a) * l1];
}

// Un bois, en unités du cerf, base en (0, 0), vers l'arrière puis vers le haut : [départ sur la tige, forme].
const BEAM = [[0, 0, 2.9], [-9, -9, 2.6], [-19, -21, 2.4], [-25, -36, 2.2], [-24, -52, 1.9], [-15, -66, 1.5], [-3, -75, 0.9]];
const TINES = [
  [[-2, -3, 2], [9, -7, 1.7], [19, -15, 1.3], [24, -25, 0.7]],
  [[-10, -11, 1.9], [0, -20, 1.6], [8, -31, 1.2], [10, -42, 0.7]],
  [[-22, -28, 1.9], [-11, -38, 1.5], [-3, -49, 1.1], [-1, -58, 0.7]],
  [[-25, -42, 1.8], [-36, -51, 1.4], [-42, -64, 0.8]],
  [[-23, -54, 1.7], [-29, -68, 1.3], [-28, -82, 0.7]],
  [[-17, -64, 1.4], [-16, -76, 1], [-11, -87, 0.6]],
];
const TIPS = [[24, -25], [10, -42], [-1, -58], [-42, -64], [-28, -82], [-11, -87], [-3, -75], [-31, -47], [-14, -35], [2, -23], [-20, -58], [12, -10]];

export function createForest() {
  const fx = {
    at: 0, t: 0, walk: 0, dist: 0, phase: 0, hue: 0, tune: 0, bloom: 0.25, look: 0, lookX: 0, ear: 0, earAt: 3, kick: 0, call: 0,
    rings: [], motes: [], petals: [], tips: [], word: "opale ", count: 0, mx: -1e4, my: -1e4, ml: 0,
  };
  const buf = document.createElement("canvas");
  const bg = buf.getContext("2d", { willReadFrequently: true });
  const ringLum = new Float32Array(1200);
  const ribs = noiseTable(0.9, 0.16, 5), tufts = noiseTable(0.11, 0.5, 17), mists = noiseTable(0.06, 0.16, 41);
  let grid = null; // tout ce qui dépend de la taille : cases, caractères, image
  let trees = null;

  /** Une onde part du cerf (sabot, battement, appel). */
  const ring = (power, speed = 210) => {
    fx.rings.push({ r: 12, power, speed });
    if (fx.rings.length > 7) fx.rings.shift();
  };

  function plant() {
    trees = [];
    // [profondeur, combien, largeur mini, maxi, vitesse de défilement, base (0 = horizon, 1 = premier plan)]
    for (const [d, n, w0, w1, par, base] of [[0, 36, 5, 11, 0.1, 0.03], [1, 14, 15, 27, 0.32, 0.22], [2, 2, 40, 54, 1.35, 1.1]]) {
      for (let i = 0; i < n; i++) trees.push({ d, u: (i + hash(i, d * 7) * 0.8) / n, w: mix(w0, w1, hash(i, d * 7 + 1)), par, base: base + hash(i, d * 7 + 2) * 0.1, lean: (hash(i, d * 7 + 3) - 0.5) * 0.1, seed: (i * 31 + d * 101) | 0 });
    }
  }

  /** Dessine le cerf dans l'image cachée. Rouge = son corps, vert = ses fleurs. Renvoie où sont ses pointes. */
  function stag(ox, oy, k, dir) {
    const g = bg;
    const t = fx.t;
    const w = fx.walk;
    const ph = fx.phase;
    const bob = Math.sin(ph * TAU * 2) * 1.3 * w + Math.sin(t * 1.7) * 0.8 * (1 - w);
    g.save();
    g.translate(ox, oy);
    g.scale(k * dir, k);
    const ground = 0;
    // Sabot d'une patte : posé 62 % du pas (il recule avec le sol), puis relevé et ramené devant.
    const hoof = (off, x0, reach, rest) => {
      const p = (((ph + off) % 1) + 1) % 1;
      const st = 0.62;
      let x, y = 0, fold = 0;
      if (p < st) x = mix(reach, -reach, p / st);
      else {
        const q = (p - st) / (1 - st);
        x = mix(-reach, reach, q * q * (3 - 2 * q));
        y = Math.sin(q * Math.PI) * 11;
        fold = Math.sin(q * Math.PI);
      }
      return [x0 + mix(rest, x, w), ground - y * w, fold * w];
    };
    const claw = (x, y) => {
      g.fillStyle = "#700000";
      blob(g, [[x - 2.6, y - 4], [x + 2, y - 4.4], [x + 5, y], [x - 3, y]]);
    };
    const fore = (off, x0, rest, col) => {
      const [hx, hy] = hoof(off, 33 + x0, 19, rest);
      const sx = 33 + x0, sy = -71 + bob;
      const [kx, ky] = joint(sx, sy, hx, hy - 9, 32, 32, -1);
      g.fillStyle = col;
      limb(g, [[sx, sy, 10], [mix(sx, kx, 0.5), mix(sy, ky, 0.5), 6.2], [kx, ky, 4], [mix(kx, hx, 0.5) - 0.4, mix(ky, hy - 9, 0.5), 2.5], [hx - 1.4, hy - 9, 2.8], [hx + 0.6, hy - 4, 2.4]]);
      claw(hx, hy);
    };
    const hind = (off, x0, rest, col) => {
      const [hx, hy, fold] = hoof(off, -35 + x0, 20, rest);
      const px = -31 + x0, py = -80 + bob;
      const kx = hx - 6 - fold * 9, ky = hy - 34 + fold * 5; // le jarret, un peu en arrière du sabot
      const [sx, sy] = joint(px, py, kx, ky, 27, 27, -1);
      g.fillStyle = col;
      limb(g, [[px, py, 15.5], [sx, sy, 9.5], [mix(sx, kx, 0.55), mix(sy, ky, 0.55), 5.6], [kx, ky, 4.1], [mix(kx, hx, 0.5), mix(ky, hy, 0.5), 2.6], [hx - 1.6, hy - 8, 2.8], [hx + 0.6, hy - 4, 2.4]]);
      claw(hx, hy);
    };

    // Encolure et tête : elles se lèvent et s'abaissent vers la souris, et hochent au pas.
    const look = fx.look; // −1 (baisse la tête) à 1 (lève la tête)
    const nod = Math.sin(ph * TAU * 2 + 0.8) * 2.2 * w + Math.sin(t * 0.9) * 0.9;
    const na = -0.9 - look * 0.22 + fx.lookX * 0.12; // angle de l'encolure
    const nb = [35, -90 + bob];
    const nt = [nb[0] + Math.cos(na) * 46, nb[1] + Math.sin(na) * 46 + nod];
    const nm = [mix(nb[0], nt[0], 0.52) + 4, mix(nb[1], nt[1], 0.52) + 3];
    const ha = 0.42 - look * 0.42 - fx.call * 0.75 + nod * 0.012; // inclinaison du museau
    const hc = Math.cos(ha), hs = Math.sin(ha);
    const hd = (x, y) => [nt[0] + x * hc - y * hs, nt[1] + x * hs + y * hc];

    const antler = (dx, dy, sc, lean, col, flowers) => {
      const c = Math.cos(lean + ha * 0.35), s = Math.sin(lean + ha * 0.35);
      const [bx, by] = hd(dx, dy);
      const at = ([x, y, r]) => {
        const sway = Math.sin(t * 1.3 + y * 0.03) * 0.012 * -y;
        return [bx + (x * c - y * s) * sc + sway, by + (x * s + y * c) * sc, (r ?? 0) * 1.18];
      };
      const wood = () => {
        g.fillStyle = col;
        limb(g, BEAM.map(at));
        for (const tine of TINES) limb(g, tine.map(at));
      };
      if (!flowers) return wood();
      TIPS.forEach((tip, i) => {
        const [x, y] = at(tip);
        const m = g.getTransform();
        fx.tips.push([m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f]);
        const size = clamp(fx.bloom * 1.5 - i * 0.055) * (4.6 + 2 * hash(i, 3)) * (1 + fx.kick * 0.12);
        if (size < 0.8) return;
        for (let q = 0; q < 6; q++) {
          const a = (q / 6) * TAU + i + Math.sin(t * 0.7 + i) * 0.2;
          g.fillStyle = `rgb(0,${150 + ((q * 53 + i * 31) % 100)},0)`;
          g.beginPath();
          g.arc(x + Math.cos(a) * size * 0.72, y + Math.sin(a) * size * 0.72, size * 0.56, 0, TAU);
          g.fill();
        }
        g.fillStyle = "#ff0";
        g.beginPath();
        g.arc(x, y, size * 0.3, 0, TAU);
        g.fill();
      });
      wood(); // le bois passe devant ses fleurs : on lit toujours bien l'antenne
    };

    // Le côté éloigné d'abord, plus sombre
    antler(5, -8, 0.9, 0.34, "#8c0000", false);
    fore(0.75 + 0.5, 3, 7, "#5a0000");
    hind(0.5, 4, 9, "#5a0000");

    // Queue
    const tail = Math.sin(t * 2.3) * 0.25 * (0.4 + fx.ear);
    g.fillStyle = "#e00000";
    limb(g, [[-45, -88 + bob, 4.4], [-52 - tail * 6, -80 + bob, 4.2], [-54 - tail * 9, -71 + bob, 2]]);

    // Corps : du plus sombre (ventre) au plus clair (dos), avec l'épaule et la cuisse en relief
    const br = Math.sin(t * 1.7) * 0.9;
    const G = (x0, y0, x1, y1, stops) => {
      const q = g.createLinearGradient(x0, y0, x1, y1);
      stops.forEach(([o, v]) => q.addColorStop(o, `rgb(${v},0,0)`));
      return q;
    };
    const fur = G(0, -106, 0, -54, [[0, 255], [0.3, 200], [0.66, 122], [1, 62]]);
    hind(0, 0, -3, G(0, -98, 0, 0, [[0, 225], [0.3, 190], [0.6, 165], [1, 215]]));
    g.fillStyle = fur;
    blob(g, [[-47, -86 + bob], [-42, -98 + bob], [-24, -99 + bob], [2, -95 + bob], [20, -101 + bob], [36, -106 + bob], [50, -92 + bob], [49, -72 + bob], [36, -59 + bob + br], [10, -57 + bob + br], [-14, -64 + bob + br], [-34, -66 + bob]]);
    const bump = (x, y, r, v) => {
      const q = g.createRadialGradient(x, y, 1, x, y, r);
      q.addColorStop(0, `rgba(${v},0,0,.75)`);
      q.addColorStop(1, `rgba(${v},0,0,0)`);
      g.fillStyle = q;
      g.beginPath();
      g.arc(x, y, r, 0, TAU);
      g.fill();
    };
    bump(-32, -84 + bob, 17, 255);
    bump(-8, -76 + bob, 13, 110);
    bump(33, -82 + bob, 16, 250);
    fore(0.25 + 0.5, 0, -2, G(0, -84, 0, 0, [[0, 215], [0.45, 180], [1, 220]]));

    // Encolure (avec sa crinière) et tête
    g.fillStyle = G(nb[0] - 12, 0, nb[0] + 34, 0, [[0, 206], [0.45, 182], [1, 92]]);
    limb(g, [[nb[0] - 1, nb[1] + 4, 20], [nm[0] - 1, nm[1], 14], [nt[0] - 1, nt[1] + 3, 9.6]]);
    g.fillStyle = "rgb(150,0,0)";
    for (let i = 0; i < 6; i++) {
      const q = i / 5; // mèches sous la gorge
      const x = mix(nt[0] + 6, nb[0] + 18, q), y = mix(nt[1] + 9, nb[1] + 14, q);
      limb(g, [[x, y, 5], [x + 3 + Math.sin(t * 1.6 + i) * 0.8, y + 9, 1.2]]);
    }
    // oreilles
    const flick = fx.ear * Math.sin(t * 26) * 0.35;
    const earAt = (x, y, a, v) => {
      const [ex, ey] = hd(x, y);
      g.save();
      g.translate(ex, ey);
      g.rotate(a);
      g.fillStyle = `rgb(${v},0,0)`;
      g.beginPath();
      g.ellipse(-9, 0, 10, 3.9, 0, 0, TAU);
      g.fill();
      g.restore();
    };
    earAt(1, -5, 0.75 + flick, 120);
    g.fillStyle = G(...hd(0, -12), ...hd(0, 14), [[0, 255], [0.5, 236], [1, 120]]);
    blob(g, [[-11, 3], [-8, -8], [2, -12], [12, -10.5], [22, -5], [32, -2.5], [39, 0], [41, 5], [37, 9], [28, 8.5], [20, 10], [11, 13], [0, 13], [-9, 10]].map(([x, y]) => hd(x, y)));
    earAt(-2, -5, 0.35 + flick, 245);
    antler(-1, -9, 1, -0.1, "#ff0000", true);
    // joue, naseau et bouche
    const shade = (x, y, rr, v, a) => {
      const [cx, cy] = hd(x, y);
      const q = g.createRadialGradient(cx, cy, 0.5, cx, cy, rr);
      q.addColorStop(0, `rgba(${v},0,0,${a})`);
      q.addColorStop(1, `rgba(${v},0,0,0)`);
      g.fillStyle = q;
      g.beginPath();
      g.arc(cx, cy, rr, 0, TAU);
      g.fill();
    };
    shade(4, 5, 8, 255, 0.5);
    shade(21, 7, 7, 70, 0.75);
    shade(37.5, 1.5, 3.2, 30, 0.95);
    g.strokeStyle = "rgba(50,0,0,.8)";
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(...hd(39, 6));
    g.lineTo(...hd(27, 5.4));
    g.stroke();
    const eye = hd(12, -4.4);
    g.fillStyle = "#200000";
    g.beginPath();
    g.arc(eye[0], eye[1], 2.9, 0, TAU);
    g.fill();
    g.fillStyle = "#0000ff"; // bleu : la lueur de l'œil
    g.beginPath();
    g.arc(eye[0] + 0.8, eye[1] - 0.7, 0.95, 0, TAU);
    g.fill();
    g.restore();
    return { head: [ox + dir * k * nt[0], oy + k * nt[1]] };
  }

  /**
   * Dessine une image. st = { live, picking, aim (nom du cap visé ou ""), hue (teinte de base), hueAim (écart
   * de teinte du cap), words (texte du pelage), mouse: [x, y] ou null, kick (0 à 1), count (découvertes) }.
   */
  function draw(cv, glow, st, now) {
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
    if (!grid || grid.w !== cv.width || grid.h !== cv.height || grid.dpr !== dpr) {
      // Cases en pixels entiers : chaque caractère tombe juste, sans bavure.
      const cw = Math.round(4.6 * dpr), ch = Math.round(7 * dpr);
      const cols = Math.ceil(cv.width / cw), rows = Math.ceil(cv.height / ch);
      const img = new ImageData(cv.width, cv.height);
      grid = { w: cv.width, h: cv.height, dpr, cw, ch, cols, rows, img, px: new Uint32Array(img.data.buffer), n: new Float32Array(cols * rows), type: typeset(cw, ch, 7.6 * dpr) };
      for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) grid.n[y * cols + x] = hash(x, y);
    }
    const { cols, rows, px: out, type } = grid;
    const CW = grid.cw / dpr, CH = grid.ch / dpr;
    if (!trees) plant();

    // ── le temps qui passe
    const t = (fx.t += dt);
    fx.kick = Math.max(st.kick || 0, fx.kick * Math.exp(-dt * 6));
    fx.walk += ((st.live || st.picking ? 1 : 0) - fx.walk) * Math.min(1, dt * 1.6);
    const pace = fx.walk * (st.picking ? 1.5 : 1);
    const before = fx.phase;
    fx.phase += dt * 0.62 * pace;
    const wide = W > 760;
    const k = Math.min(1.42, (H - 40) / 238); // taille du cerf
    const step = 38 * k * (1 / 0.62); // distance d'un pas complet, pour que les sabots ne glissent pas
    fx.dist += (fx.phase - before) * step;
    for (const off of [0, 0.25, 0.5, 0.75]) if (fx.walk > 0.4 && Math.floor(fx.phase + off) !== Math.floor(before + off)) ring(0.42);
    if ((st.kick || 0) > 0.5 && t - (fx.beatAt ?? 0) > 0.42) {
      fx.beatAt = t;
      ring(0.5 + 0.3 * st.kick, 260);
    }
    if (st.count > fx.count && fx.count) call();
    fx.count = st.count || 0;
    fx.call *= Math.exp(-dt * 1.5);
    fx.tune += ((st.aim ? 1 : 0) - fx.tune) * Math.min(1, dt * 4);
    fx.hue += ((st.aim ? st.hueAim : 0) - fx.hue) * Math.min(1, dt * (st.aim ? 5 : 3));
    fx.bloom += ((st.aim ? 1 : st.live ? 0.62 : 0.3) - fx.bloom) * Math.min(1, dt * 1.8);
    if ((fx.earAt -= dt) < 0) {
      fx.earAt = 2.5 + Math.random() * 5;
      fx.ear = 1;
    }
    fx.ear *= Math.exp(-dt * 4);

    // ── où est le cerf, et où regarde-t-il
    const dir = -1; // il marche vers le texte
    const ox = wide ? W * 0.655 : W * 0.56;
    const oy = H - (wide ? 44 : 22);
    const mouse = st.mouse;
    const hx = ox - 66 * k, hy = oy - 128 * k;
    if (mouse) {
      fx.mx = mouse[0];
      fx.my = mouse[1];
    }
    fx.ml += ((mouse ? 1 : 0) - fx.ml) * Math.min(1, dt * 4);
    const idleLook = Math.sin(t * 0.31) * 0.35 + Math.sin(t * 0.13 + 2) * 0.3;
    const aimY = mouse ? clamp((hy + 30 - mouse[1]) / 130, -1, 1) : idleLook * (1 - fx.walk * 0.5);
    const aimX = mouse ? clamp((hx - mouse[0]) / 420, -0.7, 1) : 0;
    fx.look += (aimY - fx.look) * Math.min(1, dt * 3.2);
    fx.lookX += (aimX - fx.lookX) * Math.min(1, dt * 3.2);

    // ── image cachée : le cerf, au pixel près, dans son rectangle
    const bx0 = Math.max(0, Math.floor((ox - 125 * k) * dpr)), by0 = 0;
    const bw = Math.min(cv.width - bx0, Math.ceil(200 * k * dpr)), bh = Math.min(cv.height, Math.ceil((oy + 6) * dpr));
    if (buf.width !== bw || buf.height !== bh) {
      buf.width = bw;
      buf.height = bh;
    }
    bg.setTransform(1, 0, 0, 1, 0, 0);
    bg.clearRect(0, 0, bw, bh);
    bg.setTransform(dpr, 0, 0, dpr, -bx0, -by0);
    fx.tips.length = 0;
    const { head } = stag(ox, oy, k, dir);
    const px = bg.getImageData(0, 0, bw, bh).data;

    // ── ondes : une table « distance → lumière », lue par toutes les cases
    ringLum.fill(0);
    fx.rings = fx.rings.filter((r) => {
      r.r += r.speed * dt;
      const p = r.power * Math.exp(-r.r / 330);
      if (p < 0.02) return false;
      const c = r.r / 2;
      for (let i = Math.max(0, (c - 16) | 0); i < Math.min(1200, c + 5); i++) {
        const d = (i - c) / (i > c ? 2.2 : 7);
        ringLum[i] += p * Math.exp(-d * d);
      }
      return true;
    });

    // ── pétales et lucioles
    const gy0 = H * 0.7; // l'horizon
    const spawn = fx.bloom * fx.bloom * (3 + 9 * fx.tune) * dt;
    if (fx.tips.length && Math.random() < spawn && fx.petals.length < 70) {
      const [tx, ty] = fx.tips[(Math.random() * fx.tips.length) | 0];
      fx.petals.push({ x: (tx + bx0) / dpr, y: ty / dpr, v: 14 + Math.random() * 16, a: Math.random() * 6, life: 1 });
    }
    const wind = 10 + 16 * fx.walk + Math.sin(t * 0.5) * 7;
    const sparks = new Map();
    const put = (x, y, v) => {
      const i = Math.floor(x / CW) + Math.floor(y / CH) * cols;
      if (x >= 0 && x < W && y >= 0 && y < H) sparks.set(i, v);
    };
    fx.petals = fx.petals.filter((p) => {
      if (p.y < oy + (p.a - 3) * 5) {
        p.y += p.v * dt;
        p.x += (wind + Math.sin(t * 2 + p.a) * 16) * dt;
      } else {
        p.x += fx.dist - (fx.dist0 ?? fx.dist); // posé : il recule avec le sol
        p.life -= dt * 0.35;
      }
      if (p.life <= 0) return false;
      put(p.x, p.y, p.life);
      return true;
    });
    const wantMotes = 26 + Math.min(40, fx.count);
    while (fx.motes.length < wantMotes) fx.motes.push({ x: Math.random() * W, y: H * (0.35 + Math.random() * 0.6), a: Math.random() * TAU, s: 0.5 + Math.random() });
    for (const m of fx.motes) {
      m.x += (Math.cos(m.a + t * 0.4 * m.s) * 9 + (fx.dist - (fx.dist0 ?? fx.dist)) / Math.max(dt, 1e-3) * 0.7) * dt;
      m.y += Math.sin(m.a * 2 + t * 0.6 * m.s) * 7 * dt;
      if (m.x > W + 10) m.x -= W + 20;
      if (m.x < -10) m.x += W + 20;
      const b = Math.sin(t * m.s * 1.9 + m.a * 3);
      if (b > 0.1) put(m.x, m.y, 2 + b);
    }
    fx.dist0 = fx.dist;

    // ── les arbres visibles, par profondeur
    const span = [W * 1.15, W * 1.25, W * 2.2];
    const cur = trees.map((tr) => {
      const s = span[tr.d];
      const x = ((((tr.u * s + fx.dist * tr.par) % s) + s) % s) - (s - W) / 2;
      return { ...tr, x, by: gy0 + (H - gy0) * tr.base };
    });
    const colTree = [new Array(cols).fill(null), new Array(cols).fill(null), new Array(cols).fill(null)];
    for (const tr of cur) {
      const reach = tr.w * 1.9 + H * Math.abs(tr.lean) + 6;
      for (let c = Math.max(0, Math.floor((tr.x - reach) / CW)); c < Math.min(cols, (tr.x + reach) / CW); c++) (colTree[tr.d][c] ??= []).push(tr);
    }
    const bark = (tr, x, y) => {
      if (y > tr.by) return -1;
      const up = (tr.by - y) / H;
      const flare = 1 + 1.1 * Math.exp(-up * 15) + 0.12 * Math.sin(up * 9 + tr.seed);
      const cx = tr.x + tr.lean * (tr.by - y);
      const q = (x - cx) / (tr.w * 0.5 * flare * (1 - up * 0.22));
      return q > -1 && q < 1 ? q : -1;
    };

    // ── la lune, derrière ses bois
    const mx = ox - 26 * k, my = oy - 150 * k, mr = 80 * k;
    const hue = st.hue + fx.hue;
    const words = st.aim ? st.aim.toLowerCase().replace(/[^\p{L}\p{N}&]+/gu, "") + "·" : st.words || "opale·";
    const glowR = (112 + fx.kick * 26 + fx.tune * 22 + fx.call * 60) * k;
    const bodyY = oy - 92 * k;
    const scroll = Math.round(fx.dist / CW);
    const stride = grid.w;
    out.fill(0);

    /** Pose un caractère dans l'image. */
    const put1 = (ch, c, r, color) => {
      const d = type(ch).dots;
      const o = r * grid.ch * stride + c * grid.cw;
      const edge = stride - c * grid.cw;
      for (let q = 0; q < d.length; q += 3) if (d[q] < edge) out[o + d[q + 1] * stride + d[q]] = (d[q + 2] << 24) | color;
    };

    const beatL = fx.kick * 0.09;
    for (let r = 0; r < rows; r++) {
      const y = (r + 0.5) * CH;
      const z = (y - gy0) / (H - gy0); // profondeur du sol : 0 à l'horizon, 1 tout devant
      const dy = y - bodyY;
      const gy = (y - oy) * (y - oy) * 9;
      const top = 0.45 + 0.55 * smooth(0, 0.5, y / H);
      const near = smooth(-0.02, 0.3, z);
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const x = (c + 0.5) * CW;
        const n = grid.n[i];

        // lumière reçue ici : le cerf, les ondes, la souris
        const dx = x - ox;
        const d2 = dx * dx + dy * dy;
        const wave = ringLum[(Math.sqrt(z > 0 ? dx * dx + gy : d2) / 2) | 0] || 0;
        const ux = x - fx.mx, uy = y - fx.my;
        const torch = fx.ml > 0.02 ? fx.ml * Math.exp(-(ux * ux + uy * uy) / 9800) * 1.15 : 0;

        const sp = sparks.get(i);
        if (sp !== undefined) {
          if (sp <= 1) put1(n < 0.5 ? "*" : "'", c, r, ink(hue, 92, 30 + sp * 45));
          else put1(sp > 2.75 ? "o" : "·", c, r, ink(hue + 34, 90, 30 + (sp - 2) * 50));
          continue;
        }

        let l = 0;
        let h = hue;
        let s = 60;
        let ch = "";

        // troncs du milieu, puis du fond
        let hit = false;
        const mdx = x - mx, mdy = y - my;
        const inMoon = mdx * mdx + mdy * mdy < mr * mr;
        for (let layer = 1; layer >= (inMoon ? 1 : 0) && !hit; layer--) {
          const list = colTree[layer][c];
          if (!list) continue;
          for (const tr of list) {
            const q = bark(tr, x, y);
            if (q === -1) continue;
            hit = true;
            const lit = Math.exp(-d2 / (glowR * glowR * 2.2));
            const wx = Math.round((x - tr.x) / CW);
            const rib = at2(ribs, wx + tr.seed, r);
            const side = clamp(0.5 + q * Math.sign(ox - tr.x) * 0.62); // la face tournée vers le cerf
            l = ((layer ? 0.1 : 0.05) + (layer ? 0.78 : 0.42) * lit * (0.15 + side) + wave * (layer ? 0.8 : 0.5) * (0.35 + side * 0.65) + torch * 0.6) * (0.3 + rib) * top;
            h = hue - 20 + layer * 8 + side * 10;
            s = 46 + lit * 30;
            if (inMoon) l *= 0.4; // devant la lune, un tronc est une ombre
            if (n <= 0.24 + l * 2.6) ch = BARK[Math.floor(hash(wx + tr.seed, r) * BARK.length)];
            break;
          }
        }

        if (!hit && z > 0) {
          // l'herbe : des brins penchés par le vent, qui passent du sombre au vif sous la lumière
          const wx = c - Math.round((fx.dist * (0.25 + z * 0.9)) / CW);
          const v = hash(wx, r);
          const tuft = at2(tufts, wx, r);
          const gust = Math.sin(wx * 0.07 - t * 1.6 + r * 0.35) + Math.sin(wx * 0.023 + t * 0.7);
          const pool = Math.exp(-(dx * dx + gy) / (glowR * glowR * 2.6));
          l = (0.05 + z * 0.05 + pool * 0.66 + wave * 0.95 + torch * 0.7) * (0.35 + tuft) * (0.8 + 0.2 * gust) * (0.35 + 0.65 * near);
          if (Math.abs(dx + 4) < 56 * k && Math.abs(y - oy) < 6) l *= 0.4; // l'ombre du cerf, sous lui
          h = hue + 4 + (tuft - 0.5) * 26;
          s = 58 + pool * 25;
          if (v > 0.985 - pool * 0.012) {
            l = l * 1.5 + 0.1;
            h = hue + 24;
            ch = "o";
          } else if (v <= 0.42 + l * 1.7) ch = gust > 0.75 ? "/" : gust < -0.75 ? "\\" : v < 0.25 ? "|" : v < 0.6 ? "/" : v < 0.9 ? "\\" : ",";
        } else if (!hit) {
          // le ciel entre les arbres : la lune, sa brume, le feuillage qui pend
          const ddx = mdx, ddy = mdy;
          const md = Math.sqrt(ddx * ddx + ddy * ddy);
          if (md < mr) {
            const e = md / mr;
            const crater = at2(mists, 40 + c - Math.round(mx / CW), 40 + r * 2 - Math.round(my / CH) * 2) * 0.75 + at2(tufts, c * 2, r) * 0.25;
            const lamp = clamp(0.66 - ((ddx * 0.5 + ddy * 0.7) / mr) * 0.4);
            l = (0.14 + 0.62 * lamp) * (0.4 + crater * 0.95) + smooth(0.82, 1, e) * 0.16 + beatL + wave * 0.2;
            h = hue - 6 + crater * 30;
            s = 30;
            ch = MOON[Math.floor(clamp(crater * 1.1 + (n - 0.5) * 0.25, 0, 0.99) * MOON.length)];
          } else {
            const halo = Math.exp(-(md - mr) / (44 * k));
            const mist = at2(mists, c - ((scroll * 0.12) | 0), r);
            l = halo * 0.3 * (0.5 + mist * 0.7) + smooth(0.5, 1, 1 + z * 1.4) * 0.1 * mist + wave * 0.16 + torch * 0.22;
            h = hue + 4;
            if (n <= l * 2.8) ch = DUST[((n * 991) % 4) | 0];
            else if (n > 0.9965) {
              ch = "·";
              l = 0.25 + 0.2 * Math.sin(t + n * 9000);
            }
          }
          const leaf = at2(mists, c - ((scroll * 0.1) | 0), 3) * 10 + at2(tufts, c - ((scroll * 0.1) | 0), 9) * 5;
          if (r < leaf && n < 0.85 - (0.5 * r) / leaf) {
            l = (0.07 + torch * 0.6 + wave * 0.5 + Math.exp(-md / (90 * k)) * 0.34) * (0.4 + n * 0.8);
            h = hue - 12;
            s = 48;
            ch = LEAF[((n * 1733) % LEAF.length) | 0];
          }
        }
        if (l < 0.028 || !ch) continue;
        put1(ch, c, r, ink(h, s, 7 + Math.min(1, l) * 66));
      }
    }

    // ── le cerf : chaque pixel de son corps prend la lumière de la forme et l'encre du texte. Le texte est
    // accroché au corps, pas à l'écran : il ne grésille pas quand le cerf bouge.
    const skin = fx.skin ??= new Uint32Array(256), petal = fx.petal ??= new Uint32Array(256);
    for (let v = 0; v < 256; v++) {
      const q = v / 255;
      skin[v] = q > 0.93 ? 0xffffff : rgb((((hue + 10 - q * 8) % 360) + 360) % 360, clamp(0.95 - q * 0.35), 0.1 + q * 0.8);
      petal[v] = rgb((((hue - 8 + q * 22) % 360) + 360) % 360, 0.92, 0.2 + q * 0.62);
    }
    const tw = grid.cw, th = grid.ch;
    const wl = words.length;
    const lift = 1 + fx.kick * 0.14;
    for (let ty = 0; ty * th < bh; ty++) {
      for (let tx = 0; tx * tw < bw; tx++) {
        const text = type(words[(tx + ty * 5) % wl]).full;
        let bud = null;
        for (let yy = 0; yy < th; yy++) {
          const py = ty * th + yy;
          if (py >= bh) break;
          let p = (py * bw + tx * tw) * 4;
          let o = py * stride + bx0 + tx * tw;
          for (let xx = 0; xx < tw && tx * tw + xx < bw; xx++, p += 4, o++) {
            const a = px[p + 3];
            if (a < 40) continue;
            if (px[p + 2] > 100) {
              out[o] = 0xffffffff;
              continue;
            }
            const m = yy * tw + xx;
            const isPetal = px[p + 1] > 60 && px[p + 1] >= px[p];
            let lum, inkA, col;
            if (isPetal) {
              bud ??= type(BLOOM[(tx * 7 + ty * 3) % BLOOM.length]).full;
              lum = px[p + 1];
              inkA = 0.26 + (bud[m] / 255) * 0.74;
              col = petal[lum];
            } else {
              lum = Math.min(255, px[p] * lift) | 0;
              // les parties les plus claires (dos, bois, front) sont presque pleines, le reste est fait de lettres
              const base = lum > 196 ? 0.16 + (lum - 196) * 0.0066 : 0.16;
              inkA = base + (text[m] / 255) * (1 - base);
              col = skin[lum];
            }
            out[o] = ((Math.min(1, inkA * (0.35 + lum / 300)) * a) << 24) | col;
          }
        }
      }
    }

    // ── tout devant : de gros troncs sombres, juste un liseré de lumière ; ils passent devant le cerf
    for (let c = 0; c < cols; c++) {
      if (!colTree[2][c]) continue;
      for (let r = 0; r < rows; r++) {
        const x = (c + 0.5) * CW, y = (r + 0.5) * CH;
        for (const tr of colTree[2][c]) {
          const q = bark(tr, x, y);
          if (q === -1) continue;
          for (let yy = 0; yy < grid.ch; yy++) {
            const o = (r * grid.ch + yy) * stride + c * grid.cw;
            if (o < out.length) out.fill(0, o, Math.min(o + grid.cw, (r * grid.ch + yy + 1) * stride));
          }
          const n = grid.n[r * cols + c];
          const dx = x - ox, dy = y - bodyY;
          const dd = Math.sqrt(dx * dx + dy * dy);
          const wx = Math.round((x - tr.x) / CW);
          const rib = at2(ribs, wx + tr.seed, r);
          const ux = x - fx.mx, uy = y - fx.my;
          const edge = smooth(0.35, 1, q * Math.sign(ox - tr.x));
          const l = (0.075 + edge * (0.12 + 0.5 * Math.exp(-(dd * dd) / (glowR * glowR * 3)) + (ringLum[(dd / 2) | 0] || 0) * 0.7) + fx.ml * 0.5 * Math.exp(-(ux * ux + uy * uy) / 7200)) * (0.35 + rib);
          if (n < 0.4 + l * 2) put1(BARK[Math.floor(hash(wx + tr.seed, r) * BARK.length)], c, r, ink(hue - 14, 46, 6 + l * 60));
        }
      }
    }
    const g = cv.getContext("2d");
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.putImageData(grid.img, 0, 0);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.font = `700 8px "JetBrains Mono","Cascadia Mono","Cascadia Code",Consolas,"DejaVu Sans Mono",monospace`;
    g.textAlign = "center";
    g.textBaseline = "middle";

    // l'étincelle qui descend dans les bois à chaque découverte
    if (fx.call > 0.05) {
      g.fillStyle = "#fff";
      for (let q = 0; q < 9; q++) {
        const f = (1 - fx.call) * 1.3 - q * 0.05;
        if (f < 0 || f > 1) continue;
        g.fillText("*+·"[q % 3], mix(head[0] + 50 * k, head[0], f) + Math.sin(f * 14 + q) * 9, mix(-6, head[1] - 12 * k, f));
      }
    }

    // le halo : la même image, floutée par la feuille de style et glissée dessous
    if (glow) {
      const gw = Math.round(W / 2), gh = Math.round(H / 2);
      if (glow.width !== gw || glow.height !== gh) {
        glow.width = gw;
        glow.height = gh;
      }
      const g2 = glow.getContext("2d");
      g2.clearRect(0, 0, gw, gh);
      g2.drawImage(cv, 0, 0, gw, gh);
    }
  }

  /** Le cerf lève la tête et appelle : une grande onde traverse la forêt. */
  function call() {
    fx.call = 1;
    ring(1, 240);
    ring(0.6, 170);
  }

  return { draw, call, fx };
}
