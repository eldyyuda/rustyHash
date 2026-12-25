---
name: quality-release
description: Testing, code review, performa, dan rilis rustyHash. Gunakan saat menulis test, memperbaiki bug, mereview PR, mengukur performa, menyiapkan CI, installer, atau versi rilis.
---
# Quality and Release

## Test
- Test vector resmi tiap algoritma, file kosong, ukuran di sekitar batas buffer.
- Kasus: > 4 GB, path > 260 karakter, Unicode, file terkunci, koma dan `=` pada nama.
- Cocokkan dengan `Get-FileHash` dan `certutil`.
- Bug: tulis test yang gagal dulu, lalu perbaiki.

## Code review
Urutan: kebenaran, keamanan, kehilangan data, konkurensi, keterbacaan, gaya. Komentar menyebut sebab dan saran.

## Performa (target awal)
UI merespons < 100 ms, memori < 300 MB untuk 10.000 file. Ukur pada build release sebelum mengoptimalkan.

## Definisi selesai
fmt, clippy, test lulus; kriteria fitur terpenuhi; UI dicek light/dark; dokumen diperbarui.

## Git dan CI
Branch pendek, Conventional Commits. CI di `windows-latest`: fmt, clippy, test, audit, build.

## Rilis
SemVer, changelog, installer NSIS, code signing bila tersedia, publikasikan SHA-256 installer, uji di Windows 10 dan 11 bersih.
