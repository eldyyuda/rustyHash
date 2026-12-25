use std::collections::HashSet;
use std::fs::{self, File};
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use rayon::prelude::*;
use rayon::ThreadPoolBuilder;
use rustyHash_lib::hasher::{hash_file, Algorithm};
use rustyHash_lib::scanner::scan_paths;

struct TempBenchDir(PathBuf);

impl TempBenchDir {
    fn new(label: &str) -> Self {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "rustyHash_bench_{}_{}_{}",
            label,
            std::process::id(),
            stamp
        ));
        fs::create_dir_all(&dir).expect("create bench dir");
        Self(dir)
    }
}

impl Drop for TempBenchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn mb_per_sec(bytes: u64, elapsed_secs: f64) -> f64 {
    if elapsed_secs <= 0.0 {
        return 0.0;
    }
    (bytes as f64 / (1024.0 * 1024.0)) / elapsed_secs
}

#[test]
#[ignore]
fn bench_large_file_and_many_small_files() {
    let cancel = AtomicBool::new(false);
    let tmp = TempBenchDir::new("perf");

    // 1. Large file benchmark: 256 MiB
    let large_path = tmp.0.join("large_256mb.bin");
    let large_size: u64 = 256 * 1024 * 1024;
    {
        let mut f = File::create(&large_path).expect("create large file");
        let chunk = vec![0xA5u8; 4 * 1024 * 1024];
        let mut written = 0u64;
        while written < large_size {
            f.write_all(&chunk).expect("write chunk");
            written += chunk.len() as u64;
        }
        f.sync_all().expect("sync large file");
    }

    let t0 = Instant::now();
    let res_sha =
        hash_file(&large_path, &[Algorithm::Sha256], &cancel, |_| {}).expect("hash large sha256");
    let dt_sha = t0.elapsed().as_secs_f64();
    println!(
        "[LARGE 256 MiB | SHA-256]      {:>7.2} ms | {:>8.1} MB/s",
        dt_sha * 1000.0,
        mb_per_sec(res_sha.bytes_read, dt_sha)
    );

    let all_algs = [
        Algorithm::Md5,
        Algorithm::Sha1,
        Algorithm::Sha256,
        Algorithm::Sha384,
        Algorithm::Sha512,
        Algorithm::Crc32,
    ];
    let t1 = Instant::now();
    let res_all = hash_file(&large_path, &all_algs, &cancel, |_| {}).expect("hash large all 6");
    let dt_all = t1.elapsed().as_secs_f64();
    println!(
        "[LARGE 256 MiB | ALL 6 ALGS]   {:>7.2} ms | {:>8.1} MB/s",
        dt_all * 1000.0,
        mb_per_sec(res_all.bytes_read, dt_all)
    );

    let _ = fs::remove_file(&large_path);

    // 2. Many small files benchmark: 2,000 x 4 KiB
    let small_dir = tmp.0.join("small_2000");
    fs::create_dir_all(&small_dir).expect("create small dir");
    let payload = vec![0x5Au8; 4096];
    let file_count = 2000usize;
    for i in 0..file_count {
        let p = small_dir.join(format!("file_{i:04}.bin"));
        fs::write(&p, &payload).expect("write small file");
    }

    let t_scan = Instant::now();
    let scan = scan_paths(std::slice::from_ref(&small_dir), true, &HashSet::new());
    let dt_scan = t_scan.elapsed().as_secs_f64();
    println!(
        "[SCAN  2000 files]             {:>7.2} ms | {:>8.0} files/s",
        dt_scan * 1000.0,
        scan.files.len() as f64 / dt_scan
    );

    // 3. Multiple large files benchmark: 4 x 64 MiB
    let multi_large_dir = tmp.0.join("large_4x64mb");
    fs::create_dir_all(&multi_large_dir).expect("create multi large dir");
    let large_size = 64 * 1024 * 1024;
    let chunk_size = 4 * 1024 * 1024;
    let large_paths: Vec<PathBuf> = (0..4)
        .map(|i| multi_large_dir.join(format!("large_{i}.bin")))
        .collect();
    for (i, path) in large_paths.iter().enumerate() {
        let mut file = File::create(path).expect("create multi large file");
        let chunk = vec![0xA5u8.wrapping_add(i as u8); chunk_size];
        for _ in 0..(large_size / chunk_size) {
            file.write_all(&chunk).expect("write multi large chunk");
        }
        file.sync_all().expect("sync multi large file");
    }

    for workers in [1, 2, 4] {
        let pool = ThreadPoolBuilder::new()
            .num_threads(workers)
            .build()
            .expect("create multi large benchmark pool");
        let t_hash = Instant::now();
        let total_bytes: u64 = pool.install(|| {
            large_paths
                .par_iter()
                .map(|path| {
                    hash_file(path, &[Algorithm::Sha256], &cancel, |_| {})
                        .expect("hash multi large file")
                        .bytes_read
                })
                .sum()
        });
        let elapsed = t_hash.elapsed().as_secs_f64();
        println!(
            "[LARGE 4x64 MiB | SHA-256 | {workers} threads] {:>7.2} ms | {:>8.1} MB/s",
            elapsed * 1000.0,
            mb_per_sec(total_bytes, elapsed)
        );
    }

    for workers in [1, 2, 4] {
        let pool = ThreadPoolBuilder::new()
            .num_threads(workers)
            .build()
            .expect("create benchmark thread pool");

        for (label, algorithms) in [
            ("SHA-256", &[Algorithm::Sha256][..]),
            ("ALL 6", &all_algs[..]),
        ] {
            let t_hash = Instant::now();
            let total_bytes: u64 = pool.install(|| {
                scan.files
                    .par_iter()
                    .map(|entry| {
                        hash_file(&entry.path, algorithms, &cancel, |_| {})
                            .expect("hash small file")
                            .bytes_read
                    })
                    .sum()
            });
            let elapsed = t_hash.elapsed().as_secs_f64();
            println!(
                "[SMALL 2000x4KiB | {label} | {workers} threads] {:>7.2} ms | {:>8.0} files/s | {:>6.1} MB/s",
                elapsed * 1000.0,
                scan.files.len() as f64 / elapsed,
                mb_per_sec(total_bytes, elapsed)
            );
        }
    }
}
