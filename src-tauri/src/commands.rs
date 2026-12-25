use std::collections::{BTreeMap, HashMap, HashSet};
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use rayon::ThreadPoolBuilder;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::export::{export_to_file, ExportFormat, ExportOptions, ExportRow};
use crate::hasher::{hash_file, is_valid_sha256_hex, Algorithm, HashError};
use crate::scanner::{normalize_dedup_key, scan_paths, MAX_SCAN_FILES};
use crate::settings::{self, AppSettings};
use crate::shell_integration;

const MAX_INPUT_PATHS: usize = MAX_SCAN_FILES;
const MAX_PATH_CHARS: usize = 32_768;
const MAX_ROW_IDS: usize = 50_000;
const BATCH_INTERVAL: Duration = Duration::from_millis(100);

#[derive(Debug, Clone, Serialize)]
pub struct CommandError {
    pub code: String,
    pub message: String,
}

impl CommandError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum HashEvent {
    Queued {
        job_id: u64,
        row_id: u64,
        name: String,
        extension: String,
        path: String,
        size: u64,
        modified_ms: Option<i64>,
    },
    Progress {
        job_id: u64,
        row_id: u64,
        bytes_done: u64,
        size: u64,
    },
    Done {
        job_id: u64,
        row_id: u64,
        hashes: BTreeMap<Algorithm, String>,
        duration_ms: u64,
        size: u64,
        modified_ms: Option<i64>,
    },
    Failed {
        job_id: u64,
        row_id: Option<u64>,
        name: String,
        path: String,
        code: String,
        message: String,
    },
    Finished {
        job_id: u64,
        cancelled: bool,
        total_files: usize,
        done_files: usize,
        failed_files: usize,
        skipped_duplicates: usize,
        truncated: bool,
        elapsed_ms: u64,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrashResult {
    pub row_id: u64,
    pub ok: bool,
    pub message: Option<String>,
}

struct RowEntry {
    job_id: u64,
    path: PathBuf,
    dedup_key: OsString,
    sha256: Option<String>,
}

pub struct AppState {
    next_job_id: Mutex<u64>,
    next_row_id: Mutex<u64>,
    cancel_flags: Mutex<HashMap<u64, Arc<AtomicBool>>>,
    rows: Mutex<HashMap<u64, RowEntry>>,
    active_dedup_keys: Mutex<HashSet<OsString>>,
    pending_paths: Mutex<Vec<String>>,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            next_job_id: Mutex::new(1),
            next_row_id: Mutex::new(1),
            cancel_flags: Mutex::new(HashMap::new()),
            rows: Mutex::new(HashMap::new()),
            active_dedup_keys: Mutex::new(HashSet::new()),
            pending_paths: Mutex::new(Vec::new()),
        }
    }
}

impl AppState {
    pub fn push_pending_paths(&self, paths: Vec<String>) {
        if paths.is_empty() {
            return;
        }
        let mut guard = self.pending_paths.lock().unwrap_or_else(|e| e.into_inner());
        for p in paths {
            if guard.len() >= MAX_INPUT_PATHS {
                break;
            }
            if is_valid_path_input(&p) {
                guard.push(p);
            }
        }
    }

    fn alloc_job_id(&self) -> u64 {
        let mut guard = self.next_job_id.lock().unwrap_or_else(|e| e.into_inner());
        let id = *guard;
        *guard = guard.saturating_add(1);
        id
    }

    fn alloc_row_id(&self) -> u64 {
        let mut guard = self.next_row_id.lock().unwrap_or_else(|e| e.into_inner());
        let id = *guard;
        *guard = guard.saturating_add(1);
        id
    }
}

fn is_valid_path_input(p: &str) -> bool {
    !p.is_empty() && p.len() <= MAX_PATH_CHARS && !p.contains('\0')
}

fn coalesce_and_flush(buffer: &mut Vec<HashEvent>, channel: &Channel<Vec<HashEvent>>) {
    if buffer.is_empty() {
        return;
    }

    let mut latest_progress: HashMap<u64, usize> = HashMap::new();
    let mut compacted: Vec<HashEvent> = Vec::with_capacity(buffer.len());

    for event in buffer.drain(..) {
        if let HashEvent::Progress { row_id, .. } = event {
            if let Some(&idx) = latest_progress.get(&row_id) {
                compacted[idx] = event;
            } else {
                latest_progress.insert(row_id, compacted.len());
                compacted.push(event);
            }
        } else {
            compacted.push(event);
        }
    }

    let _ = channel.send(compacted);
}

