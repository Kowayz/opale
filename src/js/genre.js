// Genres musicaux, pour que les suggestions collent au style de ce que tu écoutes.
//
// Spotify ne donne plus les genres des artistes aux applis extérieures. Deezer, si : chaque album a
// un genre (Rap, R&B, Pop, Afro, Électro…). Le genre d'un artiste = celui qui revient le plus dans
// ses derniers albums. Gardé en mémoire (un artiste ne change pas de genre du jour au lendemain).

const { invoke } = window.__TAURI__.core;
const CACHE_KEY = "dzGenres";
const MAX = 800;

const cache = new Map((() => {
  try {
    return Object.entries(JSON.parse(localStorage.getItem(CACHE_KEY) || "{}"));
  } catch {
    return [];
  }
})());
const jobs = new Map();
let saveTimer = 0;

function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const entries = [...cache.entries()].slice(-MAX);
    localStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  }, 1000);
}

/** Genre principal d'un artiste Deezer (numéro de genre Deezer), ou 0 si inconnu. */
export function artistGenre(deezerId) {
  if (!deezerId) return Promise.resolve(0);
  const key = String(deezerId);
  if (cache.has(key)) return Promise.resolve(cache.get(key));
  if (jobs.has(key)) return jobs.get(key);
  const job = (async () => {
    const r = JSON.parse(await invoke("deezer", { path: `/artist/${deezerId}/albums?limit=8` }));
    if (r?.error) throw new Error("Deezer indisponible"); // pas de « genre inconnu » gardé à tort
    const counts = new Map();
    for (const al of r?.data ?? []) if (al?.genre_id > 0) counts.set(al.genre_id, (counts.get(al.genre_id) ?? 0) + 1);
    const g = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
    cache.set(key, g);
    save();
    return g;
  })().catch(() => 0);
  jobs.set(key, job);
  job.finally(() => jobs.delete(key));
  return job;
}

/** Nom lisible d'un genre Deezer. */
const GENRE_NAMES = {
  116: "Rap", 106: "Électro", 113: "Dance", 132: "Pop", 152: "Rock", 165: "R&B", 52: "Chanson française",
  2: "Afro", 12: "Musique arabe", 122: "Reggaeton", 197: "Latino", 85: "Alternatif", 129: "Jazz", 98: "Classique",
  144: "Reggae", 169: "Soul & Funk", 464: "Métal", 466: "Folk", 153: "Blues", 84: "Country", 173: "Musiques de films",
  95: "Jeunesse", 75: "Brésil", 16: "Asie", 81: "Inde", 71: "Électro", 457: "Audiolivres",
};
export const genreName = (id) => GENRE_NAMES[id] ?? "un autre style";

/** Genre déjà connu (sans appel réseau), ou undefined. */
export function cachedGenre(deezerId) {
  return cache.get(String(deezerId));
}

/** Répartition des genres d'une liste d'artistes Deezer (avec leur poids) : Map genre → part (0 à 1). */
export async function genreProfile(artists) {
  const genres = await Promise.all(artists.map((a) => artistGenre(a.id)));
  const counts = new Map();
  let total = 0;
  genres.forEach((g, i) => {
    if (!g) return;
    const w = artists[i].w ?? 1;
    counts.set(g, (counts.get(g) ?? 0) + w);
    total += w;
  });
  const profile = new Map();
  for (const [g, n] of counts) profile.set(g, n / total);
  return profile;
}

/**
 * À quel point un genre colle au profil : ~1,5 pour le genre dominant, ~1 pour un genre présent,
 * 0,15 pour un genre absent (on ne l'écarte pas complètement : un profil peut être incomplet).
 * Genre inconnu ou profil vide : neutre (1).
 */
export function genreFit(profile, genre) {
  if (!genre || !profile?.size) return 1;
  const share = profile.get(genre) ?? 0;
  if (share === 0) return 0.15;
  return Math.min(1.6, 0.7 + share * 1.2);
}
