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

type LoadingAction =
  | "addFiles"
  | "addFolder"
  | "startHash"
  | "stop"
  | "clear"
  | "remove"
  | "copy"
  | "export"
  | "paste"
  | "reveal"
  | "trash"
  | "saveSettings"
  | "explorerMenu";

const LOADING_ACTION_LABELS: { action: LoadingAction; label: string }[] = [
  { action: "addFiles", label: "Adding files…" },
  { action: "addFolder", label: "Adding folder…" },
  { action: "startHash", label: "Starting hashing…" },
  { action: "stop", label: "Stopping…" },
  { action: "clear", label: "Clearing list…" },
  { action: "remove", label: "Removing rows…" },
  { action: "copy", label: "Copying to clipboard…" },
  { action: "export", label: "Exporting results…" },
  { action: "paste", label: "Reading clipboard…" },
  { action: "reveal", label: "Opening file location…" },
  { action: "trash", label: "Moving files to the Recycle Bin…" },
  { action: "saveSettings", label: "Saving settings…" },
  { action: "explorerMenu", label: "Updating Explorer menu…" },
];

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
  const [toast, setToast] = useState<ToastState | null>(null);
  const [speedBps, setSpeedBps] = useState(0);
  const [loadingActions, setLoadingActions] = useState<
    Partial<Record<LoadingAction, number>>
  >({});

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
  const detailReturnFocusRef = useRef<HTMLElement | null>(null);

  const withLoadingAction = useCallback(
    async <T,>(action: LoadingAction, operation: () => Promise<T>): Promise<T> => {
      setLoadingActions((prev) => ({
        ...prev,
        [action]: (prev[action] ?? 0) + 1,
      }));
      try {
        return await operation();
      } finally {
        setLoadingActions((prev) => {
          const next = { ...prev };
          const remaining = (next[action] ?? 0) - 1;
          if (remaining > 0) {
            next[action] = remaining;
          } else {
            delete next[action];
          }
          return next;
        });
      }
    },
    [],
  );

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
            showToast("Process stopped.", "info");
          } else if (ev.truncated) {
            showToast(
              `The 50,000-file limit was reached. ${ev.done_files.toLocaleString("en-US")} completed, ${ev.failed_files.toLocaleString("en-US")} failed.`,
              "error",
            );
          } else if (ev.skipped_duplicates > 0) {
            showToast(
              `Completed ${ev.done_files.toLocaleString("en-US")} ${ev.done_files === 1 ? "file" : "files"}. Skipped ${ev.skipped_duplicates.toLocaleString("en-US")} ${ev.skipped_duplicates === 1 ? "duplicate" : "duplicates"}.`,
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
        const jobId = await withLoadingAction(
          "startHash",
          () => startHash(
            paths,
            cfg.algorithms,
            cfg.recursive,
            handleBatch,
          ),
        );
        setActiveJobIds((prev) => [...prev, jobId]);
      } catch (err) {
        showToast(formatCommandError(err), "error");
      }
    },
    [handleBatch, showToast, withLoadingAction],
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

      unlistenIncoming = await listen("rustyHash://incoming-paths", () => {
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
    requestAnimationFrame(() => {
      const target = detailReturnFocusRef.current;
      detailReturnFocusRef.current = null;
      if (target?.isConnected) {
        target.focus();
      } else {
        menuTriggerRef.current?.focus();
      }
    });
  }, []);

  const handleOpenResultDetails = useCallback((trigger?: HTMLElement) => {
    if (trigger) detailReturnFocusRef.current = trigger;
    setOpenMenu(null);
    setContextMenu(null);
    setShowResultDetails(true);
  }, []);

  const handleAddFiles = useCallback(async () => {
    if (loadingActions.addFiles) return;
    await withLoadingAction("addFiles", async () => {
      try {
        const picked = await open({
          multiple: true,
          directory: false,
          title: "Select files to calculate hashes",
        });
        if (!picked) return;
        const paths = Array.isArray(picked) ? picked : [picked];
        await enqueuePaths(paths);
      } catch (err) {
        showToast(formatCommandError(err), "error");
      }
    });
  }, [enqueuePaths, loadingActions.addFiles, showToast, withLoadingAction]);

  const handleAddFolder = useCallback(async () => {
    if (loadingActions.addFolder) return;
    await withLoadingAction("addFolder", async () => {
      try {
        const picked = await open({
          multiple: false,
          directory: true,
          title: "Select a folder to calculate hashes",
        });
        if (!picked || Array.isArray(picked)) return;
        await enqueuePaths([picked]);
      } catch (err) {
        showToast(formatCommandError(err), "error");
      }
    });
  }, [enqueuePaths, loadingActions.addFolder, showToast, withLoadingAction]);

  const handleStop = useCallback(async () => {
    if (loadingActions.stop) return;
    await withLoadingAction("stop", async () => {
      try {
        await cancelJob(0);
      } catch (err) {
        showToast(formatCommandError(err), "error");
      }
    });
  }, [loadingActions.stop, showToast, withLoadingAction]);

  const handleClear = useCallback(async () => {
    if (loadingActions.clear) return;
    await withLoadingAction("clear", async () => {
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
    });
  }, [loadingActions.clear, showToast, withLoadingAction]);

  const handleRemoveSelected = useCallback(async () => {
    const ids = Array.from(selectedIdsRef.current);
    if (ids.length === 0) return;
    if (loadingActions.remove) return;
    const realIds = ids.filter((id) => id > 0);
    await withLoadingAction("remove", async () => {
      try {
        if (realIds.length > 0) {
          await removeRows(realIds);
        }
        removeRowsFromState((row) => selectedIdsRef.current.has(row.rowId));
        setSelectedIds(new Set());
        showToast(
          `Removed ${ids.length} ${ids.length === 1 ? "row" : "rows"} from the list. Files on disk were not changed.`,
          "info",
        );
      } catch (err) {
        showToast(formatCommandError(err), "error");
      }
    });
  }, [loadingActions.remove, removeRowsFromState, showToast, withLoadingAction]);

  const handleCopy = useCallback(
    async (mode: CopyMode, targetRows?: FileRow[]) => {
      if (loadingActions.copy) return;
      await withLoadingAction("copy", async () => {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
        const source =
          targetRows ??
          (selectedIdsRef.current.size > 0
            ? rowsRef.current.filter((r) => selectedIdsRef.current.has(r.rowId))
            : rowsRef.current);

        if (source.length === 0) {
          showToast("No rows to copy.", "info");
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
          showToast("Hash values are not available for the selected rows.", "info");
          return;
        }

        try {
          await writeText(text);
          showToast(
            `Copied ${source.length} ${source.length === 1 ? "row" : "rows"} to the clipboard.`,
            "ok",
          );
        } catch (err) {
          showToast(formatCommandError(err), "error");
        }
      });
    },
    [identicalGroups, loadingActions.copy, matchStates, showToast, withLoadingAction],
  );

  const handleExport = useCallback(
    async (format: ExportFormat) => {
      if (loadingActions.export) return;
      const selected = selectedIdsRef.current;
      const sourceRows =
        selected.size > 0
          ? rowsRef.current.filter((row) => selected.has(row.rowId))
          : rowsRef.current;

      if (sourceRows.length === 0) {
        showToast("No data to export.", "info");
        return;
      }

      const extLabel: Record<ExportFormat, string> = {
        csv: "CSV",
        txt: "Text",
        html: "HTML",
        json: "JSON",
        xml: "XML",
      };

      await withLoadingAction("export", async () => {
        try {
          const destination = await save({
            title: `Export results as ${extLabel[format]}`,
            defaultPath: `rustyHash-report.${format}`,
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
          showToast(
            `Exported ${count.toLocaleString("en-US")} ${count === 1 ? "file" : "files"} to ${format.toUpperCase()}.`,
            "ok",
          );
        } catch (err) {
          showToast(formatCommandError(err), "error");
        }
      });
    },
    [identicalGroups, loadingActions.export, matchStates, showToast, withLoadingAction],
  );

  const handlePasteClipboardCompare = useCallback(async () => {
    if (loadingActions.paste) return;
    await withLoadingAction("paste", async () => {
      try {
        const clip = await readText();
        if (!clip || !clip.trim()) {
          showToast("Clipboard is empty.", "info");
          return;
        }
        setCompareInput(clip.trim());
      } catch (err) {
        showToast(formatCommandError(err), "error");
      }
    });
  }, [loadingActions.paste, showToast, withLoadingAction]);

  const handleRevealInExplorer = useCallback(
    async (rowId: number) => {
      if (loadingActions.reveal) return;
      await withLoadingAction("reveal", async () => {
        try {
          await revealInExplorer(rowId);
        } catch (err) {
          showToast(formatCommandError(err), "error");
        }
      });
    },
    [loadingActions.reveal, showToast, withLoadingAction],
  );

  const handleSaveSettings = useCallback(
    async (next: AppSettings) => {
      await withLoadingAction("saveSettings", async () => {
        const saved = await saveSettings(next);
        setSettings(saved);
        showToast("Settings saved.", "ok");
      });
    },
    [showToast, withLoadingAction],
  );

  const handleToggleContextMenu = useCallback(
    async (enabled: boolean) =>
      withLoadingAction("explorerMenu", async () => {
        const actual = await setExplorerContextMenu(enabled);
        setSettings((prev) => ({ ...prev, context_menu_enabled: actual }));
        return actual;
      }),
    [withLoadingAction],
  );

  const handleConfirmTrash = useCallback(async () => {
    if (!trashConfirmRows || trashConfirmRows.length === 0) return;
    if (loadingActions.trash) return;
    const targets = trashConfirmRows.filter((r) => r.rowId > 0);
    setTrashConfirmRows(null);

    if (targets.length === 0) return;
    await withLoadingAction("trash", async () => {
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
            `Moved ${removedIds.size} ${removedIds.size === 1 ? "file" : "files"}. Failed to move ${failed.length} ${failed.length === 1 ? "file" : "files"}: ${failed[0].message ?? ""}`,
            "error",
          );
        } else {
          showToast(
            `Moved ${removedIds.size} ${removedIds.size === 1 ? "file" : "files"} to the Recycle Bin.`,
            "ok",
          );
        }
      } catch (err) {
        showToast(formatCommandError(err), "error");
      }
    });
  }, [
    loadingActions.trash,
    removeRowsFromState,
    showToast,
    trashConfirmRows,
    withLoadingAction,
  ]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (showSettings || showResultDetails || trashConfirmRows) return;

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
  ]);

  const activeWeak = hasWeakAlgorithm(settings.algorithms);
  const activeLoadingLabels = LOADING_ACTION_LABELS.filter(
    ({ action }) => (loadingActions[action] ?? 0) > 0,
  ).map(({ label }) => label);
  const isAddingFiles = (loadingActions.addFiles ?? 0) > 0;
  const isAddingFolder = (loadingActions.addFolder ?? 0) > 0;
  const isStopping = (loadingActions.stop ?? 0) > 0;
  const isClearing = (loadingActions.clear ?? 0) > 0;
  const isRemoving = (loadingActions.remove ?? 0) > 0;
  const isCopying = (loadingActions.copy ?? 0) > 0;
  const isExporting = (loadingActions.export ?? 0) > 0;
  const isPasting = (loadingActions.paste ?? 0) > 0;
  const isRevealing = (loadingActions.reveal ?? 0) > 0;
  const isTrashing = (loadingActions.trash ?? 0) > 0;

  return (
    <div className="app-shell">
      <header className="toolbar" role="toolbar" aria-label="Main actions">
        <div className="toolbar-group">
          <h1 className="brand-mark">
            <span className="brand-hash" aria-hidden="true">#</span>
            <span>rustyHash</span>
          </h1>
          <div className="toolbar-sep" aria-hidden="true" />
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleAddFiles()}
            disabled={isAddingFiles}
            aria-busy={isAddingFiles}
            title="Add files (Ctrl+O)"
          >
            <IconFilePlus />
            <span>{isAddingFiles ? "Adding files…" : "Add files"}</span>
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void handleAddFolder()}
            disabled={isAddingFolder}
            aria-busy={isAddingFolder}
            title="Add folder"
          >
            <IconFolderPlus />
            <span>{isAddingFolder ? "Adding folder…" : "Add folder"}</span>
          </button>
          <div className="toolbar-sep" aria-hidden="true" />
          <button
            type="button"
            className="btn"
            onClick={() => void handleStop()}
            disabled={!isRunning || isStopping}
            aria-busy={isStopping}
            title="Stop processing (Esc)"
          >
            <IconStop />
            <span>{isStopping ? "Stopping…" : "Stop"}</span>
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void handleClear()}
            disabled={(rows.length === 0 && !isRunning) || isClearing}
            aria-busy={isClearing}
            title="Clear list"
          >
            <IconTrash />
            <span>{isClearing ? "Clearing…" : "Clear list"}</span>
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
              title="Actions for selected rows"
            >
              <span>Row actions</span>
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
                  onClick={() => handleOpenResultDetails(menuTriggerRef.current ?? undefined)}
                >
                  <span>View result details</span>
                </button>
                <button
                  type="button"
                  className="menu-item"
                  role="menuitem"
                  disabled={
                    !primarySelectedRow ||
                    primarySelectedRow.rowId < 0 ||
                    isRevealing
                  }
                  aria-busy={isRevealing}
                  onClick={() => {
                    const target = primarySelectedRow;
                    setOpenMenu(null);
                    if (!target) return;
                    void handleRevealInExplorer(target.rowId);
                  }}
                >
                  <IconFolderOpen size={12} />
                  <span>{isRevealing ? "Opening location…" : "Open file location"}</span>
                </button>
                <div className="menu-sep" />
                <button
                  type="button"
                  className="menu-item"
                  role="menuitem"
                  disabled={isRemoving}
                  aria-busy={isRemoving}
                  onClick={() => {
                    setOpenMenu(null);
                    void handleRemoveSelected();
                  }}
                >
                  <IconX size={12} />
                  <span>{isRemoving ? "Removing…" : "Remove from list"}</span>
                </button>
                <button
                  type="button"
                  className="menu-item menu-item-danger"
                  role="menuitem"
                  disabled={selectedRows.every((r) => r.rowId < 0) || isTrashing}
                  aria-busy={isTrashing}
                  onClick={() => {
                    setOpenMenu(null);
                    setTrashConfirmRows(selectedRows);
                  }}
                >
                  <IconTrash size={12} />
                  <span>
                    {isTrashing ? "Moving…" : "Move to Recycle Bin..."}
                  </span>
                </button>
              </div>
            ) : null}
          </div>

          <div className="menu-anchor">
            <button
              type="button"
              className="btn"
              disabled={rows.length === 0 || isCopying}
              aria-busy={isCopying}
              aria-haspopup="menu"
              aria-expanded={openMenu === "copy"}
              onClick={(e) => {
                e.stopPropagation();
                menuTriggerRef.current = e.currentTarget;
                setContextMenu(null);
                setOpenMenu(openMenu === "copy" ? null : "copy");
              }}
              title="Copy results (Ctrl+C)"
            >
              <IconCopy />
              <span>{isCopying ? "Copying…" : "Copy"}</span>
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
                  Copy full rows (TSV)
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
                  Copy file paths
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
                    Copy {ALGORITHM_META[alg].label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <div className="menu-anchor">
            <button
              type="button"
              className="btn"
              disabled={rows.length === 0 || isExporting}
              aria-busy={isExporting}
              aria-haspopup="menu"
              aria-expanded={openMenu === "export"}
              onClick={(e) => {
                e.stopPropagation();
                menuTriggerRef.current = e.currentTarget;
                setContextMenu(null);
                setOpenMenu(openMenu === "export" ? null : "export");
              }}
              title="Export selected rows, or all rows when nothing is selected (Ctrl+S)"
            >
              <IconExport />
              <span>{isExporting ? "Exporting…" : "Export"}</span>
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
                    ["csv", "Export CSV (.csv)"],
                    ["txt", "Export text (.txt)"],
                    ["html", "Export HTML (.html)"],
                    ["json", "Export JSON (.json)"],
                    ["xml", "Export XML (.xml)"],
                  ] as const
                ).map(([fmt, label]) => (
                  <button
                    key={fmt}
                    type="button"
                    className="menu-item"
                    role="menuitem"
                    disabled={isExporting}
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
            title="Settings"
          >
            <IconSettings />
            <span>Settings</span>
          </button>
        </div>
      </header>

      <section className="compare-bar" aria-label="Compare hash">
        <label htmlFor="compare-hash-input" className="compare-label">
          Compare hash
        </label>
        <input
          id="compare-hash-input"
          type="text"
          className="compare-input"
          placeholder="Paste a CRC32, MD5, SHA-1, SHA-256, SHA-384, or SHA-512 hash"
          value={compareInput}
          onChange={(e) => setCompareInput(e.target.value)}
          spellCheck={false}
          autoComplete="off"
        />
        <button
          type="button"
          className="btn"
          onClick={() => void handlePasteClipboardCompare()}
          disabled={isPasting}
          aria-busy={isPasting}
          title="Read hash from clipboard"
        >
          <IconClipboard />
          <span>{isPasting ? "Reading clipboard…" : "Paste from clipboard"}</span>
        </button>
        {compareInput ? (
          <button
            type="button"
            className="btn-icon"
            onClick={() => setCompareInput("")}
            aria-label="Clear comparison input"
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
                  ? `${stats.matchCount.toLocaleString("en-US")} ${stats.matchCount === 1 ? "match" : "matches"}`
                  : "No matches yet"}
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
              <h2 className="empty-title">Scanning files and folders...</h2>
              <p className="empty-subtitle">
                Waiting for files to be listed before hashing starts. Press Esc or Stop to cancel.
              </p>
            </div>
          ) : (
            <div className="empty-state">
              <h2 className="empty-title">Drop files here</h2>
              <p className="empty-subtitle">
                Hashes are calculated on this computer. Files are never uploaded.
              </p>
              <div className="empty-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void handleAddFiles()}
                >
                  <IconFilePlus />
                  <span>Add files</span>
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void handleAddFolder()}
                >
                  <IconFolderPlus />
                  <span>Add folder</span>
                </button>
              </div>
              <p className="shortcut-hint">
                Shortcuts: Ctrl+O add files, Ctrl+C copy, Ctrl+S export CSV, Delete remove from list, Esc stop.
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
            onOpenRowMenu={(coords, row, trigger) => {
              detailReturnFocusRef.current = trigger;
              setOpenMenu(null);
              const menuW = 228;
              const menuH = (settings.algorithms.length + 6) * 28 + 32;
              const x = Math.min(coords.x, window.innerWidth - menuW);
              const y = Math.min(coords.y, window.innerHeight - menuH);
              setContextMenu({ x: Math.max(8, x), y: Math.max(8, y), row });
            }}
            onOpenRowDetails={(row, trigger) => {
              setSelectedIds((current) =>
                current.has(row.rowId) ? current : new Set([row.rowId]),
              );
              handleOpenResultDetails(trigger);
            }}
          />
        )}

        {isDragging ? (
          <div className="drop-overlay" aria-live="polite">
            Drop files or folders to calculate hashes
          </div>
        ) : null}
      </main>

      <footer className="status-bar" aria-live="polite">
        <div className="status-items">
          {activeLoadingLabels.length > 0 ? (
            <span className="action-loading" role="status" aria-busy="true">
              {activeLoadingLabels.join(" · ")}
            </span>
          ) : null}
          <span>{stats.totalFiles.toLocaleString("en-US")} {stats.totalFiles === 1 ? "file" : "files"}</span>
          <span>{formatBytes(stats.totalBytes)}</span>
          {selectedIds.size > 0 ? <span>{selectedIds.size.toLocaleString("en-US")} selected</span> : null}
          {stats.groupCount > 0 ? <span>{stats.groupCount.toLocaleString("en-US")} identical groups</span> : null}
          {stats.errorCount > 0 ? (
            <span className="danger-text">{stats.errorCount.toLocaleString("en-US")} {stats.errorCount === 1 ? "error" : "errors"}</span>
          ) : null}
          {activeWeak ? (
            <span
              className="weak-badge"
              title="MD5, SHA-1, and CRC32 are not secure for verifying file authenticity."
            >
              <IconWarn size={12} />
              <span>Weak algorithms enabled (compatibility only)</span>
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
              {stats.doneCount.toLocaleString("en-US")}/{stats.totalFiles.toLocaleString("en-US")} complete
            </span>
          ) : (
            <span>Ready</span>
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
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => handleOpenResultDetails()}
          >
            <span>View result details</span>
          </button>
          <div className="menu-sep" />
          {settings.algorithms.map((alg) => (
            <button
              key={alg}
              type="button"
              className="menu-item"
              role="menuitem"
              aria-busy={isCopying}
              disabled={!contextMenu.row.hashes[alg] || isCopying}
              onClick={() => {
                setContextMenu(null);
                void handleCopy(alg);
              }}
            >
              <IconCopy size={12} />
              <span>Copy {ALGORITHM_META[alg].label}</span>
            </button>
          ))}
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            disabled={isCopying}
            aria-busy={isCopying}
            onClick={() => {
              setContextMenu(null);
              void handleCopy("path");
            }}
          >
            <IconCopy size={12} />
            <span>Copy path</span>
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            disabled={isCopying}
            aria-busy={isCopying}
            onClick={() => {
              setContextMenu(null);
              void handleCopy("full_row");
            }}
          >
            <IconCopy size={12} />
            <span>Copy full rows</span>
          </button>
          <div className="menu-sep" />
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            disabled={contextMenu.row.rowId < 0 || isRevealing}
            aria-busy={isRevealing}
            onClick={() => {
              const id = contextMenu.row.rowId;
              setContextMenu(null);
              void handleRevealInExplorer(id);
            }}
          >
            <IconFolderOpen size={12} />
            <span>{isRevealing ? "Opening location…" : "Open file location"}</span>
          </button>
          <div className="menu-sep" />
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            disabled={isRemoving}
            aria-busy={isRemoving}
            onClick={() => {
              setContextMenu(null);
              void handleRemoveSelected();
            }}
          >
            <IconX size={12} />
            <span>{isRemoving ? "Removing…" : "Remove from list (Delete)"}</span>
          </button>
          <button
            type="button"
            className="menu-item menu-item-danger"
            role="menuitem"
            disabled={selectedRows.every((r) => r.rowId < 0) || isTrashing}
            aria-busy={isTrashing}
            onClick={() => {
              const targets =
                selectedRows.length > 0 ? selectedRows : [contextMenu.row];
              setContextMenu(null);
              setTrashConfirmRows(targets);
            }}
          >
            <IconTrash size={12} />
            <span>{isTrashing ? "Moving…" : "Move to Recycle Bin..."}</span>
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
          title="Move files to the Recycle Bin?"
          description={`${trashConfirmRows.length.toLocaleString("en-US")} ${trashConfirmRows.length === 1 ? "file will" : "files will"} be moved to the Windows Recycle Bin. You can restore them from the Recycle Bin.`}
          items={trashConfirmRows.map((r) => r.path)}
          confirmLabel="Move to Recycle Bin"
          danger
          onConfirm={() => void handleConfirmTrash()}
          onCancel={() => setTrashConfirmRows(null)}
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
