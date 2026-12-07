//! Boutons dans l'aperçu de la barre des tâches (quand on survole l'icône d'Opale) :
//! précédent, lecture / pause, suivant et « J'aime », comme dans l'appli Spotify.
//!
//! Windows appelle ça une « thumbnail toolbar » (ITaskbarList3). Les clics arrivent dans la fenêtre
//! sous forme de messages WM_COMMAND : on « sous-classe » la fenêtre pour les intercepter, puis on
//! les envoie à l'interface (événement « thumb »). Les icônes sont dessinées ici, en blanc lissé,
//! à la taille que Windows demande (elle dépend de la mise à l'échelle de l'écran).

use std::sync::{Mutex, OnceLock};

use tauri::{AppHandle, Emitter, Manager};
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    CreateBitmap, CreateDIBSection, DeleteObject, GetDC, ReleaseDC, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HGDIOBJ,
};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
use windows::Win32::UI::Shell::{
    DefSubclassProc, ITaskbarList3, SetWindowSubclass, TaskbarList, THBF_DISABLED, THBF_ENABLED, THBN_CLICKED, THB_FLAGS, THB_ICON, THB_TOOLTIP,
    THUMBBUTTON,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateIconIndirect, GetSystemMetrics, RegisterWindowMessageW, HICON, ICONINFO, SM_CXSMICON, WM_COMMAND,
};

const ID_PREV: u32 = 1;
const ID_PLAY: u32 = 2;
const ID_NEXT: u32 = 3;
const ID_LIKE: u32 = 4;

struct Icons {
    prev: HICON,
    play: HICON,
    pause: HICON,
    next: HICON,
    heart: HICON,
    heart_line: HICON,
}

struct State {
    hwnd: isize,
    added: bool,
    playing: bool,
    liked: Option<bool>,
}

// Les poignées Windows ne sont manipulées que sur le fil principal (celui de la fenêtre).
unsafe impl Send for Icons {}
unsafe impl Sync for Icons {}

static APP: OnceLock<AppHandle> = OnceLock::new();
static ICONS: OnceLock<Icons> = OnceLock::new();
static STATE: Mutex<State> = Mutex::new(State { hwnd: 0, added: false, playing: false, liked: None });
static TASKBAR_CREATED: OnceLock<u32> = OnceLock::new();

/// À appeler au démarrage, une fois la fenêtre principale créée.
pub fn install(app: &AppHandle) {
    let _ = APP.set(app.clone());
    let Some(win) = app.get_webview_window("main") else { return };
    let Ok(hwnd) = win.hwnd() else { return };
    let raw = hwnd.0 as isize;
    let _ = app.run_on_main_thread(move || unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let hwnd = HWND(raw as *mut _);
        STATE.lock().unwrap().hwnd = raw;
        let msg = RegisterWindowMessageW(w!("TaskbarButtonCreated"));
        let _ = TASKBAR_CREATED.set(msg);
        let _ = SetWindowSubclass(hwnd, Some(subclass), 0x0BA1E, 0);
        // Le bouton de la barre des tâches existe sans doute déjà : on essaie tout de suite
        // (sinon ce sera à la réception de « TaskbarButtonCreated »).
        add_buttons();
    });
}

/// Met à jour le bouton lecture / pause et le cœur (None = pas de titre : cœur grisé).
pub fn set_state(app: &AppHandle, playing: bool, liked: Option<bool>) {
    {
        let mut s = STATE.lock().unwrap();
        if s.playing == playing && s.liked == liked {
            return;
        }
        s.playing = playing;
        s.liked = liked;
    }
    let _ = app.run_on_main_thread(|| unsafe { update_buttons() });
}

