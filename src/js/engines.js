// Deux façons de jouer le son :
// - DesktopEngine (haute qualité) : pilote l'appli Spotify officielle, qui joue en Lossless / 320 kbps.
// - WebEngine (léger) : le lecteur web de Spotify intégré au launcher, qualité plus basse.
//
// Les deux exposent la même interface et renvoient un état au format du Web Playback SDK :
// { paused, position, duration, shuffle, repeat_mode, context, track_window: { current_track }, volume? }
//
// handlers = { onReady(info), onState(state | null, playback?), onError(message, { auth, fatal }), contextName(ctx, item) }

import { getToken } from "./auth.js";
import * as sp from "./api.js";

const { invoke } = window.__TAURI__.core;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Haute qualité : appli Spotify ----------

export class DesktopEngine {
  kind = "hq";
  label = "Appli Spotify · haute qualité";

  constructor(handlers) {
    this.h = handlers;
    this.deviceId = null;
    this.state = null;
    this.timer = null;
    this.busy = false;
    this.soon = false;
    this.holdUntil = 0;
    this.volumeTimer = null;
    this.launched = false; // Opale a lancé l'appli Spotify lui-même (il peut donc la cacher et la fermer)
    this.misses = 0;
    this.lastPlaying = false;
  }

  /** Lance l'appli Spotify si besoin (et la cache si c'est Opale qui l'a lancée). Renvoie false en cas d'échec. */
  async launch() {
    try {
      const wasRunning = await invoke("launch_spotify");
      if (!wasRunning) {
        this.launched = true;
        // On cache sa fenêtre dès qu'elle apparaît (elle n'a même pas le temps de s'afficher).
        if (localStorage.getItem("hideSpotify") !== "off") invoke("watch_hide_spotify", { ms: 20000 }).catch(() => {});
      }
      return true;
    } catch (e) {
      this.h.onError(String(e), { fatal: true });
      return false;
    }
  }

