use std::collections::BTreeMap;
use std::fs::File;
use std::io::{self, Read};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Instant, SystemTime};

use crc32fast::Hasher as Crc32Hasher;
use md5::Md5;
use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};
use sha2::{Sha256, Sha384, Sha512};
use thiserror::Error;

/// Ukuran buffer baca streaming: 1 MiB.
pub const STREAM_BUFFER_SIZE: usize = 1 << 20;
const MIN_STREAM_BUFFER_SIZE: usize = 16 << 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Algorithm {
    Md5,
    Sha1,
    Sha256,
    Sha384,
    Sha512,
    Crc32,
}

impl Algorithm {
    pub fn as_label(self) -> &'static str {
        match self {
            Algorithm::Md5 => "MD5",
            Algorithm::Sha1 => "SHA-1",
            Algorithm::Sha256 => "SHA-256",
            Algorithm::Sha384 => "SHA-384",
            Algorithm::Sha512 => "SHA-512",
            Algorithm::Crc32 => "CRC32",
        }
    }

    pub fn is_weak(self) -> bool {
        matches!(self, Algorithm::Md5 | Algorithm::Sha1 | Algorithm::Crc32)
    }

    pub fn hex_len(self) -> usize {
        match self {
            Algorithm::Crc32 => 8,
            Algorithm::Md5 => 32,
            Algorithm::Sha1 => 40,
            Algorithm::Sha256 => 64,
            Algorithm::Sha384 => 96,
            Algorithm::Sha512 => 128,
        }
    }
}

#[derive(Debug, Error)]
pub enum HashError {
    #[error("Proses dibatalkan pengguna.")]
    Cancelled,
    #[error("File berubah saat sedang dibaca. Tunggu proses lain selesai, lalu ulangi.")]
    FileChanged,
    #[error("Item bukan file reguler.")]
    NotAFile,
    #[error("{message}")]
    Io {
        code: &'static str,
        message: String,
        #[source]
        source: io::Error,
    },
}

impl HashError {
    pub fn code(&self) -> &'static str {
        match self {
            HashError::Cancelled => "cancelled",
            HashError::FileChanged => "file_changed",
            HashError::NotAFile => "not_a_file",
            HashError::Io { code, .. } => code,
        }
    }

    pub fn from_io(err: io::Error) -> Self {
        let (code, message) = map_io_error(&err);
        HashError::Io {
            code,
            message: message.to_string(),
            source: err,
        }
    }
}

