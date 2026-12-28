// Opale — interface principale.

import { session, login, PLAYLIST_EDIT_SCOPES, LIKE_SCOPES, DEFAULT_CLIENT_ID } from "./auth.js";
import { KeyGuide } from "./keyguide.js";
import * as sp from "./api.js";
import { applyCoverTheme } from "./theme.js";
import { DesktopEngine, WebEngine } from "./engines.js";
import { CoverBackground, STYLES as BG_STYLES } from "./background.js";
import { LyricsView } from "./lyrics.js";
import { SmartShuffle } from "./smart.js";
import { QueueOverlay } from "./queue-edit.js";
import { AlbumPage } from "./album.js";
import { SearchPage } from "./search.js";
import { ForYou, resolveFresh, greeting } from "./foryou.js";
import { RadarStation, newShare, setNewShare } from "./radar.js";
import { RadarCaps } from "./directions.js";
import { ListenStats, StatsPage } from "./stats.js";
import { taste, listenKind } from "./taste.js";
import { mind } from "./mind.js";
import { plIndex } from "./plindex.js";
import { djLog } from "./djlog.js";
import { ai } from "./ai.js";
import { AiPanel } from "./aipanel.js";
import { AsciiTheme, THEMES as UI_THEMES, currentTheme } from "./ascii.js";

const $ = (id) => document.getElementById(id);
const appWindow = window.__TAURI__.window.getCurrentWindow();
const { invoke } = window.__TAURI__.core;
const background = new CoverBackground($("bg-canvas"));
// Le nouveau fond s'ouvre depuis la pochette : on lui donne son centre à l'écran.
background.anchor = () => {
  const r = $("cover")?.getBoundingClientRect();
  return r?.width ? [(r.left + r.width / 2) / innerWidth, (r.top + r.height / 2) / innerHeight] : [0.5, 0.45];
};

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
  onOrphans: (uris) => addOrphans(uris),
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
  if (radar.has(track?.uri)) {
    const pl = plIndex.playlistOf(track.uri);
    if (pl) return `Radar Opale · dans ta playlist « ${pl} »`;
    if (radar.isFamiliar(track.uri)) return "Radar Opale · un de tes favoris";
    const why = radar.reasons.get(track.uri);
    return why ? `Radar Opale · ${why}` : "Radar Opale · découverte";
  }
  if (smart.isSuggestion(track?.uri)) {
    const pl = plIndex.playlistOf(track.uri);
    return pl ? `Aléatoire intelligent · dans ta playlist « ${pl} »` : "Suggestion de l'aléatoire intelligent";
  }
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
  // Thème ASCII : l'interface Verre est masquée, donc sans dimensions. On se cale sur la fenêtre, au-dessus de sa barre.
  if (document.body.classList.contains("theme-ascii")) {
    t.style.left = "50%";
    t.style.bottom = "112px";
    return;
  }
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
  const p = Math.max(0, Math.min(1, ratio)).toFixed(5);
  input.parentElement.style.setProperty("--p", p);
  if (input.id === "seek") $("amb-prog").style.setProperty("--p", p); // fine barre du mode ambiance
}

// ---------- Fenêtre ----------

$("win-min").addEventListener("click", () => appWindow.minimize());
$("win-max").addEventListener("click", () => appWindow.toggleMaximize());
$("win-close").addEventListener("click", () => appWindow.close());

// ---------- Plein écran « ambiance » ----------
// En plein écran (F ou F11), dès que la souris ne bouge plus, tout s'efface : il ne reste que le fond vivant,
// la pochette et le titre, avec une fine barre de progression. Un mouvement de souris fait tout revenir.

const AMBIENT_DELAY = 4000;
let ambientTimer = 0;
let lastPointer = null;

async function setFullscreen(on) {
  try {
    await appWindow.setFullscreen(on);
  } catch (e) {
    console.warn("Opale : plein écran", e);
    return;
  }
  document.body.classList.toggle("fullscreen", on);
  ascii?.onFullscreen(on);
  $("fs-icon").setAttribute("href", on ? "#i-shrink" : "#i-expand");
  $("fs-btn").title = on ? "Quitter le plein écran (Échap)" : "Plein écran ambiance (F)";
  wakeAmbient();
}
const isFullscreen = () => document.body.classList.contains("fullscreen");
const toggleFullscreen = () => setFullscreen(!isFullscreen());
$("fs-btn").addEventListener("click", toggleFullscreen);

function ambientAllowed() {
  if (!isFullscreen() || $("now").hidden) return false;
  const b = document.body.classList;
  if (b.contains("search-open") || b.contains("album-open") || b.contains("stats-open") || b.contains("queue-dragging")) return false;
  // Souris sur un panneau, ou un menu ouvert : on laisse tout affiché.
  return !document.querySelector(".sidebar:hover, .dock:hover, .titlebar:hover, #account-menu:not([hidden]), #like-pop:not([hidden]), .key-guide:not([hidden])");
}
function wakeAmbient() {
  document.body.classList.remove("ambient");
  clearTimeout(ambientTimer);
  if (!isFullscreen()) return;
  ambientTimer = setTimeout(function tryAmbient() {
    if (ambientAllowed()) document.body.classList.add("ambient");
    else if (isFullscreen()) ambientTimer = setTimeout(tryAmbient, AMBIENT_DELAY);
  }, AMBIENT_DELAY);
}
document.addEventListener("pointermove", (e) => {
  // Un tout petit glissement (souris effleurée, table qui bouge) ne fait pas tout réapparaître.
  if (lastPointer && document.body.classList.contains("ambient") && Math.hypot(e.screenX - lastPointer[0], e.screenY - lastPointer[1]) < 12) return;
  lastPointer = [e.screenX, e.screenY];
  wakeAmbient();
});
for (const ev of ["pointerdown", "wheel", "keydown"]) document.addEventListener(ev, wakeAmbient, { passive: true });
// En fermant Opale (bouton ou Alt+F4) : pause + fermeture de l'appli Spotify qu'Opale avait lancée,
// pour qu'il ne reste rien de caché qui tourne.
appWindow.onCloseRequested(async () => {
  await S.engine?.shutdown?.();
});

// ---------- Connexion ----------

function showLogin(message = "") {
  S.engine?.stop?.();
  finishBoot({ instant: true });
  ascii.onStopped(); // l'écran de connexion reste celui du thème Verre
  $("app").hidden = true;
  $("account").hidden = true;
  $("toggle-sidebar").hidden = true;
  $("search-bar").hidden = true;
  $("login").hidden = false;
  const back = !!localStorage.getItem("client_id");
  $("login-title").textContent = back ? "Content de te revoir" : "Bienvenue sur Opale";
  $("login-sub").textContent = back ? "Reconnecte ton compte Spotify en un clic." : "Un clic, et ta musique est là.";
  $("login-msg").textContent = message;
}

async function onLoginClick() {
  const clientId = session.clientId;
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

// « Ta clé Spotify » : chacun peut utiliser sa propre appli Spotify (pas d'invitation, pas de quota partagé).
const keyGuide = new KeyGuide($("key-guide"), {
  openUrl: (url) => window.__TAURI__.opener.openUrl(url).catch((e) => notifyError(e, "Impossible d'ouvrir le navigateur")),
  onLogin: async (clientId) => {
    // Nouvelle clé = nouvelle connexion Spotify ; si elle réussit, on repart proprement avec elle.
    if (await login(clientId)) S.started ? location.reload() : startApp();
  },
});
$("login-key").addEventListener("click", () => keyGuide.open());
$("menu-key").addEventListener("click", () => {
  $("account-menu").hidden = true;
  keyGuide.open();
});
function renderKeyKind() {
  $("menu-key-kind").textContent = session.clientId === DEFAULT_CLIENT_ID ? "partagée" : "perso";
}
renderKeyKind();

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
  ascii.onBoot(text);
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
  ascii?.onBoot(null);
  if (instant) return void (boot.hidden = true);
  boot.classList.add("leaving");
  setTimeout(() => (boot.hidden = true), 700);
}
// ---------- Mises à jour d'Opale ----------
// Au lancement, Opale regarde sur GitHub s'il existe une version plus récente (signée par toi).
// Si oui, une bulle « Mettre à jour » apparaît à gauche de la photo de profil.