fn spawn_batcher(
    rx: mpsc::Receiver<HashEvent>,
    channel: Channel<Vec<HashEvent>>,
) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut buffer: Vec<HashEvent> = Vec::with_capacity(128);
        let mut last_flush = Instant::now();

        loop {
            let timeout = BATCH_INTERVAL.saturating_sub(last_flush.elapsed());
            match rx.recv_timeout(timeout) {
                Ok(ev) => {
                    let is_finished = matches!(ev, HashEvent::Finished { .. });
                    buffer.push(ev);
                    if is_finished || last_flush.elapsed() >= BATCH_INTERVAL {
                        coalesce_and_flush(&mut buffer, &channel);
                        last_flush = Instant::now();
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if !buffer.is_empty() {
                        coalesce_and_flush(&mut buffer, &channel);
                        last_flush = Instant::now();
                    }
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    coalesce_and_flush(&mut buffer, &channel);
                    break;
                }
            }
        }
    })
}

#[tauri::command]
pub fn start_hash(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    paths: Vec<String>,
    algorithms: Vec<Algorithm>,
    recursive: bool,
    channel: Channel<Vec<HashEvent>>,
) -> Result<u64, CommandError> {
    if paths.is_empty() {
        return Err(CommandError::new(
            "invalid_input",
            "Pilih minimal satu file atau folder.",
        ));
    }
    if paths.len() > MAX_INPUT_PATHS {
        return Err(CommandError::new(
            "too_many_paths",
            format!("Jumlah item melebihi batas {MAX_INPUT_PATHS} per proses."),
        ));
    }

    let mut clean_paths: Vec<PathBuf> = Vec::with_capacity(paths.len());
    for p in paths {
        if !is_valid_path_input(&p) {
            return Err(CommandError::new("invalid_path", "Path input tidak valid."));
        }
        clean_paths.push(PathBuf::from(p));
    }

    let mut seen_algs = HashSet::new();
    let clean_algs: Vec<Algorithm> = algorithms
        .into_iter()
        .filter(|a| seen_algs.insert(*a))
        .collect();
    if clean_algs.is_empty() {
        return Err(CommandError::new(
            "invalid_algorithm",
            "Aktifkan minimal satu algoritma hash.",
        ));
    }

    let worker_threads = settings::load_settings(&app).worker_threads.clamp(1, 4);
    let job_id = state.alloc_job_id();
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut flags = state.cancel_flags.lock().unwrap_or_else(|e| e.into_inner());
        flags.insert(job_id, Arc::clone(&cancel));
    }

    let state_arc = Arc::clone(state.inner());
    let (tx, rx) = mpsc::channel::<HashEvent>();
    let _batcher = spawn_batcher(rx, channel);

    std::thread::spawn(move || {
        let started = Instant::now();
        let existing_keys = {
            let guard = state_arc
                .active_dedup_keys
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            guard.clone()
        };

        let scan = scan_paths(&clean_paths, recursive, &existing_keys);
        let mut failed_files = 0usize;

        for scan_err in scan.errors {
            failed_files += 1;
            let _ = tx.send(HashEvent::Failed {
                job_id,
                row_id: None,
                name: scan_err.name,
                path: scan_err.path_display,
                code: "scan_error".to_string(),
                message: scan_err.message,
            });
        }

        let mut work_items: Vec<(u64, crate::scanner::ScannedFile)> =
            Vec::with_capacity(scan.files.len());
        {
            let mut rows_map = state_arc.rows.lock().unwrap_or_else(|e| e.into_inner());
            let mut dedup_set = state_arc
                .active_dedup_keys
                .lock()
                .unwrap_or_else(|e| e.into_inner());

            for file in scan.files {
                // Cek ulang deduplikasi di dalam lock untuk mencegah duplikat akibat drag bersamaan.
                if !dedup_set.insert(file.dedup_key.clone()) {
                    continue;
                }
                let row_id = state_arc.alloc_row_id();
                rows_map.insert(
                    row_id,
                    RowEntry {
                        job_id,
                        path: file.path.clone(),
                        dedup_key: file.dedup_key.clone(),
                        sha256: None,
                    },
                );
                let _ = tx.send(HashEvent::Queued {
                    job_id,
                    row_id,
                    name: file.name.clone(),
                    extension: file.extension.clone(),
                    path: file.path_display.clone(),
                    size: file.size,
                    modified_ms: file.modified_ms,
                });
                work_items.push((row_id, file));
            }
        }

        let total_files = work_items.len();
        let done_count = AtomicUsize::new(0);
        let fail_count = AtomicUsize::new(failed_files);

        let pool = ThreadPoolBuilder::new().num_threads(worker_threads).build();
        let run_work = |row_id: u64, file: &crate::scanner::ScannedFile| {
            if cancel.load(Ordering::Relaxed) {
                return;
            }

            let mut bytes_done = 0u64;
            let mut last_progress = Instant::now();
            let res = hash_file(&file.path, &clean_algs, &cancel, |chunk| {
                bytes_done = bytes_done.saturating_add(chunk);
                if last_progress.elapsed() >= Duration::from_millis(60) {
                    let _ = tx.send(HashEvent::Progress {
                        job_id,
                        row_id,
                        bytes_done,
                        size: file.size,
                    });
                    last_progress = Instant::now();
                }
            });

            match res {
                Ok(output) => {
                    if let Some(sha256) = output.hashes.get(&Algorithm::Sha256) {
                        let mut rows_map = state_arc.rows.lock().unwrap_or_else(|e| e.into_inner());
                        if let Some(entry) = rows_map.get_mut(&row_id) {
                            entry.sha256 = Some(sha256.clone());
                        }
                    }
                    done_count.fetch_add(1, Ordering::Relaxed);
                    let _ = tx.send(HashEvent::Done {
                        job_id,
                        row_id,
                        hashes: output.hashes,
                        duration_ms: output.duration_ms,
                        size: output.size,
                        modified_ms: output.modified_ms,
                    });
                }
                Err(HashError::Cancelled) => {
                    // Jangan hitung sebagai error fatal; job dihentikan pengguna.
                }
                Err(err) => {
                    fail_count.fetch_add(1, Ordering::Relaxed);
                    let _ = tx.send(HashEvent::Failed {
                        job_id,
                        row_id: Some(row_id),
                        name: file.name.clone(),
                        path: file.path_display.clone(),
                        code: err.code().to_string(),
                        message: err.to_string(),
                    });
                }
            }
        };

        if let Ok(pool) = pool {
            use rayon::prelude::*;
            pool.install(|| {
                work_items
                    .par_iter()
                    .for_each(|(row_id, file)| run_work(*row_id, file));
            });
        } else {
            for (row_id, file) in &work_items {
                run_work(*row_id, file);
            }
        }

        let cancelled = cancel.load(Ordering::Relaxed);
        {
            let mut flags = state_arc
                .cancel_flags
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            flags.remove(&job_id);
        }

        let done_files = done_count.load(Ordering::Relaxed);
        let final_failed = fail_count.load(Ordering::Relaxed);
        let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);

        let _ = tx.send(HashEvent::Finished {
            job_id,
            cancelled,
            total_files,
            done_files,
            failed_files: final_failed,
            skipped_duplicates: scan.skipped_duplicates,
            truncated: scan.truncated,
            elapsed_ms,
        });
    });

    Ok(job_id)
}

