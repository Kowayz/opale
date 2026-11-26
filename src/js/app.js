// Opale — interface principale.

import { session, login, PLAYLIST_EDIT_SCOPES, LIKE_SCOPES } from "./auth.js";
import * as sp from "./api.js";
import { applyCoverTheme } from "./theme.js";
import { DesktopEngine, WebEngine } from "./engines.js";
import { CoverBackground } from "./background.js";
import { LyricsView } from "./lyrics.js";
import { SmartShuffle } from "./smart.js";
import { QueueOverlay } from "./queue-edit.js";
import { AlbumPage } from "./album.js";
import { SearchPage } from "./search.js";

const $ = (id) => document.getElementById(id);
const appWindow = window.__TAURI__.window.getCurrentWindow();
const { invoke } = window.__TAURI__.core;
const background = new CoverBackground($("bg-canvas"));

// Playlist spéciale du DJ Spotify.
const DJ_URI = "spotify:playlist:37i9dQZF1EYkqdzj48dyYq";

// Mode son : "hq" = appli Spotify (haute qualité, par défaut), "light" = lecteur intégré.
const soundMode = () => (localStorage.getItem("sound") === "light" ? "light" : "hq");

const S = {
  engine: null,
  state: null, // dernier état de lecture
  trackId: null,
  userId: null,
  playlists: [],
  likedTotal: 0,
  seeking: false,
  volumeHoldUntil: 0,
  tick: null,
  clock: null, // { id, position, at, paused, duration } : sert à savoir où on en est entre deux mises à jour
};

// File modifiable (déplacer / retirer des titres) + suggestions de l'aléatoire intelligent.
const redrawQueue = () => S.lastQueue !== undefined && renderQueue(S.lastQueue, false);
const overlay = new QueueOverlay({
  getDeviceId: () => S.engine?.deviceId,
  // Titre déplacé, retiré ou suggestion prévue : on redessine la file avec ce qu'on connaît déjà.
  onChange: redrawQueue,
  // Un titre vient d'être envoyé à Spotify : on relit la vraie file.
  onQueued: () => scheduleQueueRefresh(400),
  onSent: (ins) => ins.kind === "smart" && smart.remember(ins.track.uri),
  onError: (e) => {
    console.warn("file d'attente", e);
    notifyError(e, "La file n'a pas pu être modifiée");
  },
});
const smart = new SmartShuffle({
  overlay,
  onChange: redrawQueue,
  onError: (e) => console.warn("aléatoire intelligent", e),
});

/** Ligne au-dessus du titre : d'où vient ce qui joue. */
function contextLine(state, track) {
  if (smart.isSuggestion(track?.uri)) return "Suggestion de l'aléatoire intelligent";
  // Nom vide ou sans lettre (ex. une playlist nommée « – ») : on affiche plutôt l'album.
  const name = state.context?.metadata?.name?.trim();
  if (name && /[\p{L}\p{N}]/u.test(name)) return `Lecture depuis ${name}`;
  return ""; // l'album a déjà son propre lien juste en dessous
}

/** Position de lecture estimée à l'instant présent (ms). */
function playbackPosition() {
  const c = S.clock;
  if (!c) return 0;
  return c.paused ? c.position : Math.min(c.position + Date.now() - c.at, c.duration);
}

/** Ne recale l'horloge que si l'écart est réel : évite les petits sauts à chaque relecture de l'état. */
function syncClock(state, id) {
  const c = S.clock;
  const drift = Math.abs(playbackPosition() - state.position);
  if (c && c.id === id && c.paused === state.paused && !state.paused && drift < 250) return; // petits écarts : on garde l'horloge locale, plus fluide
  S.clock = { id, position: state.position, at: Date.now(), paused: state.paused, duration: state.duration };
}

// ---------- Utilitaires ----------

const fmt = (ms = 0) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}

function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

let toastTimer;
/**
 * Petite carte de message : icône + titre court + explication en une ligne.
 * opts = { detail, icon, kind: "info" | "error" }
 */
function toast(title, ms = 4500, { detail = "", icon: iconName = "info", kind = "info" } = {}) {
  const t = $("toast");
  t.className = `toast glass ${kind}`;
  t.replaceChildren(
    el("span", { className: "toast-icon" }, icon(iconName)),
    el("span", { className: "toast-txt" }, el("b", { textContent: title }), detail ? el("small", { textContent: detail }) : null),
  );
  t.hidden = false;
  placeToast();
  // Relance l'animation d'arrivée à chaque nouveau message.
  t.style.animation = "none";
  void t.offsetWidth;
  t.style.animation = "";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}
$("toast").addEventListener("click", () => ($("toast").hidden = true));

/** Le message se place au milieu du lecteur, juste au-dessus du dock (et pas au milieu de toute la fenêtre). */
function placeToast() {
  const t = $("toast");
  const dock = $("dock");
  const onDock = !dock.hidden && !$("app").hidden;
  const anchor = onDock ? dock : !$("app").hidden ? document.querySelector(".stage") : document.body;
  const r = anchor.getBoundingClientRect();
  t.style.left = `${Math.round(r.left + r.width / 2)}px`;
  t.style.bottom = `${onDock ? Math.round(innerHeight - r.top + 14) : 32}px`;
}
addEventListener("resize", () => !$("toast").hidden && placeToast());

/**
 * Traduit une erreur (souvent un message anglais brut de Spotify) en explication claire :
 * [icône, titre, explication].
 */
function describeError(e) {
  const msg = String(e?.message ?? e ?? "");
  const st = e?.status;
  if (st === 0 || /internet|network|failed to fetch/i.test(msg)) {
    return ["wifi", "Pas de connexion internet", "Opale réessaie tout seul dès qu'elle revient."];
  }
  if (/restriction violated|restricted/i.test(msg)) {
    return ["block", "Action bloquée par Spotify", "Pas possible sur ce que tu écoutes en ce moment (DJ, radio ou pub)."];
  }
  if (/premium/i.test(msg)) {
    return ["lock", "Spotify Premium nécessaire", "Cette action ne marche qu'avec un compte Premium."];
  }
  if (/no active device|device not found|not available/i.test(msg) || st === 404) {
    return ["device", "Spotify n'est pas encore prêt", "L'appli se lance en arrière-plan : réessaie dans quelques secondes."];
  }
  if (st === 429) {
    return ["clock", "Spotify demande une petite pause", "Trop d'actions d'un coup : ça repart tout seul dans quelques secondes."];
  }
  if (st >= 500) {
    return ["cloud", "Souci du côté de Spotify", "Ça arrive parfois : réessaie dans un instant."];
  }
  if (st === 403) {
    return ["block", "Spotify refuse cette action", "Ton compte ou ce contenu ne le permet pas."];
  }
  // Message déjà rédigé en français par Opale : on le garde tel quel.
  if (/[àâçéèêëîïôûù]|^(Impossible|Pas |Aucun)/i.test(msg) && msg.length < 140) return ["alert", "Petit souci", msg];
  return ["alert", "Ça n'a pas marché", "Spotify n'a pas pu le faire. Réessaie dans un instant."];
}

function notifyError(e, title) {
  const [iconName, t, detail] = describeError(e);
  console.warn("Opale :", e);
  toast(title ?? t, 6000, { detail: title ? `${t}. ${detail}` : detail, icon: iconName, kind: "error" });
}

/** Met à jour le dessin d'un curseur (seek ou volume) : ratio entre 0 et 1. */
function setRange(input, ratio) {
  input.parentElement.style.setProperty("--p", Math.max(0, Math.min(1, ratio)).toFixed(5));
}

// ---------- Fenêtre ----------

$("win-min").addEventListener("click", () => appWindow.minimize());
$("win-max").addEventListener("click", () => appWindow.toggleMaximize());
$("win-close").addEventListener("click", () => appWindow.close());
// En fermant Opale (bouton ou Alt+F4) : pause + fermeture de l'appli Spotify qu'Opale avait lancée,
// pour qu'il ne reste rien de caché qui tourne.
appWindow.onCloseRequested(async () => {
  await S.engine?.shutdown?.();
});

// ---------- Connexion ----------

