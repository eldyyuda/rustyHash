# ADR 0002: Arah Visual rustyHash (Vercel Tersaring + Filter antislop)

- **Status**: Diterima
- **Tanggal**: 2026-12-25

## Design Read
Reading this as: aplikasi desktop utilitas verifikasi integritas file untuk admin IT, pengembang, dan analis keamanan Windows, dalam bahasa visual monokrom presisi yang padat dan tenang, dial **ENERGY 1 / RHYTHM 1 / MOTION 1**.

## Masalah
Token awal memakai biru-slate dengan `--border` gagal kontras non-teks 3:1 dan latar turunan `color-mix()` belum terverifikasi. Di sisi lain, `DESIGN.md` (Vercel) memuat elemen pemasaran (`#888888`, `#ebebeb`, `#a1a1a1`, mesh gradient, pill CTA 100px, badge `"New"/"Beta"`) yang berbenturan dengan `antislop` dan karakter utilitas desktop.

## Keputusan (Alasan Satu Baris per Pilihan, R-31)
- **Palet monokrom tersaring (R-01, R-25, R-29, R-30)**: duet tinta `#171717` / putih `#ffffff` (dark polarity flip `#f2f2f2` / `#17171a`) dengan satu warna fokus `#0066cc` / `#66b2ff`; semua nilai solid diuji dengan `contrast-check.py` (54/54 PASS).
- **Batas non-teks & grid (R-25)**: kontrol interaktif memakai `--border` `#767676` (light >= 4.17:1) dan `#6f6f78` (dark >= 3.30:1); garis pemisah baris dekoratif memakai `--border-subtle`.
- **Grup file identik (R-29)**: 8 tint netral-dingin non-semantik (`--dup-bg-1..8`) dipisahkan dari hijau `Cocok` (`--match-bg`) dan merah `Error` (`--error-bg`), selalu disertai badge nomor grup.
- **Tipografi offline (R-06)**: `Segoe UI Variable` + `Cascadia Mono` (bukan font remote `Geist`) karena CSP rustyHash melarang aset internet dan font bawaan Windows 11 menjaga keterbacaan tabel 28px.
- **Radius bertingkat (R-11)**: `2px` track progress, `4px` badge, `6px` kontrol/input/menu (mengikuti `--geist-radius`), `8px` modal dan area drop.
- **Elevation bertumpuk (R-12)**: tabel dan toolbar duduk datar; dropdown, toast, dan modal memakai shadow bertumpuk halus plus inset hairline ring.
- **Ikon tajam (R-04)**: SVG monoline dengan `strokeLinecap="square"` dan `strokeLinejoin="miter"` agar selaras dengan estetika utilitas teknis (berbeda dari gaya Lucide membulat).
- **Motion hemat (R-19, R-39)**: hanya transisi hover dan lebar progress 120ms di dalam `@media (prefers-reduced-motion: no-preference)`, tanpa loop animasi.
- **Motif identitas (R-20)**: monogram `#` monokrom + wordmark `rustyHash` (`<h1>` persisten, weight 600, tracking `-0.02em`) di toolbar.
- **Yang sengaja tidak diadopsi dari `DESIGN.md` Vercel**: hero mesh gradient, pill CTA 100px, badge `"New"/"Beta"`, `mute` `#888888`, `hairline` `#ebebeb`/`#a1a1a1`.

## Konsekuensi
- Seluruh 54 pasangan warna light dan dark lulus verifikasi numerik WCAG AA tanpa `color-mix()` tersembunyi.
- Identitas visual rustyHash tajam dan tenang untuk pemindaian ribuan baris hash, tanpa terlihat seperti halaman marketing.
- Konsep akhir ikon executable di `src-tauri/icons/` masih menunggu konfirmasi eksplisit pemilik produk (`R-23`).