  /** Attend que l'appli Spotify apparaisse dans les appareils (quelques secondes au démarrage). */
  async waitForDevice() {
    const host = String(await invoke("computer_name").catch(() => "")).toLowerCase();
    let deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (this.stopped) return null;
      try {
        const list = (await sp.devices())?.devices ?? [];
        const device =
          (host && list.find((d) => d.name?.toLowerCase() === host)) ??
          list.find((d) => d.type === "Computer" && d.name !== "Opale" && !/web player/i.test(d.name));
        if (device) return device;
      } catch (e) {
        if (e.status === 401) {
          this.h.onError(e.message, { auth: true });
          return null;
        }
        // Pas encore d'internet (PC qui vient de démarrer) : on patiente au lieu d'abandonner.
        if (e.status === 0) {
          deadline = Date.now() + 30_000;
          this.h.onWaiting?.("En attente de connexion internet…");
        }
      }
      await sleep(1200);
    }
    return null;
  }

  /** Cache la fenêtre Spotify lancée par Opale (elle apparaît parfois avec un peu de retard : on insiste). */
  hideSpotifyWindow() {
    if (!this.launched || localStorage.getItem("hideSpotify") === "off") return;
    for (const ms of [0, 1500, 4000, 8000, 15000]) setTimeout(() => invoke("hide_spotify").catch(() => {}), ms);
  }

  async start() {
    // Les étapes s'affichent sur l'écran de chargement d'Opale.
    this.h.onStep?.("launch");
    if (!(await this.launch())) return;
    this.h.onStep?.("device");
    const device = await this.waitForDevice();
    if (!device) {
      if (!this.stopped) {
        this.h.onError("L'appli Spotify n'apparaît pas dans tes appareils. Ouvre-la, vérifie que tu y es connecté, puis relance Opale.", { fatal: true });
      }
      return;
    }
    this.deviceId = device.id;
    this.hideSpotifyWindow();
    this.h.onStep?.("resume");
    await this.resumeLast();
    this.h.onReady(device);
    this.tick();
  }

  /**
   * Au lancement : récupère le dernier titre écouté, en pause, prêt à jouer.
   * Si de la musique joue déjà sur un autre appareil (téléphone…), on n'y touche pas.
   */
  async resumeLast() {
    try {
      const pb = await sp.playbackState();
      if (pb?.is_playing && pb.device?.id !== this.deviceId) return;
      if (pb?.device?.id === this.deviceId && pb.item) return; // déjà prêt ici
      await sp.transfer(this.deviceId, false);
      await sleep(600);
    } catch {
      // Aucune écoute récente à reprendre : pas grave, l'écran « Rien en lecture » s'affiche.
    }
  }

  /** L'appli Spotify a été fermée : on la relance en arrière-plan et on reprend là où on en était. */
  async recover() {
    if (this.recovering || this.stopped) return;
    this.recovering = true;
    const wasPlaying = this.lastPlaying;
    try {
      this.h.onNotice?.("L'appli Spotify a été fermée : Opale la relance en arrière-plan…");
      if (!(await this.launch())) return;
      const device = await this.waitForDevice();
      if (!device) return;
      this.deviceId = device.id;
      this.hideSpotifyWindow();
      await sp.transfer(this.deviceId, !!wasPlaying).catch(() => {});
      this.pollSoon(800);
    } finally {
      this.recovering = false;
      this.misses = 0;
    }
  }

  /** Fermeture d'Opale : met en pause et ferme l'appli Spotify si c'est Opale qui l'avait lancée. */
  async shutdown() {
    this.stop();
    // Spotify ouvert par toi : on le laisse tourner, et on réaffiche sa fenêtre si on l'avait cachée.
    if (!this.launched) return invoke("show_spotify").catch(() => {});
    await Promise.race([sp.pause(this.deviceId).catch(() => {}), sleep(1500)]);
    await invoke("quit_spotify").catch(() => {});
  }

  // Interroge Spotify toutes les secondes (toutes les 5 s si la fenêtre est cachée).
  schedule(ms) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.tick(), ms);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  async tick() {
    if (this.stopped) return;
    if (this.busy) return this.schedule(200);
    this.busy = true;
    this.soon = false;
    try {
      await this.poll();
    } finally {
      this.busy = false;
    }
    if (this.stopped) return;
    this.schedule(this.soon ? 300 : document.hidden ? 5000 : 1000);
  }

  pollSoon(ms = 400) {
    this.soon = true;
    if (!this.busy) this.schedule(ms);
  }

  async poll() {
    let pb;
    try {
      const t0 = performance.now();
      pb = await sp.playbackState();
      // Le temps que la réponse arrive, la chanson a avancé : on compte la moitié de l'aller-retour.
      this.latency = Math.min(600, (performance.now() - t0) / 2);
    } catch (e) {
      if (e.status === 401) this.h.onError(e.message, { auth: true });
      return;
    }
    // Juste après une commande, Spotify renvoie parfois encore l'ancien état : on l'ignore.
    if (Date.now() < this.holdUntil) return;

    if (!pb?.item || pb.device?.id !== this.deviceId) {
      // Plus rien sur l'appli Spotify depuis quelques secondes : a-t-elle été fermée ?
      // (seulement si la lecture était ici juste avant : inutile de vérifier quand tu écoutes sur ton téléphone)
      if (this.hadPlayback && ++this.misses >= 3 && !this.recovering) {
        this.misses = 0;
        this.hadPlayback = false;
        invoke("is_spotify_running")
          .then((running) => !running && this.recover())
          .catch(() => {});
      }
      this.state = null;
      this.h.onState(null, pb ?? null);
      return;
    }
    this.misses = 0;
    this.hadPlayback = true;
    this.lastPlaying = !!pb.is_playing;
    const it = pb.item;
    this.stateAt = Date.now();
    this.state = {
      paused: !pb.is_playing,
      position: (pb.progress_ms ?? 0) + (pb.is_playing ? this.latency ?? 0 : 0),
      duration: it.duration_ms ?? 0,
      shuffle: !!pb.shuffle_state,
      repeat_mode: { off: 0, context: 1, track: 2 }[pb.repeat_state] ?? 0,
      context: pb.context ? { uri: pb.context.uri, metadata: { name: this.h.contextName(pb.context, it) } } : null,
      track_window: {
        current_track: {
          id: it.id,
          uri: it.uri,
          name: it.name,
          artists: it.artists ?? (it.show ? [{ name: it.show.name }] : []),
          album: {
            name: it.album?.name ?? it.show?.name,
            uri: it.album?.uri,
            type: it.album?.album_type,
            images: it.album?.images ?? it.images ?? [],
          },
        },
      },
      volume: pb.device?.volume_percent,
    };
    this.h.onState(this.state, pb);
  }

  /** Exécute une commande, met l'écran à jour tout de suite, puis relit l'état réel. */
  async command(fn, optimistic) {
    if (optimistic && this.state) {
      optimistic(this.state);
      this.h.onState(this.state);
    }
    this.holdUntil = Date.now() + 900;
    try {
      await fn();
    } catch (e) {
      this.holdUntil = 0;
      // « Appareil introuvable » : l'appli Spotify a sans doute été fermée, on la relance.
      if (e.status === 404 && !(await invoke("is_spotify_running").catch(() => true))) return this.recover();
      this.h.onError(e);
    }
    this.pollSoon(950);
  }

  activate() {}

  togglePlay() {
    const paused = this.state?.paused ?? true;
    return this.command(
      () => (paused ? sp.resume(this.deviceId) : sp.pause(this.deviceId)),
      (s) => {
        // Garde la position affichée cohérente quand on met en pause.
        if (!s.paused) s.position = Math.min(s.position + Date.now() - this.stateAt, s.duration);
        this.stateAt = Date.now();
        s.paused = !paused;
      },
    );
  }

  next() { return this.command(() => sp.next(this.deviceId)); }
  prev() { return this.command(() => sp.previous(this.deviceId)); }
  seek(ms) {
    return this.command(() => sp.seek(this.deviceId, ms), (s) => {
      s.position = ms;
      this.stateAt = Date.now();
    });
  }

  setVolume(v) {
    clearTimeout(this.volumeTimer);
    this.volumeTimer = setTimeout(() => {
      sp.volume(this.deviceId, v * 100).catch((e) => this.h.onError(e));
    }, 150);
  }
}