function showLogin(message = "") {
  S.engine?.stop?.();
  finishBoot({ instant: true });
  $("app").hidden = true;
  $("account").hidden = true;
  $("toggle-sidebar").hidden = true;
  $("search-bar").hidden = true;
  $("login").hidden = false;
  $("client-id").value = session.clientId;
  // Client ID déjà connu : un seul bouton. Sinon on ouvre directement les réglages avancés.
  $("login-advanced").open = !session.clientId;
  const back = !!localStorage.getItem("client_id");
  $("login-title").textContent = back ? "Content de te revoir" : "Bienvenue sur Opale";
  $("login-sub").textContent = back ? "Reconnecte ton compte Spotify en un clic." : "Un clic, et ta musique est là.";
  $("login-msg").textContent = message;
}

async function onLoginClick() {
  const clientId = $("client-id").value.trim() || session.clientId;
  if (!clientId) {
    $("login-advanced").open = true;
    return ($("login-msg").textContent = "Colle ton Client ID dans les réglages avancés.");
  }
  $("login-btn").textContent = "Relancer la connexion";
  $("login-msg").textContent =
    "Valide dans ton navigateur (immédiat si tu y es déjà connecté à Spotify). Si Spotify affiche une erreur, ferme l'onglet et reclique ici.";
  try {
    // Reconnexion alors que l'appli tournait déjà : on repart de zéro proprement.
    if (await login(clientId)) S.started ? location.reload() : startApp();
  } catch (e) {
    $("login-msg").textContent = e.message || String(e);
    $("login-btn").textContent = "Se connecter avec Spotify";
  }
}

$("login-btn").addEventListener("click", onLoginClick);
$("client-id").addEventListener("keydown", (e) => e.key === "Enter" && onLoginClick());
$("open-dashboard").addEventListener("click", () =>
  window.__TAURI__.opener.openUrl("https://developer.spotify.com/dashboard").catch((e) => notifyError(e, "Impossible d'ouvrir le navigateur")),
);
$("copy-redirect").addEventListener("click", async () => {
  await navigator.clipboard.writeText($("redirect-uri").textContent).catch(() => {});
  $("copy-redirect").textContent = "Copié ✓";
  setTimeout(() => ($("copy-redirect").textContent = "Copier"), 1600);
});

function logout() {
  S.engine?.stop?.();
  session.clear();
  localStorage.removeItem("profile");
  location.reload();
}

// ---------- Écran de démarrage ----------
// Minimal : le fond animé de la dernière pochette, l'anneau Opale et une petite phrase discrète.

let bootTimer;

function setBootCaption(text) {
  const c = $("boot-caption");
  if (c.textContent === text) return;
  c.classList.add("swap");
  setTimeout(() => {
    c.textContent = text;
    c.classList.remove("swap");
  }, 350);
}

function showBoot() {
  $("boot-caption").textContent = "On prépare ta musique";
  $("boot").classList.remove("leaving");
  $("boot").hidden = false;
  document.body.classList.add("booting");
  background.setPlaying(true); // le fond tourne pendant le chargement (il se calera ensuite sur la lecture)
  S.booting = true;
  S.bootReady = false;
  bootTimer = setTimeout(finishBoot, 40000); // filet de sécurité
}

/** Étapes du démarrage : on ne les détaille pas, juste une phrase qui avance. */
function bootStep(key) {
  if (!S.booting) return;
  if (key === "resume") setBootCaption("Presque prêt");
}

/** Tout est prêt : l'écran s'efface et le lecteur apparaît en fondu. */
function finishBoot({ instant = false } = {}) {
  if (!S.booting) return;
  S.booting = false;
  clearTimeout(bootTimer);
  const boot = $("boot");
  document.body.classList.remove("booting");
  if (instant) return void (boot.hidden = true);
  boot.classList.add("leaving");
  setTimeout(() => (boot.hidden = true), 700);
}
// ---------- Mises à jour d'Opale ----------
// Au lancement, Opale regarde sur GitHub s'il existe une version plus récente (signée par toi).
// Si oui, une bulle « Mettre à jour » apparaît à gauche de la photo de profil.

let pendingUpdate = null;
async function checkForUpdate() {
  const updater = window.__TAURI__?.updater;
  if (!updater) return;
  try {
    const update = await updater.check();
    if (!update) return;
    pendingUpdate = update;
    $("update-btn").title = `Opale ${update.version} est disponible (tu as la ${update.currentVersion})`;
    $("update-btn").hidden = false;
  } catch (e) {
    console.warn("mise à jour", e); // pas d'internet ou pas encore de version publiée : on réessaiera au prochain lancement
  }
}

$("update-btn").addEventListener("click", async () => {
  if (!pendingUpdate) return;
  const b = $("update-btn");
  b.disabled = true;
  $("update-label").textContent = "Téléchargement…";
  try {
    let total = 0;
    let got = 0;
    await pendingUpdate.downloadAndInstall((ev) => {
      if (ev.event === "Started") total = ev.data.contentLength || 0;
      if (ev.event === "Progress") {
        got += ev.data.chunkLength || 0;
        if (total) $("update-label").textContent = `Téléchargement ${Math.round((got / total) * 100)} %`;
      }
      if (ev.event === "Finished") $("update-label").textContent = "Installation…";
    });
    // L'installateur prend le relais (Opale se ferme puis se relance tout seul).
    await window.__TAURI__.process.relaunch().catch(() => {});
  } catch (e) {
    b.disabled = false;
    $("update-label").textContent = "Mettre à jour";
    notifyError(e, "La mise à jour n'a pas pu s'installer");
  }
});

// ---------- Démarrage ----------

function startApp() {
  S.started = true;
  $("login").hidden = true;
  $("app").hidden = false;
  $("account").hidden = false;
  $("toggle-sidebar").hidden = false;
  $("search-bar").hidden = false;

  const stored = localStorage.getItem("sidebar");
  const open = stored ? stored === "open" : window.innerWidth > 820;
  document.body.classList.toggle("sb-closed", !open);

  const vol = Number(localStorage.getItem("volume") ?? 50);
  showVolume(vol);

  renderSoundMenu();
  setLyrics(localStorage.getItem("lyrics") === "on");
  showIdle();
  // Écran de chargement par-dessus, aux couleurs (et sur le fond) de la dernière pochette.
  const lastCover = localStorage.getItem("lastCover");
  if (lastCover) background.setCover(lastCover);
  renderHistory();
  showBoot();
  setTimeout(checkForUpdate, 5000); // vérifie s'il y a une nouvelle version, sans ralentir le démarrage
  loadProfile();
  loadLibrary();
  startEngine();
}

function startEngine() {
  const handlers = {
    onReady,
    onState: render,
    onError: onEngineError,
    onStep: bootStep,
    onWaiting: (msg) => {
      $("idle-where").textContent = msg;
      if (S.booting) setBootCaption("En attente de connexion");
    },
    onNotice: (msg) => toast("Spotify relancé", 5000, { detail: msg.replace(/^.*?: /, ""), icon: "device" }),
    contextName,
  };
  const hq = soundMode() === "hq";
  S.engine = hq ? new DesktopEngine(handlers) : new WebEngine(handlers);
  $("device-chip").lastChild.textContent = S.engine.label;
  $("idle-where").textContent = hq ? "Démarrage de l'appli Spotify en arrière-plan…" : "Démarrage du lecteur…";
  S.engine.start(Number($("volume").value) / 100);
}

function onReady() {
  refreshIdle();
  // Le lecteur est prêt : l'écran de chargement s'efface au premier affichage de l'état (ou au pire 2,5 s après).
  S.bootReady = true;
  setTimeout(() => finishBoot(), 2500);
}

/** err : une erreur (objet) ou un message déjà rédigé en français. */
function onEngineError(err, { auth = false, fatal = false } = {}) {
  // N'arrive que si Spotify refuse vraiment la connexion (même après renouvellement du jeton).
  if (auth) {
    session.clear();
    return showLogin("Spotify a mis fin à la connexion : un clic pour la retrouver.");
  }
  if (fatal) finishBoot();
  const message = typeof err === "string" ? err : err?.message ?? String(err);
  if (fatal && soundMode() === "hq") {
    $("idle-where").textContent = message;
    return toast("L'appli Spotify ne répond pas", 10000, {
      detail: "Vérifie qu'elle est installée et que tu y es connecté, ou passe en mode Léger (menu de ton avatar).",
      icon: "device",
      kind: "error",
    });
  }
  if (typeof err === "string" && !fatal) return toast(err);
  notifyError(err);
}

