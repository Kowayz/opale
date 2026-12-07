// Petit client pour la Web API Spotify.

import { getToken } from "./auth.js";

const BASE = "https://api.spotify.com/v1";

export class ApiError extends Error {
  constructor(status, message, reason = "") {
    super(message);
    this.status = status;
    this.reason = reason; // ex. « QUOTA_EXCEEDED » : le quota de requêtes de la clé d'appli est épuisé
  }
}

// Limite de requêtes de Spotify (partagée par tous ceux qui utilisent la même clé d'appli) :
// quand Spotify dit « trop de demandes », TOUTES les requêtes d'Opale font une pause, au lieu
// d'insister chacune de leur côté (ce qui prolongeait le blocage).
let blockedUntil = 0;
let backoff = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Temps restant avant de pouvoir réinterroger Spotify (0 si rien ne bloque). */
export const rateLimitWait = () => Math.max(0, blockedUntil - Date.now());

function noteRateLimit(res) {
  const ra = Number(res.headers.get("Retry-After"));
  // Délai donné par Spotify, sinon on attend de plus en plus longtemps : 2 s, 4 s, 8 s… (30 s au plus).
  backoff = ra > 0 ? Math.min(ra * 1000, 60000) : Math.min(30000, backoff ? backoff * 2 : 2000);
  blockedUntil = Math.max(blockedUntil, Date.now() + backoff);
}

