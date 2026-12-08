use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use tauri_plugin_opener::OpenerExt;

/// Port du Redirect URI déclaré dans le dashboard Spotify :
/// http://127.0.0.1:43821/callback
const REDIRECT_PORT: u16 = 43821;
const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);

/// Ouvre la page de connexion Spotify dans le navigateur par défaut, puis attend
/// que Spotify redirige vers http://127.0.0.1:43821/callback.
/// Renvoie la query string du callback (code=...&state=... ou error=...).
/// Numéro de la tentative de connexion en cours. Une nouvelle tentative
/// fait abandonner la précédente, qui libère alors le port.
static LOGIN_ATTEMPT: AtomicU64 = AtomicU64::new(0);

#[tauri::command]
async fn spotify_login(app: tauri::AppHandle, auth_url: String) -> Result<String, String> {
    let attempt = LOGIN_ATTEMPT.fetch_add(1, Ordering::SeqCst) + 1;

    tauri::async_runtime::spawn_blocking(move || {
        let listener = bind_redirect_port()?;
        app.opener()
            .open_url(auth_url, None::<&str>)
            .map_err(|e| format!("Impossible d'ouvrir le navigateur : {e}"))?;
        wait_for_callback(listener, attempt)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Réessaie pendant ~2 s : le temps qu'une tentative précédente libère le port.
fn bind_redirect_port() -> Result<TcpListener, String> {
    let mut last_err = None;
    for _ in 0..20 {
        match TcpListener::bind(("127.0.0.1", REDIRECT_PORT)) {
            Ok(listener) => {
                listener.set_nonblocking(true).map_err(|e| e.to_string())?;
                return Ok(listener);
            }
            Err(e) => {
                last_err = Some(e);
                std::thread::sleep(Duration::from_millis(100));
            }
        }
    }
    Err(format!(
        "Port {REDIRECT_PORT} indisponible : {}",
        last_err.map(|e| e.to_string()).unwrap_or_default()
    ))
}

fn wait_for_callback(listener: TcpListener, attempt: u64) -> Result<String, String> {
    let deadline = Instant::now() + LOGIN_TIMEOUT;
    loop {
        if LOGIN_ATTEMPT.load(Ordering::SeqCst) != attempt {
            return Err("Connexion remplacée par une nouvelle tentative.".into());
        }
        if Instant::now() > deadline {
            return Err("Délai de connexion dépassé (5 min).".into());
        }
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let mut buf = [0u8; 8192];
                let n = stream.read(&mut buf).unwrap_or(0);
                let request = String::from_utf8_lossy(&buf[..n]);
                let path = request
                    .lines()
                    .next()
                    .and_then(|line| line.split_whitespace().nth(1))
                    .unwrap_or("");

                if let Some(query) = path.strip_prefix("/callback?") {
                    let body = CALLBACK_PAGE;
                    let _ = write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    return Ok(query.to_string());
                }

                // Favicon ou autre requête parasite : on ignore.
                let _ = write!(
                    stream,
                    "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                );
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(e) => return Err(e.to_string()),
        }
    }
}

// ---------- Appli Spotify officielle (mode haute qualité) ----------

/// Nom du PC : c'est le nom sous lequel l'appli Spotify apparaît dans les appareils.
#[tauri::command]
fn computer_name() -> String {
    std::env::var("COMPUTERNAME").unwrap_or_default()
}

/// Lit l'API publique de Deezer (suggestions de l'aléatoire intelligent).
/// Elle n'autorise pas les appels depuis une page web, donc on passe par ici.
/// Seul le chemin est fourni : l'hôte reste toujours api.deezer.com.
#[tauri::command]
async fn deezer(path: String) -> Result<String, String> {
    if !path.starts_with('/') || path.starts_with("//") || path.contains('@') || path.contains("..") {
        return Err("chemin refusé".into());
    }
    let url = format!("https://api.deezer.com{path}");
    tauri::async_runtime::spawn_blocking(move || {
        ureq::get(&url)
            .timeout(Duration::from_secs(8))
            .call()
            .map_err(|e| e.to_string())?
            .into_string()
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Démarre l'appli Spotify réduite si elle ne tourne pas déjà.
/// Renvoie true si elle tournait déjà.
#[tauri::command]
fn launch_spotify(app: tauri::AppHandle) -> Result<bool, String> {
    if spotify_running() {
        return Ok(true);
    }

    // Version classique (installateur spotify.com)
    if let Ok(appdata) = std::env::var("APPDATA") {
        let exe = std::path::Path::new(&appdata).join("Spotify").join("Spotify.exe");
        if exe.exists() {
            std::process::Command::new(exe)
                .arg("--minimized")
                .spawn()
                .map_err(|e| format!("Impossible de démarrer Spotify : {e}"))?;
            return Ok(false);
        }
    }

    // Version Microsoft Store : on passe par le protocole spotify:
    app.opener()
        .open_url("spotify:", None::<&str>)
        .map_err(|_| "L'appli Spotify n'est pas installée sur ce PC.".to_string())?;
    Ok(false)
}

/// Commande Windows lancée sans faire apparaître de fenêtre console.
fn quiet(program: &str, args: &[&str]) -> std::process::Command {
    let mut cmd = std::process::Command::new(program);
    cmd.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Numéros des processus Spotify.exe en cours.
fn spotify_pids() -> Vec<u32> {
    quiet("tasklist", &["/FI", "IMAGENAME eq Spotify.exe", "/FO", "CSV", "/NH"])
        .output()
        .map(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .filter_map(|l| l.split("\",\"").nth(1)?.trim_matches('"').parse().ok())
                .collect()
        })
        .unwrap_or_default()
}

fn spotify_running() -> bool {
    !spotify_pids().is_empty()
}

#[tauri::command]
fn is_spotify_running() -> bool {
    spotify_running()
}

/// Cache les fenêtres de l'appli Spotify (plus de bouton dans la barre des tâches) :
/// elle continue de jouer le son en arrière-plan. Renvoie le nombre de fenêtres cachées.
#[tauri::command]
fn hide_spotify() -> usize {
    #[cfg(windows)]
    {
        win::hide(spotify_pids())
    }
    #[cfg(not(windows))]
    {
        0
    }
}

/// Pendant `ms` millisecondes, cache chaque fenêtre Spotify dès qu'elle apparaît
/// (au démarrage, l'appli crée sa fenêtre au bout de quelques secondes).
#[tauri::command]
fn watch_hide_spotify(ms: u64) {
    std::thread::spawn(move || {
        let end = Instant::now() + Duration::from_millis(ms.min(60_000));
        while Instant::now() < end {
            #[cfg(windows)]
            win::hide(spotify_pids());
            std::thread::sleep(Duration::from_millis(250));
        }
    });
}

/// Réaffiche les fenêtres Spotify cachées par Opale.
#[tauri::command]
fn show_spotify() -> usize {
    #[cfg(windows)]
    {
        win::show()
    }
    #[cfg(not(windows))]
    {
        0
    }
}

/// Ferme l'appli Spotify (seulement appelé si c'est Opale qui l'avait lancée).
#[tauri::command]
fn quit_spotify() {
    let _ = quiet("taskkill", &["/IM", "Spotify.exe", "/T", "/F"]).output();
}

#[cfg(windows)]
mod win {
    use std::sync::Mutex;
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowTextLengthW, GetWindowThreadProcessId, IsWindowVisible, ShowWindow, SW_HIDE, SW_RESTORE,
    };

    /// Fenêtres cachées par Opale (pour pouvoir les réafficher).
    static HIDDEN: Mutex<Vec<isize>> = Mutex::new(Vec::new());

    struct Search {
        pids: Vec<u32>,
        found: Vec<isize>,
    }

    unsafe extern "system" fn visit(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let search = &mut *(lparam as *mut Search);
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        // Fenêtres visibles (même réduites) et titrées : la vraie fenêtre de l'appli, pas ses fenêtres techniques.
        if search.pids.contains(&pid) && IsWindowVisible(hwnd) != 0 && GetWindowTextLengthW(hwnd) > 0 {
            search.found.push(hwnd as isize);
        }
        1
    }

    pub fn hide(pids: Vec<u32>) -> usize {
        if pids.is_empty() {
            return 0;
        }
        let mut search = Search { pids, found: Vec::new() };
        unsafe {
            EnumWindows(Some(visit), &mut search as *mut Search as LPARAM);
        }
        let mut hidden = HIDDEN.lock().unwrap();
        for &h in &search.found {
            unsafe {
                ShowWindow(h as HWND, SW_HIDE);
            }
            if !hidden.contains(&h) {
                hidden.push(h);
            }
        }
        search.found.len()
    }

    pub fn show() -> usize {
        let mut hidden = HIDDEN.lock().unwrap();
        let n = hidden.len();
        for &h in hidden.iter() {
            unsafe {
                ShowWindow(h as HWND, SW_RESTORE);
            }
        }
        hidden.clear();
        n
    }
}

const CALLBACK_PAGE: &str = r#"<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Connecté</title>
<style>body{font-family:system-ui,sans-serif;background:#111;color:#eee;display:grid;place-items:center;height:100vh;margin:0}</style>
</head><body><div><h2>Connexion réussie</h2><p>Tu peux fermer cet onglet et revenir à Opale.</p></div></body></html>"#;

#[cfg(windows)]
mod thumbbar;
#[cfg(windows)]
mod audio;
mod claude;

/// Thème ASCII : démarre l'écoute de la sortie son du PC (voir audio.rs).
#[tauri::command]
fn audio_start(app: tauri::AppHandle) {
    #[cfg(windows)]
    audio::start(app);
    #[cfg(not(windows))]
    let _ = app;
}

/// Thème ASCII : arrête l'écoute de la sortie son.
#[tauri::command]
fn audio_stop() {
    #[cfg(windows)]
    audio::stop();
}

/// Enregistre une image (ou un texte) exportée par l'appli dans « Images\Opale ».
/// `data` est le contenu en base64 ; renvoie le chemin du fichier créé.
#[tauri::command]
fn save_export(app: tauri::AppHandle, name: String, data: String) -> Result<String, String> {
    use base64::Engine;
    use tauri::Manager;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|e| format!("Contenu illisible : {e}"))?;
    if bytes.is_empty() || bytes.len() > 60 * 1024 * 1024 {
        return Err("Fichier vide ou trop lourd.".into());
    }
    let dir = app
        .path()
        .picture_dir()
        .map_err(|e| format!("Dossier Images introuvable : {e}"))?
        .join("Opale");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Impossible de créer le dossier : {e}"))?;
    // Nom de fichier sûr : ni dossier, ni caractère interdit par Windows.
    let clean: String = name
        .chars()
        .map(|c| if c.is_alphanumeric() || " -_.()'&,".contains(c) { c } else { '_' })
        .collect();
    let clean = clean.trim_matches(|c: char| c == ' ' || c == '.').to_string();
    let (stem, ext) = match clean.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() && matches!(e, "png" | "txt") => (s.to_string(), e.to_string()),
        _ => (if clean.is_empty() { "Opale".to_string() } else { clean.clone() }, "png".to_string()),
    };
    let stem: String = stem.chars().take(90).collect();
    let mut path = dir.join(format!("{stem}.{ext}"));
    let mut n = 2;
    while path.exists() && n < 500 {
        path = dir.join(format!("{stem} ({n}).{ext}"));
        n += 1;
    }
    std::fs::write(&path, bytes).map_err(|e| format!("Écriture impossible : {e}"))?;
    Ok(path.to_string_lossy().into_owned())
}

/// Boutons de l'aperçu dans la barre des tâches : état lecture / pause et « J'aime ».
#[tauri::command]
fn thumb_state(app: tauri::AppHandle, playing: bool, liked: Option<bool>) {
    #[cfg(windows)]
    thumbbar::set_state(&app, playing, liked);
    #[cfg(not(windows))]
    let _ = (app, playing, liked);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        // Mises à jour : Opale vérifie sur GitHub s'il existe une version plus récente (signée).
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            spotify_login,
            launch_spotify,
            computer_name,
            deezer,
            is_spotify_running,
            hide_spotify,
            watch_hide_spotify,
            show_spotify,
            quit_spotify,
            thumb_state,
            audio_start,
            audio_stop,
            save_export,
            claude::claude_key_set,
            claude::claude_key_status,
            claude::claude_key_hint,
            claude::claude_ask
        ])
        .setup(|app| {
            #[cfg(windows)]
            thumbbar::install(app.handle());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
