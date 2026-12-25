use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Runtime};
use tauri_plugin_store::StoreExt;

use crate::hasher::Algorithm;

pub const SETTINGS_STORE_FILE: &str = "settings.json";
pub const SETTINGS_KEY: &str = "app_settings";
pub const MIN_WORKERS: usize = 1;
pub const MAX_WORKERS: usize = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[derive(Default)]
pub enum ThemeMode {
    #[default]
    System,
    Light,
    Dark,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct AppSettings {
    pub algorithms: Vec<Algorithm>,
    pub recursive: bool,
    pub uppercase_hashes: bool,
    pub crc32_decimal: bool,
    pub theme: ThemeMode,
    pub worker_threads: usize,
    pub context_menu_enabled: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            // Sesuai MVP.docx: default hanya SHA-256 yang wajib aktif.
            algorithms: vec![Algorithm::Sha256],
            recursive: true,
            uppercase_hashes: false,
            crc32_decimal: false,
            theme: ThemeMode::System,
            worker_threads: 2,
            context_menu_enabled: false,
        }
    }
}

impl AppSettings {
    /// Validasi dan sanitasi nilai settings (jangan pernah mempercayai file config di disk).
    pub fn validated(mut self) -> Self {
        let mut seen = HashSet::new();
        self.algorithms.retain(|a| seen.insert(*a));
        if self.algorithms.is_empty() {
            self.algorithms.push(Algorithm::Sha256);
        }
        self.worker_threads = self.worker_threads.clamp(MIN_WORKERS, MAX_WORKERS);
        self
    }
}

pub fn parse_settings_value(value: serde_json::Value) -> AppSettings {
    serde_json::from_value::<AppSettings>(value)
        .unwrap_or_default()
        .validated()
}

pub fn load_settings<R: Runtime>(app: &AppHandle<R>) -> AppSettings {
    let Ok(store) = app.store(SETTINGS_STORE_FILE) else {
        return AppSettings::default();
    };
    match store.get(SETTINGS_KEY) {
        Some(value) => parse_settings_value(value),
        None => AppSettings::default(),
    }
}

pub fn save_settings<R: Runtime>(
    app: &AppHandle<R>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    let clean = settings.validated();
    let store = app
        .store(SETTINGS_STORE_FILE)
        .map_err(|e| format!("Gagal membuka penyimpanan pengaturan: {e}"))?;
    let val =
        serde_json::to_value(&clean).map_err(|e| format!("Gagal memformat pengaturan: {e}"))?;
    store.set(SETTINGS_KEY, val);
    store
        .save()
        .map_err(|e| format!("Gagal menyimpan pengaturan: {e}"))?;
    Ok(clean)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_use_sha256_only() {
        let s = AppSettings::default();
        assert_eq!(s.algorithms, vec![Algorithm::Sha256]);
        assert!(s.recursive);
        assert_eq!(s.worker_threads, 2);
        assert_eq!(s.theme, ThemeMode::System);
    }

    #[test]
    fn validation_clamps_workers_and_deduplicates_algorithms() {
        let raw = AppSettings {
            algorithms: vec![Algorithm::Md5, Algorithm::Md5, Algorithm::Sha1],
            worker_threads: 99,
            ..AppSettings::default()
        };
        let clean = raw.validated();
        assert_eq!(clean.algorithms, vec![Algorithm::Md5, Algorithm::Sha1]);
        assert_eq!(clean.worker_threads, MAX_WORKERS);

        let empty = AppSettings {
            algorithms: vec![],
            worker_threads: 0,
            ..AppSettings::default()
        }
        .validated();
        assert_eq!(empty.algorithms, vec![Algorithm::Sha256]);
        assert_eq!(empty.worker_threads, MIN_WORKERS);
    }

    #[test]
    fn corrupted_json_falls_back_to_defaults() {
        let parsed = parse_settings_value(serde_json::json!({
            "algorithms": ["bukan_algoritma"],
            "worker_threads": "sepuluh"
        }));
        assert_eq!(parsed, AppSettings::default());
    }
}
