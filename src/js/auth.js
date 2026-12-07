// Connexion Spotify : Authorization Code + PKCE, sans client secret.
// Le code de retour est récupéré par le Rust sur http://127.0.0.1:43821/callback.

const { invoke } = window.__TAURI__.core;

export const REDIRECT_URI = "http://127.0.0.1:43821/callback";
// Permissions de base : celles de la connexion normale (elles ont toujours fonctionné).
const SCOPES = [
  "streaming",
  "user-read-email",
  "user-read-private",
  "user-read-playback-state",
  "user-modify-playback-state",
  "user-read-currently-playing",
  "playlist-read-private",
  "playlist-read-collaborative",
  "user-library-read",
].join(" ");

// Demandées à part, seulement quand on retire un titre d'une playlist : si Spotify les refuse,
// seule cette fonction est touchée, jamais la connexion.
export const PLAYLIST_EDIT_SCOPES = ["playlist-modify-public", "playlist-modify-private"];
// Demandée à part, au premier « J'aime » : ajouter / retirer un titre de tes Titres likés.
export const LIKE_SCOPES = ["user-library-modify"];

const KEYS = ["access_token", "refresh_token", "expires_at", "scopes"];

// Client ID de ton app « Spotify for Developers ». Ce n'est pas un secret (contrairement au Client secret) :
// il est intégré à l'appli pour ne plus jamais avoir à le taper.
export const DEFAULT_CLIENT_ID = "15d8b3a1617f48f2945f73f95f13095d";

export const session = {
  get clientId() { return localStorage.getItem("client_id") || DEFAULT_CLIENT_ID; },
  set clientId(v) { localStorage.setItem("client_id", v); },
  // Connecté tant qu'on a un jeton de renouvellement : on ne redemande jamais la connexion pour rien.
  get valid() { return !!localStorage.getItem("refresh_token"); },
  /** Permissions réellement accordées par Spotify (renvoyées avec le jeton). */
  hasScopes(list) {
    const granted = new Set((localStorage.getItem("scopes") || "").split(/\s+/));
    return list.every((s) => granted.has(s));
  },
  clear() { KEYS.forEach((k) => localStorage.removeItem(k)); },
};

/**
 * Erreur de connexion. status 401 = la connexion n'est plus valable (il faut se reconnecter) ;
 * status 0 = pas d'internet pour l'instant (on réessaie, on ne déconnecte surtout pas).
 */
export class AuthError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function randomString(len) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
  return Array.from(crypto.getRandomValues(new Uint8Array(len)), (b) => chars[b % chars.length]).join("");
}

async function sha256Base64Url(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function tokenRequest(params) {
  let res;
  try {
    res = await fetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params),
    });
  } catch {
    // Juste après un redémarrage, internet n'est pas toujours prêt : ce n'est pas une déconnexion.
    throw new AuthError("Pas de connexion internet pour l'instant.", 0);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const revoked = ["invalid_grant", "invalid_client", "invalid_request"].includes(data.error);
    throw new AuthError(data.error_description || data.error || `HTTP ${res.status}`, revoked ? 401 : res.status);
  }
  localStorage.setItem("access_token", data.access_token);
  localStorage.setItem("expires_at", String(Date.now() + data.expires_in * 1000));
  if (data.refresh_token) localStorage.setItem("refresh_token", data.refresh_token);
  if (data.scope) localStorage.setItem("scopes", data.scope); // ce que Spotify a vraiment accordé
  return data.access_token;
}

let attemptCounter = 0;

/**
 * Lance la connexion. Renvoie true si connecté, false si remplacée par une autre tentative.
 * extraScopes : permissions en plus (ex. modifier les playlists), demandées seulement quand il le faut.
 */
export async function login(clientId, extraScopes = []) {
  const attempt = ++attemptCounter;
  const verifier = randomString(64);
  const state = randomString(16);
  const url = new URL("https://accounts.spotify.com/authorize");
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    // On redemande aussi les permissions déjà accordées, pour ne pas en perdre une en route.
    scope: [...new Set([...SCOPES.split(" "), ...(localStorage.getItem("scopes") || "").split(/\s+/), ...extraScopes].filter(Boolean))].join(" "),
    redirect_uri: REDIRECT_URI,
    code_challenge_method: "S256",
    code_challenge: await sha256Base64Url(verifier),
    state,
  });

  let query;
  try {
    query = new URLSearchParams(await invoke("spotify_login", { authUrl: url.toString() }));
  } catch (e) {
    if (attempt !== attemptCounter) return false;
    throw e;
  }
  if (attempt !== attemptCounter) return false;
  if (query.get("error")) throw new Error(`Spotify a refusé la connexion (${query.get("error")}).`);
  if (query.get("state") !== state) throw new Error("Réponse de connexion inattendue.");

  session.clientId = clientId;
  await tokenRequest({
    grant_type: "authorization_code",
    code: query.get("code"),
    redirect_uri: REDIRECT_URI,
    client_id: clientId,
    code_verifier: verifier,
  });
  return true;
}

let refreshing = null;

/** force = renouveler même si le jeton semble encore bon (Spotify vient de le refuser). */
export async function getToken(force = false) {
  const expiresAt = Number(localStorage.getItem("expires_at") || 0);
  const token = localStorage.getItem("access_token");
  if (!force && token && Date.now() < expiresAt - 60_000) return token;
  if (!localStorage.getItem("refresh_token")) throw new AuthError("Non connecté.", 401);
  refreshing ??= tokenRequest({
    grant_type: "refresh_token",
    refresh_token: localStorage.getItem("refresh_token"),
    client_id: session.clientId,
  }).finally(() => (refreshing = null));
  return refreshing;
}
