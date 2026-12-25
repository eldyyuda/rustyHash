import type { Algorithm, DetectedHash, FileRow, MatchState } from "../types";

export const ALL_ALGORITHMS: readonly Algorithm[] = [
  "sha256",
  "sha512",
  "sha384",
  "sha1",
  "md5",
  "crc32",
] as const;

export interface AlgorithmMeta {
  label: string;
  hexLength: number;
  weak: boolean;
  note: string;
}

export const ALGORITHM_META: Record<Algorithm, AlgorithmMeta> = {
  sha256: {
    label: "SHA-256",
    hexLength: 64,
    weak: false,
    note: "Direkomendasikan untuk verifikasi integritas.",
  },
  sha384: {
    label: "SHA-384",
    hexLength: 96,
    weak: false,
    note: "Kuat, standar keluarga SHA-2.",
  },
  sha512: {
    label: "SHA-512",
    hexLength: 128,
    weak: false,
    note: "Kuat, cepat pada CPU 64-bit.",
  },
  sha1: {
    label: "SHA-1",
    hexLength: 40,
    weak: true,
    note: "Tidak aman terhadap tabrakan; hanya untuk kompatibilitas.",
  },
  md5: {
    label: "MD5",
    hexLength: 32,
    weak: true,
    note: "Tidak aman untuk keamanan; hanya untuk kompatibilitas.",
  },
  crc32: {
    label: "CRC32",
    hexLength: 8,
    weak: true,
    note: "Bukan hash kriptografis; hanya deteksi kerusakan tidak sengaja.",
  },
};

const LENGTH_TO_ALG: Record<number, Algorithm> = {
  8: "crc32",
  32: "md5",
  40: "sha1",
  64: "sha256",
  96: "sha384",
  128: "sha512",
};

const HEX_REGEX = /^[0-9a-f]+$/;

export function hasWeakAlgorithm(algorithms: readonly Algorithm[]): boolean {
  return algorithms.some((alg) => ALGORITHM_META[alg].weak);
}

/**
 * Mengenali jenis hash dari panjang karakter heksadesimal setelah menghapus spasi.
 * String kosong tidak pernah dianggap hash valid agar file kosong tidak salah cocok.
 */
export function detectHashInput(raw: string): DetectedHash {
  const cleaned = raw.replace(/\s+/g, "").toLowerCase();
  if (!cleaned) {
    return {
      raw,
      normalized: "",
      algorithm: null,
      valid: false,
      reason: null,
    };
  }

  if (!HEX_REGEX.test(cleaned)) {
    return {
      raw,
      normalized: cleaned,
      algorithm: null,
      valid: false,
      reason: "Hanya karakter heksadesimal (0–9, a–f) yang diizinkan.",
    };
  }

  const algorithm = LENGTH_TO_ALG[cleaned.length] ?? null;
  if (!algorithm) {
    return {
      raw,
      normalized: cleaned,
      algorithm: null,
      valid: false,
      reason: `Panjang ${cleaned.length} karakter tidak dikenali (8, 32, 40, 64, 96, atau 128).`,
    };
  }

  return {
    raw,
    normalized: cleaned,
    algorithm,
    valid: true,
    reason: null,
  };
}

/**
 * Menghitung kecocokan baris dengan hash pembanding.
 * Menjaga agar file kosong tidak pernah dianggap cocok bila input kosong/tidak valid.
 */
export function computeMatchState(
  row: FileRow,
  target: DetectedHash,
): MatchState {
  if (!target.valid || !target.algorithm || !target.normalized) {
    return "none";
  }
  if (row.status !== "done") {
    return "none";
  }
  const actual = row.hashes[target.algorithm];
  if (!actual) {
    return "none";
  }
  return actual.toLowerCase() === target.normalized ? "match" : "mismatch";
}

/**
 * Mengelompokkan file identik berdasarkan seluruh hash yang tersedia dari algoritma aktif.
 * Tetap bekerja akurat walaupun sebagian algoritma dimatikan.
 */