/** Nom + photo dans la barre de titre (photo absente ou cassée : l'initiale). */
function showProfile(name = "", img = "") {
  $("account-name").textContent = name;
  $("avatar-initial").textContent = (name.trim()[0] || "♪").toUpperCase();
  const a = $("avatar");
  a.onerror = () => {
    a.hidden = true;
    $("avatar-initial").hidden = false;
  };
  a.hidden = !img;
  $("avatar-initial").hidden = !!img;
  if (!img) return;
  // Même adresse mais image qui avait échoué (pas d'internet au démarrage) : on force un nouveau chargement.
  if (a.getAttribute("src") !== img) a.src = img;
  else if (a.complete && !a.naturalWidth) {
    a.removeAttribute("src");
    a.src = img;
  }
}

let profileTries = 0;
async function loadProfile() {
  // Affichage immédiat de ce qu'on connaît déjà, même avant la réponse de Spotify.
  const cached = JSON.parse(localStorage.getItem("profile") || "null");
  if (cached && !S.userId) {
    S.userId = cached.id;
    showProfile(cached.name, cached.img);
  }
  try {
    const user = await sp.me();
    profileTries = 0;
    S.userId = user.id;
    const name = user.display_name || user.id;
    // La plus grande photo dispo (la petite est parfois absente), affichée en 32 px.
    const img = sp.pickImage(user.images, 64) || cached?.img || "";
    showProfile(name, img);
    localStorage.setItem("profile", JSON.stringify({ id: user.id, name, img }));
    if (user.product && user.product !== "premium") toast("Compte non Premium", 8000, { detail: "La lecture depuis Opale nécessite Spotify Premium.", icon: "lock", kind: "error" });
    renderLibrary();
  } catch (e) {
    if (e?.status === 401) return onEngineError(e.message, { auth: true });
    // Spotify ne répond pas (pas d'internet, surcharge…) : on réessaie un peu plus tard, sans déranger.
    if (profileTries++ < 6) setTimeout(loadProfile, Math.min(30000, 3000 * profileTries));
    console.warn("profil", e);
  }
}

function requirePlayer() {
  if (S.engine?.deviceId) return true;
  toast("Encore un instant", 3500, { detail: soundMode() === "hq" ? "L'appli Spotify finit de démarrer en arrière-plan." : "Le lecteur finit de démarrer.", icon: "clock" });
  return false;
}

// Nom de ce qui joue (playlist, album…) pour la ligne « Lecture depuis ».
function contextName(ctx, item) {
  if (!ctx?.uri) return "";
  if (ctx.uri === DJ_URI) return "DJ";
  if (ctx.type === "collection" || ctx.uri.endsWith(":collection")) return "Titres likés";
  if (ctx.type === "album") return item?.album?.name ?? "";
  if (ctx.type === "artist") return item?.artists?.find((a) => a.uri === ctx.uri)?.name ?? "";
  return S.playlists.find((p) => p.uri === ctx.uri)?.name ?? "";
}

// ---------- Rendu de l'état de lecture ----------

function showIdle() {
  $("now").hidden = true;
  $("dock").hidden = true;
  $("idle").hidden = false;
  document.body.classList.remove("playing");
  background.setPlaying(false);
  document.title = "Opale";
}

// ---------- Barre de progression fluide ----------

let lastRatio = -1;
function progressLoop() {
  // En pause (ou rien à afficher) : pas besoin de recalculer 60 fois par seconde, on vérifie 4 fois par seconde.
  if (!S.state || S.clock?.paused || $("dock").hidden) {
    setTimeout(() => requestAnimationFrame(progressLoop), 250);
    if (!S.state || S.seeking || $("dock").hidden) return;
  } else {
    requestAnimationFrame(progressLoop);
  }
  if (S.seeking) return;
  const dur = S.clock?.duration || 0;
  const pos = playbackPosition();
  const ratio = dur ? pos / dur : 0;
  if (Math.abs(ratio - lastRatio) > 0.00005) {
    lastRatio = ratio;
    setRange($("seek"), ratio);
  }
  // Le prochain titre a été retiré de la file : on surveille la fin de près pour le sauter aussitôt.
  // Le texte ne change qu'une fois par seconde.
  const sec = Math.floor(pos / 1000);
  if (sec !== S.lastSecond) {
    S.lastSecond = sec;
    $("pos").textContent = fmt(pos);
    $("dur").textContent = S.showRemaining ? `-${fmt(Math.max(0, dur - pos))}` : fmt(dur);
    $("seek").value = Math.round(ratio * 1000);
  }
}
requestAnimationFrame(progressLoop);

// Clic sur la durée : bascule entre durée totale et temps restant.
$("dur").addEventListener("click", () => {
  S.showRemaining = !S.showRemaining;
  localStorage.setItem("remaining", S.showRemaining ? "1" : "0");
  S.lastSecond = -1;
});
S.showRemaining = localStorage.getItem("remaining") === "1";

// Survol de la barre : aperçu du temps visé.
$("seek-wrap").addEventListener("pointermove", (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
  e.currentTarget.style.setProperty("--hx", ratio);
  $("seek-tip").textContent = fmt(ratio * (S.clock?.duration ?? 0));
});

function setIdleText(pb) {
  if (!S.engine?.deviceId) return; // encore en démarrage : on garde le message en cours
  $("idle-where").textContent =
    pb?.item && pb.device?.id !== S.engine.deviceId
      ? `${pb.is_playing ? "En cours" : "En pause"} sur ${pb.device.name} : ${pb.item.name}`
      : "Reprends ta dernière écoute ou choisis une playlist.";
}

async function refreshIdle() {
  if ($("idle").hidden) return;
  try {
    setIdleText(await sp.playbackState());
  } catch {
    setIdleText(null);
  }
}

/** state : état de lecture sur CE launcher (null si rien). pb : état Spotify complet, si déjà connu. */
function render(state, pb) {
  // Premier affichage une fois le lecteur prêt : l'écran de chargement s'efface.
  if (S.booting && S.bootReady) finishBoot();
  S.state = state;
  if (!state) {
    const wasIdle = !$("idle").hidden;
    showIdle();
    if (pb !== undefined) setIdleText(pb);
    else if (!wasIdle) refreshIdle();
    if (!wasIdle) { S.trackId = null; renderQueue(null); }
    return;
  }

  const track = state.track_window.current_track;
  $("idle").hidden = true;
  $("now").hidden = false;
  $("dock").hidden = false;
  document.body.classList.toggle("playing", !state.paused);
  background.setPlaying(!state.paused);
  syncClock(state, track?.id);

  // Infos du titre
  setText($("track"), track?.name ?? "");
  showArtistLinks(track);
  setText($("context"), contextLine(state, track));
  showAlbumLink(track?.album);
  const title =track ? `${track.name} · ${track.artists?.[0]?.name ?? ""}` : "Opale";
  if (document.title !== title) document.title = title;

  // Pochette + couleurs
  const images = track?.album?.images ?? [];
  const big = sp.pickImage(images, 600);
  const mid = sp.pickImage(images, 250);
  swapCover(big);
  if (mid) {
    if (localStorage.getItem("lastCover") !== mid) localStorage.setItem("lastCover", mid);
    background.setCover(mid);
    applyCoverTheme(mid);
  }

  // Commandes
  const icon = state.paused ? "#i-play" : "#i-pause";
  if ($("play-icon").getAttribute("href") !== icon) {
    $("play-icon").setAttribute("href", icon);
    const svg = $("play-icon").parentElement; // relance la petite animation du bouton
    svg.style.animation = "none";
    void svg.getBoundingClientRect();
    svg.style.animation = "";
  }
  // Aléatoire coupé ailleurs (appli Spotify…) : l'aléatoire intelligent s'arrête aussi.
  if (!state.shuffle && smart.on) smart.setEnabled(false);
  showShuffle(state.shuffle);
  $("repeat").classList.toggle("on", state.repeat_mode > 0);
  const repeatIcon = state.repeat_mode === 2 ? "#i-repeat-one" : "#i-repeat";
  if ($("repeat-icon").getAttribute("href") !== repeatIcon) $("repeat-icon").setAttribute("href", repeatIcon);

  // Volume réglé depuis ailleurs (appli Spotify, autre appareil…)
  if (state.volume != null && Date.now() > S.volumeHoldUntil) showVolume(state.volume);

  // La progression est animée image par image par progressLoop().
  S.lastSecond = -1;

  // Autre playlist / album : les modifications de la file d'avant ne s'appliquent plus.
  overlay.setContext(state.context?.uri ?? null);

  // Le prochain titre a été retiré de la file : on relit l'état pile après la fin du titre en cours
  // pour le sauter aussitôt (minuteur classique : ça marche aussi fenêtre réduite).
  clearTimeout(S.skipTimer);
  if (overlay.skipNext && !state.paused && state.duration) {
    S.skipTimer = setTimeout(() => S.engine?.pollSoon?.(50), Math.max(0, state.duration - state.position + 120));
  }

  // Changement de titre : on rafraîchit la file et les infos système.
  if (track?.id !== S.trackId) {
    S.trackId = track?.id;
    // Titre retiré de la file par toi : on le saute tout de suite (sauf pendant un saut en rafale).
    if (!S.skipping && overlay.onTrack(track?.uri) === "skip") {
      S.engine.next();
      return;
    }
    if (S.currentEntry && S.currentEntry.uri !== track?.uri) pushHistory(S.currentEntry);
    S.currentEntry = track?.uri ? historyEntry(track, state) : null;
    S.scrollToNow = true;
    scheduleQueueRefresh();
    updateMediaSession(track, mid);
    smart.onTrack(track);
    // Petit reflet sur le nom « Opale » à chaque nouveau titre.
    const brand = document.querySelector(".brand-name");
    brand.classList.remove("shine");
    void brand.offsetWidth;
    brand.classList.add("shine");
    albumPage.highlight(track?.uri);
    refreshLiked(track?.id);
    searchPage.highlight(track?.uri);
    // Recherche ouverte mais vide (rien à regarder) : on la referme pour montrer la pochette du nouveau titre.
    if (searchPage.isOpen && !$("search-input").value.trim()) closeSearch();
    lyrics.setTrack(track && {
      id: track.id ?? `${track.name}|${track.artists?.[0]?.name}`,
      name: track.name,
      artist: track.artists?.[0]?.name ?? "",
      album: track.album?.name ?? "",
      duration: state.duration,
    });
  }
  highlightCurrentPlaylist();
}