unsafe extern "system" fn subclass(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM, _id: usize, _data: usize) -> LRESULT {
    unsafe {
        if Some(&msg) == TASKBAR_CREATED.get() {
            // Explorateur relancé, ou bouton créé après nous : il faut remettre les boutons.
            STATE.lock().unwrap().added = false;
            add_buttons();
        } else if msg == WM_COMMAND && ((wparam.0 >> 16) & 0xFFFF) as u32 == THBN_CLICKED {
            let action = match (wparam.0 & 0xFFFF) as u32 {
                ID_PREV => "prev",
                ID_PLAY => "play",
                ID_NEXT => "next",
                ID_LIKE => "like",
                _ => "",
            };
            if !action.is_empty() {
                if let Some(app) = APP.get() {
                    let _ = app.emit("thumb", action);
                }
                return LRESULT(0);
            }
        }
        DefSubclassProc(hwnd, msg, wparam, lparam)
    }
}

fn taskbar() -> Option<ITaskbarList3> {
    unsafe {
        let tb: ITaskbarList3 = CoCreateInstance(&TaskbarList, None, CLSCTX_INPROC_SERVER).ok()?;
        tb.HrInit().ok()?;
        Some(tb)
    }
}

fn tip(text: &str) -> [u16; 260] {
    let mut out = [0u16; 260];
    for (i, c) in text.encode_utf16().take(259).enumerate() {
        out[i] = c;
    }
    out
}

fn buttons(s: &State, icons: &Icons) -> [THUMBBUTTON; 4] {
    let mk = |id: u32, icon: HICON, text: &str, enabled: bool| THUMBBUTTON {
        dwMask: THB_ICON | THB_TOOLTIP | THB_FLAGS,
        iId: id,
        iBitmap: 0,
        hIcon: icon,
        szTip: tip(text),
        dwFlags: if enabled { THBF_ENABLED } else { THBF_DISABLED },
    };
    let liked = s.liked.unwrap_or(false);
    [
        mk(ID_PREV, icons.prev, "Précédent", true),
        mk(ID_PLAY, if s.playing { icons.pause } else { icons.play }, if s.playing { "Pause" } else { "Lecture" }, true),
        mk(ID_NEXT, icons.next, "Suivant", true),
        mk(
            ID_LIKE,
            if liked { icons.heart } else { icons.heart_line },
            if liked { "Retirer de tes Titres likés" } else { "Ajouter à tes Titres likés" },
            s.liked.is_some(),
        ),
    ]
}

unsafe fn add_buttons() {
    let icons = ICONS.get_or_init(make_icons);
    let mut s = STATE.lock().unwrap();
    if s.added || s.hwnd == 0 {
        return;
    }
    let Some(tb) = taskbar() else { return };
    let hwnd = HWND(s.hwnd as *mut _);
    let list = buttons(&s, icons);
    if unsafe { tb.ThumbBarAddButtons(hwnd, &list) }.is_ok() {
        s.added = true;
    }
}

unsafe fn update_buttons() {
    let Some(icons) = ICONS.get() else { return };
    let s = STATE.lock().unwrap();
    if !s.added {
        drop(s);
        unsafe { add_buttons() };
        return;
    }
    let Some(tb) = taskbar() else { return };
    let list = buttons(&s, icons);
    let _ = unsafe { tb.ThumbBarUpdateButtons(HWND(s.hwnd as *mut _), &list) };
}

// ---------- Dessin des icônes ----------
// Coordonnées sur une grille de 24 × 24 (comme les icônes de l'interface), lissées par
// sur-échantillonnage (4 × 4 points par pixel).

type Shape = fn(f32, f32) -> bool;

fn tri(p: (f32, f32), a: (f32, f32), b: (f32, f32), c: (f32, f32)) -> bool {
    let s = |p1: (f32, f32), p2: (f32, f32), p3: (f32, f32)| (p1.0 - p3.0) * (p2.1 - p3.1) - (p2.0 - p3.0) * (p1.1 - p3.1);
    let d1 = s(p, a, b);
    let d2 = s(p, b, c);
    let d3 = s(p, c, a);
    let neg = d1 < 0.0 || d2 < 0.0 || d3 < 0.0;
    let pos = d1 > 0.0 || d2 > 0.0 || d3 > 0.0;
    !(neg && pos)
}