#[tauri::command]
pub fn cancel_job(state: State<'_, Arc<AppState>>, job_id: u64) -> Result<(), CommandError> {
    let flags = state.cancel_flags.lock().unwrap_or_else(|e| e.into_inner());
    if job_id == 0 {
        for flag in flags.values() {
            flag.store(true, Ordering::Relaxed);
        }
        return Ok(());
    }

    if let Some(flag) = flags.get(&job_id) {
        flag.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command]
pub fn clear_session(state: State<'_, Arc<AppState>>) -> Result<(), CommandError> {
    {
        let flags = state.cancel_flags.lock().unwrap_or_else(|e| e.into_inner());
        for flag in flags.values() {
            flag.store(true, Ordering::Relaxed);
        }
    }
    {
        let mut rows = state.rows.lock().unwrap_or_else(|e| e.into_inner());
        rows.clear();
    }
    {
        let mut keys = state
            .active_dedup_keys
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        keys.clear();
    }
    Ok(())
}

#[tauri::command]
pub fn remove_rows(
    state: State<'_, Arc<AppState>>,
    row_ids: Vec<u64>,
) -> Result<usize, CommandError> {
    if row_ids.len() > MAX_ROW_IDS {
        return Err(CommandError::new(
            "too_many_rows",
            "Terlalu banyak baris dipilih sekaligus.",
        ));
    }

    let mut rows = state.rows.lock().unwrap_or_else(|e| e.into_inner());
    let mut keys = state
        .active_dedup_keys
        .lock()
        .unwrap_or_else(|e| e.into_inner());

    let mut removed = 0usize;
    for id in row_ids {
        if let Some(entry) = rows.remove(&id) {
            keys.remove(&entry.dedup_key);
            removed += 1;
        }
    }
    Ok(removed)
}

#[tauri::command]
pub fn export_results(
    rows: Vec<ExportRow>,
    format: ExportFormat,
    destination: String,
    options: ExportOptions,
) -> Result<usize, CommandError> {
    if !is_valid_path_input(&destination) {
        return Err(CommandError::new(
            "invalid_destination",
            "Tujuan file ekspor tidak valid.",
        ));
    }

    let dest = PathBuf::from(&destination);
    export_to_file(&rows, format, &dest, &options)
        .map_err(|e| CommandError::new("export_failed", e.to_string()))
}

#[tauri::command]
pub fn set_context_menu(enabled: bool) -> Result<bool, CommandError> {
    shell_integration::set_context_menu_enabled(enabled)
        .map_err(|e| CommandError::new("registry_error", e.to_string()))
}

#[tauri::command]
pub fn get_context_menu_status() -> bool {
    shell_integration::is_context_menu_enabled()
}

/// Memindahkan file ke Recycle Bin berdasarkan `(job_id, row_id)` milik sesi Rust, bukan path bebas dari UI.
#[tauri::command]
pub fn trash_files(
    state: State<'_, Arc<AppState>>,
    job_id: u64,
    row_ids: Vec<u64>,
) -> Result<Vec<TrashResult>, CommandError> {
    if row_ids.is_empty() {
        return Ok(Vec::new());
    }
    if row_ids.len() > MAX_ROW_IDS {
        return Err(CommandError::new(
            "too_many_rows",
            "Terlalu banyak file dipilih sekaligus.",
        ));
    }

    let targets: Vec<(u64, Option<PathBuf>)> = {
        let rows = state.rows.lock().unwrap_or_else(|e| e.into_inner());
        row_ids
            .iter()
            .map(|&id| {
                let path = rows.get(&id).and_then(|entry| {
                    if job_id == 0 || entry.job_id == job_id {
                        Some(entry.path.clone())
                    } else {
                        None
                    }
                });
                (id, path)
            })
            .collect()
    };

    let mut results = Vec::with_capacity(targets.len());
    let mut trashed_ids = Vec::new();

    for (row_id, maybe_path) in targets {
        let Some(path) = maybe_path else {
            results.push(TrashResult {
                row_id,
                ok: false,
                message: Some("File tidak ditemukan dalam daftar aktif.".to_string()),
            });
            continue;
        };

        match trash::delete(&path) {
            Ok(()) => {
                trashed_ids.push(row_id);
                results.push(TrashResult {
                    row_id,
                    ok: true,
                    message: None,
                });
            }
            Err(err) => {
                results.push(TrashResult {
                    row_id,
                    ok: false,
                    message: Some(format!(
                        "Gagal memindahkan ke Recycle Bin: {err}. Pastikan file tidak sedang dipakai."
                    )),
                });
            }
        }
    }

    if !trashed_ids.is_empty() {
        let mut rows = state.rows.lock().unwrap_or_else(|e| e.into_inner());
        let mut keys = state
            .active_dedup_keys
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        for id in trashed_ids {
            if let Some(entry) = rows.remove(&id) {
                keys.remove(&entry.dedup_key);
                keys.remove(&normalize_dedup_key(&entry.path));
            }
        }
    }

    Ok(results)
}

#[tauri::command]
pub fn reveal_in_explorer(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    row_id: u64,
) -> Result<(), CommandError> {
    let path = {
        let rows = state.rows.lock().unwrap_or_else(|e| e.into_inner());
        rows.get(&row_id).map(|e| e.path.clone())
    }
    .ok_or_else(|| CommandError::new("not_found", "File tidak ditemukan dalam daftar aktif."))?;

    app.opener()
        .reveal_item_in_dir(&path)
        .map_err(|e| CommandError::new("open_failed", format!("Gagal membuka folder: {e}")))
}

#[tauri::command]
pub fn open_virustotal(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    row_id: u64,
) -> Result<(), CommandError> {
    let sha256 = {
        let rows = state.rows.lock().unwrap_or_else(|e| e.into_inner());
        rows.get(&row_id).and_then(|e| e.sha256.clone())
    }
    .ok_or_else(|| {
        CommandError::new(
            "sha256_missing",
            "Hash SHA-256 belum tersedia untuk file ini. Aktifkan SHA-256 dan hitung ulang.",
        )
    })?;

    if !is_valid_sha256_hex(&sha256) {
        return Err(CommandError::new(
            "invalid_hash",
            "Format hash SHA-256 tidak valid.",
        ));
    }

    let url = format!(
        "https://www.virustotal.com/gui/file/{}",
        sha256.to_ascii_lowercase()
    );
    app.opener()
        .open_url(&url, None::<&str>)
        .map_err(|e| CommandError::new("open_failed", format!("Gagal membuka browser: {e}")))
}

#[tauri::command]
pub fn get_settings(app: AppHandle) -> AppSettings {
    let mut s = settings::load_settings(&app);
    s.context_menu_enabled = shell_integration::is_context_menu_enabled();
    s
}

#[tauri::command]
pub fn save_settings(app: AppHandle, settings: AppSettings) -> Result<AppSettings, CommandError> {
    let mut saved = settings::save_settings(&app, settings)
        .map_err(|msg| CommandError::new("settings_error", msg))?;
    saved.context_menu_enabled = shell_integration::is_context_menu_enabled();
    Ok(saved)
}

#[tauri::command]
pub fn drain_pending_paths(state: State<'_, Arc<AppState>>) -> Vec<String> {
    let mut guard = state
        .pending_paths
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    std::mem::take(&mut *guard)
}