function swapCover(url) {
  const cover = $("cover");
  if (!url || cover.dataset.src === url) return;
  cover.dataset.src = url;
  cover.classList.add("swap");
  const img = new Image();
  img.onload = () => {
    if (cover.dataset.src !== url) return; // un titre plus récent est déjà passé : on ignore l'ancienne pochette
    cover.src = url;
    requestAnimationFrame(() => cover.classList.remove("swap"));
  };
  img.onerror = () => {
    if (cover.dataset.src !== url) return;
    cover.classList.remove("swap");
    delete cover.dataset.src; // on réessaiera au prochain rafraîchissement
  };
  img.src = url;
}

function updateMediaSession(track, artwork) {
  if (!("mediaSession" in navigator) || !track || S.engine?.kind !== "light") return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: track.name,
    artist: track.artists?.map((a) => a.name).join(", "),
    album: track.album?.name,
    artwork: artwork ? [{ src: artwork, sizes: "300x300", type: "image/jpeg" }] : [],
  });
}

if ("mediaSession" in navigator) {
  navigator.mediaSession.setActionHandler("play", () => S.state?.paused && S.engine?.togglePlay());
  navigator.mediaSession.setActionHandler("pause", () => S.state && !S.state.paused && S.engine?.togglePlay());
  navigator.mediaSession.setActionHandler("nexttrack", () => S.engine?.next());
  navigator.mediaSession.setActionHandler("previoustrack", () => previous());
}

// ---------- File d'attente ----------

let queueTimer;
function scheduleQueueRefresh(delay = 700) {
  clearTimeout(queueTimer);
  queueTimer = setTimeout(loadQueue, delay);
}

async function loadQueue() {
  try {
    const data = await sp.queue();
    S.lastQueue = data;
    overlay.prune(data);
    renderQueue(data);
    if (S.scrollToNow) {
      S.scrollToNow = false;
      requestAnimationFrame(() => scrollQueueToNow());
    }
    smart.update(data);
  } catch (e) {
    console.warn("queue", e);
  }
}

function itemInfo(item) {
  return {
    name: item?.name ?? "",
    sub: item?.artists?.map((a) => a.name).join(", ") ?? item?.show?.name ?? "",
    thumb: sp.pickImage(item?.album?.images ?? item?.images, 64),
    dur: item?.duration_ms,
    suggested: smart.isSuggestion(item?.uri),
    albumUri: item?.album?.uri,
  };
}

/** Vignette d'un titre de la file : un clic dessus ouvre la page de son album. */
function albumThumb(i) {
  const img = thumbEl(i.thumb);
  if (!i.albumUri) return img;
  img.classList.add("clickable");
  img.title = "Voir l'album";
  img.addEventListener("click", (e) => {
    e.stopPropagation();
    openAlbum(i.albumUri);
  });
  return img;
}

const titleEl = (i) => el("span", { className: "t1", textContent: i.name });

/** Artiste, précédé d'une étiquette « ✦ Suggestion » si l'aléatoire intelligent a ajouté le titre. */
function subEl(i) {
  return el("span", { className: "t2" }, i.suggested ? el("span", { className: "tag" }, icon("sparkle"), "Suggestion") : null, i.sub);
}

function thumbEl(src) {
  return el("img", { className: "thumb", src: src || "", alt: "", loading: "lazy", decoding: "async" });
}

/** Animation d'entrée seulement pour les premières lignes visibles (le reste apparaît directement). */
function enter(row, idx, step = 25) {
  if (idx > 14) return;
  row.classList.add("enter");
  row.style.animationDelay = `${idx * step}ms`;
}

/** Ne touche au texte que s'il change (sinon le navigateur refait la mise en page pour rien). */
function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

/** animate = false quand on redessine juste pour placer une suggestion (pas de clignotement). */
function renderQueue(data, animate = true) {
  // Pendant un déplacement, on ne redessine pas la file sous le doigt : on le fera au relâchement.
  if (drag) {
    S.queueRenderPending = true;
    return;
  }
  S.queueRenderPending = false;
  S.renderedQueue = data; // la file telle qu'affichée (déplacements et menu s'y réfèrent)
  const nowBox = $("queue-now");
  const list = $("queue-list");
  nowBox.replaceChildren();
  list.replaceChildren();

  const current = data?.currently_playing;
  if (current) {
    const i = itemInfo(current);
    nowBox.append(
      el("div", { className: `row${i.suggested ? " suggested" : ""}` },
        albumThumb(i),
        el("span", { className: "txt" }, titleEl(i), subEl(i)),
        el("span", { className: "eq" }, el("i"), el("i"), el("i")),
      ),
    );
  }

  // La file de Spotify, avec tes déplacements / retraits et les suggestions prévues (voir queue-edit.js).
  const entries = overlay.view(data).entries.slice(0, 40);
  S.queueEntries = entries;

  $("queue-empty").hidden = entries.length > 0;
  entries.forEach((entry, idx) => {
    const i = itemInfo(entry.track);
    if (entry.kind === "smart") i.suggested = true;
    const pending = !!entry.insert; // prévu par Opale, pas encore envoyé à Spotify
    const more = el("button", { className: "row-more", title: "Plus d'options" }, icon("more"));
    const row = el("div", {
      // Seules les suggestions prévues ont le fond teinté ; un titre que tu as déplacé reste normal.
      className: `row${i.suggested ? " suggested" : ""}${pending && entry.kind === "smart" ? " planned" : ""}`,
      tabIndex: 0,
    },
      el("span", { className: "num" }, el("span", { className: "n", textContent: idx + 1 }), icon("grip")),
      albumThumb(i),
      el("span", { className: "txt" }, titleEl(i), subEl(i)),
      el("span", { className: "side" }, el("span", { className: "d", textContent: fmt(i.dur) }), more),
    );
    row.setAttribute("role", "button");
    if (animate) enter(row, idx);

    const play = async () => {
      if (suppressClick) return;
      if (pending) {
        await overlay.playNow(entry.insert, () => S.engine.next());
        scheduleQueueRefresh(1200);
      } else {
        // Seuls les titres réellement dans la file de Spotify comptent pour les « suivant ».
        skipTo(entry.baseIndex + 1);
      }
    };
    row.addEventListener("click", play);
    row.addEventListener("keydown", (e) => e.key === "Enter" && play());
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openRowMenu(e.clientX, e.clientY, entry, idx);
    });
    more.addEventListener("click", (e) => {
      e.stopPropagation();
      const r = more.getBoundingClientRect();
      openRowMenu(r.right, r.bottom + 4, entry, idx);
    });
    setupRowDrag(row, idx);
    list.append(el("li", {}, row));
  });
  // Spotify ne donne que les ~20 prochains titres : un bouton ouvre la playlist / l'album en entier.
  const more = queueMoreButton(S.state?.context?.uri);
  if (more) list.append(el("li", {}, more));
}

