import { Channel, invoke } from "@tauri-apps/api/core";
import type {
  Algorithm,
  AppSettings,
  CommandError,
  ExportFormat,
  ExportOptions,
  ExportRow,
  HashEvent,
  TrashResult,
} from "../types";

export function formatCommandError(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) {
    const msg = (err as CommandError).message;
    if (typeof msg === "string" && msg.length > 0) return msg;
  }
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  return "Terjadi kesalahan yang tidak diketahui.";
}

export async function startHash(
  paths: string[],
  algorithms: Algorithm[],
  recursive: boolean,
  onBatch: (events: HashEvent[]) => void,
): Promise<number> {
  const channel = new Channel<HashEvent[]>();
  channel.onmessage = onBatch;
  return invoke<number>("start_hash", {
    paths,
    algorithms,
    recursive,
    channel,
  });
}

export async function cancelJob(jobId: number): Promise<void> {
  await invoke("cancel_job", { jobId });
}

export async function clearSession(): Promise<void> {
  await invoke("clear_session");
}

export async function removeRows(rowIds: number[]): Promise<number> {
  return invoke<number>("remove_rows", { rowIds });
}

export async function exportResults(
  rows: ExportRow[],
  format: ExportFormat,
  destination: string,
  options: ExportOptions,
): Promise<number> {
  return invoke<number>("export_results", {
    rows,
    format,
    destination,
    options,
  });
}

export async function setContextMenu(enabled: boolean): Promise<boolean> {
  return invoke<boolean>("set_context_menu", { enabled });
}

export async function getContextMenuStatus(): Promise<boolean> {
  return invoke<boolean>("get_context_menu_status");
}

export async function trashFiles(
  jobId: number,
  rowIds: number[],
): Promise<TrashResult[]> {
  return invoke<TrashResult[]>("trash_files", { jobId, rowIds });
}

export async function revealInExplorer(rowId: number): Promise<void> {
  await invoke("reveal_in_explorer", { rowId });
}

export async function openVirusTotal(rowId: number): Promise<void> {
  await invoke("open_virustotal", { rowId });
}

export async function getSettings(): Promise<AppSettings> {
  return invoke<AppSettings>("get_settings");
}

export async function saveSettings(settings: AppSettings): Promise<AppSettings> {
  return invoke<AppSettings>("save_settings", { settings });
}

export async function drainPendingPaths(): Promise<string[]> {
  return invoke<string[]>("drain_pending_paths");
}
