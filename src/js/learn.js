// Un petit modèle qui apprend tes goûts, titre après titre (sur ton PC, rien n'est envoyé).
//
// Pour chaque découverte du Radar, on note les indices qui l'ont fait choisir (proposée par plusieurs
// sources, dans l'ambiance, même « niveau » de popularité, durée proche, venue d'un featuring, artiste
// que tu écoutes en entier…). Quand tu l'écoutes jusqu'au bout ou que tu la passes, le modèle ajuste
// le poids de chaque indice : il apprend lesquels annoncent vraiment un son qui te plaît.
// C'est une régression logistique entraînée en ligne (une petite mise à jour à chaque écoute).

const KEY = "radarModel";
const FEATURES = ["biais", "plusieurs sources", "dans l'ambiance", "même popularité", "durée proche", "artiste aimé", "via un featuring", "très connu", "titre de la graine", "artiste que tu connais", "voisins de tes goûts", "vu dans des playlists proches"];
// Poids de départ de chaque indice, avant d'avoir appris quoi que ce soit de toi.
const START = [0, 0.5, 0.4, 0.3, 0.2, 0.4, 0.2, 0, 0, 0.3, 3.4, 0.5];
const RATE = 0.09;
const L2 = 0.002;

function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) || "null");
    if (d?.v === 1 && d.w?.length === FEATURES.length) return d;
    // Un indice a été ajouté depuis : on garde ce qui a déjà été appris et on complète.
    if (d?.v === 1 && d.w?.length < FEATURES.length) {
      d.w = [...d.w, ...START.slice(d.w.length, FEATURES.length)];
      return d;
    }
  } catch {}
  // Départ neutre : un son a autant de chances de plaire que non, le modèle s'ajuste ensuite.
  return { v: 1, w: [...START], n: 0 };
}

const sigmoid = (z) => 1 / (1 + Math.exp(-z));

class Learner {
  constructor() {
    this.d = load();
  }

  /** Indices d'un candidat, tous ramenés entre -1 et 1. */
  features(c) {
    return [
      1,
      Math.min(1, (c.sources - 1) / 3),
      Math.min(1, c.lane * 0.35),
      c.rankSim ?? 0.5,
      c.durSim ?? 0.5,
      Math.max(-1, Math.min(1, (c.affinity ?? 1) - 1) * 2),
      c.viaFeat ? 1 : 0,
      Math.max(-1, Math.min(1, (c.logRank ?? 5.5) - 5.5)),
      c.ownTrack ? 1 : 0,
      c.known ? 1 : 0,
      c.guess ?? 0, // −1 à 1 : ce que tes écoutes des artistes voisins laissent penser
      Math.min(1, (c.lists ?? 0) / 3),
    ];
  }

  /** Probabilité estimée que tu écoutes ce son jusqu'au bout. */
  predict(x) {
    return sigmoid(x.reduce((s, v, i) => s + v * this.d.w[i], 0));
  }

  /** Résultat d'une écoute : 1 = jusqu'au bout, 0 = passé tout de suite (entre les deux selon le moment). */
  update(x, y) {
    if (!x?.length) return;
    const err = y - this.predict(x);
    this.d.w = this.d.w.map((w, i) => w + RATE * (err * x[i] - L2 * w));
    this.d.n++;
    try {
      localStorage.setItem(KEY, JSON.stringify(this.d));
    } catch {}
  }

  /** Ce que le modèle a appris (pour l'afficher). */
  summary() {
    return { n: this.d.n, weights: FEATURES.map((name, i) => ({ name, w: this.d.w[i] })) };
  }
}

export const learner = new Learner();