export async function api(path, { method = "GET", body, query } = {}) {
  const url = new URL(BASE + path);
  if (query) for (const [k, v] of Object.entries(query)) if (v != null) url.searchParams.set(k, v);

  const send = async (force = false) => {
    const token = await getToken(force); // AuthError (status 401 ou 0) si impossible
    try {
      return await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new ApiError(0, "Pas de connexion internet pour l'instant.");
    }
  };

  if (rateLimitWait()) await sleep(rateLimitWait());
  let res = await send();
  // Jeton refusé (expiré pendant que le PC dormait…) : on le renouvelle et on réessaie une fois.
  if (res.status === 401) res = await send(true);
  // Limite de requêtes : pause générale, puis un nouvel essai.
  if (res.status === 429) {
    noteRateLimit(res);
    await sleep(rateLimitWait());
    res = await send();
    if (res.status === 429) noteRateLimit(res);
  }
  if (res.ok) backoff = 0;
  if (!res.ok) {
    let msg = `Erreur ${res.status}`;
    let reason = "";
    try {
      const err = (await res.json()).error;
      msg = err?.message || msg;
      reason = err?.reason || "";
    } catch {}
    throw new ApiError(res.status, msg, reason);
  }
  if (res.status === 204) return null;
  // Certaines commandes (suivant, précédent…) renvoient un simple identifiant au lieu de JSON.
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export const me = () => api("/me");
export const playbackState = () => api("/me/player", { query: { additional_types: "episode" } });
export const devices = () => api("/me/player/devices");
export const resume = (deviceId) => api("/me/player/play", { method: "PUT", query: { device_id: deviceId } });
export const pause = (deviceId) => api("/me/player/pause", { method: "PUT", query: { device_id: deviceId } });
export const next = (deviceId) => api("/me/player/next", { method: "POST", query: { device_id: deviceId } });
export const previous = (deviceId) => api("/me/player/previous", { method: "POST", query: { device_id: deviceId } });
export const seek = (deviceId, ms) =>
  api("/me/player/seek", { method: "PUT", query: { position_ms: Math.round(ms), device_id: deviceId } });
export const volume = (deviceId, percent) =>
  api("/me/player/volume", { method: "PUT", query: { volume_percent: Math.round(percent), device_id: deviceId } });
export const queue = () => api("/me/player/queue");
export const addToQueue = (uri, deviceId) =>
  api("/me/player/queue", { method: "POST", query: { uri, device_id: deviceId } });

/** Premier titre Spotify correspondant à « titre + artiste » (ou null). */
export async function findTrack(title, artist) {
  const res = await api("/search", { query: { q: `track:${title} artist:${artist}`, type: "track", limit: 5 } });
  const items = res?.tracks?.items ?? [];
  const a = artist.toLowerCase();
  return items.find((t) => t.artists?.some((x) => x.name?.toLowerCase() === a)) ?? null;
}
export const likedCount = () => api("/me/tracks", { query: { limit: 1 } }).then((r) => r?.total ?? 0);

export async function myPlaylists(max = 300) {
  const out = [];
  let offset = 0;
  while (out.length < max) {
    const page = await api("/me/playlists", { query: { limit: 50, offset } });
    out.push(...(page?.items ?? []).filter(Boolean));
    if (!page?.next) break;
    offset += 50;
  }
  return out;
}

export const transfer = (deviceId, play = true) =>
  api("/me/player", { method: "PUT", body: { device_ids: [deviceId], play } });

/** Lance une playlist / un album, éventuellement à partir d'un titre précis. */
export const playContext = (deviceId, contextUri, offsetUri) =>
  api("/me/player/play", {
    method: "PUT",
    query: { device_id: deviceId },
    body: { context_uri: contextUri, ...(offsetUri ? { offset: { uri: offsetUri } } : {}) },
  });

/** Lance une liste de titres (les mix d'Opale, qui ne sont pas des playlists Spotify). */
export const playUris = (deviceId, uris) =>
  api("/me/player/play", { method: "PUT", query: { device_id: deviceId }, body: { uris } });

/** Retire un titre d'une playlist (toutes ses occurrences). Nouvelle adresse « items », sinon l'ancienne « tracks ». */
export async function removeFromPlaylist(playlistId, uri) {
  try {
    return await api(`/playlists/${playlistId}/items`, { method: "DELETE", body: { items: [{ uri }] } });
  } catch (e) {
    if (![400, 404, 405].includes(e.status)) throw e;
    return api(`/playlists/${playlistId}/tracks`, { method: "DELETE", body: { tracks: [{ uri }] } });
  }
}

/** Recherche de titres, albums et artistes. */
export const search = (q) =>
  api("/search", { query: { q, type: "track,album,artist", limit: 8, market: "from_token" } });

export const playlist = (id) => api(`/playlists/${id}`, { query: { market: "from_token" } });

/** Titres d'une playlist, par paquets de 100. Nouvelle adresse « items », sinon l'ancienne « tracks ». */
export async function playlistItems(id, offset) {
  const query = { limit: 100, offset, market: "from_token" };
  try {
    return await api(`/playlists/${id}/items`, { query });
  } catch (e) {
    if (![400, 404, 405].includes(e.status)) throw e;
    return api(`/playlists/${id}/tracks`, { query });
  }
}

export const track = (id) => api(`/tracks/${id}`, { query: { market: "from_token" } });
export const artist = (id) => api(`/artists/${id}`);
const normName = (s) => (s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s*[([].*?[)\]]\s*/g, " ").trim();

/**
 * Discographie d'un artiste : albums et singles / EP, du plus récent au plus ancien, sans doublons.
 * Spotify limite maintenant les listes à 10 par demande pour les applis en mode développement :
 * on demande donc par paquets de 10, et si cette adresse est refusée, on passe par la recherche.
 */
export async function artistReleases(id, name) {
  const all = [];
  try {
    for (let offset = 0; offset < 60; offset += 10) {
      const r = await api(`/artists/${id}/albums`, { query: { include_groups: "album,single", limit: 10, offset, market: "from_token" } });
      all.push(...(r?.items ?? []).filter(Boolean));
      if (!r?.next) break;
    }
  } catch {}
  if (!all.length) {
    for (let offset = 0; offset < 40; offset += 10) {
      const s = await api("/search", { query: { q: `artist:"${name}"`, type: "album", limit: 10, offset, market: "from_token" } }).catch(() => null);
      all.push(...(s?.albums?.items ?? []).filter((a) => a?.artists?.some((x) => x.id === id)));
      if (!s?.albums?.next) break;
    }
  }
  // Même sortie en plusieurs exemplaires (version explicite / clean, pays…) : on n'en garde qu'une.
  const seen = new Map();
  for (const a of all) {
    const key = `${normName(a.name)}|${a.album_type}`;
    const prev = seen.get(key);
    if (!prev || (a.total_tracks ?? 0) > (prev.total_tracks ?? 0)) seen.set(key, a);
  }
  const list = [...seen.values()].sort((a, b) => (b.release_date ?? "").localeCompare(a.release_date ?? ""));
  return {
    albums: list.filter((a) => a.album_type === "album" || a.album_type === "compilation"),
    singles: list.filter((a) => a.album_type === "single"),
    latest: list[0] ?? null,
  };
}

/** Titres populaires d'un artiste (jusqu'à 10) ; sinon ses titres les plus connus via la recherche. */
export async function artistTopTracks(id, name) {
  try {
    const r = await api(`/artists/${id}/top-tracks`, { query: { market: "from_token" } });
    if (r?.tracks?.length) return r.tracks.slice(0, 10);
  } catch {}
  const out = [];
  const seen = new Set();
  for (let offset = 0; offset < 30 && out.length < 10; offset += 10) {
    const s = await api("/search", { query: { q: `artist:"${name}"`, type: "track", limit: 10, offset, market: "from_token" } }).catch(() => null);
    for (const t of s?.tracks?.items ?? []) {
      const key = normName(t.name);
      if (t.artists?.some((a) => a.id === id) && !seen.has(key)) {
        seen.add(key);
        out.push(t);
      }
    }
    if (!s?.tracks?.next) break;
  }
  return out.sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0)).slice(0, 10);
}