function queueMoreButton(uri) {
  if (!uri) return null;
  const id = uri.split(":").pop();
  let label;
  let open;
  if (uri.includes(":playlist:")) [label, open] = ["Voir toute la playlist", () => albumPage.openPlaylist(id)];
  else if (uri.includes(":album:")) [label, open] = ["Voir tout l'album", () => albumPage.open(id)];
  else if (uri.endsWith(":collection")) [label, open] = ["Voir tous tes Titres likés", () => albumPage.openLiked(S.userId)];
  else if (uri.includes(":artist:")) [label, open] = ["Voir la page de l'artiste", () => albumPage.openArtist(id)];
  else return null;
  const b = el("button", { className: "queue-more", textContent: label });
  b.addEventListener("click", () => {
    if (searchPage.isOpen) closeSearch();
    open();
  });
  return b;
}

// ---------- Réorganiser la file : maintenir puis glisser ----------

const LONG_PRESS_MS = 320;
let drag = null;
let suppressClick = false;

function setupRowDrag(row, idx) {
  row.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || drag || e.target.closest(".row-more, .thumb.clickable")) return;
    const sx = e.clientX;
    const sy = e.clientY;
    row.classList.add("pressing");
    const stop = () => {
      clearTimeout(timer);
      row.classList.remove("pressing");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
    // Si on bouge avant la fin de l'appui, c'est un défilement ou un clic raté : pas de déplacement.
    const move = (ev) => Math.hypot(ev.clientX - sx, ev.clientY - sy) > 8 && stop();
    const timer = setTimeout(() => {
      stop();
      // La ligne a pu être redessinée entre-temps : on ne déplace que si elle est toujours là.
      if (row.isConnected) startDrag(row, idx, sy);
    }, LONG_PRESS_MS);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  });
}

function startDrag(row, from, y) {
  const lis = [...$("queue-list").children];
  const li = row.parentElement;
  const scroller = $("tab-queue");
  // Hauteur réelle d'une ligne (avec l'espace entre deux lignes).
  const h = lis.length > 1 ? lis[1].getBoundingClientRect().top - lis[0].getBoundingClientRect().top : li.getBoundingClientRect().height;
  drag = { row, li, lis, from, to: from, startY: y, y, h, scroller, startScroll: scroller.scrollTop };
  document.body.classList.add("queue-dragging");
  li.classList.add("dragging");
  const onMove = (ev) => {
    if (!drag) return;
    drag.y = ev.clientY;
    updateDrag();
  };
  const onUp = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    endDrag();
  };
  // Suivi sur toute la fenêtre : le déplacement continue même si la souris sort de la ligne.
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
  requestAnimationFrame(autoScroll);
  updateDrag();
}

function updateDrag() {
  const d = drag;
  if (!d) return;
  const dy = d.y - d.startY + (d.scroller.scrollTop - d.startScroll);
  const n = d.lis.length;
  d.to = Math.max(0, Math.min(n - 1, Math.round(d.from + dy / d.h)));
  d.lis.forEach((li, i) => {
    if (li === d.li) li.style.transform = `translateY(${dy}px)`;
    else if (d.from < i && i <= d.to) li.style.transform = `translateY(${-d.h}px)`;
    else if (d.to <= i && i < d.from) li.style.transform = `translateY(${d.h}px)`;
    else li.style.transform = "";
  });
}

// Près du haut ou du bas de la liste, elle défile toute seule.
function autoScroll() {
  if (!drag) return;
  const r = drag.scroller.getBoundingClientRect();
  const speed = drag.y < r.top + 48 ? -(r.top + 48 - drag.y) / 4 : drag.y > r.bottom - 48 ? (drag.y - (r.bottom - 48)) / 4 : 0;
  if (speed) {
    drag.scroller.scrollTop += Math.max(-14, Math.min(14, speed));
    updateDrag();
  }
  requestAnimationFrame(autoScroll);
}

function endDrag() {
  const d = drag;
  drag = null;
  document.body.classList.remove("queue-dragging");
  // Le clic qui suit le relâchement ne doit pas lancer le titre.
  suppressClick = true;
  setTimeout(() => (suppressClick = false), 0);
  if (d.to !== d.from && S.renderedQueue) {
    overlay.move(S.renderedQueue, d.from, d.to); // redessine la file
  } else {
    d.lis.forEach((li) => (li.style.transform = ""));
    d.li.classList.remove("dragging");
  }
  // Une mise à jour de la file est arrivée pendant le déplacement : on l'affiche maintenant.
  if (S.queueRenderPending && S.lastQueue) renderQueue(S.lastQueue, false);
}

// ---------- Menu d'une ligne de la file ----------

const rowMenu = el("div", { className: "menu glass row-menu", hidden: true });
document.body.append(rowMenu);

function closeRowMenu() {
  rowMenu.hidden = true;
}
document.addEventListener("pointerdown", (e) => !rowMenu.contains(e.target) && closeRowMenu(), true);
window.addEventListener("blur", closeRowMenu);

/** Playlist en cours, si elle est à toi (ou collaborative) : on peut en retirer des titres. */
function editablePlaylist() {
  const uri = S.state?.context?.uri;
  const p = uri && S.playlists.find((x) => x.uri === uri);
  return p && (p.owner?.id === S.userId || p.collaborative) ? p : null;
}

function menuItem(iconName, label, onClick, className = "") {
  const b = el("button", { className: `menu-item ${className}` }, icon(iconName), el("span", { textContent: label }));
  b.addEventListener("click", onClick);
  return b;
}

function openRowMenu(x, y, entry, idx) {
  const t = entry.track;
  const items = [];
  // La file peut se mettre à jour pendant que le menu est ouvert : au moment du clic, on retrouve
  // la ligne par son identité (même insertion, ou même occurrence du titre), pas par sa position.
  const occurrence = (S.queueEntries ?? []).slice(0, idx).filter((e) => !e.insert && e.track.uri === t.uri).length;
  const locate = () => {
    const entries = overlay.view(S.renderedQueue).entries;
    if (entry.insert) return entries.findIndex((e) => e.insert?.id === entry.insert.id);
    let n = 0;
    return entries.findIndex((e) => !e.insert && e.track.uri === t.uri && n++ === occurrence);
  };
  if (idx > 0) {
    items.push(menuItem("to-top", "Lire ensuite", () => {
      closeRowMenu();
      const i = locate();
      if (i > 0) overlay.move(S.renderedQueue, i, 0);
    }));
  }
  items.push(menuItem("remove", "Retirer de la file", () => {
    closeRowMenu();
    const i = locate();
    if (i >= 0) overlay.remove(S.renderedQueue, i);
  }));
  const playlist = !entry.insert && entry.kind !== "smart" && editablePlaylist();
  if (playlist) {
    // Retrait définitif : on demande une confirmation dans le menu lui-même.
    const label = `Retirer de « ${playlist.name} »`;
    const b = menuItem("trash", label, async () => {
      if (!b.classList.contains("confirm")) {
        b.classList.add("confirm");
        b.lastChild.textContent = "Confirmer : retirer de la playlist";
        return;
      }
      closeRowMenu();
      // Permission « modifier tes playlists » pas encore donnée : on la demande maintenant, une seule fois.
      if (!session.hasScopes(PLAYLIST_EDIT_SCOPES)) {
        toast("Une autorisation à donner", 6000, { detail: "Valide dans ton navigateur pour qu'Opale puisse modifier tes playlists.", icon: "lock" });
        try {
          await login(session.clientId, PLAYLIST_EDIT_SCOPES);
          toast("C'est autorisé", 3500, { detail: "Tu peux maintenant retirer le titre de la playlist.", icon: "check" });
        } catch (e) {
          notifyError(e, "Autorisation non accordée");
        }
        return;
      }
      try {
        await sp.removeFromPlaylist(playlist.id, t.uri);
        const i = locate();
        if (i >= 0) overlay.remove(S.renderedQueue, i);
        toast("Retiré de la playlist", 3000, { detail: `« ${t.name} » n'est plus dans « ${playlist.name} ».`, icon: "check" });
      } catch (e) {
        if (e.status === 403) {
          toast("Spotify refuse de modifier cette playlist", 6000, { detail: "Vérifie qu'elle est bien à toi, ou reconnecte-toi pour redonner l'autorisation.", icon: "block", kind: "error" });
        } else notifyError(e, "Le titre n'a pas pu être retiré");
      }
    }, "danger");
    items.push(b);
  }
  if (t.album?.uri) {
    items.push(el("div", { className: "menu-sep" }));
    items.push(menuItem("disc", "Voir l'album", () => {
      closeRowMenu();
      openAlbum(t.album.uri);
    }));
  }
  rowMenu.replaceChildren(el("div", { className: "menu-name", textContent: t.name }), ...items);
  rowMenu.hidden = false;
  const r = rowMenu.getBoundingClientRect();
  rowMenu.style.left = `${Math.min(x, innerWidth - r.width - 10)}px`;
  rowMenu.style.top = `${Math.min(y, innerHeight - r.height - 10)}px`;
}