export function computeIdenticalGroups(
  rows: readonly FileRow[],
  activeAlgorithms: readonly Algorithm[],
): Map<number, number> {
  const buckets = new Map<string, number[]>();

  // Gunakan urutan algoritma tetap dari yang terkuat untuk konsistensi kunci.
  const ordered = ALL_ALGORITHMS.filter((alg) => activeAlgorithms.includes(alg));

  for (const row of rows) {
    if (row.status !== "done") continue;

    // Pilih hash yang benar-benar ada pada baris ini agar perbandingan adil walau subset algoritma berubah.
    const parts: string[] = [];
    for (const alg of ordered) {
      const val = row.hashes[alg];
      if (val) {
        parts.push(`${alg}:${val.toLowerCase()}`);
      }
    }
    if (parts.length === 0) continue;

    const key = parts.join("|");
    const list = buckets.get(key);
    if (list) {
      list.push(row.rowId);
    } else {
      buckets.set(key, [row.rowId]);
    }
  }

  const result = new Map<number, number>();
  let nextGroup = 1;
  for (const ids of buckets.values()) {
    if (ids.length >= 2) {
      for (const id of ids) {
        result.set(id, nextGroup);
      }
      nextGroup += 1;
    }
  }
  return result;
}

export function formatHashDisplay(
  alg: Algorithm,
  raw: string | undefined,
  uppercase: boolean,
  crc32Decimal: boolean,
): string {
  if (!raw) return "";
  if (alg === "crc32" && crc32Decimal) {
    const parsed = Number.parseInt(raw, 16);
    if (Number.isFinite(parsed)) {
      return String(parsed >>> 0);
    }
  }
  return uppercase ? raw.toUpperCase() : raw.toLowerCase();
}

export function middleTruncate(value: string, maxChars: number): string {
  if (value.length <= maxChars || maxChars < 9) {
    return value;
  }
  const keep = Math.floor((maxChars - 1) / 2);
  return `${value.slice(0, keep)}…${value.slice(value.length - keep)}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let val = bytes / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "-";
  const mb = bytesPerSec / (1024 * 1024);
  if (mb >= 100) return `${mb.toFixed(0)} MB/s`;
  if (mb >= 1) return `${mb.toFixed(1)} MB/s`;
  return `${(bytesPerSec / 1024).toFixed(0)} KB/s`;
}

export function formatDateTime(epochMs: number | null): string {
  if (epochMs === null || !Number.isFinite(epochMs)) return "-";
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleString("id-ID", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function statusLabel(row: FileRow): string {
  switch (row.status) {
    case "queued":
      return "Antre";
    case "hashing":
      return "Memproses";
    case "done":
      return "Selesai";
    case "error":
      return "Error";
  }
}

export function matchStateLabel(state: MatchState): string {
  switch (state) {
    case "match":
      return "Cocok";
    case "mismatch":
      return "Tidak cocok";
    case "none":
      return "";
  }
}

export type CopyMode = "full_row" | "path" | "hash" | Algorithm;

export function buildCopyText(
  rows: readonly FileRow[],
  mode: CopyMode,
  activeAlgorithms: readonly Algorithm[],
  identicalGroups: ReadonlyMap<number, number>,
  matchStates: ReadonlyMap<number, MatchState>,
  uppercase: boolean,
  crc32Decimal: boolean,
): string {
  if (rows.length === 0) return "";

  if (mode === "path") {
    return rows.map((r) => r.path).join("\n");
  }

  if (mode === "hash") {
    const primary = activeAlgorithms[0] ?? "sha256";
    return rows
      .map((r) => formatHashDisplay(primary, r.hashes[primary], uppercase, crc32Decimal))
      .filter((v) => v.length > 0)
      .join("\n");
  }

  if (mode !== "full_row") {
    return rows
      .map((r) => formatHashDisplay(mode, r.hashes[mode], uppercase, crc32Decimal))
      .filter((v) => v.length > 0)
      .join("\n");
  }

  const lines = rows.map((r) => {
    const grp = identicalGroups.get(r.rowId);
    const ms = matchStates.get(r.rowId) ?? "none";
    const cols = [
      r.name,
      statusLabel(r),
      grp ? `Grup ${grp}` : "",
      matchStateLabel(ms),
      ...activeAlgorithms.map((alg) =>
        formatHashDisplay(alg, r.hashes[alg], uppercase, crc32Decimal),
      ),
      String(r.size),
      formatDateTime(r.modifiedMs),
      r.extension,
      r.path,
      r.errorMessage ?? "",
    ];
    return cols.join("\t");
  });
  return lines.join("\n");
}
