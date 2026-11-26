// Couleurs du fond tirées de la pochette en cours.

const canvas = document.createElement("canvas");
canvas.width = canvas.height = 40;
const ctx = canvas.getContext("2d", { willReadFrequently: true });
const root = document.documentElement.style;
let lastUrl = "";

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

const hsl = (h, s, l) => `hsl(${h.toFixed(0)} ${(s * 100).toFixed(0)}% ${(l * 100).toFixed(0)}%)`;
const hueDist = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

/** Regroupe les pixels par teinte et renvoie les couleurs dominantes, les plus vives d'abord. */
function palette(img) {
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const buckets = new Map();
  for (let i = 0; i < data.length; i += 4) {
    const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
    if (l < 0.08 || l > 0.95) continue;
    const key = s < 0.12 ? "gray" : Math.round(h / 24);
    const b = buckets.get(key) ?? { n: 0, h: 0, s: 0, l: 0, sx: 0, sy: 0 };
    b.n++;
    b.s += s;
    b.l += l;
    // Moyenne circulaire de la teinte
    b.sx += Math.cos((h * Math.PI) / 180);
    b.sy += Math.sin((h * Math.PI) / 180);
    buckets.set(key, b);
  }
  return [...buckets.entries()]
    .map(([key, b]) => ({
      n: b.n,
      gray: key === "gray",
      h: ((Math.atan2(b.sy, b.sx) * 180) / Math.PI + 360) % 360,
      s: b.s / b.n,
      l: b.l / b.n,
      score: b.n * (key === "gray" ? 0.25 : 0.4 + b.s / b.n),
    }))
    .sort((a, b) => b.score - a.score);
}

/** Couleurs d'une pochette, sans les appliquer : { c1, c2, c3, base, accent } (ou null). */
export async function coverColors(url) {
  let colors;
  try {
    colors = palette(await loadImage(url));
  } catch {
    return null;
  }
  return colors.length ? themeFrom(colors) : null;
}

export async function applyCoverTheme(url) {
  if (!url || url === lastUrl) return;
  lastUrl = url;
  const t = await coverColors(url);
  if (url !== lastUrl || !t) return; // image illisible : on garde les couleurs actuelles
  for (const k of ["c1", "c2", "c3", "base", "accent", "l1", "l2", "l3"]) root.setProperty(`--${k}`, t[k]);
  localStorage.setItem("theme", JSON.stringify(t)); // au prochain lancement, on repart de ces couleurs
}

// Couleurs de la dernière pochette, appliquées dès le chargement (écran de démarrage compris).
try {
  const saved = JSON.parse(localStorage.getItem("theme") || "null");
  if (saved) for (const k of Object.keys(saved)) root.setProperty(`--${k}`, saved[k]);
} catch {}

/**
 * Couleurs du logo : les teintes les plus VIVES de la pochette (pas les plus présentes),
 * pour que l'anneau change vraiment d'un titre à l'autre, même sur une pochette sombre.
 */
function logoColors(colors) {
  const total = colors.reduce((n, c) => n + c.n, 0) || 1;
  const vivid = colors
    .filter((c) => !c.gray && c.s > 0.14 && c.n / total > 0.012)
    .sort((a, b) => b.n * b.s * b.s - a.n * a.s * a.s);
  const picked = [];
  for (const c of vivid) {
    if (picked.every((p) => hueDist(p.h, c.h) > 25)) picked.push(c);
    if (picked.length === 3) break;
  }
  // Pochette en noir et blanc : anneau argenté nacré.
  if (!picked.length) return ["hsl(0 0% 94%)", "hsl(228 14% 64%)", "hsl(0 0% 76%)"];
  // Une ou deux teintes seulement : on complète avec des teintes voisines.
  while (picked.length < 3) {
    const p = picked[0];
    picked.push({ ...p, h: (p.h + (picked.length === 1 ? 38 : -38) + 360) % 360 });
  }
  return picked.map((p) => hsl(p.h, Math.min(0.95, Math.max(0.62, p.s * 1.35)), 0.64));
}

function themeFrom(colors) {
  // Trois teintes bien distinctes si possible.
  const picked = [];
  for (const c of colors) {
    if (picked.every((p) => c.gray || p.gray || hueDist(p.h, c.h) > 30)) picked.push(c);
    if (picked.length === 3) break;
  }
  while (picked.length < 3) {
    const p = picked[0];
    picked.push({ ...p, h: (p.h + 28 * picked.length) % 360 });
  }

  // Couleurs saturées mais assez sombres pour garder le texte lisible.
  const [a, b, c] = picked.map((p) => ({ h: p.h, s: p.gray ? 0.05 : Math.max(p.s, 0.45) }));
  // Accent clair pour les éléments actifs.
  const vivid = picked.find((p) => !p.gray) ?? a;
  const [l1, l2, l3] = logoColors(colors);
  return {
    l1,
    l2,
    l3,
    c1: hsl(a.h, a.s, 0.42),
    c2: hsl(b.h, b.s, 0.34),
    c3: hsl(c.h, c.s, 0.4),
    base: hsl(a.h, Math.min(a.s, 0.35), 0.07),
    accent: hsl(vivid.h, vivid.gray ? 0 : Math.max(vivid.s, 0.6), 0.78),
  };
}
