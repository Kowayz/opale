// Ce que tes « passer » disent de tes goûts, utilisé par toutes les recommandations d'Opale.
//
// Chaque écoute est classée selon le moment où tu passes au titre suivant :
// - passé tout de suite (moins de 10 s) : un vrai « non » ;
// - passé tôt (moins de 30 s, ou avant le tiers du titre) : un « bof » ;
// - écouté en partie (au-delà du tiers) : plutôt neutre ;
// - écouté jusqu'au bout (80 % ou plus) : un « oui ».
// On en tire une « affinité » par artiste et par titre (de 0,2 à 1,3 ; 1 = rien de particulier),
// que l'aléatoire intelligent, le Radar et les mix du jour utilisent pour leurs choix.

const KEY = "skipTaste";
const MAX_ITEMS = 3000;

const norm = (s) => (s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
const monthKey = (t = Date.now()) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

/** Type d'écoute selon le temps réellement joué et la durée du titre. */
export function listenKind(ms, duration) {
  const ratio = duration > 0 ? ms / duration : 1;
  if (ratio >= 0.8) return "full";
  if (ms < 10000) return "quick";
  if (ms < 30000 || ratio < 0.34) return "skip";
  return "part";
}

function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) || "null");
    if (d?.v === 1) return d;
  } catch {}
  return { v: 1, a: {}, t: {}, months: {} };
}

class Taste {
  constructor() {
    this.d = load();
    this.saveTimer = 0;
  }

  /** Une écoute vient de se terminer : `ms` joués sur un titre de `duration` ms. */
  record(card, ms, duration) {
    if (!card?.uri || !(ms > 1500)) return; // un clic accidentel ne veut rien dire
    const kind = listenKind(ms, duration);
    const slot = { full: 0, part: 1, skip: 2, quick: 3 }[kind];
    const bump = (map, key) => {
      if (!key) return;
      const v = map[key] ?? [0, 0, 0, 0];
      v[slot]++;
      delete map[key]; // remis en fin : les plus récents restent quand on fait le ménage
      map[key] = v;
    };
    bump(this.d.t, card.uri);
    for (const a of (card.artists ?? []).slice(0, 2)) bump(this.d.a, norm(a.name));
    // Résumé du mois (pour la page de stats).
    const m = (this.d.months[monthKey()] ??= { n: 0, full: 0, skips: 0, skipMs: 0 });
    m.n++;
    if (kind === "full") m.full++;
    else if (kind === "quick" || kind === "skip") {
      m.skips++;
      m.skipMs += ms;
    }
    this.save();
    return kind;
  }

  static score(v) {
    if (!v) return 1;
    const [full, part, skip, quick] = v;
    const good = full + part * 0.5 + 2;
    const aff = good / (good + skip * 0.7 + quick * 1.6);
    return Math.max(0.2, Math.min(1.3, aff * (1 + Math.min(0.3, full * 0.03))));
  }

  /** Affinité avec un artiste (1 = rien de particulier, < 1 = tu le passes souvent, > 1 = tu l'écoutes en entier). */
  artist(name) {
    return Taste.score(this.d.a[norm(name)]);
  }

  /** Affinité avec un titre précis. */
  track(uri) {
    return Taste.score(this.d.t[uri]);
  }

  /** Résumé pour la page de stats : part écoutée jusqu'au bout, et moment moyen où tu passes. */
  summary(scope) {
    const months = scope === "month" ? [this.d.months[monthKey()]].filter(Boolean) : Object.values(this.d.months);
    const s = months.reduce((acc, m) => ({ n: acc.n + m.n, full: acc.full + m.full, skips: acc.skips + m.skips, skipMs: acc.skipMs + m.skipMs }), { n: 0, full: 0, skips: 0, skipMs: 0 });
    return { n: s.n, fullShare: s.n ? s.full / s.n : 0, avgSkip: s.skips ? s.skipMs / s.skips : 0, skips: s.skips };
  }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      for (const k of ["a", "t"]) {
        const keys = Object.keys(this.d[k]);
        if (keys.length > MAX_ITEMS) keys.slice(0, keys.length - MAX_ITEMS).forEach((x) => delete this.d[k][x]);
      }
      try {
        localStorage.setItem(KEY, JSON.stringify(this.d));
      } catch {}
    }, 800);
  }
}

export const taste = new Taste();