// ---------- Déjà écoutés ----------
// Opale garde lui-même la liste des derniers titres joués (pas besoin d'autorisation Spotify en plus).

const HISTORY_MAX = 60;
S.history = (() => {
  try {
    return JSON.parse(localStorage.getItem("history") || "[]");
  } catch {
    return [];
  }
})();

/** Fiche légère d'un titre, pour l'historique. */
function historyEntry(track, state) {
  return {
    uri: track.uri,
    name: track.name,
    sub: track.artists?.map((a) => a.name).join(", ") ?? "",
    img: sp.pickImage(track.album?.images, 64),
    albumUri: track.album?.uri ?? null,
    ctx: state.context?.uri ?? null,
    dur: state.duration ?? 0,
    at: Date.now(),
  };
}

function pushHistory(entry) {
  if (!entry?.uri) return;
  if (S.history.at(-1)?.uri === entry.uri) return;
  S.history.push(entry);
  S.history = S.history.slice(-HISTORY_MAX);
  localStorage.setItem("history", JSON.stringify(S.history));
  renderHistory();
}

function ago(at) {
  const m = Math.round((Date.now() - at) / 60000);
  if (m < 1) return "à l'instant";
  if (m < 60) return `il y a ${m} min`;
  const h = Math.round(m / 60);
  return h < 24 ? `il y a ${h} h` : `il y a ${Math.round(h / 24)} j`;
}

function renderHistory() {
  const list = $("history-list");
  list.replaceChildren();
  $("history").hidden = !S.history.length;
  for (const e of S.history) {
    const row = el("div", { className: "row", tabIndex: 0, title: "Réécouter" },
      el("span", { className: "num" }, icon("history")),
      albumThumb({ thumb: e.img, albumUri: e.albumUri }),
      el("span", { className: "txt" }, el("span", { className: "t1", textContent: e.name }), el("span", { className: "t2", textContent: e.sub })),
      el("span", { className: "side", textContent: ago(e.at) }),
    );
    row.setAttribute("role", "button");
    // Réécouter : dans sa playlist / son album d'origine, à partir de ce titre.
    const replay = () => playUri(e.ctx || e.albumUri || e.uri, e.name, e.ctx || e.albumUri ? e.uri : undefined);
    row.addEventListener("click", replay);
    row.addEventListener("keydown", (ev) => ev.key === "Enter" && replay());
    list.append(el("li", {}, row));
  }
}

$("history-clear").addEventListener("click", () => {
  S.history = [];
  localStorage.removeItem("history");
  renderHistory();
});

/** Garde le titre en cours en haut de la liste : l'historique reste au-dessus, on y remonte en défilant. */
function scrollQueueToNow(smooth = true) {
  const panel = $("tab-queue");
  const label = panel.querySelector(".now-label");
  if (!label || panel.hidden) return;
  panel.scrollTo({ top: Math.max(0, label.offsetTop - 6), behavior: smooth ? "smooth" : "auto" });
}

// Spotify n'a pas de commande « sauter au n-ième titre » : on enchaîne les « suivant ».
async function skipTo(steps) {
  if (!S.state) return;
  // Pendant les « suivant » en rafale, les titres traversés ne doivent ni être sautés ni déclencher d'envoi.
  S.skipping = true;
  try {
    for (let i = 0; i < steps; i++) await S.engine.next();
  } finally {
    setTimeout(() => (S.skipping = false), 1500);
  }
  scheduleQueueRefresh(1200);
}

// ---------- Bibliothèque ----------

async function loadLibrary() {
  try {
    const [playlists, liked] = await Promise.all([sp.myPlaylists(), sp.likedCount().catch(() => 0)]);
    S.playlists = playlists;
    S.likedTotal = liked;
    renderLibrary();
  } catch (e) {
    if (e?.status === 401) onEngineError(e.message, { auth: true });
    else if (e?.status === 0) setTimeout(loadLibrary, 4000); // pas encore d'internet : on réessaie
    else notifyError(e, "Tes playlists n'ont pas pu être chargées");
  }
}

function playlistCount(p) {
  return p.tracks?.total ?? p.items?.total;
}

/** Pochette cliquable de la barre latérale : ouvre la page de la playlist (le reste de la ligne la lance). */
function pageThumb(node, title, open) {
  node.classList.add("clickable");
  node.title = title;
  node.addEventListener("click", (e) => {
    e.stopPropagation();
    if (searchPage.isOpen) closeSearch();
    open();
  });
  return node;
}

function renderLibrary() {  const filter = $("pl-filter").value.trim().toLowerCase();
  const list = $("pl-list");
  list.replaceChildren();

  if (S.userId && (!filter || "titres likés".includes(filter))) {
    const row = el("button", { className: "row" },
      pageThumb(el("span", { className: "liked-thumb" }, icon("heart")), "Voir tes Titres likés", () => albumPage.openLiked(S.userId)),
      el("span", { className: "txt" },
        el("span", { className: "t1", textContent: "Titres likés" }),
        el("span", { className: "t2", textContent: `${S.likedTotal} titres` })),
      el("span"),
    );
    row.dataset.uri = `spotify:user:${S.userId}:collection`;
    row.addEventListener("click", () => playFromLibrary(row.dataset.uri, "Titres likés"));
    list.append(el("li", {}, row));
  }

  S.playlists
    .filter((p) => !filter || p.name?.toLowerCase().includes(filter))
    .forEach((p, idx) => {
      const count = playlistCount(p);
      const row = el("button", { className: "row" },
        pageThumb(thumbEl(sp.pickImage(p.images, 64)), "Voir la playlist", () => albumPage.openPlaylist(p.id)),
        el("span", { className: "txt" },
          el("span", { className: "t1", textContent: p.name }),
          el("span", { className: "t2", textContent: [p.owner?.display_name, count != null ? `${count} titres` : null].filter(Boolean).join(" · ") })),
        el("span"),
      );
      row.dataset.uri = p.uri;
      enter(row, idx, 20);
      row.addEventListener("click", () => playFromLibrary(p.uri, p.name));
      list.append(el("li", {}, row));
    });

  highlightCurrentPlaylist();
}

function highlightCurrentPlaylist() {
  const uri = S.state?.context?.uri;
  for (const row of $("pl-list").querySelectorAll(".row")) {
    row.classList.toggle("current", !!uri && row.dataset.uri === uri);
  }
}

async function playUri(uri, label, fromTrackUri) {
  if (!requirePlayer()) return;
  S.engine.activate();
  try {
    await sp.playContext(S.engine.deviceId, uri, fromTrackUri);
    S.engine.pollSoon();
    scheduleQueueRefresh(1200);
  } catch (e) {
    notifyError(e, `Impossible de lancer « ${label} »`);
  }
}

// ---------- Page album ----------

const albumPage = new AlbumPage($("album"), {
  onPlay: (albumUri, trackUri) => playUri(albumUri, "cet album", trackUri),
  onShuffle: async (albumUri) => {
    if (!requirePlayer()) return;
    await sp.setShuffle(S.engine.deviceId, true).catch(() => {});
    playUri(albumUri, "cet album");
  },
  currentUri: () => S.state?.track_window?.current_track?.uri,
  onOpenArtist: (id) => albumPage.openArtist(id),
  onOpenAlbum: (uri) => openAlbum(uri),
});

// ---------- Titre et artistes cliquables, bouton « J'aime » ----------