let pendingUpdate = null;
let lastUpdateCheck = 0;
async function checkForUpdate() {
  lastUpdateCheck = Date.now();
  const updater = window.__TAURI__?.updater;
  if (!updater) return;
  try {
    if (pendingUpdate) return; // déjà annoncée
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
  setInterval(checkForUpdate, 20 * 60 * 1000); // puis toutes les 20 min, si Opale reste ouverte longtemps
  window.addEventListener("focus", () => { if (Date.now() - lastUpdateCheck > 5 * 60 * 1000) checkForUpdate(); });
  loadProfile();
  loadLibrary();
  startEngine();
  ascii.onStarted(); // thème ASCII choisi : il prend la fenêtre (sous l'écran de démarrage)
}

function startEngine() {
  const handlers = {
    onReady,
    onState: render,
    onError: onEngineError,
    onStep: bootStep,
    onWaiting: (msg, { quota = false } = {}) => {
      $("idle-where").textContent = msg;
      if (S.booting) setBootCaption(quota ? "Spotify est très sollicité, ça arrive" : "En attente de connexion");
      if (quota && !S.quotaToast) {
        S.quotaToast = true;
        toast("Spotify fait patienter Opale", 9000, {
          detail: "Trop de demandes envoyées avec la même clé d'appli. Opale réessaie tout seul, ça se débloque en général d'ici peu.",
          icon: "clock",
        });
      }
    },
    onNotice: (msg, { connected = false } = {}) =>
      connected
        ? toast("C'est bon !", 3500, { detail: msg, icon: "check" })
        : toast("Spotify relancé", 5000, { detail: msg.replace(/^.*?: /, ""), icon: "device" }),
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
function onEngineError(err, { auth = false, fatal = false, waiting = false } = {}) {
  // N'arrive que si Spotify refuse vraiment la connexion (même après renouvellement du jeton).
  if (auth) {
    session.clear();
    return showLogin("Spotify a mis fin à la connexion : un clic pour la retrouver.");
  }
  if (fatal) finishBoot();
  const message = typeof err === "string" ? err : err?.message ?? String(err);
  if (waiting) {
    // Pas une panne : Spotify est juste lent à démarrer, Opale attend et se connectera tout seul.
    $("idle-where").textContent = message;
    return toast("L'appli Spotify se fait attendre", 8000, {
      detail: "Opale continue d'attendre et se connecte tout seul dès qu'elle est prête.",
      icon: "clock",
    });
  }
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
  } else if (S.seeking) {
    requestAnimationFrame(progressLoop);
  } else {
    // La barre avance de quelques pixels par seconde : 20 mises à jour par seconde suffisent largement,
    // et la fenêtre n'a pas à être redessinée 60 fois par seconde.
    setTimeout(() => requestAnimationFrame(progressLoop), 45);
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
    ascii.onState(null);
    return;
  }

  const track = state.track_window.current_track;
  $("idle").hidden = true;
  $("now").hidden = false;
  $("dock").hidden = false;
  document.body.classList.toggle("playing", !state.paused);
  background.setPlaying(!state.paused && !ascii.active); // fond Verre caché par le thème ASCII : il s'arrête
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
  syncThumb();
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
  // DJ de Spotify : Opale le laisse faire (ajouter quoi que ce soit à la file arrêterait le DJ).
  const dj = state.context?.uri === DJ_URI;
  if (dj !== !!S.isDJ) {
    S.isDJ = dj;
    overlay.setPaused(dj);
    showMoodActions();
    if (dj) {
      radar.stop();
      if (smart.on) toast("Le DJ a la main", 4000, { detail: "L'aléatoire intelligent fait une pause pendant le DJ, il reprend juste après.", icon: "dj" });
    }
  }

  // Le prochain titre a été retiré de la file : on relit l'état pile après la fin du titre en cours
  // pour le sauter aussitôt (minuteur classique : ça marche aussi fenêtre réduite).
  clearTimeout(S.skipTimer);
  if (overlay.skipNext && !state.paused && state.duration) {
    S.skipTimer = setTimeout(() => S.engine?.pollSoon?.(50), Math.max(0, state.duration - state.position + 120));
  }

  // Changement de titre : on rafraîchit la file et les infos système.
  // Temps réellement joué du titre en cours (pour tes stats) : on additionne le temps passé en lecture.
  const now = Date.now();
  if (S.statLast && !S.statPaused) S.playedMs = (S.playedMs ?? 0) + Math.min(now - S.statLast, 5000);
  S.statLast = now;
  S.statPaused = !!state.paused;

  let prevListen = null;
  if (S.engine) S.engine.fast = !!S.isDJ || document.body.classList.contains("lyrics-on");

  if (track?.id !== S.trackId) {
    // Un titre qu'Opale avait envoyé et qui ne sert plus : on passe au suivant sans attendre.
    if (track?.uri && isOrphan(track.uri) && !S.skipping) {
      S.orphans.delete(track.uri);
      S.engine.next();
      return;
    }
    if (S.statCard && S.statCard.uri !== track?.uri) {
      // Écoute terminée : comptée dans tes stats, et ce que ton « passer » dit de tes goûts.
      if (!S.statCounted) listenStats.record(S.statCard, S.playedMs ?? 0);
      taste.record(S.statCard, S.playedMs ?? 0, S.statDur ?? 0);
      hearForRadar(S.statCard, S.playedMs ?? 0, S.statDur ?? 0);
      // Joué par le DJ de Spotify : on retient le son et ta réaction (signal précieux pour le Radar et Claude).
      if (S.statDJ) djLog.record(S.statCard, S.playedMs ?? 0, S.statDur ?? 0);
      prevListen = { uri: S.statCard.uri, listened: S.playedMs ?? 0, duration: S.statDur ?? 0 };
    }
    S.statCard = ListenStats.card(track);
    S.statDJ = state.context?.uri === DJ_URI;
    S.statDur = state.duration ?? 0;
    S.statCounted = false;
    S.playedMs = 0;
    S.trackId = track?.id;
    S.nextPresses = 0;
    // Spotify joue parfois une autre version (autre identifiant) que celle qu'Opale a envoyée : la file suit.
    const sentAs = radar.origin(track) ?? track?.linked_from?.uri;
    if (sentAs && sentAs !== track.uri) overlay.rename(sentAs, track.uri);
    // Titre retiré de la file par toi : on le saute tout de suite (sauf pendant un saut en rafale).
    if (!S.skipping && overlay.onTrack(track?.uri) === "skip") {
      S.engine.next();
      return;
    }
    radar.onTrack(track, prevListen, state.context?.uri ?? null);
    showMoodActions();
    rememberSpotifyMix(track, state);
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
    lyrics.setTrack(track && {
      id: track.id ?? `${track.name}|${track.artists?.[0]?.name}`,
      name: track.name,
      artist: track.artists?.[0]?.name ?? "",
      album: track.album?.name ?? "",
      duration: state.duration,
    });
  }
  highlightCurrentPlaylist();
  ascii.onState(state);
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
    // Pendant le DJ ou le Radar, l'aléatoire intelligent ne glisse rien (ils ont leur propre sélection).
    if (!S.isDJ && !radar.active) smart.update(data);
    radar.syncQueue(data);
    S.queueRetries = 0;
  } catch (e) {
    console.warn("queue", e);
    // Spotify fait patienter / réseau coupé : on réessaie un peu plus tard (3 fois au plus d'affilée).
    if ((S.queueRetries = (S.queueRetries ?? 0) + 1) <= 3) scheduleQueueRefresh(Math.max(4000, sp.rateLimitWait() + 500));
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
    playlist: item?.uri ? plIndex.playlistOf(item.uri) : null,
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
  // Déjà dans une de tes playlists : on le dit, plutôt que « Suggestion ».
  const tag = i.suggested && i.playlist
    ? el("span", { className: "tag pl", title: `Dans ta playlist « ${i.playlist} »` }, icon("queue-add"), i.playlist)
    : i.suggested ? el("span", { className: "tag" }, icon("sparkle"), "Suggestion") : null;
  return el("span", { className: "t2" }, tag, i.sub);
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
  const entries = overlay.view(data).entries.filter((e) => !isOrphan(e.track.uri)).slice(0, 40);
  S.queueEntries = entries;
  ascii.onQueue(current, entries.map((e) => {
    const suggested = e.kind === "smart" || e.kind === "radar" || smart.isSuggestion(e.track?.uri);
    return {
      track: e.track,
      suggested,
      // suggestion déjà dans une de tes playlists : on affiche son nom plutôt que « suggestion »
      playlist: suggested && e.track?.uri ? plIndex.playlistOf(e.track.uri) : null,
    };
  }));

  $("queue-empty").hidden = entries.length > 0;
  entries.forEach((entry, idx) => {
    const i = itemInfo(entry.track);
    if (entry.kind === "smart" || entry.kind === "radar") i.suggested = true;
    const pending = !!entry.insert; // prévu par Opale, pas encore envoyé à Spotify
    const more = el("button", { className: "row-more", title: "Plus d'options" }, icon("more"));
    const row = el("div", {
      // Seules les suggestions prévues ont le fond teinté ; un titre que tu as déplacé reste normal.
      className: `row${i.suggested ? " suggested" : ""}${pending && (entry.kind === "smart" || entry.kind === "radar") ? " planned" : ""}`,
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

// ---------- Réorganiser la file : attraper et glisser ----------
// À la souris : on attrape un titre et on le bouge, le déplacement démarre après quelques pixels
// (un simple clic lance toujours le titre). Au doigt : petit appui, pour ne pas gêner le défilement.

const LONG_PRESS_MS = 260;
const DRAG_START_PX = 5;
let drag = null;
let suppressClick = false;

function setupRowDrag(row, idx) {
  row.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || drag || e.target.closest(".row-more, .thumb.clickable")) return;
    const sx = e.clientX;
    const sy = e.clientY;
    const mouse = e.pointerType === "mouse";
    if (!mouse) row.classList.add("pressing");
    const stop = () => {
      clearTimeout(timer);
      row.classList.remove("pressing");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
    const move = (ev) => {
      const dist = Math.hypot(ev.clientX - sx, ev.clientY - sy);
      if (mouse) {
        // Souris : dès qu'on tire un peu, la ligne suit (elle part de là où on l'a attrapée).
        if (dist > DRAG_START_PX && row.isConnected) {
          stop();
          startDrag(row, idx, sy);
          drag.y = ev.clientY;
          updateDrag();
        }
      } else if (dist > 8) {
        stop(); // doigt qui bouge avant la fin de l'appui : c'est un défilement
      }
    };
    const timer = mouse ? 0 : setTimeout(() => {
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
  if (d.to !== d.from && S.renderedQueue && S.isDJ) {
    d.lis.forEach((li) => (li.style.transform = ""));
    d.li.classList.remove("dragging");
    toast("Pendant le DJ, c'est lui qui choisit l'ordre", 3500, { detail: "Réorganiser la file mettrait fin au DJ.", icon: "dj" });
  } else if (d.to !== d.from && S.renderedQueue) {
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
  items.push(menuItem("playlist-add", "Ajouter à une playlist", () => {
    closeRowMenu();
    openLikePop(t, false);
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
    albumName: track.album?.name ?? "",
    artistName: track.artists?.find((a) => a.uri === state.context?.uri)?.name ?? "",
    ctx: state.context?.uri ?? null,
    dur: state.duration ?? 0,
    at: Date.now(),
  };
}

// Tes stats : comptées par Opale, en partant de l'historique de ce que tu as déjà écouté ici.
const listenStats = new ListenStats();
listenStats.seedFromHistory(S.history);
// La mémoire du Radar part de ce qu'Opale sait déjà : les sons que tu viens d'écouter ne reviennent pas tout de suite.
try {
  mind.seed({ history: S.history, stats: listenStats.d, played: JSON.parse(localStorage.getItem("radarPlayed") || "[]") });
  localStorage.removeItem("radarPlayed"); // remplacés par cette mémoire
  localStorage.removeItem("radarArtists");
} catch (e) {
  console.warn("radar", e);
}

/** Chaque écoute (Radar ou pas) nourrit la mémoire du Radar : repos des sons, goûts par artiste. */
function hearForRadar(card, ms, dur) {
  const inRadar = radar.has(card.uri);
  if (ms < 1500 && !inRadar) return; // un clic accidentel ne veut rien dire
  let kind = listenKind(ms, dur);
  // « Changer d'ambiance » ou « je m'en lasse » : ce n'est pas un avis sur l'artiste.
  if (S.mutedSkip === card.uri && kind !== "full") {
    S.mutedSkip = null;
    if (S.mutedWeary === card.uri) return; // déjà mis au repos par le bouton
    kind = "part";
  }
  mind.hear({ uri: card.uri, title: card.name, artist: card.artists?.[0]?.name }, kind, { radar: inRadar, fresh: inRadar && !radar.isFamiliar(card.uri) });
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

// On ne montre que les derniers titres écoutés (les prochains restent la priorité) ;
// « Voir tout » déplie le reste de l'historique.
const HISTORY_PEEK = 3;
S.historyOpen = false;

function renderHistory() {
  const list = $("history-list");
  list.replaceChildren();
  $("history").hidden = !S.history.length;
  const hiddenCount = Math.max(0, S.history.length - HISTORY_PEEK);
  const more = $("history-more");
  more.hidden = hiddenCount === 0;
  more.textContent = S.historyOpen ? "Réduire" : `Voir tout (${S.history.length})`;
  const shown = S.historyOpen ? S.history : S.history.slice(-HISTORY_PEEK);
  for (const e of shown) {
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

$("history-more").addEventListener("click", () => {
  const panel = $("tab-queue");
  const before = panel.scrollHeight;
  S.historyOpen = !S.historyOpen;
  renderHistory();
  if (S.historyOpen) {
    // Les titres ajoutés apparaissent au-dessus : on garde la vue en place, puis on remonte doucement.
    panel.scrollTop += panel.scrollHeight - before;
    requestAnimationFrame(() => panel.scrollTo({ top: Math.max(0, offsetIn(panel, $("history")) - 6), behavior: "smooth" }));
  } else {
    scrollQueueToNow();
  }
});

$("history-clear").addEventListener("click", () => {
  S.history = [];
  localStorage.removeItem("history");
  renderHistory();
});

/**
 * Cale la liste sur le titre en cours, avec juste le dernier titre écouté qui dépasse au-dessus
 * (pour savoir d'où on vient) : les prochains titres prennent le reste de la place.
 */
function scrollQueueToNow(smooth = true) {
  const panel = $("tab-queue");
  const label = panel.querySelector(".now-label");
  if (!label || panel.hidden) return;
  const lastPlayed = $("history-list").lastElementChild;
  const target = lastPlayed && !$("history").hidden ? lastPlayed : label;
  panel.scrollTo({ top: Math.max(0, offsetIn(panel, target) - 8), behavior: smooth ? "smooth" : "auto" });
}

/** Position d'un élément dans une zone qui défile (indépendante de la mise en page des parents). */
function offsetIn(scroller, node) {
  return scroller.scrollTop + node.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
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
    // Contenu de tes playlists (en douceur, seulement ce qui a changé), pour reconnaître tes sons.
    setTimeout(() => plIndex.refresh(S.playlists).catch(() => {}), 20000);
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
  ascii.onLibrary(S.playlists, S.likedTotal, S.userId);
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
  radar.stop(); // tu lances autre chose (playlist, album, DJ…) : le Radar s'arrête
  S.orphans.delete(uri);
  if (fromTrackUri) S.orphans.delete(fromTrackUri);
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

// ---------- Boutons dans l'aperçu de la barre des tâches (survol de l'icône d'Opale) ----------

let thumbKey = "";
/** Envoie à Windows l'état lecture / pause et « J'aime » (seulement quand il change). */
function syncThumb() {
  const playing = !!S.state && !S.state.paused;
  const liked = S.liked ?? null;
  const key = `${playing}|${liked}`;
  if (key === thumbKey) return;
  thumbKey = key;
  invoke("thumb_state", { playing, liked }).catch(() => {});
}
window.__TAURI__.event.listen("thumb", ({ payload }) => {
  if (payload === "play") togglePlay();
  else if (payload === "prev") $("prev").click();
  else if (payload === "next") $("next").click();
  else if (payload === "like" && !$("like-btn").hidden) $("like-btn").click();
});

// ---------- Ambiance du Radar : « Plus comme ça » / « Pas mon mood » ----------

function showMoodActions() {
  const uri = S.state?.track_window?.current_track?.uri;
  $("mood-actions").hidden = !radar.has(uri);
  $("dj-actions").hidden = !S.isDJ;
}
// DJ : « Choisis pour moi » relance le DJ, qui prépare une nouvelle sélection (Spotify n'ouvre pas
// son bouton officiel aux applis extérieures : on relance donc le DJ lui-même).
$("dj-switch").addEventListener("click", async () => {
  const b = $("dj-switch");
  if (b.classList.contains("busy")) return;
  b.classList.add("busy");
  toast("Le DJ prépare une nouvelle sélection…", 3000, { icon: "dj" });
  try {
    await playUri(DJ_URI, "le DJ");
  } finally {
    setTimeout(() => b.classList.remove("busy"), 2500);
  }
});
$("mood-more").addEventListener("click", async () => {
  const uri = S.state?.track_window?.current_track?.uri;
  if (!radar.has(uri)) return;
  burst($("mood-more"));
  toast("Noté : plus de sons dans cette ambiance", 2500, { detail: "Les prochains titres vont dans ce sens.", icon: "sparkle" });
  mind.love(S.state.track_window.current_track.artists?.[0]?.name);
  await radar.moreLikeThis(uri);
  scheduleQueueRefresh(1500);
});
$("mood-less").addEventListener("click", async () => {
  const uri = S.state?.track_window?.current_track?.uri;
  const b = $("mood-less");
  if (!radar.has(uri) || b.classList.contains("busy")) return;
  b.classList.add("busy");
  S.mutedSkip = uri;
  toast("On change d'ambiance…", 2500, { icon: "sparkle" });
  try {
    const switched = await radar.notMyMood(uri);
    if (!switched) S.engine.next(); // pas de nouveau paquet tout de suite : on passe quand même le titre
    toast(radar.lastSwitch ? "Nouvelle ambiance" : "On s'éloigne de ce style", 4000, {
      detail: radar.lastSwitch ? `Le Radar passe à : ${radar.lastSwitch}.` : "Tu écoutes surtout ce style : le Radar va chercher plus loin autour.",
      icon: "sparkle",
    });
    S.engine.pollSoon?.();
    scheduleQueueRefresh(1200);
  } catch (e) {
    notifyError(e, "Le Radar n'a pas pu changer d'ambiance");
  } finally {
    b.classList.remove("busy");
  }
});
$("mood-weary").addEventListener("click", () => {
  const t = S.state?.track_window?.current_track;
  if (!t || !radar.weary(t.uri)) return;
  S.mutedSkip = S.mutedWeary = t.uri;
  toast("Rangé pour trois mois", 4000, { detail: `Le Radar ne remettra pas « ${t.name} » avant un bon moment, et laisse souffler l'artiste quelques jours.`, icon: "sparkle" });
  S.engine.next();
  scheduleQueueRefresh(1200);
});
function burst(node) {
  node.classList.remove("burst");
  void node.offsetWidth;
  node.classList.add("burst");
}

/** Cœur : plein si le titre est dans tes Titres likés. */
function showLiked(liked) {
  S.liked = liked;
  syncThumb();
  const b = $("like-btn");
  b.hidden = liked === null;
  $("addpl-btn").hidden = liked === null;
  b.classList.toggle("on", !!liked);
  $("like-icon").setAttribute("href", liked ? "#i-heart" : "#i-heart-line");
  b.title = liked ? "Retirer de tes Titres likés" : "Ajouter à tes Titres likés";
}

// Ce qu'on sait déjà de tes likes (réponses de Spotify + tes Titres likés récents) : le cœur s'affiche
// tout de suite, et une erreur réseau (ou Spotify qui fait patienter) n'affiche plus « pas liké » à tort.
const LIKED_KEY = "likedCache";
const likedCache = (() => {
  try {
    return new Map(Object.entries(JSON.parse(localStorage.getItem(LIKED_KEY) || "{}")));
  } catch {
    return new Map();
  }
})();
let likedSaveTimer = 0;
function rememberLiked(id, liked) {
  if (!id) return;
  likedCache.delete(id);
  likedCache.set(id, !!liked);
  clearTimeout(likedSaveTimer);
  likedSaveTimer = setTimeout(() => {
    const entries = [...likedCache.entries()].slice(-3000);
    localStorage.setItem(LIKED_KEY, JSON.stringify(Object.fromEntries(entries)));
  }, 1000);
}
function likedKnown(id) {
  if (likedCache.has(id)) return likedCache.get(id);
  if (forYou.likedTracks().some((t) => t.u === `spotify:track:${id}`)) return true;
  return undefined;
}

async function refreshLiked(trackId) {
  if (!trackId) return showLiked(null);
  const known = likedKnown(trackId);
  if (known !== undefined) showLiked(known);
  try {
    const liked = await sp.isLiked(trackId);
    rememberLiked(trackId, liked);
    if (S.state?.track_window?.current_track?.id === trackId) showLiked(liked);
  } catch {
    // Spotify ne répond pas : on garde ce qu'on savait (et seulement à défaut, un cœur vide).
    if (known === undefined && S.state?.track_window?.current_track?.id === trackId) showLiked(false);
  }
}

/**
 * Lance une action Spotify ; s'il manque une autorisation (403 « scope »), on la demande une fois
 * dans le navigateur, puis on réessaie tout seul.
 */
async function withScopes(scopes, why, action) {
  try {
    return await action();
  } catch (e) {
    if (!sp.isScopeError(e)) throw e;
    toast("Une autorisation à donner", 7000, { detail: why, icon: "lock" });
    await login(session.clientId, scopes);
    return action();
  }
}

$("like-btn").addEventListener("click", async () => {
  const track = S.state?.track_window?.current_track;
  const b = $("like-btn");
  if (!track?.id || b.dataset.busy) return; // une demande à la fois
  b.dataset.busy = "1";
  const was = !!S.liked;
  showLiked(!was); // tout de suite à l'écran, on corrige si Spotify refuse
  if (!was) burstLike();
  try {
    await withScopes(LIKE_SCOPES, "Valide dans ton navigateur pour pouvoir liker des titres depuis Opale.", () =>
      was ? sp.unlikeTrack(track.id) : sp.likeTrack(track.id));
    rememberLiked(track.id, !was);
    if (was) {
      closeLikePop();
      toast("Retiré des Titres likés", 2500, { detail: track.name, icon: "heart-line" });
    } else {
      radar.onLike(track.uri);
      mind.love(track.artists?.[0]?.name);
      openLikePop(track, true);
    }
  } catch (e) {
    showLiked(was);
    notifyError(e, was ? "Pas pu retirer le titre" : "Pas pu liker le titre");
  } finally {
    delete b.dataset.busy;
  }
});
// Ajouter à une playlist sans liker : bouton dédié à côté du cœur (ou clic droit sur le cœur).
$("addpl-btn").addEventListener("click", () => {
  const track = S.state?.track_window?.current_track;
  if (!track?.uri) return;
  if (!$("like-pop").hidden && $("like-pop").dataset.uri === track.uri && !$("like-pop").dataset.liked) return closeLikePop();
  openLikePop(track, false);
});
// Clic droit sur le cœur : ajouter à une playlist, liké ou pas.
$("like-btn").addEventListener("contextmenu", (e) => {
  e.preventDefault();
  const track = S.state?.track_window?.current_track;
  if (track?.uri) openLikePop(track, false);
});

function burstLike() {
  const b = $("like-btn");
  b.classList.remove("burst");
  void b.offsetWidth;
  b.classList.add("burst");
}

// ---------- « Ajouter aussi à une playlist » : petit panneau au-dessus du cœur ----------

const RECENT_PL_KEY = "recentPlaylistAdds";
let likePopTimer = 0;
let likePopHide = 0;

/** Tes playlists où tu peux ajouter des titres (les tiennes et les collaboratives), les plus utilisées d'abord. */
function editablePlaylists() {
  const me = JSON.parse(localStorage.getItem("profile") || "null")?.id;
  const recent = JSON.parse(localStorage.getItem(RECENT_PL_KEY) || "[]");
  const mine = S.playlists.filter((p) => p && (p.collaborative || !me || p.owner?.id === me));
  const rank = (p) => {
    const i = recent.indexOf(p.id);
    return i < 0 ? 1e6 : i;
  };
  return mine.map((p, i) => ({ p, r: rank(p), i })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.p);
}

function closeLikePop() {
  clearTimeout(likePopTimer);
  const pop = $("like-pop");
  if (pop.hidden) return;
  pop.classList.add("leaving");
  clearTimeout(likePopHide);
  likePopHide = setTimeout(() => {
    pop.hidden = true;
    pop.classList.remove("leaving");
  }, 180);
}

function openLikePop(track, justLiked) {
  const pop = $("like-pop");
  clearTimeout(likePopTimer);
  clearTimeout(likePopHide);
  const lists = editablePlaylists();
  const added = new Set();
  // Le titre joue depuis une de tes playlists : il y est forcément déjà.
  const ctx = S.state?.context?.uri;
  if (ctx?.startsWith("spotify:playlist:")) added.add(ctx.split(":").pop());
  const close = el("button", { className: "icon-btn lp-close", title: "Fermer" }, icon("close"));
  close.addEventListener("click", closeLikePop);
  const head = el("div", { className: "lp-head" },
    el("img", { className: "lp-cover", src: sp.pickImage(track.album?.images, 64), alt: "" }),
    el("div", { className: "lp-title" },
      el("b", { textContent: justLiked ? "Ajouté à tes Titres likés" : "Ajouter à une playlist" }),
      el("span", { textContent: track.name })),
    close);

  const addTo = async (p, node) => {
    if (added.has(p.id)) {
      toast(`Déjà dans « ${p.name} »`, 2500, { detail: track.name, icon: "check" });
      return;
    }
    node.classList.add("busy");
    try {
      // Déjà dedans ? On vérifie avant d'ajouter, pour ne pas créer de doublon.
      if (await sp.playlistHas(p.id, track.uri).catch(() => false)) {
        added.add(p.id);
        node.classList.add("done");
        toast(`Déjà dans « ${p.name} »`, 2500, { detail: track.name, icon: "check" });
        return;
      }
      await withScopes(PLAYLIST_EDIT_SCOPES, "Valide dans ton navigateur pour pouvoir ajouter des titres à tes playlists.", () => sp.addToPlaylist(p.id, track.uri));
      added.add(p.id);
      node.classList.add("done");
      const recent = [p.id, ...JSON.parse(localStorage.getItem(RECENT_PL_KEY) || "[]").filter((x) => x !== p.id)].slice(0, 8);
      localStorage.setItem(RECENT_PL_KEY, JSON.stringify(recent));
      toast(`Ajouté à « ${p.name} »`, 2500, { detail: track.name, icon: "check" });
    } catch (e) {
      notifyError(e, `Pas pu ajouter à « ${p.name} »`);
    } finally {
      node.classList.remove("busy");
    }
  };

  const body = el("div", { className: "lp-body" });
  if (!lists.length) {
    body.append(el("p", { className: "lp-empty", textContent: "Tu n'as pas encore de playlist à toi." }));
  } else {
    body.append(el("div", { className: "lp-label", textContent: justLiked ? "Ajouter aussi à une playlist" : "Choisis une playlist" }));
    // Les plus utilisées en pastilles, pour ajouter en un clic.
    const chips = el("div", { className: "lp-chips" });
    for (const p of lists.slice(0, 4)) {
      const c = el("button", { className: `lp-chip${added.has(p.id) ? " done" : ""}`, title: added.has(p.id) ? `Déjà dans « ${p.name} »` : p.name },
        el("img", { src: sp.pickImage(p.images, 64), alt: "" }), el("span", { textContent: p.name }), icon("check"));
      c.addEventListener("click", () => addTo(p, c));
      chips.append(c);
    }
    body.append(chips);
    if (lists.length > 4) {
      const more = el("button", { className: "lp-more", textContent: `Toutes mes playlists (${lists.length})` });
      more.addEventListener("click", () => {
        clearTimeout(likePopTimer);
        pop.classList.add("expanded");
        const filter = el("input", { className: "lp-filter", placeholder: "Filtrer tes playlists", spellcheck: false });
        const list = el("div", { className: "lp-list" });
        const draw = () => {
          const q = filter.value.trim().toLowerCase();
          list.replaceChildren(...lists.filter((p) => !q || p.name.toLowerCase().includes(q)).map((p) => {
            const r = el("button", { className: `lp-row${added.has(p.id) ? " done" : ""}` },
              el("img", { src: sp.pickImage(p.images, 64), alt: "" }),
              el("span", { className: "lp-row-name", textContent: p.name }),
              el("span", { className: "lp-row-n", textContent: `${p.items?.total ?? p.tracks?.total ?? ""}` }),
              icon("check"));
            r.addEventListener("click", () => addTo(p, r));
            return r;
          }));
        };
        filter.addEventListener("input", draw);
        draw();
        more.replaceWith(filter, list);
        filter.focus();
      });
      body.append(more);
    }
  }
  pop.classList.remove("expanded", "leaving");
  pop.dataset.uri = track.uri;
  if (justLiked) pop.dataset.liked = "1";
  else delete pop.dataset.liked;
  pop.classList.toggle("from-add", !justLiked); // la petite pointe vise le bouton « Ajouter à une playlist »
  pop.replaceChildren(head, body);
  pop.hidden = false;
  // Se referme tout seul si on l'ignore (sauf pendant qu'on s'en sert).
  const arm = () => {
    clearTimeout(likePopTimer);
    if (!pop.classList.contains("expanded")) likePopTimer = setTimeout(closeLikePop, 6500);
  };
  pop.onpointerenter = () => clearTimeout(likePopTimer);
  pop.onpointerleave = arm;
  arm();
}
document.addEventListener("pointerdown", (e) => {
  if (!$("like-pop").hidden && !e.target.closest(".like-wrap")) closeLikePop();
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
  if (statsPage.isOpen) statsPage.close();
  if (albumPage.isOpen) albumPage.close();
  if (searchPage.isOpen) closeSearch();
  if (!rowMenu.hidden) closeRowMenu();
}
$("brand").addEventListener("click", goHome);
$("home-btn").addEventListener("click", goHome);

// ---------- Tes stats ----------

const statsPage = new StatsPage($("stats"), {
  stats: listenStats,
  profile: () => JSON.parse(localStorage.getItem("profile") || "null"),
  onOpenArtist: async (sid, name) => {
    let id = sid;
    if (!id && name) id = (await sp.api("/search", { query: { q: name, type: "artist", limit: 1 } }).catch(() => null))?.artists?.items?.[0]?.id;
    if (id) albumPage.openArtist(id);
  },
  onOpenAlbum: (uri) => openAlbum(uri),
  onPlay: (uri) => {
    const t = listenStats.d.meta.t[uri];
    if (t?.album) playUri(t.album, t.name, uri);
    else playUri(uri, t?.name ?? "ce titre");
  },
});

function openStats() {
  $("account-menu").hidden = true;
  if (albumPage.isOpen) albumPage.close();
  if (searchPage.isOpen) closeSearch();
  // Le titre en cours compte déjà (s'il a assez joué) : on l'enregistre avant d'afficher.
  if (S.statCard && !S.statCounted && (S.playedMs ?? 0) >= 30000) {
    listenStats.record(S.statCard, S.playedMs);
    S.statCounted = true; // déjà compté : pas une deuxième fois à la fin du titre
  }
  statsPage.open();
}

// ---------- Recherche ----------

// ---------- Titres « orphelins » ----------
// Ce qu'Opale a envoyé dans la file de Spotify et qui ne sert plus (Radar arrêté, autre playlist,
// aléatoire intelligent coupé…). Spotify ne permet pas de retirer un titre de sa file : on le saute
// automatiquement quand il arrive, et on ne l'affiche plus dans « À suivre ».
S.orphans = new Map(); // uri → jusqu'à quand
function addOrphans(uris) {
  const until = Date.now() + 45 * 60000;
  for (const u of uris ?? []) if (u) S.orphans.set(u, until);
  scheduleQueueRefresh(300);
}
function isOrphan(uri) {
  const until = S.orphans.get(uri);
  if (!until) return false;
  if (until < Date.now()) {
    S.orphans.delete(uri);
    return false;
  }
  return true;
}

/** Titres prévus par le Radar : affichés à la suite dans « À suivre », envoyés un par un juste avant leur tour. */
function planRadar(tracks) {
  if (!tracks?.length) return;
  const v = overlay.view(S.lastQueue ?? { queue: [], currently_playing: S.state?.track_window?.current_track });
  // On les accroche après le dernier titre du Radar déjà visible (sinon après le titre en cours).
  const radarUris = new Set([...radar.ahead, ...radar.tracks.keys()]);
  let anchor = v.current?.uri ?? S.state?.track_window?.current_track?.uri;
  for (const e of v.entries) if (radarUris.has(e.track.uri)) anchor = e.track.uri;
  const currentUri = S.state?.track_window?.current_track?.uri;
  for (const t of tracks) {
    if (S.orphans.has(t.uri)) S.orphans.delete(t.uri);
    overlay.insertAfter(anchor, t, "radar", { currentUri });
    anchor = t.uri;
  }
  if (currentUri) overlay.fire(currentUri); // deux titres d'avance chez Spotify (voir queue-edit.js)
  redrawQueue();
}

// Radar Opale : radio de découvertes sans fin (voir radar.js).
// IA Claude : disponible si une clé est enregistrée et l'option activée (mis à jour au démarrage et quand ça change).
S.userQueued = new Set(); // titres que tu as ajoutés toi-même à la file de Spotify
S.aiReady = false;
async function refreshAi() {
  S.aiReady = await ai.available();
  $("menu-ai-kind").textContent = S.aiReady ? "active" : (await ai.hasKey()) ? "en pause" : "à configurer";
  forYou?.updateRadar?.();
}

const radar = new RadarStation({
  aiReady: () => S.aiReady,
  curate: (cands, n, ctx) => ai.curate(cands, n, {
    ...ctx,
    djLoved: djLog.loved(8).map((e) => `${e.artists.join(", ")} – ${e.title}`),
    djSkipped: djLog.skipped(6).map((e) => `${e.artists.join(", ")} – ${e.title}`),
  }),
  playlistOf: (uri) => plIndex.playlistOf(uri),
  deviceId: () => S.engine.deviceId,
  knownArtists: () => forYou.knownArtists(),
  likedTracks: () => forYou.likedTracks(),
  styleCandidates: () => {
    // Tous les artistes que tu écoutes, pour trouver tes différents styles : stats d'écoute, historique, likes.
    const w = new Map();
    const add = (name, v) => {
      const k = (name ?? "").trim();
      if (k) w.set(k, (w.get(k) ?? 0) + v);
    };
    for (const a of listenStats.top("all", "a", 80)) add(a.name, 1 + a.count * 0.3);
    for (const e of S.history) for (const name of (e.sub ?? "").split(",").slice(0, 1)) add(name, 0.5);
    forYou.topArtists().forEach((name, i) => add(name, 1.2 - i * 0.05));
    for (const t of forYou.likedTracks().slice(0, 400)) if (t.n) add(t.n, 0.15);
    for (const a of djLog.artists()) if (a.score > 0) add(a.name, a.score * 0.4);
    return [...w.entries()].map(([name, v]) => ({ name, w: v * taste.artist(name) })).sort((a, b) => b.w - a.w);
  },
  familiarTracks: () => {
    // Tes sons que le Radar peut remettre : ce que tu écoutes le plus dans Opale (ce mois-ci et depuis
    // le début), tes écoutes récentes que tu as écoutées en entier, et tes Titres likés.
    const key = (s) => (s ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
    const out = new Map();
    const add = (uri, names, w) => {
      const list = (names ?? []).map((n) => n.trim()).filter(Boolean);
      if (!uri?.startsWith("spotify:track:") || !list.length) return;
      const prev = out.get(uri);
      if (prev) prev.w += w;
      else out.set(uri, { u: uri, a: list.map(key), n: list[0], w });
    };
    for (const t of listenStats.top("month", "t", 60)) add(t.id, (t.artists ?? "").split(","), 1 + t.count * 0.5);
    for (const t of listenStats.top("all", "t", 150)) add(t.id, (t.artists ?? "").split(","), 0.4 + t.count * 0.2);
    S.history.slice(-40).reverse().forEach((e, i) => {
      if (taste.track(e.uri) >= 1) add(e.uri, (e.sub ?? "").split(","), 1.2 * (1 - i / 50));
    });
    for (const t of forYou.likedTracks()) {
      const prev = out.get(t.u);
      if (prev) prev.w += 0.8;
      else if (t.a?.length) out.set(t.u, { u: t.u, a: t.a, n: t.n, w: 0.8 });
    }
    for (const t of plIndex.tracks()) add(t.u, t.artists, 0.6); // dans une de tes playlists
    for (const e of djLog.loved(60)) add(e.uri, e.artists, 0.9); // passés par le DJ et écoutés en entier
    return [...out.values()];
  },
  seedTracks: () => {
    // Les titres que tu as écoutés jusqu'au bout récemment (+ le titre en cours), les plus récents d'abord.
    const out = [];
    const seen = new Set();
    const cur = S.state?.track_window?.current_track;
    if (cur?.uri) {
      seen.add(cur.uri);
      out.push({ name: cur.name, artists: cur.artists ?? [], w: 1.5 });
    }
    S.history.slice(-30).reverse().forEach((e, i) => {
      if (seen.has(e.uri) || out.length >= 8) return;
      seen.add(e.uri);
      const aff = taste.track(e.uri);
      if (aff < 1) return; // passé : pas une graine
      out.push({ name: e.name, artists: (e.sub ?? "").split(",").map((n) => ({ name: n.trim() })).filter((a) => a.name), w: (1 - i / 40) * aff });
    });
    // Les sons que le DJ de Spotify t'a passés et que tu as écoutés en entier : Spotify sait ce qui te plaît.
    djLog.loved(10).forEach((e, i) => {
      if (seen.has(e.uri) || out.length >= 12) return;
      seen.add(e.uri);
      out.push({ name: e.title, artists: e.artists.map((name) => ({ name })), w: 1 - i * 0.05 });
    });
    return out;
  },
  seedArtists: () => {
    const w = new Map();
    const add = (name, v) => {
      const k = (name ?? "").trim();
      if (k) w.set(k, (w.get(k) ?? 0) + v);
    };
    S.history.slice(-25).reverse().forEach((e, i) => {
      // Récent et écouté jusqu'au bout = graine forte ; passé souvent = graine faible.
      const v = (1 - i / 30) * taste.track(e.uri);
      for (const name of (e.sub ?? "").split(",").slice(0, 2)) add(name, v);
    });
    forYou.topArtists().slice(0, 6).forEach((name, i) => add(name, 0.8 - i * 0.08));
    for (const a of djLog.artists().slice(0, 8)) if (a.score > 0) add(a.name, Math.min(1, a.score * 0.3)); // gardés depuis le DJ
    return [...w.entries()].map(([name, v]) => ({ name, w: v * taste.artist(name) })).sort((a, b) => b.w - a.w).slice(0, 10);
  },
  topArtists: () => {
    const recent = [];
    for (let i = S.history.length - 1; i >= 0 && recent.length < 4; i--) {
      const name = S.history[i].sub?.split(",")[0]?.trim();
      if (name && !recent.includes(name)) recent.push(name);
    }
    return [...new Set([...recent, ...forYou.topArtists()])].slice(0, 7);
  },
  recentUris: (n) => new Set((n ? S.history.slice(-n) : S.history).map((e) => e.uri)),
  onFound: (uri) => smart.session.add(uri), // étiquette « Suggestion » dans la file
  // Titres déjà envoyés à Spotify mis de côté (changement d'ambiance) : cachés et sautés quoi qu'il arrive.
  onDrop: (uris) => {
    overlay.hideUris(uris);
    addOrphans(uris);
  },
  onPlan: (tracks) => planRadar(tracks),
  onUnplan: (uris) => overlay.unplan(uris),
  plannedUris: () => overlay.inserts.filter((i) => i.kind === "radar" && !i.sent).map((i) => i.track.uri),
  isSent: (uri) => (overlay.expected.get(uri) ?? 0) > 0 || (S.lastQueue?.queue ?? []).some((t) => t?.uri === uri),
  onOrphans: (uris) => addOrphans(uris),
  onChange: () => {
    forYou.updateRadar();
    try {
      ascii.onRadar(); // le bloc Radar du thème ASCII (pas encore créé au tout début du démarrage)
    } catch {}
    showMoodActions();
    if (S.state) setText($("context"), contextLine(S.state, S.state.track_window?.current_track));
  },
  onError: (e) => console.warn("radar", e),
  // Le Radar s'est arrêté de lui-même (autre chose s'est mis à jouer) : on le dit, il ne disparaît plus en silence.
  // Spotify a enchaîné tout seul pendant le Radar : on saute ce titre pour revenir au prochain du Radar
  // (sauf si c'est toi qui l'as mis dans la file).
  nextCap: (id, visited) => caps.next(id, visited),
  onIntruder: (track) => {
    if (S.userQueued.has(track.uri)) return;
    // Le prochain titre du Radar pas encore envoyé part chez Spotify et on y passe ; s'ils y sont tous déjà, on passe.
    const ins = overlay.inserts.find((i) => i.kind === "radar" && !i.sent);
    if (ins) overlay.playNow(ins, () => S.engine.next());
    else if ([...overlay.expected.keys()].some((u) => radar.tracks.has(u))) S.engine.next();
    else return;
    scheduleQueueRefresh(1200);
  },
  onAutoStop: () => toast("Le Radar s'est arrêté", 6000, { detail: "Autre chose s'est mis à jouer. Relance-le depuis « Pour toi » quand tu veux.", icon: "sparkle" }),
});

// Playlists dont tu as fait un cap du Radar. Tant que tu n'as rien choisi : celle nommée « ~ », si elle existe.
const CAP_LISTS_KEY = "radarCapLists";
function capListIds() {
  try {
    const ids = JSON.parse(localStorage.getItem(CAP_LISTS_KEY) || "null");
    if (Array.isArray(ids)) return ids;
  } catch {}
  return (S.playlists ?? []).filter((p) => (p?.name ?? "").trim() === "~").map((p) => p.id);
}
function capLists() {
  return capListIds()
    .map((id) => {
      const p = (S.playlists ?? []).find((x) => x?.id === id);
      if (!p) return null;
      return { id, name: p.name ?? "", img: sp.pickImage(p.images, 300), ...plIndex.content(id) };
    })
    .filter((p) => p?.artists.length);
}

// Les caps du Radar : directions toutes prêtes (rap fr, latino, r&b…), calées sur tes artistes.
const caps = new RadarCaps({
  radioFor: (name) => radar.radioFor(name, false, true), // en fond : le Radar passe devant
  picFor: (name) => radar.picFor(name),
  lists: () => capLists(),
  artists: () => radar.h.styleCandidates?.() ?? [],
  onChange: () => {
    try { ascii?.onRadar?.(); } catch {}
  },
});

// Les playlists faites par Spotify (Daily Mix, Découvertes de la semaine…) ne sont pas lisibles par
// les applis extérieures : on ne peut ni les lister ni lire leur nom. Mais quand l'une d'elles joue,
// on connaît son adresse : on la garde, avec les pochettes et artistes entendus, pour la relancer d'ici.
const SPOTIFY_MIXES_KEY = "spotifyMixes";
function spotifyMixes() {
  try {
    return JSON.parse(localStorage.getItem(SPOTIFY_MIXES_KEY) || "{}");
  } catch {
    return {};
  }
}
function rememberSpotifyMix(track, state) {
  const uri = state.context?.uri;
  // Mix personnels de Spotify (Daily Mix, Découvertes de la semaine, Radar des sorties…) ; pas ses playlists éditoriales.
  if (!track?.uri || !/^spotify:playlist:37i9dQZ(F1E|EVX)/.test(uri ?? "") || uri === DJ_URI) return;
  const all = spotifyMixes();
  const m = all[uri] ?? { covers: [], artists: {} };
  m.at = Date.now();
  const img = sp.pickImage(track.album?.images, 300);
  if (img && !m.covers.includes(img)) m.covers = [img, ...m.covers].slice(0, 4);
  for (const a of (track.artists ?? []).slice(0, 2)) if (a?.name) m.artists[a.name] = (m.artists[a.name] ?? 0) + 1;
  m.artists = Object.fromEntries(Object.entries(m.artists).sort((x, y) => y[1] - x[1]).slice(0, 12));
  all[uri] = m;
  const keep = Object.entries(all).sort((x, y) => y[1].at - x[1].at).slice(0, 12);
  localStorage.setItem(SPOTIFY_MIXES_KEY, JSON.stringify(Object.fromEntries(keep)));
}

// « Pour toi » : recommandations affichées quand la recherche est vide.
const forYou = new ForYou({
  radar,
  spotifyMixes: () => Object.entries(spotifyMixes()).sort((x, y) => y[1].at - x[1].at).map(([uri, m]) => ({ uri, ...m })),
  onShowSpotify: async () => {
    // Même effet que « Afficher l'appli Spotify » dans le menu du compte (elle reste visible jusqu'à ce que tu la caches).
    localStorage.setItem("hideSpotify", "off");
    await invoke("show_spotify").catch(() => {});
    renderSpotifyWindowItem();
  },
  // Caps du Radar (« rap fr », « latino », « r&b »…) : voir directions.js.
  radarCaps: () => caps.list(),
  radarCapsReady: () => caps.ready,
  loadRadarCaps: () => {
    caps.loadPics();
    return caps.ensure().then(() => caps.loadPics());
  },
  radarCap: () => (radar.active ? radar.direction : null),
  // Faire (ou défaire) un cap d'une playlist.
  radarCapLists: () => {
    const chosen = new Set(capListIds());
    return (S.playlists ?? []).filter(Boolean).map((p) => ({ id: p.id, name: p.name ?? "", img: sp.pickImage(p.images, 64), total: p.items?.total ?? p.tracks?.total ?? null, on: chosen.has(p.id), ready: plIndex.content(p.id).artists.length > 0 }));
  },
  toggleRadarCapList: (id) => {
    const ids = capListIds();
    const next = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
    localStorage.setItem(CAP_LISTS_KEY, JSON.stringify(next));
    try { ascii?.onRadar?.(); } catch {}
    return next.includes(id);
  },
  radarNew: () => newShare(),
  setRadarNew: (v) => {
    setNewShare(v);
    radar.share = v; // compte dès les prochains titres
  },
  /** Ce que le Radar a réussi cette semaine (« 62 % gardées cette semaine »), dès qu'il y a assez d'écoutes. */
  radarProgress: () => {
    const { week, before } = mind.progress();
    if (week.n < 8) return "";
    const pct = (x) => Math.round((100 * x.kept) / x.n);
    return `${pct(week)} % gardées cette semaine${before.n >= 8 ? ` (${pct(before)} % avant)` : ""}`;
  },
  radarAnchor: () => (radar.active ? radar.anchor ?? "" : ""),
  onStartRadarCap: async (id) => {
    if (!requirePlayer()) return;
    const plan = caps.plan(id);
    if (!plan) return;
    S.engine.activate();
    try {
      const names = `${plan.anchors.slice(0, 3).join(", ")}…`;
      toast(`Cap sur : ${plan.label}`, 4000, { detail: plan.list ? `Dans l'esprit de ta playlist : ${names}` : plan.mine ? `En partant de tes artistes du coin : ${names}` : `Un cap à explorer, autour de ${names}`, icon: "sparkle" });
      await radar.start([], { seedArtists: plan.seedArtists, anchors: plan.anchors, vibe: plan.vibe, direction: { id: plan.id, label: plan.label }, wide: plan.wide, favor: plan.favor });
      if (albumPage.isOpen) albumPage.close();
      if (searchPage.isOpen) closeSearch();
      S.engine.pollSoon();
      scheduleQueueRefresh(1200);
    } catch (e) {
      notifyError(e, "Le Radar n'a pas pu prendre ce cap");
    }
  },
  canStartFromCurrent: () => !!S.state?.track_window?.current_track?.artists?.[0]?.name,
  onStartRadar: async (seeds, fromCurrent = false) => {
    if (!requirePlayer()) return;
    S.engine.activate();
    try {
      const artist = S.state?.track_window?.current_track?.artists?.[0]?.name;
      if (fromCurrent && artist) await radar.startFrom(artist);
      else await radar.start(seeds);
      if (albumPage.isOpen) albumPage.close();
      if (searchPage.isOpen) closeSearch();
      S.engine.pollSoon();
      scheduleQueueRefresh(1200);
    } catch (e) {
      notifyError(e, "Le Radar n'a pas pu démarrer");
    }
  },
  // Radar lancé depuis une page ou un titre : { type: "artist" | "album" | "playlist" | "liked" | "track", id, name, tracks }.
  onStartRadarFrom: async ({ type, id, name, tracks = [] }) => {
    if (!requirePlayer()) return;
    S.engine.activate();
    try {
      // Les artistes qui comptent : combien de titres chacun a ici.
      const count = new Map();
      for (const t of tracks) for (const [i, a] of (t.artistList ?? []).entries()) if (a.name) count.set(a.name, (count.get(a.name) ?? 0) + (i ? 0.4 : 1));
      const artists = [...count].sort((x, y) => y[1] - x[1]).map(([n]) => n);
      const lead = type === "artist" ? name : artists[0];
      if (!lead) throw new Error("Aucun artiste reconnu ici.");
      if (type === "playlist" || type === "liked") {
        const top = artists.slice(0, 9);
        toast(`Radar : l'esprit de « ${name} »`, 4000, { detail: `En partant de ${top.slice(0, 3).join(", ")}…`, icon: "sparkle" });
        await radar.start([], {
          seedArtists: top.map((n, i) => ({ name: n, w: Math.max(1.1, 2.6 - i * 0.18) })),
          anchors: top.slice(0, 6),
          vibe: `dans l'esprit de la playlist « ${name} »`,
          direction: { id: `pl:${id}`, label: name },
          wide: true,
          favor: tracks.map((t) => t.uri),
        });
      } else {
        toast(`Radar autour de ${lead}`, 4000, { detail: type === "track" || type === "album" ? `Dans l'esprit de « ${name} ».` : "Ses sons, et ceux qui lui ressemblent.", icon: "sparkle" });
        await radar.startFrom(lead);
      }
      if (albumPage.isOpen) albumPage.close();
      if (searchPage.isOpen) closeSearch();
      S.engine.pollSoon();
      scheduleQueueRefresh(1200);
    } catch (e) {
      notifyError(e, "Le Radar n'a pas pu démarrer d'ici");
    }
  },
  // Artistes du même coin (d'après Deezer) : [{ name, pic }].
  relatedArtists: (name) => radar.relatedArtists(name),
  aiReady: () => S.aiReady,
  onRadarRequest: async (text) => {
    if (!requirePlayer()) return;
    S.engine.activate();
    try {
      const plan = await ai.interpret(text, { topArtists: forYou.topArtists() });
      const names = (plan.artists ?? []).filter(Boolean).slice(0, 6);
      if (!names.length) throw new Error("Claude n'a pas trouvé d'artistes pour cette demande.");
      toast("Le Radar part sur ta demande", 4000, { detail: plan.vibe, icon: "sparkle" });
      await radar.start([], { seedArtists: names.map((name, i) => ({ name, w: 2.5 - i * 0.3 })), vibe: plan.vibe, request: text, seedTracks: [] });
      if (albumPage.isOpen) albumPage.close();
      if (searchPage.isOpen) closeSearch();
      S.engine.pollSoon();
      scheduleQueueRefresh(1200);
    } catch (e) {
      notifyError(e, "Le Radar n'a pas pu suivre ta demande");
    }
  },
  recentContexts,
  onPlayContext: (uri, name) => playFromLibrary(uri, name),
  onOpenAlbum: (uri) => openAlbum(uri),
  onPlayMix: playMix,
});

/** Ce que tu as écouté dernièrement (playlists, albums, artistes, titres likés), du plus récent au plus ancien. */
function recentContexts() {
  const out = [];
  const seen = new Set();
  for (let i = S.history.length - 1; i >= 0 && out.length < 6; i--) {
    const e = S.history[i];
    const uri = e.ctx;
    if (!uri || seen.has(uri)) continue;
    seen.add(uri);
    if (uri.endsWith(":collection")) {
      out.push({ uri, name: "Titres likés", glyph: "heart" });
    } else if (uri === DJ_URI) {
      out.push({ uri, name: "DJ", glyph: "dj" });
    } else if (uri.startsWith("spotify:playlist:")) {
      const p = S.playlists.find((x) => x.uri === uri);
      if (p) out.push({ uri, name: p.name, img: sp.pickImage(p.images, 64) });
    } else if (uri.startsWith("spotify:album:") && e.albumUri === uri && e.albumName) {
      out.push({ uri, name: e.albumName, img: e.img });
    } else if (uri.startsWith("spotify:artist:") && e.artistName) {
      out.push({ uri, name: e.artistName, img: e.img });
    }
  }
  return out;
}

/** Lance un mix d'Opale : tes titres likés, avec les découvertes glissées tous les 2 à 5 titres. */
let mixSeq = 0;
async function playMix(mix) {
  if (!requirePlayer()) return;
  S.engine.activate();
  radar.stop();
  const seq = ++mixSeq;
  try {
    const mine = mix.tracks ?? [];
    const fresh = mix.fresh?.length ? await resolveFresh(mix.fresh, new Set(mine)) : [];
    const uris = [];
    if (mix.kind === "radar") uris.push(...fresh);
    else {
      let gap = 2 + Math.floor(Math.random() * 4);
      const pending = [...fresh];
      for (const u of mine) {
        uris.push(u);
        if (--gap === 0 && pending.length) {
          uris.push(pending.shift());
          gap = 2 + Math.floor(Math.random() * 4);
        }
      }
    }
    if (!uris.length) throw new Error("Pas de titre trouvé pour ce mix.");
    if (seq !== mixSeq) return; // un autre mix a été choisi entre-temps : c'est lui qui compte
    for (const u of fresh) smart.session.add(u); // étiquetées « Suggestion » dans la file
    await sp.playUris(S.engine.deviceId, uris.slice(0, 80));
    if (albumPage.isOpen) albumPage.close();
    if (searchPage.isOpen) closeSearch();
    S.engine.pollSoon();
    scheduleQueueRefresh(1200);
  } catch (e) {
    notifyError(e, `Impossible de lancer « ${mix.title} »`);
  }
}

const searchPage = new SearchPage($("search"), {
  forYou,
  greeting: () => {
    const name = JSON.parse(localStorage.getItem("profile") || "null")?.name?.split(/\s+/)[0];
    return name ? `${greeting()}, ${name}` : greeting();
  },
  // Un titre se lance dans son album : la lecture continue ensuite naturellement.
  onPlayTrack: (t) => (t.album?.uri ? playUri(t.album.uri, t.name, t.uri) : playUri(t.uri, t.name)),
  onQueue: async (t) => {
    if (!requirePlayer()) return;
    try {
      await sp.addToQueue(t.uri, S.engine.deviceId);
      S.userQueued.add(t.uri); // mis dans la file par toi : le Radar ne le prend pas pour un intrus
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
  syncForYouBtn();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => searchPage.search(q), now ? 0 : 260);
}

function closeSearch() {
  searchPage.close();
  $("search-input").blur();
  syncForYouBtn();
}

/** Le bouton « Pour toi » s'allume quand ses recommandations sont à l'écran. */
function syncForYouBtn() {
  $("foryou-btn").classList.toggle("on", searchPage.isOpen && !$("search-input").value.trim() && !albumPage.isOpen);
}

$("search-input").addEventListener("input", () => runSearch());

// « Pour toi » : ouvre directement les recommandations (la recherche vide).
$("foryou-btn").addEventListener("click", (e) => {
  e.preventDefault(); // pas de focus sur le champ : on veut voir les recommandations, pas taper
  e.stopPropagation();
  if (albumPage.isOpen) albumPage.close();
  $("search-input").value = "";
  runSearch(true);
  $("search").scrollTo({ top: 0, behavior: "smooth" });
});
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
/**
 * « Suivant ». Si le prochain titre prévu (Radar, suggestion, titre déplacé) n'est pas encore chez Spotify,
 * on l'y envoie d'abord : sinon Spotify, la file vide, enchaînerait tout seul avec autre chose.
 */
function goNext() {
  if (!S.engine) return;
  if (S.isDJ) return void S.engine.next();
  // k = « suivant » déjà appuyés depuis le dernier changement de titre constaté : en appuyant vite, Opale
  // n'a pas encore vu le titre changer, mais elle sait lequel va jouer (le k-ième de la file affichée).
  const k = S.nextPresses ?? 0;
  S.nextPresses = k + 1;
  const e = S.queueEntries?.[k];
  const ins = e?.insert;
  if (ins && !ins.sent && overlay.inserts.includes(ins)) overlay.playNow(ins, () => S.engine.next());
  else overlay.serial(() => S.engine.next()); // dans l'ordre, après les envois en cours
  // Et on envoie tout de suite à Spotify les titres prévus après lui, sans attendre qu'il confirme.
  if (e?.track?.uri) overlay.fire(e.track.uri);
  scheduleQueueRefresh(1200);
}
$("next").addEventListener("click", goNext);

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
  ascii.onVolume(v);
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
  ascii.onLyricsWanted(on);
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
$("menu-stats").addEventListener("click", openStats);

// ---------- IA Claude ----------

/** Ce que Claude reçoit pour écrire ton profil de goût : tes tops, ce que tu écoutes en entier, ce que tu passes. */
function tasteEvidence() {
  const fmtTop = (list) => list.map((x) => (x.artists ? `${x.artists} – ${x.name}` : x.name) + ` (${x.count} écoutes)`);
  const artists = Object.entries(taste.d.a).map(([name, v]) => ({ name, full: v[0], part: v[1], skip: v[2], quick: v[3] }));
  const completed = artists.filter((a) => a.full >= 2).sort((a, b) => b.full - a.full).slice(0, 15).map((a) => `${a.name} (${a.full} en entier)`);
  const skipped = artists.filter((a) => a.quick + a.skip >= 2 && a.quick + a.skip > a.full).sort((a, b) => b.quick + b.skip - (a.quick + a.skip)).slice(0, 12).map((a) => `${a.name} (${a.quick + a.skip} passés)`);
  const s = taste.summary("all");
  return {
    plays: listenStats.totals("all").n,
    topTracksAllTime: fmtTop(listenStats.top("all", "t", 12)),
    topArtistsAllTime: fmtTop(listenStats.top("all", "a", 12)),
    topTracksThisMonth: fmtTop(listenStats.top("month", "t", 8)),
    artistsListenedFully: completed,
    artistsOftenSkipped: skipped,
    habits: { shareListenedToEnd: Math.round(s.fullShare * 100) + " %", averageSkipSeconds: Math.round(s.avgSkip / 1000) },
    recentHistory: S.history.slice(-20).map((e) => `${e.sub} – ${e.name}`),
    spotifyDjListenedFully: djLog.loved(15).map((e) => `${e.artists.join(", ")} – ${e.title}`),
    spotifyDjSkipped: djLog.skipped(10).map((e) => `${e.artists.join(", ")} – ${e.title}`),
  };
}
async function refreshTaste() {
  await ai.updateTaste(tasteEvidence());
}
/** Mémoire de Claude : réécrite au plus une fois par jour, s'il y a eu assez de nouvelles écoutes. */
async function maybeRefreshTaste() {
  if (!S.aiReady) return;
  const t = ai.taste();
  const plays = listenStats.totals("all").n;
  if (plays < 15) return;
  if (t && (Date.now() - t.at < 20 * 3600e3 || plays - (t.plays ?? 0) < 10)) return;
  await refreshTaste().catch((e) => console.warn("profil IA", e));
}

const aiPanel = new AiPanel($("ai-panel"), {
  onChange: refreshAi,
  refreshTaste,
});
$("menu-ai").addEventListener("click", () => {
  $("account-menu").hidden = true;
  aiPanel.open();
});
refreshAi().then(() => setTimeout(maybeRefreshTaste, 15000));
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

// Style du fond d'écran (menu du compte).
function renderBgStyles() {
  const box = $("bg-styles");
  box.replaceChildren(
    ...Object.entries(BG_STYLES).map(([key, label]) => {
      const b = document.createElement("button");
      b.className = `bg-chip${background.style === key ? " on" : ""}`;
      b.textContent = key === "auto" ? "Auto" : label;
      b.title = label;
      b.addEventListener("click", () => {
        background.setStyle(key);
        renderBgStyles();
      });
      return b;
    }),
  );
}
renderBgStyles();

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
  // Thème ASCII affiché : il gère lui-même le clavier (voir ascii.js).
  if (ascii.active) return;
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
  else if (e.key === "Escape" && statsPage.isOpen) statsPage.close();
  else if (e.key === "Escape" && isFullscreen()) setFullscreen(false);
  else if (e.key === "F11" || (!e.ctrlKey && !e.altKey && k === "f")) { e.preventDefault(); toggleFullscreen(); }
  else if (e.code === "Space") { e.preventDefault(); togglePlay(); }
  else if (e.ctrlKey && e.key === "ArrowRight") S.engine?.next();
  else if (e.ctrlKey && e.key === "ArrowLeft") previous();
  else if (e.ctrlKey && e.key.toLowerCase() === "b") { e.preventDefault(); toggleSidebar(); }
  else if (!e.ctrlKey && !e.altKey && e.key.toLowerCase() === "l") toggleLyrics();
});

// ---------- Thème ASCII ----------
// Une autre interface pour les mêmes données : elle reçoit l'état de lecture et utilise les commandes
// ci-dessous (rien n'est dupliqué : lecture, file, aléatoire intelligent, volume restent ceux d'Opale).

const ascii = new AsciiTheme({
  position: playbackPosition,
  engineLabel: () => S.engine?.label ?? "",
  contextLine: () => {
    const tr = S.state?.track_window?.current_track;
    return S.state && tr ? contextLine(S.state, tr) : "";
  },
  isSuggestion: (uri) => !!uri && (smart.isSuggestion(uri) || radar.has(uri)),
  togglePlay,
  previous,
  next: () => goNext(),
  resumeHere,
  seek: (ms) => {
    if (!S.state || !S.engine) return;
    S.clock = { ...S.clock, position: ms, at: Date.now() }; // la barre ne revient pas en arrière
    S.lastSecond = -1;
    S.engine.seek(ms);
  },
  setVolume,
  toggleShuffle: () => $("shuffle").click(), // même cycle : désactivé → aléatoire → aléatoire intelligent
  smartOn: () => smart.on,
  toggleLyrics,
  playQueueEntry: async (idx) => {
    const entry = S.queueEntries?.[idx];
    if (!entry) return;
    if (entry.insert) {
      await overlay.playNow(entry.insert, () => S.engine.next());
      scheduleQueueRefresh(1200);
    } else skipTo(entry.baseIndex + 1);
  },
  playContext: (uri, label, fromTrackUri) => playUri(uri, label, fromTrackUri),
  shufflePlay: async (uri, label) => {
    if (!requirePlayer()) return;
    await sp.setShuffle(S.engine.deviceId, true).catch(() => {});
    playUri(uri, label);
  },
  playTracks: async (uris, label = "ces titres") => {
    if (!requirePlayer()) return;
    S.engine.activate();
    radar.stop();
    try {
      await sp.playUris(S.engine.deviceId, uris.slice(0, 80));
      S.engine.pollSoon();
      scheduleQueueRefresh(1200);
    } catch (e) {
      notifyError(e, `Impossible de lancer « ${label} »`);
    }
  },
  addToQueue: async (t) => {
    if (!requirePlayer()) return;
    try {
      await sp.addToQueue(t.uri, S.engine.deviceId);
      S.userQueued.add(t.uri); // mis dans la file par toi : le Radar ne le prend pas pour un intrus
      toast("Ajouté à la file", 2500, { detail: t.name, icon: "check" });
      scheduleQueueRefresh(500);
    } catch (e) {
      notifyError(e, "Pas pu ajouter à la file");
    }
  },
  fullscreen: { toggle: toggleFullscreen },
  window: (kind) => (kind === "min" ? appWindow.minimize() : kind === "max" ? appWindow.toggleMaximize() : appWindow.close()),
  startDragging: () => appWindow.startDragging().catch(() => {}),
  // File : déplacer, retirer, « lire ensuite » (mêmes règles que la file du thème Verre).
  queueMove: (from, to) => {
    // renvoie false si rien n'a bougé : le thème ASCII remet alors la ligne à sa place
    if (!S.renderedQueue || from === to) return false;
    if (S.isDJ) {
      toast("Pendant le DJ, c'est lui qui choisit l'ordre", 3500, { detail: "Réorganiser la file mettrait fin au DJ.", icon: "dj" });
      return false;
    }
    const f = asciiQueueIndex(from);
    const t = asciiQueueIndex(to);
    if (f < 0 || t < 0) return false;
    overlay.move(S.renderedQueue, f, t);
    return true;
  },
  queueRemove: (idx) => {
    const i = asciiQueueIndex(idx);
    if (i >= 0 && S.renderedQueue) overlay.remove(S.renderedQueue, i);
  },
  contextUri: () => S.state?.context?.uri ?? null,
  // Déjà joués : réécouter dans la playlist / l'album d'origine, à partir de ce titre.
  history: () => S.history,
  replay: (e) => playUri(e.ctx || e.albumUri || e.uri, e.name, e.ctx || e.albumUri ? e.uri : undefined),
  // Ajouter un titre à une playlist, sans le liker.
  playlists: {
    editable: () => editablePlaylists(),
    current: () => (S.state?.context?.uri?.startsWith("spotify:playlist:") ? S.state.context.uri.split(":").pop() : null),
    /** Renvoie « added » ou « already » ; lève une erreur si Spotify refuse. */
    add: async (track, p) => {
      if (await sp.playlistHas(p.id, track.uri).catch(() => false)) return "already";
      await withScopes(PLAYLIST_EDIT_SCOPES, "Valide dans ton navigateur pour pouvoir ajouter des titres à tes playlists.", () => sp.addToPlaylist(p.id, track.uri));
      const recent = [p.id, ...JSON.parse(localStorage.getItem(RECENT_PL_KEY) || "[]").filter((x) => x !== p.id)].slice(0, 8);
      localStorage.setItem(RECENT_PL_KEY, JSON.stringify(recent));
      return "added";
    },
  },
  // « Pour toi » (mix du jour, Radar, nouveautés) et « Tes stats » : les mêmes données que le thème Verre.
  forYou,
  stats: {
    store: listenStats,
    profile: () => JSON.parse(localStorage.getItem("profile") || "null"),
    // Ta façon d'écouter pour un mois (« 2026-12 ») ou depuis le début (« all »).
    habit: (key) => {
      const months = key === "all" ? Object.values(taste.d.months ?? {}) : [taste.d.months?.[key]].filter(Boolean);
      const s = months.reduce((acc, m) => ({ n: acc.n + (m.n || 0), full: acc.full + (m.full || 0), skips: acc.skips + (m.skips || 0), skipMs: acc.skipMs + (m.skipMs || 0) }), { n: 0, full: 0, skips: 0, skipMs: 0 });
      return { n: s.n, fullShare: s.n ? s.full / s.n : 0, avgSkip: s.skips ? s.skipMs / s.skips : 0, skips: s.skips };
    },
    // Le titre en cours compte déjà (s'il a assez joué) : on l'enregistre avant d'afficher.
    prepare: () => {
      if (S.statCard && !S.statCounted && (S.playedMs ?? 0) >= 30000) {
        listenStats.record(S.statCard, S.playedMs);
        S.statCounted = true;
      }
    },
    play: (uri) => {
      const t = listenStats.d.meta.t[uri];
      if (t?.album) playUri(t.album, t.name, uri);
      else playUri(uri, t?.name ?? "ce titre");
    },
  },
  onActive: (on) => {
    background.setPlaying(!on && !!S.state && !S.state.paused);
    renderUiThemes();
  },
});

/** Place réelle, dans la file d'Opale, de la ligne n° idx affichée par le thème ASCII (retrouvée par son identité). */
function asciiQueueIndex(idx) {
  const entry = S.queueEntries?.[idx];
  if (!entry || !S.renderedQueue) return -1;
  const entries = overlay.view(S.renderedQueue).entries;
  if (entry.insert) return entries.findIndex((e) => e.insert?.id === entry.insert.id);
  const occurrence = S.queueEntries.slice(0, idx).filter((e) => !e.insert && e.track.uri === entry.track.uri).length;
  let n = 0;
  return entries.findIndex((e) => !e.insert && e.track.uri === entry.track.uri && n++ === occurrence);
}

// Choix du thème (menu du compte, thème Verre ; le thème ASCII a le même choix dans son menu).
function renderUiThemes() {
  const box = $("ui-themes");
  box.replaceChildren(
    ...Object.entries(UI_THEMES).map(([key, label]) => {
      const b = document.createElement("button");
      b.className = `bg-chip${currentTheme() === key ? " on" : ""}`;
      b.textContent = label;
      b.title = key === "ascii" ? "Pochette en glyphes, terminal rétro" : "Verre aux couleurs de la pochette";
      b.addEventListener("click", () => {
        $("account-menu").hidden = true;
        ascii.setTheme(key);
        renderUiThemes();
      });
      return b;
    }),
  );
}
renderUiThemes();

// ---------- Lancement ----------

if (session.valid) startApp();
else showLogin();
