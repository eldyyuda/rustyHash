# AGENTS.md: HashDesk

Aplikasi desktop Windows untuk menghitung, membandingkan, dan mengekspor hash file. Semua diproses lokal. Referensi fungsi: utilitas sejenis HashMyFiles, tanpa memakai nama, ikon, atau asetnya.

## Stack
Tauri v2, Rust stable, TypeScript + Vite. Framework UI (React/Svelte) belum diputuskan: tanyakan sebelum scaffolding. Paket: npm.

## Struktur
```
src/                    UI saja
src-tauri/src/          lib.rs, commands.rs, scanner.rs, hasher.rs,
                        export.rs, shell_integration.rs, settings.rs
src-tauri/capabilities/ izin Tauri
.claude/skills/         panduan per bidang
```

## Perintah
```
npm install
npm run tauri dev
npm run tauri build
cargo fmt --all --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
```
Jika script frontend (`lint`, `test`, `typecheck`) sudah ada di package.json, jalankan juga.

## Aturan tetap
1. Akses file dan hashing hanya di Rust. UI tidak mendapat izin `fs` atau `shell`.
2. Hash secara streaming; jangan memuat seluruh file ke memori.
3. Satu file gagal tidak boleh menghentikan antrean.
4. Tidak ada jaringan atau telemetri. Membuka VirusTotal hanya atas klik pengguna.
5. Operasi merusak (Recycle Bin, registry) butuh tindakan eksplisit pengguna.
6. Dependensi baru: jelaskan alasannya dan minta persetujuan.

## Cara kerja agent
- Baca kode terkait dulu, lalu buat rencana singkat untuk perubahan lebih dari satu modul.
- Diff kecil, satu tujuan. Jangan refactor di luar lingkup.
- Tulis atau perbarui test bersama perubahan perilaku.
- Laporkan apa yang benar-benar dijalankan. Jangan mengklaim test lulus tanpa menjalankannya.
- Minta konfirmasi sebelum menghapus file, mengubah capabilities/CSP, atau `git push`.

## Prioritas MVP
P0: tambah file/folder, MD5/SHA1/SHA-256/384/512/CRC32, tabel live, progres + Stop, salin, identik + cocokkan clipboard, ekspor CSV/TXT/HTML, error per file.
P1: menu Explorer, single instance, settings, dark mode, JSON/XML, buka folder, Recycle Bin, VirusTotal.

## Skills
Muat hanya yang relevan dengan tugas. Untuk pekerjaan UI/copy/komentar, baca `DESIGN.md` sebagai arah visual dan `antislop.md` sebagai filter.

| Skill | Kapan dipakai | Metadata | Isi SKILL.md |
| --- | --- | --- | --- |
| `ui-design` | UI, token, teks | ~58 | ~475 |
| `secure-code` | keamanan, IPC, file | ~68 | ~550 |
| `rust-tauri` | backend dan arsitektur | ~68 | ~460 |
| `quality-release` | test, review, rilis | ~59 | ~324 |
| `antislop` | filter inti UI, copy, komentar, Delivery Gate | ~76 | ~16027 |
| `antislop-ui` | audit/desain warna, layout, komponen, motion | ~66 | ~9583 |
| `antislop-copywriting` | headline, CTA, nada teks, bebas klise AI | ~65 | ~13435 |
| `antislop-human` | kontras WCAG, keyboard, fokus, affordance | ~82 | ~4665 |
| `antislop-layoutmobile` | reflow responsif, overflow, target sentuh | ~68 | ~4681 |
| `antislop-code` | pembersihan komentar kode bergaya AI | ~63 | ~3017 |
| `antislop-pixel` | ukur referensi visual menjadi HTML/CSS atau `design.md` | ~133 | ~5056 |

Dokumen referensi root: `DESIGN.md` (arah visual Vercel, ~11830 token) dan `antislop.md` (filter satu file, ~18208 token).

Perkiraan token (chars/3.5; angka tiap model berbeda). Metadata selalu dimuat (total ~806); isi skill hanya saat dipakai. `tokens.css` ~288. AGENTS.md diperbarui bersama tabel ini.