/** Artistes du titre en cours, chacun cliquable (→ sa page). Ne redessine que si ça change. */
function showArtistLinks(track) {
  const box = $("artist");
  const key = (track?.artists ?? []).map((a) => a.uri ?? a.name).join("|");
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.replaceChildren();
  (track?.artists ?? []).forEach((a, i) => {
    if (i) box.append(", ");
    const id = a.uri?.split(":").pop() ?? a.id;
    if (!id) return box.append(a.name);
    const link = el("button", { className: "artist-link", textContent: a.name, title: `Voir la page de ${a.name}` });
    link.addEventListener("click", () => albumPage.openArtist(id));
    box.append(link);
  });
  const tr = $("track");
  tr.dataset.id = track?.id ?? "";
  tr.classList.toggle("linkable", !!track?.id);
  tr.title = track?.id ? "Voir la page du titre" : "";
}
$("track").addEventListener("click", () => $("track").dataset.id && albumPage.openTrack($("track").dataset.id));

/** Cœur : plein si le titre est dans tes Titres likés. */
function showLiked(liked) {
  S.liked = liked;
  const b = $("like-btn");
  b.hidden = liked === null;
  b.classList.toggle("on", !!liked);
  $("like-icon").setAttribute("href", liked ? "#i-heart" : "#i-heart-line");
  b.title = liked ? "Retirer de tes Titres likés" : "Ajouter à tes Titres likés";
}

async function refreshLiked(trackId) {
  if (!trackId) return showLiked(null);
  try {
    const liked = await sp.isLiked(trackId);
    if (S.state?.track_window?.current_track?.id === trackId) showLiked(liked);
  } catch {
    showLiked(false);
  }
}

$("like-btn").addEventListener("click", async () => {
  const track = S.state?.track_window?.current_track;
  if (!track?.id) return;
  // Première fois : on demande la permission « modifier tes Titres likés » (une seule fois).
  if (!session.hasScopes(LIKE_SCOPES)) {
    toast("Une autorisation à donner", 6000, { detail: "Valide dans ton navigateur pour pouvoir liker des titres depuis Opale.", icon: "lock" });
    try {
      await login(session.clientId, LIKE_SCOPES);
    } catch (e) {
      return notifyError(e, "Autorisation non accordée");
    }
  }
  const was = !!S.liked;
  showLiked(!was); // tout de suite à l'écran, on corrige si Spotify refuse
  try {
    if (was) await sp.unlikeTrack(track.id);
    else await sp.likeTrack(track.id);
    toast(was ? "Retiré des Titres likés" : "Ajouté aux Titres likés", 2500, { detail: track.name, icon: was ? "heart-line" : "heart" });
  } catch (e) {
    showLiked(was);
    notifyError(e, was ? "Pas pu retirer le titre" : "Pas pu liker le titre");
  }
});

function openAlbum(uri) {
  const id = uri?.split(":").pop();
  if (id) albumPage.open(id);
}

const KINDS = { album: "Album", single: "Single", compilation: "Compilation" };
function showAlbumLink(album) {
  const link = $("album-link");
  link.hidden = !album?.uri;
  if (!album?.uri) return;
  link.dataset.uri = album.uri;
  const label = `${KINDS[album.type] ?? "Album"} · ${album.name ?? ""}`;
  const span = link.querySelector("span");
  if (span.textContent !== label) {
    span.replaceChildren(`${KINDS[album.type] ?? "Album"} · `, el("b", { textContent: album.name ?? "" }));
  }
}
$("album-link").addEventListener("click", () => openAlbum($("album-link").dataset.uri));

/** Retour au lecteur : on ferme les pages ouvertes (album, artiste, recherche…). Les paroles restent comme tu les avais. */
function goHome() {
  if (albumPage.isOpen) albumPage.close();
  if (searchPage.isOpen) closeSearch();
  if (!rowMenu.hidden) closeRowMenu();
}
$("brand").addEventListener("click", goHome);
$("home-btn").addEventListener("click", goHome);

// ---------- Recherche ----------

const searchPage = new SearchPage($("search"), {
  // Un titre se lance dans son album : la lecture continue ensuite naturellement.
  onPlayTrack: (t) => (t.album?.uri ? playUri(t.album.uri, t.name, t.uri) : playUri(t.uri, t.name)),
  onQueue: async (t) => {
    if (!requirePlayer()) return;
    try {
      await sp.addToQueue(t.uri, S.engine.deviceId);
      toast("Ajouté à la file", 2500, { detail: t.name, icon: "check" });
      scheduleQueueRefresh(500);
    } catch (e) {
      notifyError(e, "Pas pu ajouter à la file");
    }
  },
  onOpenAlbum: (uri) => openAlbum(uri),
  onPlayAlbum: (uri, name) => playUri(uri, name),
  onPlayArtist: (a) => playUri(a.uri, a.name),
  onOpenArtist: (a) => albumPage.openArtist(a.id),
  onPickRecent: (q) => {
    $("search-input").value = q;
    runSearch(true);
  },
  currentUri: () => S.state?.track_window?.current_track?.uri,
});

let searchTimer;
function runSearch(now = false) {
  const q = $("search-input").value;
  $("search-clear").hidden = !q;
  searchPage.open();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => searchPage.search(q), now ? 0 : 260);
}

function closeSearch() {
  searchPage.close();
  $("search-input").blur();
}

$("search-input").addEventListener("input", () => runSearch());
$("search-input").addEventListener("focus", () => {
  if (!searchPage.isOpen) runSearch(true);
});
$("search-input").addEventListener("keydown", async (e) => {
  if (e.key === "Escape") {
    e.preventDefault();
    if (albumPage.isOpen) albumPage.close();
    else closeSearch();
  } else if (e.key === "Enter") {
    e.preventDefault();
    clearTimeout(searchTimer);
    await searchPage.search(e.target.value);
    searchPage.playBest();
  }
});
$("search-clear").addEventListener("click", (e) => {
  e.preventDefault();
  $("search-input").value = "";
  runSearch(true);
  $("search-input").focus();
});

$("pl-filter").addEventListener("input", renderLibrary);
$("dj-card").addEventListener("click", () => playFromLibrary(DJ_URI, "DJ"));

/** Lancer une playlist / le DJ depuis la barre latérale : on revient sur la pochette (recherche et album fermés). */
function playFromLibrary(uri, label) {
  if (albumPage.isOpen) albumPage.close();
  if (searchPage.isOpen) closeSearch();
  return playUri(uri, label);
}

// ---------- Commandes ----------

async function resumeHere() {
  if (!requirePlayer()) return;
  S.engine.activate();
  try {
    await sp.transfer(S.engine.deviceId, true);
    S.engine.pollSoon(600);
  } catch (e) {
    if (e.status === 404) toast("Rien à reprendre", 4500, { detail: "Aucune écoute récente : choisis une playlist ou cherche un titre." });
    else notifyError(e, "La lecture n'a pas pu reprendre ici");
  }
}

function togglePlay() {
  if (!S.state) return resumeHere();
  S.engine.togglePlay();
}

// Retour : on revient d'abord au début du titre ; dans les 3 premières secondes, on passe au titre d'avant.
function previous() {
  if (!S.state || !S.engine) return;
  if (playbackPosition() > 3000) S.engine.seek(0);
  else S.engine.prev();
}

$("play").addEventListener("click", togglePlay);
$("resume-here").addEventListener("click", resumeHere);
$("prev").addEventListener("click", previous);
$("next").addEventListener("click", () => S.engine?.next());

// Aléatoire : désactivé → aléatoire → aléatoire intelligent → désactivé.
function showShuffle(shuffleOn) {
  const b = $("shuffle");
  const isSmart = shuffleOn && smart.on;
  b.classList.toggle("on", shuffleOn);
  b.classList.toggle("smart", isSmart);
  b.title = isSmart ? "Aléatoire intelligent (cliquer pour désactiver)" : shuffleOn ? "Aléatoire (cliquer pour l'aléatoire intelligent)" : "Aléatoire";
}