fn map_io_error(err: &io::Error) -> (&'static str, &'static str) {
    if let Some(raw) = err.raw_os_error() {
        match raw {
            2 | 3 => {
                return (
                    "not_found",
                    "File tidak ditemukan. Mungkin sudah dipindahkan atau dihapus.",
                );
            }
            5 => {
                return (
                    "access_denied",
                    "Akses ke file ditolak. Periksa izin file atau tutup program yang membatasinya.",
                );
            }
            32 | 33 => {
                return (
                    "file_locked",
                    "File sedang dipakai program lain. Tutup programnya, lalu coba lagi.",
                );
            }
            123 | 161 => {
                return (
                    "invalid_path",
                    "Path file tidak valid atau terlalu panjang.",
                );
            }
            362 | 380 | 384 | 395 | 396 => {
                return (
                    "cloud_placeholder",
                    "File cloud belum tersedia secara lokal. Unduh file terlebih dahulu, lalu coba lagi.",
                );
            }
            _ => {}
        }
    }

    match err.kind() {
        io::ErrorKind::NotFound => (
            "not_found",
            "File tidak ditemukan. Mungkin sudah dipindahkan atau dihapus.",
        ),
        io::ErrorKind::PermissionDenied => (
            "access_denied",
            "Akses ke file ditolak. Periksa izin file atau coba dari lokasi yang dapat dibaca.",
        ),
        io::ErrorKind::InvalidInput => ("invalid_path", "Path file tidak valid."),
        io::ErrorKind::UnexpectedEof => (
            "unexpected_eof",
            "Ukuran file berubah saat dibaca. Pastikan tidak ada program yang memodifikasi file.",
        ),
        _ => (
            "io_error",
            "Gagal membaca file. Pastikan file tersedia, tidak terkunci, dan disk dapat diakses.",
        ),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HashOutput {
    pub hashes: BTreeMap<Algorithm, String>,
    pub bytes_read: u64,
    pub duration_ms: u64,
    pub size: u64,
    pub modified_ms: Option<i64>,
    pub created_ms: Option<i64>,
}

enum HasherImpl {
    Md5(Md5),
    Sha1(Sha1),
    Sha256(Sha256),
    Sha384(Sha384),
    Sha512(Sha512),
    Crc32(Crc32Hasher),
}

impl HasherImpl {
    fn new(alg: Algorithm) -> Self {
        match alg {
            Algorithm::Md5 => HasherImpl::Md5(Md5::new()),
            Algorithm::Sha1 => HasherImpl::Sha1(Sha1::new()),
            Algorithm::Sha256 => HasherImpl::Sha256(Sha256::new()),
            Algorithm::Sha384 => HasherImpl::Sha384(Sha384::new()),
            Algorithm::Sha512 => HasherImpl::Sha512(Sha512::new()),
            Algorithm::Crc32 => HasherImpl::Crc32(Crc32Hasher::new()),
        }
    }

    fn update(&mut self, data: &[u8]) {
        match self {
            HasherImpl::Md5(h) => h.update(data),
            HasherImpl::Sha1(h) => h.update(data),
            HasherImpl::Sha256(h) => h.update(data),
            HasherImpl::Sha384(h) => h.update(data),
            HasherImpl::Sha512(h) => h.update(data),
            HasherImpl::Crc32(h) => h.update(data),
        }
    }

    fn finalize_hex(self) -> (Algorithm, String) {
        match self {
            HasherImpl::Md5(h) => (Algorithm::Md5, bytes_to_hex_lower(&h.finalize())),
            HasherImpl::Sha1(h) => (Algorithm::Sha1, bytes_to_hex_lower(&h.finalize())),
            HasherImpl::Sha256(h) => (Algorithm::Sha256, bytes_to_hex_lower(&h.finalize())),
            HasherImpl::Sha384(h) => (Algorithm::Sha384, bytes_to_hex_lower(&h.finalize())),
            HasherImpl::Sha512(h) => (Algorithm::Sha512, bytes_to_hex_lower(&h.finalize())),
            HasherImpl::Crc32(h) => (Algorithm::Crc32, format!("{:08x}", h.finalize())),
        }
    }
}

pub fn bytes_to_hex_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

pub fn is_valid_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn system_time_to_millis(time: SystemTime) -> Option<i64> {
    match time.duration_since(SystemTime::UNIX_EPOCH) {
        Ok(d) => i64::try_from(d.as_millis()).ok(),
        Err(e) => {
            let ms = i64::try_from(e.duration().as_millis()).ok()?;
            ms.checked_neg()
        }
    }
}

pub fn hash_reader<R: Read, F: FnMut(u64)>(
    reader: &mut R,
    algorithms: &[Algorithm],
    cancel: &AtomicBool,
    on_progress: F,
) -> Result<(BTreeMap<Algorithm, String>, u64), HashError> {
    hash_reader_with_buffer(reader, algorithms, cancel, STREAM_BUFFER_SIZE, on_progress)
}

fn hash_reader_with_buffer<R: Read, F: FnMut(u64)>(
    reader: &mut R,
    algorithms: &[Algorithm],
    cancel: &AtomicBool,
    buffer_size: usize,
    mut on_progress: F,
) -> Result<(BTreeMap<Algorithm, String>, u64), HashError> {
    let mut hashers: Vec<HasherImpl> = algorithms.iter().copied().map(HasherImpl::new).collect();
    let mut buf = vec![0u8; buffer_size];
    let mut total: u64 = 0;

    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(HashError::Cancelled);
        }

        let n = reader.read(&mut buf).map_err(HashError::from_io)?;
        if n == 0 {
            break;
        }

        let chunk = &buf[..n];
        for h in &mut hashers {
            h.update(chunk);
        }

        total = total.saturating_add(n as u64);
        on_progress(n as u64);
    }

    let mut hashes = BTreeMap::new();
    for h in hashers {
        let (alg, hex) = h.finalize_hex();
        hashes.insert(alg, hex);
    }

    Ok((hashes, total))
}

