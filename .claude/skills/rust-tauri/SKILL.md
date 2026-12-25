---
name: rust-tauri
description: Standar software engineering Rust dan Tauri v2 untuk rustyHash. Gunakan saat menulis atau refactor backend, IPC, hashing, konkurensi, pembatalan, progres, drag and drop, single instance, atau merancang modul.
---
# Rust + Tauri Engineering

## Desain
- `commands.rs` tipis; logika inti di modul tanpa tipe Tauri agar bisa diuji.
- Pilih solusi paling sederhana yang memenuhi kebutuhan. Abstraksi setelah ada pemakai kedua.
- Perubahan arsitektur: tulis catatan singkat (masalah, pilihan, keputusan, konsekuensi) di `docs/adr/`.

## Rust
- Tanpa `unwrap`/`expect` di jalur runtime. Error bertipe (`thiserror`), bisa di-serialize ke UI.
- Hindari `unsafe`; jika perlu untuk Windows API, isolasi dan beri komentar `SAFETY`.
- Log dengan `tracing`; jangan catat path pengguna pada build rilis.

## Hashing dan konkurensi
- Buffer 1 MiB, satu kali baca untuk semua algoritma.
- Jalankan di luar main thread; batasi 2-4 file paralel; ukur di SSD dan HDD.
- Periksa flag cancel tiap potongan. Stop < 1 detik.
- Kirim event lewat `tauri::ipc::Channel`, dibatch sekitar 100 ms.

## Kontrak IPC
`start_hash(paths, algorithms, recursive, channel) -> job_id`
`cancel_job(job_id)`, `export_results(rows, format, destination)`
`set_context_menu(enabled)`, `trash_files(job_id, row_ids)`
Event: Queued, Progress, Done, Failed, Finished. Perubahan kontrak: ubah Rust dan tipe TypeScript sekaligus.

## Hal khusus Tauri
- Drag and drop: `getCurrentWebview().onDragDropEvent`; `dragDropEnabled` tetap true.
- Daftarkan plugin single-instance paling awal; tampung argumen sebentar lalu gabungkan.
