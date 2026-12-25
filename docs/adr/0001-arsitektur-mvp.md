# ADR 0001: Stack dan Arsitektur MVP HashDesk

- **Status**: Diterima
- **Tanggal**: 2026-12-25

## Masalah
HashDesk membutuhkan aplikasi desktop Windows yang menghitung, membandingkan, dan mengekspor hash file secara lokal (mendukung file 10 GB+, 10.000 file, UI responsif, keamanan IPC ketat, dan integrasi menu Explorer tanpa hak admin).

## Pilihan
1. **Frontend**: React 19 + TypeScript + Vite atau Svelte 5 + TypeScript + Vite.
2. **Backend**: Tauri v2 + Rust stable dengan modul terpisah tanpa tipe Tauri (`hasher`, `scanner`, `export`, `shell_integration`).
3. **Aksi destruktif & eksternal**: Mengirim path mentah dari webview atau membatasi hanya lewat `row_id` yang dipegang di Rust.

## Keputusan
- Memakai **React 19 + TypeScript + Vite** bersama `@tanstack/react-table` dan `@tanstack/react-virtual` karena dukungan virtualisasi dan typing matang dengan Tauri v2 serta tidak memakai `{@html}` / `dangerouslySetInnerHTML`.
- Semua akses filesystem, hashing streaming (buffer 1 MiB, sekali baca untuk seluruh algoritma aktif), ekspor, registry `HKCU`, dan Recycle Bin berada di Rust; frontend tidak memiliki izin `fs` maupun `shell`.
- `start_hash` mengirim event (`queued`, `progress`, `done`, `failed`, `finished`) lewat `tauri::ipc::Channel` dalam batch setiap ~100 ms dengan koalesensi progres per baris.
- Aksi `trash_files`, `reveal_in_explorer`, dan `open_virustotal` hanya menerima `row_id` (dan `job_id` untuk `trash_files`) yang divalidasi di `AppState` Rust, bukan path atau URL bebas dari UI.
- Plugin `tauri-plugin-single-instance` didaftarkan paling awal dan argumen digabung lewat debounce singkat di UI agar peluncuran banyak file dari Windows Explorer masuk ke satu job.
- Default algoritma hanya **SHA-256**; MD5, SHA-1, dan CRC32 diberi keterangan kompatibilitas non-aman.

## Konsekuensi
- Permukaan serangan webview sangat kecil (CSP ketat, capabilities minimal, tanpa `fs`/`shell`).
- Deduplikasi lintas drag-and-drop maupun peluncuran Explorer konsisten karena dikelola di Rust.
- Untuk membangun binary desktop di mesin pengembang, Rust stable dan Microsoft C++ Build Tools (MSVC) harus terpasang bersama WebView2 Runtime.