/// Menghitung seluruh algoritma aktif dalam satu kali baca streaming (buffer 1 MiB).
pub fn hash_file<F: FnMut(u64)>(
    path: &Path,
    algorithms: &[Algorithm],
    cancel: &AtomicBool,
    on_progress: F,
) -> Result<HashOutput, HashError> {
    let started = Instant::now();
    let mut file = File::open(path).map_err(HashError::from_io)?;
    let meta_before = file.metadata().map_err(HashError::from_io)?;
    if !meta_before.is_file() {
        return Err(HashError::NotAFile);
    }

    let size_before = meta_before.len();
    let modified_before = meta_before.modified().ok();
    let created_ms = meta_before.created().ok().and_then(system_time_to_millis);

    let buffer_size =
        size_before.clamp(MIN_STREAM_BUFFER_SIZE as u64, STREAM_BUFFER_SIZE as u64) as usize;
    let (hashes, bytes_read) =
        hash_reader_with_buffer(&mut file, algorithms, cancel, buffer_size, on_progress)?;

    // Deteksi file yang berubah saat sedang dibaca agar hasil tidak diam-diam salah.
    if let Ok(meta_after) = file.metadata() {
        let size_after = meta_after.len();
        let modified_after = meta_after.modified().ok();
        if size_after != size_before || modified_after != modified_before {
            return Err(HashError::FileChanged);
        }
    }

    if bytes_read != size_before {
        return Err(HashError::FileChanged);
    }

    let duration_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);

    Ok(HashOutput {
        hashes,
        bytes_read,
        duration_ms,
        size: size_before,
        modified_ms: modified_before.and_then(system_time_to_millis),
        created_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    use std::time::UNIX_EPOCH;

    fn all_algorithms() -> Vec<Algorithm> {
        vec![
            Algorithm::Md5,
            Algorithm::Sha1,
            Algorithm::Sha256,
            Algorithm::Sha384,
            Algorithm::Sha512,
            Algorithm::Crc32,
        ]
    }

    #[test]
    fn official_vectors_empty() {
        let cancel = AtomicBool::new(false);
        let mut reader = Cursor::new(b"");
        let (hashes, bytes) =
            hash_reader(&mut reader, &all_algorithms(), &cancel, |_| {}).expect("hash empty");
        assert_eq!(bytes, 0);
        assert_eq!(hashes[&Algorithm::Md5], "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(
            hashes[&Algorithm::Sha1],
            "da39a3ee5e6b4b0d3255bfef95601890afd80709"
        );
        assert_eq!(
            hashes[&Algorithm::Sha256],
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            hashes[&Algorithm::Sha384],
            "38b060a751ac96384cd9327eb1b1e36a21fdb71114be07434c0cc7bf63f6e1da274edebfe76f65fbd51ad2f14898b95b"
        );
        assert_eq!(
            hashes[&Algorithm::Sha512],
            "cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e"
        );
        assert_eq!(hashes[&Algorithm::Crc32], "00000000");
    }

    #[test]
    fn official_vectors_abc() {
        let cancel = AtomicBool::new(false);
        let mut reader = Cursor::new(b"abc");
        let (hashes, bytes) =
            hash_reader(&mut reader, &all_algorithms(), &cancel, |_| {}).expect("hash abc");
        assert_eq!(bytes, 3);
        assert_eq!(hashes[&Algorithm::Md5], "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(
            hashes[&Algorithm::Sha1],
            "a9993e364706816aba3e25717850c26c9cd0d89d"
        );
        assert_eq!(
            hashes[&Algorithm::Sha256],
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            hashes[&Algorithm::Sha384],
            "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7"
        );
        assert_eq!(
            hashes[&Algorithm::Sha512],
            "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f"
        );
        assert_eq!(hashes[&Algorithm::Crc32], "352441c2");
    }

    #[test]
    fn official_vector_crc32_123456789() {
        let cancel = AtomicBool::new(false);
        let mut reader = Cursor::new(b"123456789");
        let (hashes, _) =
            hash_reader(&mut reader, &[Algorithm::Crc32], &cancel, |_| {}).expect("hash crc32");
        assert_eq!(hashes[&Algorithm::Crc32], "cbf43926");
    }

    #[test]
    fn buffer_boundary_sizes_match_in_memory() {
        let cancel = AtomicBool::new(false);
        for len in [
            STREAM_BUFFER_SIZE - 1,
            STREAM_BUFFER_SIZE,
            STREAM_BUFFER_SIZE + 1,
            STREAM_BUFFER_SIZE * 2 + 13,
        ] {
            let data: Vec<u8> = (0..len).map(|i| (i % 251) as u8).collect();
            let mut reader = Cursor::new(&data);
            let mut progress_sum = 0u64;
            let (hashes, bytes) = hash_reader(&mut reader, &[Algorithm::Sha256], &cancel, |n| {
                progress_sum += n;
            })
            .expect("hash boundary");

            let expected = bytes_to_hex_lower(&Sha256::digest(&data));
            assert_eq!(bytes, len as u64);
            assert_eq!(progress_sum, len as u64);
            assert_eq!(hashes[&Algorithm::Sha256], expected);
        }
    }

    #[test]
    fn cancellation_stops_immediately() {
        let cancel = AtomicBool::new(true);
        let mut reader = Cursor::new(vec![0u8; 64]);
        let res = hash_reader(&mut reader, &[Algorithm::Sha256], &cancel, |_| {});
        assert!(matches!(res, Err(HashError::Cancelled)));
    }

    #[test]
    fn hash_file_missing_returns_typed_error() {
        let cancel = AtomicBool::new(false);
        let path = Path::new("definitely_nonexistent_hashdesk_file_987654321.bin");
        let res = hash_file(path, &[Algorithm::Sha256], &cancel, |_| {});
        assert!(matches!(
            res,
            Err(HashError::Io {
                code: "not_found",
                ..
            })
        ));
    }

    #[test]
    fn hash_file_reads_small_payload_correctly() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock")
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "hashdesk_small_{}_{}.bin",
            std::process::id(),
            stamp
        ));
        std::fs::write(&path, b"abc").expect("write test file");

        let result = hash_file(&path, &[Algorithm::Sha256], &AtomicBool::new(false), |_| {});
        std::fs::remove_file(&path).expect("remove test file");

        let output = result.expect("hash small file");
        assert_eq!(output.bytes_read, 3);
        assert_eq!(
            output.hashes[&Algorithm::Sha256],
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn sha256_validator_strict() {
        assert!(is_valid_sha256_hex(
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        ));
        assert!(is_valid_sha256_hex(
            "E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855"
        ));
        assert!(!is_valid_sha256_hex("e3b0c442"));
        assert!(!is_valid_sha256_hex(
            "z3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        ));
    }
}
