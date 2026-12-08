//! Thème ASCII : l'univers réagit à la vraie musique.
//!
//! On écoute la sortie son du PC (WASAPI « loopback », via cpal : ce qui sort des enceintes ou du
//! casque, quelle que soit l'appli), on en tire un spectre de 16 bandes une trentaine de fois par
//! seconde, et on l'envoie à l'interface (événement `audio`). Rien n'est enregistré ni gardé :
//! seuls ces 16 nombres quittent ce fichier.
//!
//! Tout est écrit pour ne jamais faire tomber l'appli : pas d'`unwrap`, pas d'accès hors bornes,
//! et la moindre erreur (pas de sortie son, casque débranché…) se solde par une nouvelle tentative.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use tauri::{AppHandle, Emitter};

/// Taille de la fenêtre d'analyse (puissance de 2) et nombre de bandes envoyées.
const FFT: usize = 2048;
const BANDS: usize = 16;
/// Spectres envoyés par seconde.
const RATE: u32 = 30;

/// Fil d'écoute en cours : lâcher l'émetteur l'arrête.
static CTRL: Mutex<Option<Sender<()>>> = Mutex::new(None);

#[derive(Clone, serde::Serialize)]
struct Frame {
    /// Niveau de chaque bande, du grave à l'aigu (0-255, volume compensé).
    b: [u8; BANDS],
    /// Niveau global réel (0-255) : sert à savoir s'il y a du son.
    l: u8,
}

#[derive(Clone, serde::Serialize)]
struct State {
    on: bool,
    error: Option<String>,
}

fn ctrl() -> std::sync::MutexGuard<'static, Option<Sender<()>>> {
    match CTRL.lock() {
        Ok(g) => g,
        Err(p) => p.into_inner(),
    }
}

/// Démarre l'écoute (sans effet si elle tourne déjà).
pub fn start(app: AppHandle) {
    let mut g = ctrl();
    if g.is_some() {
        return;
    }
    let (tx, rx) = mpsc::channel::<()>();
    let spawned = std::thread::Builder::new()
        .name("opale-audio".into())
        .spawn(move || run(app, rx));
    if spawned.is_ok() {
        *g = Some(tx);
    }
}

/// Arrête l'écoute.
pub fn stop() {
    ctrl().take();
}

/// Sortie son par défaut du moment (pour remarquer un casque branché ou débranché).
fn current_output() -> Option<cpal::DeviceId> {
    cpal::default_host().default_output_device().and_then(|d| d.id().ok())
}

/// Garde un flux ouvert sur la sortie son par défaut ; le rouvre si elle change ou tombe.
fn run(app: AppHandle, rx: Receiver<()>) {
    loop {
        let failed = Arc::new(AtomicBool::new(false));
        let opened = open(&app, failed.clone());
        let ok = opened.is_ok();
        let _ = app.emit(
            "audio-state",
            State {
                on: ok,
                error: opened.as_ref().err().cloned(),
            },
        );
        let listening_to = opened.as_ref().ok().and_then(|(_, id)| id.clone());
        let mut ticks = 0u32;
        loop {
            let wait = Duration::from_millis(if ok { 1000 } else { 4000 });
            match rx.recv_timeout(wait) {
                Ok(()) | Err(RecvTimeoutError::Disconnected) => {
                    drop(opened);
                    let _ = app.emit("audio-state", State { on: false, error: None });
                    return;
                }
                Err(RecvTimeoutError::Timeout) => {
                    if !ok || failed.load(Ordering::Relaxed) {
                        break;
                    }
                    // Toutes les 2 s : si le son sort ailleurs (casque, autre écran…), on suit.
                    ticks = ticks.wrapping_add(1);
                    if ticks % 2 == 0 {
                        if let (Some(now), Some(then)) = (current_output(), listening_to.as_ref()) {
                            if &now != then {
                                break;
                            }
                        }
                    }
                }
            }
        }
        drop(opened);
    }
}

