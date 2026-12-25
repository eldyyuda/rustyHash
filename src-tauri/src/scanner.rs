use std::collections::HashSet;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use walkdir::WalkDir;

use crate::hasher::system_time_to_millis;

/// Batas wajar jumlah file per sekali scan untuk menjaga memori.
pub const MAX_SCAN_FILES: usize = 50_000;

#[derive(Debug, Clone)]
pub struct ScannedFile {
    pub path: PathBuf,
    pub dedup_key: OsString,
    pub path_display: String,
    pub name: String,
    pub extension: String,
    pub size: u64,
    pub modified_ms: Option<i64>,
    pub created_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanErrorItem {
    pub path_display: String,
    pub name: String,
    pub message: String,
}

#[derive(Debug, Clone)]
pub struct ScanResult {
    pub files: Vec<ScannedFile>,
    pub errors: Vec<ScanErrorItem>,
    pub skipped_duplicates: usize,
    pub truncated: bool,
}

/// Normalisasi path untuk deduplikasi (case-insensitive di Windows).
pub fn normalize_dedup_key(path: &Path) -> OsString {
    #[cfg(windows)]
    {
        let raw = path.as_os_str().to_string_lossy();
        let stripped = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
        let normalized = stripped.replace('/', "\\").to_lowercase();
        OsString::from(normalized)
    }
    #[cfg(not(windows))]
    {
        path.as_os_str().to_os_string()
    }
}

/// Ambil ekstensi murni dari nama file saja agar titik pada nama folder tidak terbaca sebagai ekstensi.
pub fn extract_extension(path: &Path) -> String {
    path.file_name()
        .map(Path::new)
        .and_then(Path::extension)
        .map(|ext| ext.to_string_lossy().into_owned())
        .unwrap_or_default()
}

pub fn extract_display_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

#[cfg(windows)]
fn is_reparse_point(meta: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
    (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
}

#[cfg(not(windows))]
fn is_reparse_point(meta: &fs::Metadata) -> bool {
    meta.file_type().is_symlink()
}

fn push_file(
    path: PathBuf,
    meta: &fs::Metadata,
    seen: &mut HashSet<OsString>,
    result: &mut ScanResult,
) {
    let dedup_key = normalize_dedup_key(&path);
    if !seen.insert(dedup_key.clone()) {
        result.skipped_duplicates += 1;
        return;
    }

    let path_display = path.to_string_lossy().into_owned();
    let name = extract_display_name(&path);
    let extension = extract_extension(&path);

    result.files.push(ScannedFile {
        path,
        dedup_key,
        path_display,
        name,
        extension,
        size: meta.len(),
        modified_ms: meta.modified().ok().and_then(system_time_to_millis),
        created_ms: meta.created().ok().and_then(system_time_to_millis),
    });
}

fn map_scan_error_message(err: &std::io::Error) -> &'static str {
    if let Some(raw) = err.raw_os_error() {
        match raw {
            2 | 3 => return "File or folder not found.",
            5 => return "Access denied. Check the file or folder permissions.",
            32 | 33 => return "The item is in use by another program.",
            _ => {}
        }
    }
    match err.kind() {
        std::io::ErrorKind::NotFound => "File or folder not found.",
        std::io::ErrorKind::PermissionDenied => {
            "Access denied. Check the file or folder permissions."
        }
        _ => "Could not access this item.",
    }
}

/// Memindai daftar path file/folder dengan opsi rekursif dan deduplikasi terhadap `existing_keys`.
/// Symlink dan NTFS junction dilewati secara default untuk mencegah loop tak terbatas.
pub fn scan_paths(
    inputs: &[PathBuf],
    recursive: bool,
    existing_keys: &HashSet<OsString>,
) -> ScanResult {
    let mut seen = existing_keys.clone();
    let mut result = ScanResult {
        files: Vec::new(),
        errors: Vec::new(),
        skipped_duplicates: 0,
        truncated: false,
    };

    for input in inputs {
        if result.files.len() >= MAX_SCAN_FILES {
            result.truncated = true;
            break;
        }

        let meta = match fs::symlink_metadata(input) {
            Ok(m) => m,
            Err(err) => {
                result.errors.push(ScanErrorItem {
                    path_display: input.to_string_lossy().into_owned(),
                    name: extract_display_name(input),
                    message: map_scan_error_message(&err).to_string(),
                });
                continue;
            }
        };

        if meta.file_type().is_symlink() || is_reparse_point(&meta) {
            continue;
        }

        if meta.is_file() {
            push_file(input.clone(), &meta, &mut seen, &mut result);
            continue;
        }

        if meta.is_dir() {
            let mut walker = WalkDir::new(input).follow_links(false);
            if !recursive {
                walker = walker.max_depth(1);
            }

            let mut iter = walker.into_iter();
            while let Some(entry_res) = iter.next() {
                if result.files.len() >= MAX_SCAN_FILES {
                    result.truncated = true;
                    break;
                }

                let entry = match entry_res {
                    Ok(e) => e,
                    Err(err) => {
                        let bad_path = err.path().unwrap_or(input);
                        let msg = err
                            .io_error()
                            .map(map_scan_error_message)
                            .unwrap_or("Could not read the folder contents.");
                        result.errors.push(ScanErrorItem {
                            path_display: bad_path.to_string_lossy().into_owned(),
                            name: extract_display_name(bad_path),
                            message: msg.to_string(),
                        });
                        continue;
                    }
                };

                let entry_meta = match entry.metadata() {
                    Ok(m) => m,
                    Err(err) => {
                        let bad_path = entry.path();
                        let msg = err
                            .io_error()
                            .map(map_scan_error_message)
                            .unwrap_or("Could not read item metadata.");
                        result.errors.push(ScanErrorItem {
                            path_display: bad_path.to_string_lossy().into_owned(),
                            name: extract_display_name(bad_path),
                            message: msg.to_string(),
                        });
                        continue;
                    }
                };

                if entry.file_type().is_symlink() || is_reparse_point(&entry_meta) {
                    if entry.file_type().is_dir() {
                        iter.skip_current_dir();
                    }
                    continue;
                }

                if entry_meta.is_file() {
                    push_file(entry.into_path(), &entry_meta, &mut seen, &mut result);
                }
            }
        }
    }

    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let dir = std::env::temp_dir().join(format!(
                "rustyHash_scan_{}_{}_{}",
                label,
                std::process::id(),
                stamp
            ));
            fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn extension_ignores_dot_in_parent_directory() {
        let p = Path::new(r"C:\folder.with.dots\README");
        assert_eq!(extract_extension(p), "");
        let p2 = Path::new(r"C:\folder.with.dots\archive.tar.gz");
        assert_eq!(extract_extension(p2), "gz");
    }

    #[test]
    fn scan_recursive_and_non_recursive() {
        let tmp = TempDirGuard::new("rec");
        let root_file = tmp.0.join("top.txt");
        let sub_dir = tmp.0.join("sub.v1");
        let sub_file = sub_dir.join("nested_no_ext");
        fs::write(&root_file, b"hello").expect("write top");
        fs::create_dir_all(&sub_dir).expect("create sub");
        fs::write(&sub_file, b"world").expect("write nested");

        let non_rec = scan_paths(std::slice::from_ref(&tmp.0), false, &HashSet::new());
        assert_eq!(non_rec.files.len(), 1);
        assert_eq!(non_rec.files[0].name, "top.txt");

        let rec = scan_paths(std::slice::from_ref(&tmp.0), true, &HashSet::new());
        assert_eq!(rec.files.len(), 2);
        let nested = rec
            .files
            .iter()
            .find(|f| f.name == "nested_no_ext")
            .expect("nested file");
        assert_eq!(nested.extension, "");
    }

    #[test]
    fn scan_deduplicates_existing_and_duplicate_inputs() {
        let tmp = TempDirGuard::new("dedup");
        let file = tmp.0.join("Sample.bin");
        fs::write(&file, b"1234").expect("write sample");

        let res = scan_paths(&[file.clone(), file.clone()], false, &HashSet::new());
        assert_eq!(res.files.len(), 1);
        assert_eq!(res.skipped_duplicates, 1);

        let mut existing = HashSet::new();
        existing.insert(normalize_dedup_key(&file));
        let res2 = scan_paths(&[file], false, &existing);
        assert!(res2.files.is_empty());
        assert_eq!(res2.skipped_duplicates, 1);
    }

    #[test]
    fn scan_unicode_and_missing_item_does_not_abort() {
        let tmp = TempDirGuard::new("uni");
        let good = tmp.0.join("laporan_keuangan_日本語_é.txt");
        let missing = tmp.0.join("tidak_ada.bin");
        fs::write(&good, b"ok").expect("write unicode");

        let res = scan_paths(&[missing, good], false, &HashSet::new());
        assert_eq!(res.files.len(), 1);
        assert_eq!(res.errors.len(), 1);
    }
}