// ---------- Léger : lecteur web intégré ----------

export class WebEngine {
  kind = "light";
  label = "Lecteur intégré · léger";

  constructor(handlers) {
    this.h = handlers;
    this.deviceId = null;
    this.player = null;
  }

  start(volume = 0.5) {
    this.h.onStep?.("player");
    window.onSpotifyWebPlaybackSDKReady = () => this.init(volume);
    const s = document.createElement("script");
    s.src = "https://sdk.scdn.co/spotify-player.js";
    s.onerror = () => this.h.onError("Impossible de charger le lecteur Spotify. Vérifie ta connexion internet.", { fatal: true });
    document.head.append(s);
  }

  /** Donne un jeton au lecteur ; sans internet on réessaie au lieu de le laisser bloqué. */
  provideToken(cb, force = false, tries = 0) {
    getToken(force)
      .then(cb)
      .catch((e) => {
        if (e.status === 401) return this.h.onError(e.message, { auth: true });
        if (tries < 20) setTimeout(() => this.provideToken(cb, force, tries + 1), 3000);
        else this.h.onError(e);
      });
  }

  init(volume) {
    const p = (this.player = new Spotify.Player({
      name: "Opale",
      getOAuthToken: (cb) => this.provideToken(cb),
      volume,
    }));
    p.addListener("ready", ({ device_id }) => {
      this.deviceId = device_id;
      this.h.onReady({ id: device_id, name: "Opale" });
    });
    p.addListener("not_ready", () => { this.deviceId = null; this.h.onError("Lecteur hors ligne, reconnexion…"); });
    p.addListener("initialization_error", ({ message }) => this.h.onError(`Lecteur indisponible : ${message}`, { fatal: true }));
    // Jeton refusé : on en redemande un neuf et on reconnecte ; on ne déconnecte que si Spotify refuse vraiment.
    p.addListener("authentication_error", () => {
      getToken(true)
        .then(() => p.connect())
        .catch((e) => this.h.onError(e.message, { auth: e.status === 401 }));
    });
    p.addListener("account_error", () => this.h.onError("Spotify Premium est nécessaire pour la lecture.", { fatal: true }));
    p.addListener("playback_error", ({ message }) => console.warn("playback_error", message));
    p.addListener("autoplay_failed", () => this.h.onError("Clique sur lecture pour lancer le son."));
    p.addListener("player_state_changed", (state) => this.h.onState(state));
    p.connect();
  }

  pollSoon() {}
  stop() { this.player?.disconnect(); }
  activate() { this.player?.activateElement(); }
  togglePlay() { this.player?.activateElement(); return this.player?.togglePlay(); }
  next() { return this.player?.nextTrack(); }
  prev() { return this.player?.previousTrack(); }
  seek(ms) { return this.player?.seek(Math.round(ms)); }
  setVolume(v) { this.player?.setVolume(v); }
}