fn rrect(x: f32, y: f32, x0: f32, y0: f32, x1: f32, y1: f32, r: f32) -> bool {
    if x < x0 || x > x1 || y < y0 || y > y1 {
        return false;
    }
    let cx = x.clamp(x0 + r, x1 - r);
    let cy = y.clamp(y0 + r, y1 - r);
    (x - cx).powi(2) + (y - cy).powi(2) <= r * r
}

fn heart_fn(x: f32, y: f32, scale: f32) -> bool {
    // Cœur classique : (x² + y² − 1)³ − x²·y³ ≤ 0, centré sur la grille.
    let u = (x - 12.0) / (7.6 * scale);
    let v = -(y - 12.6) / (7.6 * scale);
    (u * u + v * v - 1.0).powi(3) - u * u * v.powi(3) <= 0.0
}

fn play(x: f32, y: f32) -> bool {
    tri((x, y), (7.5, 4.8), (7.5, 19.2), (19.5, 12.0))
}
fn pause(x: f32, y: f32) -> bool {
    rrect(x, y, 6.0, 5.0, 10.0, 19.0, 1.4) || rrect(x, y, 14.0, 5.0, 18.0, 19.0, 1.4)
}
fn prev(x: f32, y: f32) -> bool {
    rrect(x, y, 5.0, 5.5, 7.6, 18.5, 1.1) || tri((x, y), (19.0, 5.5), (19.0, 18.5), (8.6, 12.0))
}
fn next(x: f32, y: f32) -> bool {
    rrect(x, y, 16.4, 5.5, 19.0, 18.5, 1.1) || tri((x, y), (5.0, 5.5), (5.0, 18.5), (15.4, 12.0))
}
fn heart(x: f32, y: f32) -> bool {
    heart_fn(x, y, 1.0)
}
fn heart_line(x: f32, y: f32) -> bool {
    heart_fn(x, y, 1.0) && !heart_fn(x, y + 0.35, 0.72)
}

fn make_icons() -> Icons {
    let size = unsafe { GetSystemMetrics(SM_CXSMICON) }.clamp(16, 64);
    Icons {
        prev: draw(prev, size),
        play: draw(play, size),
        pause: draw(pause, size),
        next: draw(next, size),
        heart: draw(heart, size),
        heart_line: draw(heart_line, size),
    }
}

fn draw(shape: Shape, size: i32) -> HICON {
    const SS: i32 = 4;
    let n = size as usize;
    let mut px = vec![0u32; n * n];
    let k = 24.0 / size as f32;
    for py in 0..size {
        for pxx in 0..size {
            let mut hits = 0;
            for sy in 0..SS {
                for sx in 0..SS {
                    let x = (pxx as f32 + (sx as f32 + 0.5) / SS as f32) * k;
                    let y = (py as f32 + (sy as f32 + 0.5) / SS as f32) * k;
                    if shape(x, y) {
                        hits += 1;
                    }
                }
            }
            let a = (hits * 255 / (SS * SS)) as u32;
            // Blanc, alpha prémultiplié (BGRA).
            px[py as usize * n + pxx as usize] = (a << 24) | (a << 16) | (a << 8) | a;
        }
    }
    unsafe {
        let mut bmi = BITMAPINFO::default();
        bmi.bmiHeader = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: size,
            biHeight: -size, // de haut en bas
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        };
        let dc = GetDC(None);
        let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
        let color = CreateDIBSection(Some(dc), &bmi, DIB_RGB_COLORS, &mut bits, None, 0);
        ReleaseDC(None, dc);
        let Ok(color) = color else { return HICON::default() };
        std::ptr::copy_nonoverlapping(px.as_ptr(), bits as *mut u32, n * n);
        let mask = CreateBitmap(size, size, 1, 1, None);
        let info = ICONINFO { fIcon: true.into(), xHotspot: 0, yHotspot: 0, hbmMask: mask, hbmColor: color };
        let icon = CreateIconIndirect(&info).unwrap_or_default();
        let _ = DeleteObject(HGDIOBJ(color.0));
        let _ = DeleteObject(HGDIOBJ(mask.0));
        icon
    }
}

#[allow(dead_code)]
const _UNUSED: PCWSTR = PCWSTR::null();