fn open(app: &AppHandle, failed: Arc<AtomicBool>) -> Result<(cpal::Stream, Option<cpal::DeviceId>), String> {
    let host = cpal::default_host();
    let device = host
        .default_output_device()
        .ok_or_else(|| "aucune sortie son".to_string())?;
    let id = device.id().ok();
    let supported = device.default_output_config().map_err(|e| e.to_string())?;
    let format = supported.sample_format();
    let config = supported.config();
    let mut an = Analyzer::new(app.clone(), config.sample_rate, config.channels);
    let on_error = move |_e: cpal::Error| failed.store(true, Ordering::Relaxed);
    // Sur une sortie, cpal ouvre le flux d'entrée en mode « loopback » : on reçoit ce qui est joué.
    let stream = match format {
        cpal::SampleFormat::F32 => device.build_input_stream(
            config,
            move |d: &[f32], _: &cpal::InputCallbackInfo| an.feed(d.iter().copied()),
            on_error,
            None,
        ),
        cpal::SampleFormat::I16 => device.build_input_stream(
            config,
            move |d: &[i16], _: &cpal::InputCallbackInfo| an.feed(d.iter().map(|s| f32::from(*s) / 32768.0)),
            on_error,
            None,
        ),
        cpal::SampleFormat::I32 => device.build_input_stream(
            config,
            move |d: &[i32], _: &cpal::InputCallbackInfo| an.feed(d.iter().map(|s| *s as f32 / 2_147_483_648.0)),
            on_error,
            None,
        ),
        other => return Err(format!("format de son non géré ({other:?})")),
    }
    .map_err(|e| e.to_string())?;
    stream.play().map_err(|e| e.to_string())?;
    Ok((stream, id))
}

/// Découpe le son en fenêtres, en calcule le spectre et l'envoie à l'interface.
struct Analyzer {
    app: AppHandle,
    channels: usize,
    /// Mélange mono en cours (un échantillon par canal).
    acc: f32,
    acc_n: usize,
    /// Sorties en 96 ou 192 kHz : on regroupe les échantillons pour retomber vers 48 kHz
    /// (sinon la fenêtre d'analyse serait trop courte pour distinguer les graves).
    decim: usize,
    dec: f32,
    dec_n: usize,
    /// Derniers échantillons mono (anneau de FFT cases).
    ring: Vec<f32>,
    pos: usize,
    /// Échantillons reçus depuis le dernier spectre, et pas entre deux spectres.
    since: usize,
    hop: usize,
    window: Vec<f32>,
    re: Vec<f32>,
    im: Vec<f32>,
    /// Bornes des bandes (indices de la FFT), et correction grave → aigu de chaque bande.
    edges: [usize; BANDS + 1],
    tilt: [f32; BANDS],
    /// Niveau de référence, qui suit le volume (les valeurs envoyées ne dépendent pas du volume).
    peak: f32,
    quiet: u32,
}