$("shuffle").addEventListener("click", async () => {
  if (!S.state || !requirePlayer()) return;
  const mode = !S.state.shuffle ? "off" : smart.on ? "smart" : "on";
  try {
    if (mode === "off") {
      await sp.setShuffle(S.engine.deviceId, true);
      S.state.shuffle = true;
    } else if (mode === "on") {
      smart.setEnabled(true);
      toast("Aléatoire intelligent activé", 5000, { detail: "Opale glissera de temps en temps des titres proches dans ta file.", icon: "sparkle" });
    } else {
      smart.setEnabled(false);
      await sp.setShuffle(S.engine.deviceId, false);
      S.state.shuffle = false;
    }
    showShuffle(S.state.shuffle);
    S.engine.pollSoon();
    scheduleQueueRefresh();
  } catch (e) {
    notifyError(e, "L'aléatoire n'a pas pu changer");
  }
});

$("repeat").addEventListener("click", async () => {
  if (!S.state || !requirePlayer()) return;
  const next = ["context", "track", "off"][S.state.repeat_mode];
  try { await sp.setRepeat(S.engine.deviceId, next); S.engine.pollSoon(); }
  catch (e) { notifyError(e, "La répétition n'a pas pu changer"); }
});

$("seek").addEventListener("input", (e) => {
  S.seeking = true;
  $("seek-wrap").classList.add("dragging");
  const ratio = e.target.value / 1000;
  setRange(e.target, ratio);
  $("pos").textContent = fmt(ratio * (S.state?.duration ?? 0));
});
$("seek").addEventListener("change", async (e) => {
  $("seek-wrap").classList.remove("dragging");
  const target = (e.target.value / 1000) * (S.state?.duration ?? 0);
  if (S.state) {
    // On place l'horloge tout de suite pour que la barre ne revienne pas en arrière.
    S.clock = { ...S.clock, position: target, at: Date.now() };
    S.lastSecond = -1;
    S.seeking = false;
    await S.engine.seek(target);
  }
  S.seeking = false;
});

let volumeBeforeMute = 50;
function showVolume(v) {
  $("volume").value = v;
  setRange($("volume"), v / 100);
  $("vol-icon").setAttribute("href", v == 0 ? "#i-mute" : v < 50 ? "#i-vol-low" : "#i-vol");
}
function setVolume(v) {
  showVolume(v);
  localStorage.setItem("volume", v);
  S.volumeHoldUntil = Date.now() + 2000;
  S.engine?.setVolume(v / 100);
}
$("volume").addEventListener("input", (e) => setVolume(Number(e.target.value)));
$("mute").addEventListener("click", () => {
  const v = Number($("volume").value);
  if (v > 0) { volumeBeforeMute = v; setVolume(0); } else setVolume(volumeBeforeMute || 50);
});

// ---------- Paroles ----------

const lyrics = new LyricsView($("lyrics"), {
  getPosition: playbackPosition,
  onSeek: (ms) => S.state && S.engine?.seek(ms),
  // La ligne chantée s'aligne sur le centre de la pochette (en grande fenêtre).
  anchor: () => {
    const c = $("cover").getBoundingClientRect();
    const r = $("lyrics").getBoundingClientRect();
    return c.top + c.height / 2 - r.top;
  },
  // Pas de paroles pour ce titre : retour à la grande pochette ; dès qu'un titre en a, on y revient.
  onAvailability: (v) => {
    S.lyricsAvailable = v;
    if (v !== null) showLyricsLayout(S.lyricsWanted && v); // pendant la recherche, on garde l'affichage actuel
  },
});

/** Affiche (ou non) les paroles à côté de la pochette. */
function showLyricsLayout(show) {
  document.body.classList.toggle("lyrics-on", show);
  $("lyrics").hidden = !show;
  background.setShade(show ? 0.42 : 0.3); // fond un peu plus sombre pour lire les paroles
}

/** Mode paroles voulu par l'utilisateur (le bouton reste allumé même si un titre n'a pas de paroles). */
function setLyrics(on, { manual = false } = {}) {
  S.lyricsWanted = on;
  localStorage.setItem("lyrics", on ? "on" : "off");
  $("lyrics-btn").classList.toggle("on", on);
  $("lyrics-dock").classList.toggle("on", on);
  lyrics.setVisible(on);
  if (!on) return showLyricsLayout(false);
  if (S.lyricsAvailable === false) {
    showLyricsLayout(false);
    if (manual) toast("Pas de paroles pour ce titre", 4000, { detail: "Elles s'afficheront dès le prochain titre qui en a.", icon: "lyrics" });
  } else {
    showLyricsLayout(true);
  }
}
const toggleLyrics = () => setLyrics(!S.lyricsWanted, { manual: true });
$("lyrics-btn").addEventListener("click", toggleLyrics);
$("lyrics-dock").addEventListener("click", toggleLyrics);
$("cover").addEventListener("click", () => document.body.classList.contains("lyrics-on") && setLyrics(false));

// ---------- Sidebar & onglets ----------

function toggleSidebar(force) {
  const closed = document.body.classList.toggle("sb-closed", force === undefined ? undefined : !force);
  localStorage.setItem("sidebar", closed ? "closed" : "open");
}
$("toggle-sidebar").addEventListener("click", () => toggleSidebar());

function showTab(name) {
  document.querySelector(".tabs").dataset.active = name;
  for (const t of document.querySelectorAll(".tab")) t.classList.toggle("active", t.dataset.tab === name);
  $("tab-queue").hidden = name !== "queue";
  $("tab-library").hidden = name !== "library";
  if (name === "queue") {
    loadQueue();
    requestAnimationFrame(() => scrollQueueToNow(false));
  }
}
for (const t of document.querySelectorAll(".tab")) t.addEventListener("click", () => showTab(t.dataset.tab));

$("open-library").addEventListener("click", () => { toggleSidebar(true); showTab("library"); });

// ---------- Compte & qualité du son ----------

$("avatar-btn").addEventListener("click", (e) => {
  e.stopPropagation();
  $("account-menu").hidden = !$("account-menu").hidden;
});
document.addEventListener("click", (e) => {
  if (!$("account").contains(e.target)) $("account-menu").hidden = true;
});
$("logout").addEventListener("click", logout);

// Afficher / cacher la fenêtre de l'appli Spotify (mode haute qualité). Par défaut, Opale la cache.
function renderSpotifyWindowItem() {
  const b = $("spotify-window");
  b.hidden = soundMode() !== "hq";
  b.lastChild.textContent = localStorage.getItem("hideSpotify") === "off" ? "Cacher l'appli Spotify" : "Afficher l'appli Spotify";
}
$("spotify-window").addEventListener("click", async () => {
  const show = localStorage.getItem("hideSpotify") !== "off";
  localStorage.setItem("hideSpotify", show ? "off" : "on");
  await invoke(show ? "show_spotify" : "hide_spotify").catch(() => {});
  renderSpotifyWindowItem();
});
renderSpotifyWindowItem();

function renderSoundMenu() {
  for (const b of document.querySelectorAll("[data-sound]")) {
    b.classList.toggle("selected", b.dataset.sound === soundMode());
  }
}
for (const b of document.querySelectorAll("[data-sound]")) {
  b.addEventListener("click", () => {
    if (b.dataset.sound === soundMode()) return;
    localStorage.setItem("sound", b.dataset.sound);
    location.reload();
  });
}

// ---------- Clavier ----------

document.addEventListener("keydown", (e) => {
  // Ctrl+K (ou Ctrl+F, ou /) : aller dans la recherche, de n'importe où.
  const k = e.key.toLowerCase();
  const typing = e.target.matches("input[type=text]");
  if (!$("search-bar").hidden && ((e.ctrlKey && (k === "k" || k === "f")) || (k === "/" && !typing))) {
    e.preventDefault();
    $("search-input").focus();
    $("search-input").select();
    return;
  }
  if (e.key === "Escape" && !rowMenu.hidden) return closeRowMenu();
  if (typing) return;
  // Espace sur un bouton sélectionné : on laisse le bouton réagir normalement.
  if (e.code === "Space" && e.target.closest("button")) return;
  if (e.key === "Escape" && albumPage.isOpen) albumPage.close();
  else if (e.key === "Escape" && searchPage.isOpen) closeSearch();
  else if (e.code === "Space") { e.preventDefault(); togglePlay(); }
  else if (e.ctrlKey && e.key === "ArrowRight") S.engine?.next();
  else if (e.ctrlKey && e.key === "ArrowLeft") previous();
  else if (e.ctrlKey && e.key.toLowerCase() === "b") { e.preventDefault(); toggleSidebar(); }
  else if (!e.ctrlKey && !e.altKey && e.key.toLowerCase() === "l") toggleLyrics();
});

// ---------- Lancement ----------

if (session.valid) startApp();
else showLogin();
