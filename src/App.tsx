import {
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type {
  AppSettings,
  ExportFormat,
  ExportRow,
  FileRow,
  HashEvent,
  MatchState,
} from "./types";
import {
  ALGORITHM_META,
  buildCopyText,
  computeIdenticalGroups,
  computeMatchState,
  detectHashInput,
  formatBytes,
  formatSpeed,
  hasWeakAlgorithm,
  matchStateLabel,
  statusLabel,
  type CopyMode,
} from "./lib/hashUtils";
import {
  cancelJob,
  clearSession,
  drainPendingPaths,
  exportResults,
  formatCommandError,
  getSettings,
  openVirusTotal,
  removeRows,
  revealInExplorer,
  saveSettings,
  setContextMenu as setExplorerContextMenu,
  startHash,
  trashFiles,
} from "./lib/ipc";
import { HashTable } from "./components/HashTable";
import { SettingsModal } from "./components/SettingsModal";
import { ConfirmModal } from "./components/ConfirmModal";
import { ResultDetailsModal } from "./components/ResultDetailsModal";
import {
  IconCheck,
  IconClipboard,
  IconCopy,
  IconExport,
  IconExternal,
  IconFilePlus,
  IconFolderOpen,
  IconFolderPlus,
  IconSettings,
  IconStop,
  IconTrash,
  IconWarn,
  IconX,
} from "./components/Icons";

const DEFAULT_SETTINGS: AppSettings = {
  algorithms: ["sha256"],
  recursive: true,
  uppercase_hashes: false,
  crc32_decimal: false,
  theme: "system",
  worker_threads: 2,
  context_menu_enabled: false,
};

interface ContextMenuState {
  x: number;
  y: number;
  row: FileRow;
}

interface ToastState {
  kind: "info" | "ok" | "error";
  message: string;
}

type OpenMenu = "copy" | "export" | "actions" | null;

function handleMenuKeyNavigation(
  e: React.KeyboardEvent<HTMLDivElement>,
  onEscape: () => void,
) {
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    onEscape();
    return;
  }

  const items = Array.from(
    e.currentTarget.querySelectorAll<HTMLButtonElement>(
      '[role="menuitem"]:not([disabled])',
    ),
  );
  if (items.length === 0) return;

  const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
  if (e.key === "ArrowDown") {
    e.preventDefault();
    items[(currentIdx + 1) % items.length].focus();
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    items[(currentIdx - 1 + items.length) % items.length].focus();
  } else if (e.key === "Home") {
    e.preventDefault();
    items[0].focus();
  } else if (e.key === "End") {
    e.preventDefault();
    items[items.length - 1].focus();
  }
}

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [rows, setRows] = useState<FileRow[]>([]);
  const [hashResultVersion, setHashResultVersion] = useState(0);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [activeJobIds, setActiveJobIds] = useState<number[]>([]);
  const [compareInput, setCompareInput] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showResultDetails, setShowResultDetails] = useState(false);
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [trashConfirmRows, setTrashConfirmRows] = useState<FileRow[] | null>(null);
  const [vtConfirmRow, setVtConfirmRow] = useState<FileRow | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [speedBps, setSpeedBps] = useState(0);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const rowsRef = useRef(rows);
  const rowIndexByIdRef = useRef(new Map<number, number>());
  const totalProcessedBytesRef = useRef(0);
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  const activeJobIdsRef = useRef(activeJobIds);
  activeJobIdsRef.current = activeJobIds;
  const speedSampleRef = useRef<{ ts: number; bytes: number }>({ ts: 0, bytes: 0 });
  const pendingTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const nextErrorRowIdRef = useRef(-1);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);

  const removeRowsFromState = useCallback((shouldRemove: (row: FileRow) => boolean) => {
    const current = rowsRef.current;
    const next: FileRow[] = [];
    const indexes = rowIndexByIdRef.current;
    let removedBytes = 0;

    indexes.clear();
    for (const row of current) {
      if (shouldRemove(row)) {
        removedBytes += row.bytesDone;
        continue;
      }
      indexes.set(row.rowId, next.length);
      next.push(row);
    }

    if (next.length === current.length) return;

    rowsRef.current = next;
    totalProcessedBytesRef.current = Math.max(
      0,
      totalProcessedBytesRef.current - removedBytes,
    );
    speedSampleRef.current.bytes = Math.max(
      0,
      speedSampleRef.current.bytes - removedBytes,
    );
    setRows(next);
    setHashResultVersion((version) => version + 1);
  }, []);

  const showToast = useCallback((message: string, kind: ToastState["kind"] = "info") => {
    setToast({ kind, message });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3600);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === "system") {
      root.removeAttribute("data-theme");
    } else {
      root.setAttribute("data-theme", settings.theme);
    }
  }, [settings.theme]);

  useEffect(() => {
    const closeAll = () => {
      setOpenMenu(null);
      setContextMenu(null);
    };
    window.addEventListener("click", closeAll);
    return () => window.removeEventListener("click", closeAll);
  }, []);

  useEffect(() => {
    if (!openMenu) return;
    const first = menuRef.current?.querySelector<HTMLButtonElement>(
      '[role="menuitem"]:not([disabled])',
    );
    first?.focus();
  }, [openMenu]);

  useEffect(() => {
    if (!contextMenu) return;
    const first = contextMenuRef.current?.querySelector<HTMLButtonElement>(
      '[role="menuitem"]:not([disabled])',
    );
    first?.focus();
  }, [contextMenu]);

  const closeToolbarMenu = useCallback(() => {
    setOpenMenu(null);
    menuTriggerRef.current?.focus();
  }, []);

  const handleBatch = useCallback(
    (events: HashEvent[]) => {
      const next = rowsRef.current.slice();
      const indexById = rowIndexByIdRef.current;
      let hashResultsChanged = false;

      for (const ev of events) {
        if (ev.type === "queued") {
          if (indexById.has(ev.row_id)) continue;
          indexById.set(ev.row_id, next.length);
          next.push({
            rowId: ev.row_id,
            jobId: ev.job_id,
            name: ev.name,
            extension: ev.extension,
            path: ev.path,
            size: ev.size,
            modifiedMs: ev.modified_ms,
            status: "queued",
            bytesDone: 0,
            hashes: {},
            durationMs: null,
            errorCode: null,
            errorMessage: null,
          });
        } else if (ev.type === "progress") {
          const idx = indexById.get(ev.row_id);
          if (idx === undefined) continue;
          totalProcessedBytesRef.current += Math.max(
            0,
            ev.bytes_done - next[idx].bytesDone,
          );
          next[idx] = {
            ...next[idx],
            status: "hashing",
            bytesDone: ev.bytes_done,
            size: ev.size,
          };
        } else if (ev.type === "done") {
          const idx = indexById.get(ev.row_id);
          if (idx === undefined) continue;
          totalProcessedBytesRef.current += Math.max(
            0,
            ev.size - next[idx].bytesDone,
          );
          next[idx] = {
            ...next[idx],
            status: "done",
            bytesDone: ev.size,
            size: ev.size,
            modifiedMs: ev.modified_ms,
            hashes: ev.hashes,
            durationMs: ev.duration_ms,
            errorCode: null,
            errorMessage: null,
          };
          hashResultsChanged = true;
        } else if (ev.type === "failed") {
          if (ev.row_id !== null) {
            const idx = indexById.get(ev.row_id);
            if (idx !== undefined) {
              next[idx] = {
                ...next[idx],
                status: "error",
                errorCode: ev.code,
                errorMessage: ev.message,
              };
              continue;
            }
          }
          // Error scan tidak memiliki row_id dari backend.
          const errRowId = nextErrorRowIdRef.current;
          nextErrorRowIdRef.current -= 1;
          indexById.set(errRowId, next.length);
          next.push({
            rowId: errRowId,
            jobId: ev.job_id,
            name: ev.name,
            extension: "",
            path: ev.path,
            size: 0,
            modifiedMs: null,
            status: "error",
            bytesDone: 0,
            hashes: {},
            durationMs: null,
            errorCode: ev.code,
            errorMessage: ev.message,
          });
        }
      }

      rowsRef.current = next;
      startTransition(() => {
        setRows(next);
        if (hashResultsChanged) {
          setHashResultVersion((version) => version + 1);
        }
      });

      const now = performance.now();
      const totalDoneBytes = totalProcessedBytesRef.current;
      const prevSample = speedSampleRef.current;
      if (prevSample.ts > 0 && now > prevSample.ts) {
        const dt = (now - prevSample.ts) / 1000;
        const db = totalDoneBytes - prevSample.bytes;
        if (db > 0 && dt >= 0.08) {
          setSpeedBps(db / dt);
          speedSampleRef.current = { ts: now, bytes: totalDoneBytes };
        }
      } else {
        speedSampleRef.current = { ts: now, bytes: totalDoneBytes };
      }

      for (const ev of events) {
        if (ev.type === "finished") {
          setActiveJobIds((prev) => prev.filter((id) => id !== ev.job_id));
          setSpeedBps(0);
          speedSampleRef.current = { ts: 0, bytes: 0 };

          if (ev.cancelled) {
            showToast("Proses dihentikan.", "info");
          } else if (ev.truncated) {
            showToast(
              `Batas 50.000 file tercapai. ${ev.done_files} selesai, ${ev.failed_files} gagal.`,
              "error",
            );
          } else if (ev.skipped_duplicates > 0) {
            showToast(
              `Selesai: ${ev.done_files} file (${ev.skipped_duplicates} duplikat dilewati).`,
              "ok",
            );
          }
        }
      }
    },
    [showToast],
  );

  const enqueuePaths = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      const cfg = settingsRef.current;
      try {
        const jobId = await startHash(
          paths,
          cfg.algorithms,
          cfg.recursive,
          handleBatch,
        );
        setActiveJobIds((prev) => [...prev, jobId]);
      } catch (err) {
        showToast(formatCommandError(err), "error");
      }
    },
    [handleBatch, showToast],
  );

  // Debounce penggabungan argumen peluncuran massal dari Windows Explorer.
  useEffect(() => {
    let unlistenIncoming: (() => void) | undefined;
    let unlistenDrag: (() => void) | undefined;

    const scheduleDrain = () => {
      if (pendingTimerRef.current !== null) {
        window.clearTimeout(pendingTimerRef.current);
      }
      pendingTimerRef.current = window.setTimeout(async () => {
        pendingTimerRef.current = null;
        try {
          const incoming = await drainPendingPaths();
          if (incoming.length > 0) {
            await enqueuePaths(incoming);
          }
        } catch (err) {
          showToast(formatCommandError(err), "error");
        }
      }, 250);
    };

    void (async () => {
      try {
        const loaded = await getSettings();
        setSettings(loaded);
      } catch (err) {
        showToast(formatCommandError(err), "error");
      }

      scheduleDrain();

      unlistenIncoming = await listen("hashdesk://incoming-paths", () => {
        scheduleDrain();
      });

      unlistenDrag = await getCurrentWebview().onDragDropEvent((event) => {
        if (event.payload.type === "enter" || event.payload.type === "over") {
          setIsDragging(true);
        } else if (event.payload.type === "leave") {
          setIsDragging(false);
        } else if (event.payload.type === "drop") {
          setIsDragging(false);
          const droppedPaths = event.payload.paths;
          if (droppedPaths && droppedPaths.length > 0) {
            void enqueuePaths(droppedPaths);
          }
        }
      });
    })();

    return () => {
      if (pendingTimerRef.current !== null) {
        window.clearTimeout(pendingTimerRef.current);
      }
      unlistenIncoming?.();
      unlistenDrag?.();
    };
  }, [enqueuePaths, showToast]);

  const detectedHash = useMemo(() => detectHashInput(compareInput), [compareInput]);

  // Hasil hash berubah lebih jarang daripada progres baris.
  const identicalGroups = useMemo(
    () => computeIdenticalGroups(rows, settings.algorithms),
    [hashResultVersion, settings.algorithms],
  );

  const matchStates = useMemo(() => {
    const map = new Map<number, MatchState>();
    if (!detectedHash.valid) return map;
    for (const row of rows) {
      map.set(row.rowId, computeMatchState(row, detectedHash));
    }
    return map;
  }, [hashResultVersion, detectedHash]);

  const stats = useMemo(() => {
    let totalBytes = 0;
    let doneBytes = 0;
    let doneCount = 0;
    let errorCount = 0;
    let matchCount = 0;
    const uniqueGroups = new Set<number>();

    for (const r of rows) {
      totalBytes += r.size;
      doneBytes += r.status === "done" ? r.size : r.bytesDone;
      if (r.status === "done") doneCount += 1;
      if (r.status === "error") errorCount += 1;
      const g = identicalGroups.get(r.rowId);
      if (g) uniqueGroups.add(g);
      if (matchStates.get(r.rowId) === "match") matchCount += 1;
    }

    const progressPct =
      totalBytes > 0
        ? Math.min(100, Math.round((doneBytes / totalBytes) * 100))
        : rows.length > 0
          ? Math.round(((doneCount + errorCount) / rows.length) * 100)
          : 0;

    return {
      totalFiles: rows.length,
      totalBytes,
      doneCount,
      errorCount,
      matchCount,
      groupCount: uniqueGroups.size,
      progressPct,
    };
  }, [rows, identicalGroups, matchStates]);

  const selectedRows = useMemo(
    () => rows.filter((r) => selectedIds.has(r.rowId)),
    [rows, selectedIds],
  );

  const primarySelectedRow = selectedRows[0] ?? null;
  const isRunning = activeJobIds.length > 0;

  const handleCloseResultDetails = useCallback(() => {
    setShowResultDetails(false);
    requestAnimationFrame(() => menuTriggerRef.current?.focus());
  }, []);

  const handleAddFiles = useCallback(async () => {
    try {
      const picked = await open({
        multiple: true,
        directory: false,
        title: "Pilih file untuk dihitung hash-nya",
      });
      if (!picked) return;
      const paths = Array.isArray(picked) ? picked : [picked];
      await enqueuePaths(paths);
    } catch (err) {
      showToast(formatCommandError(err), "error");
    }
  }, [enqueuePaths, showToast]);

  const handleAddFolder = useCallback(async () => {
    try {
      const picked = await open({
        multiple: false,
        directory: true,
        title: "Pilih folder untuk dihitung hash-nya",
      });
      if (!picked || Array.isArray(picked)) return;
      await enqueuePaths([picked]);
    } catch (err) {
      showToast(formatCommandError(err), "error");
    }
  }, [enqueuePaths, showToast]);

  const handleStop = useCallback(async () => {
    try {
      await cancelJob(0);
    } catch (err) {
      showToast(formatCommandError(err), "error");
    }
  }, [showToast]);

  const handleClear = useCallback(async () => {
    try {
      await clearSession();
      rowsRef.current = [];
      rowIndexByIdRef.current.clear();
      totalProcessedBytesRef.current = 0;
      setRows([]);
      setHashResultVersion((version) => version + 1);
      setSelectedIds(new Set());
      setActiveJobIds([]);
      setSpeedBps(0);
      speedSampleRef.current = { ts: 0, bytes: 0 };
    } catch (err) {
      showToast(formatCommandError(err), "error");
    }
  }, [showToast]);

  const handleRemoveSelected = useCallback(async () => {
    const ids = Array.from(selectedIdsRef.current);
    if (ids.length === 0) return;
    const realIds = ids.filter((id) => id > 0);
    try {
      if (realIds.length > 0) {
        await removeRows(realIds);
      }
      removeRowsFromState((row) => selectedIdsRef.current.has(row.rowId));
      setSelectedIds(new Set());
      showToast(`${ids.length} baris dihapus dari daftar (file di disk tetap aman).`, "info");
    } catch (err) {
      showToast(formatCommandError(err), "error");
    }
  }, [removeRowsFromState, showToast]);

  const handleCopy = useCallback(
    async (mode: CopyMode, targetRows?: FileRow[]) => {
      const source =
        targetRows ??
        (selectedIdsRef.current.size > 0
          ? rowsRef.current.filter((r) => selectedIdsRef.current.has(r.rowId))
          : rowsRef.current);

      if (source.length === 0) {
        showToast("Tidak ada baris untuk disalin.", "info");
        return;
      }

      const text = buildCopyText(
        source,
        mode,
        settingsRef.current.algorithms,
        identicalGroups,
        matchStates,
        settingsRef.current.uppercase_hashes,
        settingsRef.current.crc32_decimal,
      );

      if (!text) {
        showToast("Nilai hash belum tersedia untuk baris yang dipilih.", "info");
        return;
      }

      try {
        await writeText(text);
        showToast(`Disalin (${source.length} baris).`, "ok");
      } catch (err) {
        showToast(formatCommandError(err), "error");
      }
    },
    [identicalGroups, matchStates, showToast],
  );

  const handleExport = useCallback(
    async (format: ExportFormat) => {
      const selected = selectedIdsRef.current;
      const sourceRows =
        selected.size > 0
          ? rowsRef.current.filter((row) => selected.has(row.rowId))
          : rowsRef.current;

      if (sourceRows.length === 0) {
        showToast("Tidak ada data untuk diekspor.", "info");
        return;
      }

      const extLabel: Record<ExportFormat, string> = {
        csv: "CSV",
        txt: "Teks",
        html: "HTML",
        json: "JSON",
        xml: "XML",
      };

      try {
        const destination = await save({
          title: `Ekspor hasil sebagai ${extLabel[format]}`,
          defaultPath: `hashdesk-laporan.${format}`,
          filters: [{ name: extLabel[format], extensions: [format] }],
        });
        if (!destination) return;

        const exportRows: ExportRow[] = sourceRows.map((r) => ({
          name: r.name,
          status: statusLabel(r),
          identical_group: identicalGroups.get(r.rowId) ?? null,
          match_state: matchStateLabel(matchStates.get(r.rowId) ?? "none"),
          hashes: r.hashes,
          size: r.size,
          modified_ms: r.modifiedMs,
          extension: r.extension,
          path: r.path,
          duration_ms: r.durationMs,
          error: r.errorMessage,
        }));

        const count = await exportResults(exportRows, format, destination, {
          algorithms: settingsRef.current.algorithms,
          uppercase_hashes: settingsRef.current.uppercase_hashes,
          crc32_decimal: settingsRef.current.crc32_decimal,
        });
        showToast(`${count} file berhasil diekspor ke ${format.toUpperCase()}.`, "ok");
      } catch (err) {
        showToast(formatCommandError(err), "error");
      }
    },
    [identicalGroups, matchStates, showToast],
  );

  const handlePasteClipboardCompare = useCallback(async () => {
    try {
      const clip = await readText();
      if (!clip || !clip.trim()) {
        showToast("Clipboard kosong.", "info");
        return;
      }
      setCompareInput(clip.trim());
    } catch (err) {
      showToast(formatCommandError(err), "error");
    }
  }, [showToast]);

  const handleSaveSettings = useCallback(
    async (next: AppSettings) => {
      const saved = await saveSettings(next);
      setSettings(saved);
      showToast("Pengaturan disimpan.", "ok");
    },
    [showToast],
  );

  const handleToggleContextMenu = useCallback(async (enabled: boolean) => {
    const actual = await setExplorerContextMenu(enabled);
    setSettings((prev) => ({ ...prev, context_menu_enabled: actual }));
    return actual;
  }, []);

  const handleConfirmTrash = useCallback(async () => {
    if (!trashConfirmRows || trashConfirmRows.length === 0) return;
    const targets = trashConfirmRows.filter((r) => r.rowId > 0);
    setTrashConfirmRows(null);

    if (targets.length === 0) return;
    try {
      const results = await trashFiles(
        0,
        targets.map((r) => r.rowId),
      );
      const removedIds = new Set(results.filter((r) => r.ok).map((r) => r.row_id));
      const failed = results.filter((r) => !r.ok);

      if (removedIds.size > 0) {
        removeRowsFromState((row) => removedIds.has(row.rowId));
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (const id of removedIds) next.delete(id);
          return next;
        });
      }

      if (failed.length > 0) {
        showToast(
          `${removedIds.size} dipindahkan, ${failed.length} gagal: ${failed[0].message ?? ""}`,
          "error",
        );
      } else {
        showToast(`${removedIds.size} file dipindahkan ke Recycle Bin.`, "ok");
      }
    } catch (err) {
      showToast(formatCommandError(err), "error");
    }
  }, [removeRowsFromState, showToast, trashConfirmRows]);

  const handleConfirmVirusTotal = useCallback(async () => {
    if (!vtConfirmRow) return;
    const target = vtConfirmRow;
    setVtConfirmRow(null);
    try {
      await openVirusTotal(target.rowId);
    } catch (err) {
      showToast(formatCommandError(err), "error");
    }
  }, [showToast, vtConfirmRow]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (showSettings || showResultDetails || trashConfirmRows || vtConfirmRow) return;

      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") {
        e.preventDefault();
        void handleAddFiles();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleExport("csv");
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && !inInput) {
        if (window.getSelection()?.toString()) return;
        e.preventDefault();
        void handleCopy("full_row");
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" && !inInput) {
        if (rowsRef.current.length === 0) return;
        e.preventDefault();
        setSelectedIds(new Set(rowsRef.current.map((r) => r.rowId)));
      } else if (e.key === "Delete" && !inInput) {
        e.preventDefault();
        void handleRemoveSelected();
      } else if (e.key === "Escape") {
        if (openMenu || contextMenu) {
          setOpenMenu(null);
          setContextMenu(null);
          menuTriggerRef.current?.focus();
        } else if (activeJobIdsRef.current.length > 0) {
          e.preventDefault();
          void handleStop();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    contextMenu,
    handleAddFiles,
    handleCopy,
    handleExport,
    handleRemoveSelected,
    handleStop,
    openMenu,
    showResultDetails,
    showSettings,
    trashConfirmRows,
    vtConfirmRow,
  ]);

  const activeWeak = hasWeakAlgorithm(settings.algorithms);

  return (
    <div className="app-shell">
      <header className="toolbar" role="toolbar" aria-label="Aksi utama">
        <div className="toolbar-group">
          <h1 className="brand-mark">
            <span className="brand-hash" aria-hidden="true">#</span>
            <span>HashDesk</span>
          </h1>
          <div className="toolbar-sep" aria-hidden="true" />
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleAddFiles()}
            title="Tambah file (Ctrl+O)"
          >
            <IconFilePlus />
            <span>Tambah File</span>
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void handleAddFolder()}
            title="Tambah folder"
          >
            <IconFolderPlus />
            <span>Tambah Folder</span>
          </button>
          <div className="toolbar-sep" aria-hidden="true" />
          <button
            type="button"
            className="btn"
            onClick={() => void handleStop()}
            disabled={!isRunning}
            title="Hentikan proses (Esc)"
          >
            <IconStop />
            <span>Stop</span>
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void handleClear()}
            disabled={rows.length === 0 && !isRunning}
            title="Bersihkan daftar"
          >
            <IconTrash />
            <span>Bersihkan</span>
          </button>
        </div>

        <div className="toolbar-group">
          <div className="menu-anchor">
            <button
              type="button"
              className="btn"
              disabled={selectedRows.length === 0}
              aria-haspopup="menu"
              aria-expanded={openMenu === "actions"}
              onClick={(e) => {
                e.stopPropagation();
                menuTriggerRef.current = e.currentTarget;
                setContextMenu(null);
                setOpenMenu(openMenu === "actions" ? null : "actions");
              }}
              title="Aksi untuk baris terpilih"
            >
              <span>Aksi baris</span>
            </button>
            {openMenu === "actions" ? (
              <div
                ref={menuRef}
                className="dropdown-menu dropdown-menu-right"
                role="menu"
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => handleMenuKeyNavigation(e, closeToolbarMenu)}
              >
                <button
                  type="button"
                  className="menu-item"
                  role="menuitem"
                  onClick={() => {
                    setOpenMenu(null);
                    setShowResultDetails(true);
                  }}
                >
                  <span>Lihat detail hasil</span>
                </button>
                <button
                  type="button"
                  className="menu-item"
                  role="menuitem"
                  disabled={!primarySelectedRow || primarySelectedRow.rowId < 0}
                  onClick={() => {
                    const target = primarySelectedRow;
                    setOpenMenu(null);
                    if (!target) return;
                    void revealInExplorer(target.rowId).catch((err) =>
                      showToast(formatCommandError(err), "error"),
                    );
                  }}
                >
                  <IconFolderOpen size={12} />
                  <span>Buka lokasi folder</span>
                </button>
                <button
                  type="button"
                  className="menu-item"
                  role="menuitem"
                  disabled={
                    !primarySelectedRow ||
                    !primarySelectedRow.hashes.sha256 ||
                    primarySelectedRow.rowId < 0
                  }
                  onClick={() => {
                    const target = primarySelectedRow;
                    setOpenMenu(null);
                    if (target) setVtConfirmRow(target);
                  }}
                >
                  <IconExternal size={12} />
                  <span>Cek hash di VirusTotal...</span>
                </button>
                <div className="menu-sep" />
                <button
                  type="button"
                  className="menu-item"
                  role="menuitem"
                  onClick={() => {
                    setOpenMenu(null);
                    void handleRemoveSelected();
                  }}
                >
                  <IconX size={12} />
                  <span>Hapus dari daftar</span>
                </button>
                <button
                  type="button"
                  className="menu-item menu-item-danger"
                  role="menuitem"
                  disabled={selectedRows.every((r) => r.rowId < 0)}
                  onClick={() => {
                    setOpenMenu(null);
                    setTrashConfirmRows(selectedRows);
                  }}
                >
                  <IconTrash size={12} />
                  <span>Pindahkan ke Recycle Bin...</span>
                </button>
              </div>
            ) : null}
          </div>

          <div className="menu-anchor">
            <button
              type="button"
              className="btn"
              disabled={rows.length === 0}
              aria-haspopup="menu"
              aria-expanded={openMenu === "copy"}
              onClick={(e) => {
                e.stopPropagation();
                menuTriggerRef.current = e.currentTarget;
                setContextMenu(null);
                setOpenMenu(openMenu === "copy" ? null : "copy");
              }}
              title="Salin hasil (Ctrl+C)"
            >
              <IconCopy />
              <span>Salin</span>
            </button>
            {openMenu === "copy" ? (
              <div
                ref={menuRef}
                className="dropdown-menu dropdown-menu-right"
                role="menu"
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => handleMenuKeyNavigation(e, closeToolbarMenu)}
              >
                <button
                  type="button"
                  className="menu-item"
                  role="menuitem"
                  onClick={() => {
                    setOpenMenu(null);
                    void handleCopy("full_row");
                  }}
                >
                  Salin seluruh baris (TSV)
                </button>
                <button
                  type="button"
                  className="menu-item"
                  role="menuitem"
                  onClick={() => {
                    setOpenMenu(null);
                    void handleCopy("path");
                  }}
                >
                  Salin path file
                </button>
                <div className="menu-sep" />
                {settings.algorithms.map((alg) => (
                  <button
                    key={alg}
                    type="button"
                    className="menu-item"
                    role="menuitem"
                    onClick={() => {
                      setOpenMenu(null);
                      void handleCopy(alg);
                    }}
                  >
                    Salin {ALGORITHM_META[alg].label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <div className="menu-anchor">
            <button
              type="button"
              className="btn"
              disabled={rows.length === 0}
              aria-haspopup="menu"
              aria-expanded={openMenu === "export"}
              onClick={(e) => {
                e.stopPropagation();
                menuTriggerRef.current = e.currentTarget;
                setContextMenu(null);
                setOpenMenu(openMenu === "export" ? null : "export");
              }}
              title="Ekspor baris terpilih, atau semua baris jika tidak ada pilihan (Ctrl+S)"
            >
              <IconExport />
              <span>Ekspor</span>
            </button>
            {openMenu === "export" ? (
              <div
                ref={menuRef}
                className="dropdown-menu dropdown-menu-right"
                role="menu"
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => handleMenuKeyNavigation(e, closeToolbarMenu)}
              >
                {(
                  [
                    ["csv", "Ekspor CSV (.csv)"],
                    ["txt", "Ekspor Teks (.txt)"],
                    ["html", "Ekspor HTML (.html)"],
                    ["json", "Ekspor JSON (.json)"],
                    ["xml", "Ekspor XML (.xml)"],
                  ] as const
                ).map(([fmt, label]) => (
                  <button
                    key={fmt}
                    type="button"
                    className="menu-item"
                    role="menuitem"
                    onClick={() => {
                      setOpenMenu(null);
                      void handleExport(fmt);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <button
            type="button"
            className="btn"
            onClick={() => setShowSettings(true)}
            title="Pengaturan"
          >
            <IconSettings />
            <span>Pengaturan</span>
          </button>
        </div>
      </header>

      <section className="compare-bar" aria-label="Bandingkan hash">
        <label htmlFor="compare-hash-input" className="compare-label">
          Bandingkan hash
        </label>
        <input
          id="compare-hash-input"
          type="text"
          className="compare-input"
          placeholder="Tempel hash CRC32, MD5, SHA-1, SHA-256, SHA-384, atau SHA-512"
          value={compareInput}
          onChange={(e) => setCompareInput(e.target.value)}
          spellCheck={false}
          autoComplete="off"
        />
        <button
          type="button"
          className="btn"
          onClick={() => void handlePasteClipboardCompare()}
          title="Ambil hash dari clipboard"
        >
          <IconClipboard />
          <span>Tempel dari clipboard</span>
        </button>
        {compareInput ? (
          <button
            type="button"
            className="btn-icon"
            onClick={() => setCompareInput("")}
            aria-label="Hapus input pembanding"
          >
            <IconX />
          </button>
        ) : null}
        {detectedHash.normalized ? (
          detectedHash.valid && detectedHash.algorithm ? (
            <span className={`compare-status ${stats.matchCount > 0 ? "ok-text" : "muted-text"}`}>
              <IconCheck size={12} />
              <span>
                {ALGORITHM_META[detectedHash.algorithm].label}:{" "}
                {stats.matchCount > 0
                  ? `${stats.matchCount} cocok`
                  : "belum ada yang cocok"}
              </span>
            </span>
          ) : (
            <span className="compare-status danger-text">
              <IconWarn size={12} />
              <span>{detectedHash.reason}</span>
            </span>
          )
        ) : null}
      </section>

      <main className="workspace">
        {rows.length === 0 ? (
          isRunning ? (
            <div className="empty-state" role="status" aria-live="polite">
              <h2 className="empty-title">Memindai file dan folder...</h2>
              <p className="empty-subtitle">
                Menunggu daftar file sebelum hashing dimulai. Tekan Esc atau Stop untuk membatalkan.
              </p>
            </div>
          ) : (
            <div className="empty-state">
              <h2 className="empty-title">Seret file ke sini</h2>
              <p className="empty-subtitle">
                Semua hash dihitung lokal di komputer Anda tanpa mengunggah file.
              </p>
              <div className="empty-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void handleAddFiles()}
                >
                  <IconFilePlus />
                  <span>Tambah File</span>
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void handleAddFolder()}
                >
                  <IconFolderPlus />
                  <span>Tambah Folder</span>
                </button>
              </div>
              <p className="shortcut-hint">
                Pintasan: Ctrl+O tambah file, Ctrl+C salin, Ctrl+S ekspor CSV, Delete hapus dari daftar, Esc hentikan.
              </p>
            </div>
          )
        ) : (
          <HashTable
            rows={rows}
            activeAlgorithms={settings.algorithms}
            identicalGroups={identicalGroups}
            matchStates={matchStates}
            selectedIds={selectedIds}
            uppercaseHashes={settings.uppercase_hashes}
            crc32Decimal={settings.crc32_decimal}
            onSelectRows={(ids) => setSelectedIds(ids)}
            onOpenRowMenu={(coords, row) => {
              setOpenMenu(null);
              const menuW = 228;
              const menuH = 264;
              const x = Math.min(coords.x, window.innerWidth - menuW);
              const y = Math.min(coords.y, window.innerHeight - menuH);
              setContextMenu({ x: Math.max(8, x), y: Math.max(8, y), row });
            }}
          />
        )}

        {isDragging ? (
          <div className="drop-overlay" aria-live="polite">
            Lepaskan file atau folder untuk menghitung hash
          </div>
        ) : null}
      </main>

      <footer className="status-bar" aria-live="polite">
        <div className="status-items">
          <span>{stats.totalFiles} file</span>
          <span>{formatBytes(stats.totalBytes)}</span>
          {selectedIds.size > 0 ? <span>{selectedIds.size} dipilih</span> : null}
          {stats.groupCount > 0 ? <span>{stats.groupCount} grup identik</span> : null}
          {stats.errorCount > 0 ? (
            <span className="danger-text">{stats.errorCount} error</span>
          ) : null}
          {activeWeak ? (
            <span
              className="weak-badge"
              title="MD5, SHA-1, dan CRC32 tidak aman untuk menjamin keaslian file."
            >
              <IconWarn size={12} />
              <span>Algoritma non-aman aktif (kompatibilitas)</span>
            </span>
          ) : null}
        </div>

        <div className="status-progress">
          {isRunning ? (
            <>
              <span className="mono-text">{formatSpeed(speedBps)}</span>
              <div className="status-progress-track">
                <div
                  className="status-progress-fill"
                  style={{ width: `${stats.progressPct}%` }}
                />
              </div>
              <span className="mono-text">{stats.progressPct}%</span>
            </>
          ) : rows.length > 0 ? (
            <span>
              {stats.doneCount}/{stats.totalFiles} selesai
            </span>
          ) : (
            <span>Siap</span>
          )}
        </div>
      </footer>

      {contextMenu ? (
        <div
          ref={contextMenuRef}
          className="context-menu"
          role="menu"
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) =>
            handleMenuKeyNavigation(e, () => setContextMenu(null))
          }
        >
          {settings.algorithms.map((alg) => (
            <button
              key={alg}
              type="button"
              className="menu-item"
              role="menuitem"
              disabled={!contextMenu.row.hashes[alg]}
              onClick={() => {
                setContextMenu(null);
                void handleCopy(alg);
              }}
            >
              <IconCopy size={12} />
              <span>Salin {ALGORITHM_META[alg].label}</span>
            </button>
          ))}
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              setContextMenu(null);
              void handleCopy("path");
            }}
          >
            <IconCopy size={12} />
            <span>Salin path</span>
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              setContextMenu(null);
              void handleCopy("full_row");
            }}
          >
            <IconCopy size={12} />
            <span>Salin seluruh baris</span>
          </button>
          <div className="menu-sep" />
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            disabled={contextMenu.row.rowId < 0}
            onClick={() => {
              const id = contextMenu.row.rowId;
              setContextMenu(null);
              void revealInExplorer(id).catch((err) =>
                showToast(formatCommandError(err), "error"),
              );
            }}
          >
            <IconFolderOpen size={12} />
            <span>Buka lokasi folder</span>
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            disabled={!contextMenu.row.hashes.sha256 || contextMenu.row.rowId < 0}
            onClick={() => {
              const target = contextMenu.row;
              setContextMenu(null);
              setVtConfirmRow(target);
            }}
          >
            <IconExternal size={12} />
            <span>Cek hash di VirusTotal...</span>
          </button>
          <div className="menu-sep" />
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              setContextMenu(null);
              void handleRemoveSelected();
            }}
          >
            <IconX size={12} />
            <span>Hapus dari daftar (Delete)</span>
          </button>
          <button
            type="button"
            className="menu-item menu-item-danger"
            role="menuitem"
            disabled={selectedRows.every((r) => r.rowId < 0)}
            onClick={() => {
              const targets =
                selectedRows.length > 0 ? selectedRows : [contextMenu.row];
              setContextMenu(null);
              setTrashConfirmRows(targets);
            }}
          >
            <IconTrash size={12} />
            <span>Pindahkan ke Recycle Bin...</span>
          </button>
        </div>
      ) : null}

      {showSettings ? (
        <SettingsModal
          settings={settings}
          onSave={handleSaveSettings}
          onToggleContextMenu={handleToggleContextMenu}
          onClose={() => setShowSettings(false)}
        />
      ) : null}

      {showResultDetails ? (
        <ResultDetailsModal
          rows={selectedRows}
          activeAlgorithms={settings.algorithms}
          identicalGroups={identicalGroups}
          matchStates={matchStates}
          uppercaseHashes={settings.uppercase_hashes}
          crc32Decimal={settings.crc32_decimal}
          onClose={handleCloseResultDetails}
        />
      ) : null}

      {trashConfirmRows ? (
        <ConfirmModal
          title="Pindahkan ke Recycle Bin?"
          description={`Sebanyak ${trashConfirmRows.length} file akan dipindahkan ke Recycle Bin Windows. Anda masih bisa memulihkannya dari Recycle Bin.`}
          items={trashConfirmRows.map((r) => r.path)}
          confirmLabel="Pindahkan ke Recycle Bin"
          danger
          onConfirm={() => void handleConfirmTrash()}
          onCancel={() => setTrashConfirmRows(null)}
        />
      ) : null}

      {vtConfirmRow ? (
        <ConfirmModal
          title="Buka hash di VirusTotal?"
          description="HashDesk tidak mengunggah file Anda, tetapi hash SHA-256 file ini akan dikirim ke situs pihak ketiga (virustotal.com) melalui browser Anda."
          items={[vtConfirmRow.name, vtConfirmRow.hashes.sha256 ?? ""]}
          confirmLabel="Buka VirusTotal"
          onConfirm={() => void handleConfirmVirusTotal()}
          onCancel={() => setVtConfirmRow(null)}
        />
      ) : null}

      {toast ? (
        <div
          className={`toast ${
            toast.kind === "error"
              ? "toast-error"
              : toast.kind === "ok"
                ? "toast-ok"
                : ""
          }`}
          role="status"
          aria-live="polite"
        >
          <span>{toast.message}</span>
        </div>
      ) : null}
    </div>
  );
}
