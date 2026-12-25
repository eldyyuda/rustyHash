---
name: ui-design
description: Desain UI/UX dan design token rustyHash. Gunakan saat membuat atau mengubah komponen, layout, warna, tipografi, tabel hasil, state kosong/error, dark mode, atau teks antarmuka.
---
# UI Design

## Arah
Alat kerja untuk memeriksa integritas file: padat, tenang, cepat dipindai. Tabel adalah pusatnya. Hash adalah tokoh utama: monospace dan mudah dibandingkan. Tanpa hero, kartu dekoratif, gradasi, atau animasi masuk.

## Design token
Impor `references/tokens.css`. Jangan menulis hex, ukuran font, atau spacing langsung di komponen.

## Layout
Toolbar, lalu kolom bandingkan hash, lalu tabel (mengisi sisa ruang), lalu status bar. Minimum jendela 900x560. Baris 28px, header sticky, kolom bisa diubah lebarnya, tabel divirtualisasi.

## State wajib
| State | Isi |
| --- | --- |
| Kosong | "Seret file ke sini" + tombol Tambah File |
| Memproses | progres per baris dan total, tombol Stop |
| Error | status di baris + sebab + tindakan |
| Cocok / tidak cocok | ikon DAN teks, bukan warna saja |
| Identik | nomor grup + latar |

## Interaksi dan aksesibilitas
- Semua aksi bisa lewat keyboard: Ctrl+O, Ctrl+C, Ctrl+S, Delete (hapus dari daftar saja), Esc.
- Fokus terlihat (`--focus`). Kontras teks minimal 4.5:1.
- Hormati `prefers-reduced-motion` dan skala Windows 100-200%.
- Hash dipotong di tengah hanya bila perlu; salin selalu nilai penuh.

## Teks
Bahasa sederhana, sentence case, nama aksi konsisten. Error: apa yang gagal dan cara memperbaikinya. Contoh: "File sedang dipakai program lain. Tutup programnya, lalu coba lagi."

## Cek sebelum selesai
Light dan dark, nama file sangat panjang, 10.000 baris, keyboard saja.
