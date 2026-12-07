//! Pont vers l'API Claude (Anthropic) pour le « cerveau » du Radar.
//!
//! La clé API est saisie par l'utilisateur dans Opale et gardée dans un fichier du dossier de données
//! de l'appli (jamais renvoyée à l'interface). Les requêtes partent d'ici, en HTTP direct (il n'existe
//! pas de SDK Anthropic officiel pour Rust), avec les en-têtes documentés de l'API Messages.

use std::fs;
use std::path::PathBuf;
use std::time::Duration;

use tauri::Manager;

const API_URL: &str = "https://api.anthropic.com/v1/messages";
const API_VERSION: &str = "2026-10-21";
// Repli côté serveur si le modèle refuse une demande (recommandé pour claude-opus-5-5).
const BETAS: &str = "server-side-fallback-2026-07-01";

fn key_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("claude_key"))
}

fn read_key(app: &tauri::AppHandle) -> Option<String> {
    let k = fs::read_to_string(key_path(app).ok()?).ok()?;
    let k = k.trim().to_string();
    (!k.is_empty()).then_some(k)
}

/// Enregistre la clé API (vide = supprimer).
#[tauri::command]
pub fn claude_key_set(app: tauri::AppHandle, key: String) -> Result<(), String> {
    let path = key_path(&app)?;
    let key = key.trim();
    if key.is_empty() {
        let _ = fs::remove_file(path);
        return Ok(());
    }
    fs::write(path, key).map_err(|e| e.to_string())
}

/// Une clé est-elle enregistrée ? (la clé elle-même n'est jamais renvoyée)
#[tauri::command]
pub fn claude_key_status(app: tauri::AppHandle) -> bool {
    read_key(&app).is_some()
}

/// Indice pour reconnaître la clé enregistrée : seulement son début et ses 4 derniers caractères.
#[tauri::command]
pub fn claude_key_hint(app: tauri::AppHandle) -> Option<String> {
    let k = read_key(&app)?;
    let tail: String = k.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
    Some(format!("sk-ant-…{tail}"))
}

/// Envoie une requête à l'API Messages (corps JSON préparé par l'interface) et renvoie la réponse brute.
#[tauri::command]
pub async fn claude_ask(app: tauri::AppHandle, body: String) -> Result<String, String> {
    let key = read_key(&app).ok_or_else(|| "Aucune clé Claude enregistrée.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let res = ureq::post(API_URL)
            .timeout(Duration::from_secs(120))
            .set("content-type", "application/json")
            .set("x-api-key", &key)
            .set("anthropic-version", API_VERSION)
            .set("anthropic-beta", BETAS)
            .send_string(&body);
        match res {
            Ok(r) => r.into_string().map_err(|e| e.to_string()),
            // Erreur HTTP : on renvoie le statut et le message de l'API (sans jamais la clé).
            Err(ureq::Error::Status(code, r)) => {
                let text = r.into_string().unwrap_or_default();
                Err(format!("HTTP {code}: {text}"))
            }
            Err(e) => Err(e.to_string()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