// ---------- Titres likés ----------
// Nouvelle adresse « /me/library » (l'ancienne « /me/tracks » refuse désormais ces actions) ;
// l'ancienne reste en secours si la nouvelle n'existe pas pour ce compte.

async function library(method, ids, path = "") {
  try {
    return await api(`/me/library${path}`, { method, query: { uris: ids.map((id) => `spotify:track:${id}`).join(",") } });
  } catch (e) {
    if (![400, 404, 405, 410].includes(e.status)) throw e;
    return api(`/me/tracks${path}`, { method, query: { ids: ids.join(",") } });
  }
}

/** Spotify répond 403 « Insufficient client scope » quand une autorisation manque. */
export const isScopeError = (e) => e?.status === 403 && /scope/i.test(e.message ?? "");

/** Le titre est-il déjà dans cette playlist ? (on regarde jusqu'à `max` titres, pour rester léger) */
export async function playlistHas(playlistId, uri, max = 800) {
  for (let offset = 0; offset < max; offset += 100) {
    const page = await playlistItems(playlistId, offset).catch(() => null);
    if (!page) return false;
    if ((page.items ?? []).some((it) => (it?.track ?? it?.item)?.uri === uri)) return true;
    if (!page.next) return false;
  }
  return false;
}

/** Ajoute un titre à une de tes playlists (nouvelle adresse « items », sinon l'ancienne « tracks »). */
export async function addToPlaylist(playlistId, uri) {
  try {
    return await api(`/playlists/${playlistId}/items`, { method: "POST", body: { uris: [uri] } });
  } catch (e) {
    if (![400, 404, 405].includes(e.status)) throw e;
    return api(`/playlists/${playlistId}/tracks`, { method: "POST", body: { uris: [uri] } });
  }
}
export const isLiked = (id) => library("GET", [id], "/contains").then((r) => !!r?.[0]);
export const likeTrack = (id) => library("PUT", [id]);
export const unlikeTrack = (id) => library("DELETE", [id]);

export const likedTracks = (offset) => api("/me/tracks", { query: { limit: 50, offset, market: "from_token" } });

export const album = (id) => api(`/albums/${id}`, { query: { market: "from_token" } });
export const albumTracks = (id, offset) =>
  api(`/albums/${id}/tracks`, { query: { limit: 50, offset, market: "from_token" } });

export const setShuffle = (deviceId, on) =>
  api("/me/player/shuffle", { method: "PUT", query: { state: on, device_id: deviceId } });

export const setRepeat = (deviceId, mode) =>
  api("/me/player/repeat", { method: "PUT", query: { state: mode, device_id: deviceId } });

/** Plus petite image d'au moins `min` px (ou la plus grande à défaut). */
export function pickImage(images, min = 64) {
  if (!images?.length) return "";
  const sorted = [...images].sort((a, b) => (a.width ?? 0) - (b.width ?? 0));
  return (sorted.find((i) => (i.width ?? 0) >= min) ?? sorted.at(-1)).url;
}
