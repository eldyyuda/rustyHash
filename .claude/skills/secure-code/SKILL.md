---
name: secure-code
description: Aturan keamanan kode Tauri v2 + Rust. Gunakan saat mengubah command IPC, capabilities, CSP, akses file, ekspor, registry, argumen command line, penghapusan file, dependensi, atau saat diminta security review.
---
# Secure Code

## Batas kepercayaan
Anggap tidak tepercaya: nama dan path file, isi clipboard, argumen command line, file settings, dan semua input dari webview.

## IPC dan Tauri
- Validasi tiap argumen command di Rust: algoritma pakai enum, batasi jumlah dan panjang.
- Capabilities seminimal mungkin, per izin (`dialog:allow-open`), bukan `*`. Tanpa `fs` dan `shell`.
- CSP: `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src ipc: http://ipc.localhost`. Tanpa skrip remote.
- Aksi merusak menerima ID baris hasil, bukan path bebas dari UI.

## File system
- Pakai `Path`/`OsString`; jangan asumsikan UTF-8.
- Jangan ikuti symlink/junction secara default.
- Tangani file terkunci, berubah saat dibaca, sangat besar, dan placeholder cloud.
- Ekspor: jangan menimpa tanpa konfirmasi dari dialog simpan.

## Output
- HTML/XML: escape semua nilai. Di UI jangan pakai `innerHTML` / `{@html}` / `dangerouslySetInnerHTML`.
- CSV/TSV: awali nilai yang dimulai `=`, `+`, `-`, `@`, tab, atau CR dengan `'`.

## Windows
- Registry hanya di `HKCU\Software\Classes`; path exe diberi tanda kutip; bisa dibatalkan bersih.
- Jangan menyusun perintah lewat `cmd.exe`. Jangan minta hak admin.

## Supply chain
Commit `Cargo.lock` dan `package-lock.json`. Jalankan `cargo audit` dan `npm audit`. Periksa pemilik dan aktivitas crate sebelum menambah. Rahasia (kunci signing) hanya di secret CI.

## Catatan algoritma
MD5, SHA1, CRC32 hanya untuk kompatibilitas, bukan bukti keaslian. Tampilkan itu di UI.

## Format hasil review
Temuan per item: tingkat (kritis/tinggi/sedang/rendah), lokasi `file:baris`, skenario, perbaikan. Jika tidak diperiksa, katakan.
