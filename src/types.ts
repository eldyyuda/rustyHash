export type Algorithm =
  | "md5"
  | "sha1"
  | "sha256"
  | "sha384"
  | "sha512"
  | "crc32";

export type ThemeMode = "system" | "light" | "dark";

export type ExportFormat = "csv" | "txt" | "html" | "json" | "xml";

export type RowStatus = "queued" | "hashing" | "done" | "error";

export type MatchState = "none" | "match" | "mismatch";

export interface CommandError {
  code: string;
  message: string;
}

export interface AppSettings {
  algorithms: Algorithm[];
  recursive: boolean;
  uppercase_hashes: boolean;
  crc32_decimal: boolean;
  theme: ThemeMode;
  worker_threads: number;
  context_menu_enabled: boolean;
}

export interface FileRow {
  rowId: number;
  jobId: number;
  name: string;
  extension: string;
  path: string;
  size: number;
  modifiedMs: number | null;
  status: RowStatus;
  bytesDone: number;
  hashes: Partial<Record<Algorithm, string>>;
  durationMs: number | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export type HashEvent =
  | {
      type: "queued";
      job_id: number;
      row_id: number;
      name: string;
      extension: string;
      path: string;
      size: number;
      modified_ms: number | null;
    }
  | {
      type: "progress";
      job_id: number;
      row_id: number;
      bytes_done: number;
      size: number;
    }
  | {
      type: "done";
      job_id: number;
      row_id: number;
      hashes: Partial<Record<Algorithm, string>>;
      duration_ms: number;
      size: number;
      modified_ms: number | null;
    }
  | {
      type: "failed";
      job_id: number;
      row_id: number | null;
      name: string;
      path: string;
      code: string;
      message: string;
    }
  | {
      type: "finished";
      job_id: number;
      cancelled: boolean;
      total_files: number;
      done_files: number;
      failed_files: number;
      skipped_duplicates: number;
      truncated: boolean;
      elapsed_ms: number;
    };

export interface ExportOptions {
  algorithms: Algorithm[];
  uppercase_hashes: boolean;
  crc32_decimal: boolean;
}

export interface ExportRow {
  name: string;
  status: string;
  identical_group: number | null;
  match_state: string;
  hashes: Partial<Record<Algorithm, string>>;
  size: number;
  modified_ms: number | null;
  extension: string;
  path: string;
  duration_ms: number | null;
  error: string | null;
}

export interface TrashResult {
  row_id: number;
  ok: boolean;
  message: string | null;
}

export interface DetectedHash {
  raw: string;
  normalized: string;
  algorithm: Algorithm | null;
  valid: boolean;
  reason: string | null;
}