impl Analyzer {
    fn new(app: AppHandle, sample_rate: u32, channels: u16) -> Self {
        let decim = (sample_rate / 44100).clamp(1, 8) as usize;
        let rate = (sample_rate.max(8000) / decim as u32).max(8000);
        let sr = rate as f32;
        let window = (0..FFT)
            .map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / (FFT - 1) as f32).cos())
            .collect();
        // Bandes réparties comme l'oreille (échelle logarithmique), de 40 Hz à 16 kHz.
        let f_min = 40.0_f32;
        let f_max = (sr * 0.45).min(16000.0);
        let mut edges = [0usize; BANDS + 1];
        let mut tilt = [1.0f32; BANDS];
        let mut prev = 0usize;
        for (k, e) in edges.iter_mut().enumerate() {
            let f = f_min * (f_max / f_min).powf(k as f32 / BANDS as f32);
            let bin = ((f * FFT as f32 / sr).round() as usize).max(prev + 1).min(FFT / 2 - 1);
            *e = bin;
            prev = bin;
        }
        for (k, t) in tilt.iter_mut().enumerate() {
            let f = f_min * (f_max / f_min).powf((k as f32 + 0.5) / BANDS as f32);
            // La musique a naturellement moins d'énergie dans l'aigu : on la remonte pour l'affichage.
            *t = (f / 120.0).max(0.25).powf(0.42);
        }
        Analyzer {
            app,
            channels: usize::from(channels.max(1)),
            acc: 0.0,
            acc_n: 0,
            decim,
            dec: 0.0,
            dec_n: 0,
            ring: vec![0.0; FFT],
            pos: 0,
            since: 0,
            hop: ((rate / RATE) as usize).max(64),
            window,
            re: vec![0.0; FFT],
            im: vec![0.0; FFT],
            edges,
            tilt,
            peak: 0.02,
            quiet: 0,
        }
    }

    fn feed(&mut self, samples: impl Iterator<Item = f32>) {
        for s in samples {
            self.acc += if s.is_finite() { s } else { 0.0 };
            self.acc_n += 1;
            if self.acc_n >= self.channels {
                self.dec += self.acc / self.channels as f32;
                self.acc = 0.0;
                self.acc_n = 0;
                self.dec_n += 1;
                if self.dec_n < self.decim {
                    continue;
                }
                let mono = self.dec / self.decim as f32;
                self.dec = 0.0;
                self.dec_n = 0;
                if let Some(slot) = self.ring.get_mut(self.pos) {
                    *slot = mono;
                }
                self.pos = (self.pos + 1) % FFT;
                self.since += 1;
                if self.since >= self.hop {
                    self.since = 0;
                    self.analyze();
                }
            }
        }
    }

    fn analyze(&mut self) {
        // Fenêtre la plus récente, dans l'ordre, adoucie aux bords.
        let mut energy = 0.0f32;
        for i in 0..FFT {
            let s = self.ring.get((self.pos + i) % FFT).copied().unwrap_or(0.0);
            energy += s * s;
            let w = self.window.get(i).copied().unwrap_or(0.0);
            if let Some(r) = self.re.get_mut(i) {
                *r = s * w;
            }
            if let Some(m) = self.im.get_mut(i) {
                *m = 0.0;
            }
        }
        let rms = (energy / FFT as f32).sqrt();
        // Silence prolongé : on prévient l'interface une seconde, puis on se tait.
        if rms < 1.0e-5 {
            self.quiet = self.quiet.saturating_add(1);
            if self.quiet > RATE {
                return;
            }
        } else {
            self.quiet = 0;
        }
        fft(&mut self.re, &mut self.im);

        let mut amp = [0.0f32; BANDS];
        let mut top = 0.0f32;
        for (k, a) in amp.iter_mut().enumerate() {
            let lo = self.edges.get(k).copied().unwrap_or(1);
            let hi = self.edges.get(k + 1).copied().unwrap_or(lo + 1).max(lo + 1);
            let mut power = 0.0f32;
            let mut n = 0u32;
            for i in lo..hi {
                let r = self.re.get(i).copied().unwrap_or(0.0);
                let m = self.im.get(i).copied().unwrap_or(0.0);
                power += r * r + m * m;
                n += 1;
            }
            // 4 / FFT : une sinusoïde à plein volume donne 1 (fenêtre de Hann).
            let v = (power / n.max(1) as f32).sqrt() * 4.0 / FFT as f32 * self.tilt.get(k).copied().unwrap_or(1.0);
            *a = v;
            top = top.max(v);
        }
        // Référence qui redescend doucement (≈ 10 s) : le rendu reste le même à faible volume.
        self.peak = (self.peak * 0.9975).max(top).max(0.004);
        let mut b = [0u8; BANDS];
        for (out, a) in b.iter_mut().zip(amp.iter()) {
            *out = ((a / self.peak).clamp(0.0, 1.0).powf(0.75) * 255.0) as u8;
        }
        let l = ((rms * 4.0).clamp(0.0, 1.0).sqrt() * 255.0) as u8;
        let _ = self.app.emit("audio", Frame { b, l });
    }
}

/// Transformée de Fourier rapide, sur place (longueur : puissance de 2).
fn fft(re: &mut [f32], im: &mut [f32]) {
    let n = re.len().min(im.len());
    if n < 2 || !n.is_power_of_two() {
        return;
    }
    // Rangement des cases dans l'ordre « bits inversés ».
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2usize;
    while len <= n {
        let ang = -2.0 * std::f32::consts::PI / len as f32;
        let (w_im, w_re) = ang.sin_cos();
        let half = len / 2;
        let mut start = 0usize;
        while start < n {
            let (mut c_re, mut c_im) = (1.0f32, 0.0f32);
            for k in 0..half {
                let a = start + k;
                let b = a + half;
                if b >= n {
                    break;
                }
                let t_re = re[b] * c_re - im[b] * c_im;
                let t_im = re[b] * c_im + im[b] * c_re;
                re[b] = re[a] - t_re;
                im[b] = im[a] - t_im;
                re[a] += t_re;
                im[a] += t_im;
                let n_re = c_re * w_re - c_im * w_im;
                c_im = c_re * w_im + c_im * w_re;
                c_re = n_re;
            }
            start += len;
        }
        len <<= 1;
    }
}
