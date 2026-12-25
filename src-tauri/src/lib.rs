pub mod commands;
pub mod export;
pub mod hasher;
pub mod scanner;
pub mod settings;
pub mod shell_integration;

use std::sync::Arc;

use tauri::{Emitter, Manager};

use crate::commands::AppState;

fn extract_cli_paths(args: impl IntoIterator<Item = String>) -> Vec<String> {
    args.into_iter()
        .skip(1)
        .filter(|a| !a.is_empty() && !a.starts_with('-') && !a.starts_with('/'))
        .collect()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let state = Arc::new(AppState::default());

    let mut builder = tauri::Builder::default();

    // Daftarkan plugin single-instance paling awal agar peluncuran massal dari Explorer digabung.
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let paths = extract_cli_paths(args);
            if !paths.is_empty() {
                if let Some(st) = app.try_state::<Arc<AppState>>() {
                    st.push_pending_paths(paths);
                }
                let _ = app.emit("hashdesk://incoming-paths", ());
            }

            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }));
    }

    builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .manage(state)
        .setup(|app| {
            let initial_paths = extract_cli_paths(std::env::args());
            if !initial_paths.is_empty() {
                if let Some(st) = app.try_state::<Arc<AppState>>() {
                    st.push_pending_paths(initial_paths);
                }
            }
            tracing::info!("HashDesk siap");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::start_hash,
            commands::cancel_job,
            commands::clear_session,
            commands::remove_rows,
            commands::export_results,
            commands::set_context_menu,
            commands::get_context_menu_status,
            commands::trash_files,
            commands::reveal_in_explorer,
            commands::open_virustotal,
            commands::get_settings,
            commands::save_settings,
            commands::drain_pending_paths,
        ]);

    if let Err(err) = builder.run(tauri::generate_context!()) {
        tracing::error!("Gagal menjalankan HashDesk: {err}");
    }
}
