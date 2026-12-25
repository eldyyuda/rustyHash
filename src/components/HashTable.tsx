import { useCallback, useMemo, useRef, useState } from "react";
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type ColumnSizingState,
  type SortingState,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { Algorithm, FileRow, MatchState } from "../types";
import {
  ALGORITHM_META,
  formatBytes,
  formatDateTime,
  formatHashDisplay,
  matchStateLabel,
  middleTruncate,
  statusLabel,
} from "../lib/hashUtils";
import { IconCheck, IconDuplicate, IconWarn, IconX } from "./Icons";

interface HashTableProps {
  rows: FileRow[];
  activeAlgorithms: Algorithm[];
  identicalGroups: Map<number, number>;
  matchStates: Map<number, MatchState>;
  selectedIds: Set<number>;
  uppercaseHashes: boolean;
  crc32Decimal: boolean;
  onSelectRows: (ids: Set<number>, anchorId: number | null) => void;
  onOpenRowMenu: (
    coords: { x: number; y: number },
    row: FileRow,
    trigger: HTMLElement,
  ) => void;
  onOpenRowDetails: (row: FileRow, trigger: HTMLElement) => void;
}

const ROW_HEIGHT = 28;
const DUP_CLASS_COUNT = 8;
const KEYBOARD_RESIZE_STEP = 16;

function getDupClass(group: number | undefined): string {
  if (!group) return "";
  const slot = ((group - 1) % DUP_CLASS_COUNT) + 1;
  return `row-dup-${slot}`;
}

export function HashTable({
  rows,
  activeAlgorithms,
  identicalGroups,
  matchStates,
  selectedIds,
  uppercaseHashes,
  crc32Decimal,
  onSelectRows,
  onOpenRowMenu,
  onOpenRowDetails,
}: HashTableProps) {
  const [sorting, setSorting] = useState<SortingState>([]);
  const [columnSizing, setColumnSizing] = useState<ColumnSizingState>({});
  const [focusedIndex, setFocusedIndex] = useState(0);
  const lastAnchorRef = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const columns = useMemo<ColumnDef<FileRow>[]>(() => {
    const base: ColumnDef<FileRow>[] = [
      {
        id: "name",
        accessorKey: "name",
        header: "Name",
        size: 220,
        minSize: 120,
        cell: (ctx) => {
          const row = ctx.row.original;
          return (
            <span className="cell-ellipsis" title={row.name}>
              {row.name}
            </span>
          );
        },
      },
      {
        id: "status",
        accessorFn: (r) => {
          if (r.status === "error") return `error:${r.errorMessage ?? ""}`;
          const ms = matchStates.get(r.rowId) ?? "none";
          if (ms === "match") return "match";
          if (ms === "mismatch") return "mismatch";
          return r.status;
        },
        header: "Status",
        size: 130,
        minSize: 96,
        cell: (ctx) => {
          const row = ctx.row.original;
          const ms = matchStates.get(row.rowId) ?? "none";

          if (row.status === "error") {
            return (
              <span
                className="status-badge status-error"
                title={row.errorMessage ?? "Failed to read file."}
              >
                <IconWarn size={12} />
                <span className="cell-ellipsis">Error</span>
              </span>
            );
          }

          if (row.status === "hashing" || (row.status === "queued" && row.bytesDone > 0)) {
            const pct =
              row.size > 0
                ? Math.min(100, Math.round((row.bytesDone / row.size) * 100))
                : 0;
            return (
              <div className="row-progress-wrap" aria-label={`Hashing ${pct}%`}>
                <div className="row-progress-track">
                  <div className="row-progress-fill" style={{ width: `${pct}%` }} />
                </div>
                <span className="row-progress-pct mono-text">{pct}%</span>
              </div>
            );
          }

          if (row.status === "queued") {
            return <span className="status-badge status-queued">Queued</span>;
          }

          if (ms === "match") {
            return (
              <span className="status-badge status-match">
                <IconCheck size={12} />
                <span>{matchStateLabel(ms)}</span>
              </span>
            );
          }

          if (ms === "mismatch") {
            return (
              <span className="status-badge status-mismatch">
                <IconX size={12} />
                <span>Mismatch</span>
              </span>
            );
          }

          return <span className="status-badge status-done">{statusLabel(row)}</span>;
        },
      },
      {
        id: "identical",
        accessorFn: (r) => identicalGroups.get(r.rowId) ?? Number.MAX_SAFE_INTEGER,
        header: "Identical",
        size: 80,
        minSize: 64,
        cell: (ctx) => {
          const grp = identicalGroups.get(ctx.row.original.rowId);
          if (!grp) return <span className="muted-text">-</span>;
          return (
            <span className="dup-badge" title={`Identical file group #${grp}`}>
              <IconDuplicate size={12} />
              <span>{grp}</span>
            </span>
          );
        },
      },
    ];

    const hashCols: ColumnDef<FileRow>[] = activeAlgorithms.map((alg) => ({
      id: `hash_${alg}`,
      accessorFn: (r) =>
        formatHashDisplay(alg, r.hashes[alg], uppercaseHashes, crc32Decimal),
      header: ALGORITHM_META[alg].label,
      size: alg === "crc32" ? 110 : alg === "md5" ? 230 : 280,
      minSize: 90,
      cell: (ctx) => {
        const row = ctx.row.original;
        if (row.status === "error") {
          return (
            <span className="cell-ellipsis danger-text" title={row.errorMessage ?? ""}>
              {row.errorMessage ?? "Failed to read file"}
            </span>
          );
        }
        const full = formatHashDisplay(
          alg,
          row.hashes[alg],
          uppercaseHashes,
          crc32Decimal,
        );
        if (!full) return <span className="muted-text">-</span>;
        const colSize = ctx.column.getSize();
        const maxChars = Math.max(12, Math.floor((colSize - 16) / 7.2));
        const shown = middleTruncate(full, maxChars);
        return (
          <span className="mono-text hash-cell" title={full}>
            {shown}
          </span>
        );
      },
    }));

    const trailing: ColumnDef<FileRow>[] = [
      {
        id: "size",
        accessorKey: "size",
        header: "Size",
        size: 92,
        minSize: 70,
        cell: (ctx) => (
          <span
            className="mono-text align-right"
            title={`${ctx.row.original.size} ${ctx.row.original.size === 1 ? "byte" : "bytes"}`}
          >
            {formatBytes(ctx.row.original.size)}
          </span>
        ),
      },
      {
        id: "modifiedMs",
        accessorKey: "modifiedMs",
        header: "Modified",
        size: 148,
        minSize: 110,
        cell: (ctx) => (
          <span className="cell-ellipsis mono-text">
            {formatDateTime(ctx.row.original.modifiedMs)}
          </span>
        ),
      },
      {
        id: "extension",
        accessorKey: "extension",
        header: "Extension",
        size: 72,
        minSize: 56,
        cell: (ctx) => (
          <span className="cell-ellipsis muted-text">
            {ctx.row.original.extension || "-"}
          </span>
        ),
      },
      {
        id: "path",
        accessorKey: "path",
        header: "Path",
        size: 320,
        minSize: 140,
        cell: (ctx) => (
          <span className="cell-ellipsis muted-text" title={ctx.row.original.path}>
            {ctx.row.original.path}
          </span>
        ),
      },
    ];

    return [...base, ...hashCols, ...trailing];
  }, [activeAlgorithms, identicalGroups, matchStates, uppercaseHashes, crc32Decimal]);

  const table = useReactTable({
    data: rows,
    columns,
    state: { sorting, columnSizing },
    onSortingChange: setSorting,
    onColumnSizingChange: setColumnSizing,
    columnResizeMode: "onChange",
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: (row) => String(row.rowId),
  });

  const sortedRows = table.getRowModel().rows;
  const totalWidth = table.getTotalSize();
  const safeFocusedIndex =
    sortedRows.length === 0 ? 0 : Math.min(focusedIndex, sortedRows.length - 1);

  const virtualizer = useVirtualizer({
    count: sortedRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 18,
  });

  const focusRowAtIndex = useCallback(
    (idx: number) => {
      if (sortedRows.length === 0) return;
      const clamped = Math.max(0, Math.min(sortedRows.length - 1, idx));
      setFocusedIndex(clamped);
      virtualizer.scrollToIndex(clamped, { align: "auto" });
      window.requestAnimationFrame(() => {
        const el = scrollRef.current?.querySelector<HTMLElement>(
          `[data-row-index="${clamped}"]`,
        );
        el?.focus();
      });
    },
    [sortedRows.length, virtualizer],
  );

  const handleRowClick = (e: React.MouseEvent, rowId: number, idx: number) => {
    setFocusedIndex(idx);
    if (e.shiftKey && lastAnchorRef.current !== null) {
      const anchorIdx = sortedRows.findIndex(
        (r) => r.original.rowId === lastAnchorRef.current,
      );
      if (anchorIdx !== -1) {
        const start = Math.min(anchorIdx, idx);
        const end = Math.max(anchorIdx, idx);
        const next = e.ctrlKey || e.metaKey ? new Set(selectedIds) : new Set<number>();
        for (let i = start; i <= end; i += 1) {
          next.add(sortedRows[i].original.rowId);
        }
        onSelectRows(next, lastAnchorRef.current);
        return;
      }
    }

    if (e.ctrlKey || e.metaKey) {
      const next = new Set(selectedIds);
      if (next.has(rowId)) {
        next.delete(rowId);
      } else {
        next.add(rowId);
      }
      lastAnchorRef.current = rowId;
      onSelectRows(next, rowId);
      return;
    }

    lastAnchorRef.current = rowId;
    onSelectRows(new Set([rowId]), rowId);
  };

  const handleRowKeyDown = (
    e: React.KeyboardEvent<HTMLDivElement>,
    row: FileRow,
    idx: number,
  ) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      const nextIdx = Math.min(sortedRows.length - 1, idx + 1);
      const nextRowId = sortedRows[nextIdx].original.rowId;
      if (e.shiftKey) {
        const nextSel = new Set(selectedIds);
        nextSel.add(nextRowId);
        onSelectRows(nextSel, lastAnchorRef.current ?? nextRowId);
      } else {
        lastAnchorRef.current = nextRowId;
        onSelectRows(new Set([nextRowId]), nextRowId);
      }
      focusRowAtIndex(nextIdx);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prevIdx = Math.max(0, idx - 1);
      const prevRowId = sortedRows[prevIdx].original.rowId;
      if (e.shiftKey) {
        const nextSel = new Set(selectedIds);
        nextSel.add(prevRowId);
        onSelectRows(nextSel, lastAnchorRef.current ?? prevRowId);
      } else {
        lastAnchorRef.current = prevRowId;
        onSelectRows(new Set([prevRowId]), prevRowId);
      }
      focusRowAtIndex(prevIdx);
    } else if (e.key === "Home") {
      e.preventDefault();
      const firstId = sortedRows[0].original.rowId;
      lastAnchorRef.current = firstId;
      onSelectRows(new Set([firstId]), firstId);
      focusRowAtIndex(0);
    } else if (e.key === "End") {
      e.preventDefault();
      const lastIdx = sortedRows.length - 1;
      const lastId = sortedRows[lastIdx].original.rowId;
      lastAnchorRef.current = lastId;
      onSelectRows(new Set([lastId]), lastId);
      focusRowAtIndex(lastIdx);
    } else if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey || e.key === " ") {
        const next = new Set(selectedIds);
        if (next.has(row.rowId)) next.delete(row.rowId);
        else next.add(row.rowId);
        lastAnchorRef.current = row.rowId;
        onSelectRows(next, row.rowId);
      } else {
        lastAnchorRef.current = row.rowId;
        onSelectRows(new Set([row.rowId]), row.rowId);
      }
    } else if ((e.shiftKey && e.key === "F10") || e.key === "ContextMenu") {
      e.preventDefault();
      if (!selectedIds.has(row.rowId)) {
        lastAnchorRef.current = row.rowId;
        onSelectRows(new Set([row.rowId]), row.rowId);
      }
      const rect = e.currentTarget.getBoundingClientRect();
      onOpenRowMenu({ x: rect.left + 24, y: rect.bottom }, row, e.currentTarget);
    }
  };

  const handleResizerKeyDown = (
    e: React.KeyboardEvent<HTMLDivElement>,
    colId: string,
    currentSize: number,
    minSize: number,
  ) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const delta = e.key === "ArrowRight" ? KEYBOARD_RESIZE_STEP : -KEYBOARD_RESIZE_STEP;
      const nextSize = Math.max(minSize, currentSize + delta);
      setColumnSizing((prev) => ({ ...prev, [colId]: nextSize }));
    }
  };

  return (
    <div ref={scrollRef} className="table-scroll">
      <div
        className="table-inner"
        style={{ minWidth: `${totalWidth}px` }}
        role="grid"
        aria-multiselectable="true"
        aria-label="Hash results table"
        aria-rowcount={sortedRows.length + 1}
        aria-colcount={table.getVisibleLeafColumns().length}
      >
        <div className="table-header" role="rowgroup">
          {table.getHeaderGroups().map((hg) => (
            <div key={hg.id} className="table-row table-header-row" role="row" aria-rowindex={1}>
              {hg.headers.map((header) => {
                const sortDir = header.column.getIsSorted();
                const colLabel =
                  typeof header.column.columnDef.header === "string"
                    ? header.column.columnDef.header
                    : header.column.id;
                const minSize = header.column.columnDef.minSize ?? 64;
                return (
                  <div
                    key={header.id}
                    className="table-cell header-cell"
                    style={{ width: `${header.getSize()}px` }}
                    role="columnheader"
                    aria-sort={
                      sortDir === "asc"
                        ? "ascending"
                        : sortDir === "desc"
                          ? "descending"
                          : "none"
                    }
                  >
                    <button
                      type="button"
                      className="header-sort-btn"
                      onClick={header.column.getToggleSortingHandler()}
                    >
                      <span className="cell-ellipsis">
                        {flexRender(
                          header.column.columnDef.header,
                          header.getContext(),
                        )}
                      </span>
                      {sortDir === "asc" ? (
                        <span className="sort-mark" aria-hidden="true">▲</span>
                      ) : sortDir === "desc" ? (
                        <span className="sort-mark" aria-hidden="true">▼</span>
                      ) : null}
                    </button>
                    <div
                      onMouseDown={header.getResizeHandler()}
                      onTouchStart={header.getResizeHandler()}
                      onKeyDown={(e) =>
                        handleResizerKeyDown(e, header.column.id, header.getSize(), minSize)
                      }
                      className={`col-resizer ${
                        header.column.getIsResizing() ? "is-resizing" : ""
                      }`}
                      role="separator"
                      tabIndex={0}
                      aria-orientation="vertical"
                      aria-label={`Ubah lebar kolom ${colLabel}`}
                      aria-valuenow={Math.round(header.getSize())}
                      aria-valuemin={minSize}
                    />
                  </div>
                );
              })}
            </div>
          ))}
        </div>

        <div
          className="table-body"
          role="rowgroup"
          style={{ height: `${virtualizer.getTotalSize()}px` }}
        >
          {virtualizer.getVirtualItems().map((vi) => {
            const tableRow = sortedRows[vi.index];
            const data = tableRow.original;
            const isSelected = selectedIds.has(data.rowId);
            const grp = identicalGroups.get(data.rowId);
            const ms = matchStates.get(data.rowId) ?? "none";

            const rowClasses = ["table-row", "table-data-row"];
            if (isSelected) rowClasses.push("row-selected");
            else if (ms === "match") rowClasses.push("row-match");
            else if (data.status === "error") rowClasses.push("row-error");
            else if (grp) rowClasses.push(getDupClass(grp));
            else if (vi.index % 2 === 1) rowClasses.push("row-alt");

            return (
              <div
                key={tableRow.id}
                role="row"
                aria-rowindex={vi.index + 2}
                aria-selected={isSelected}
                data-row-index={vi.index}
                tabIndex={vi.index === safeFocusedIndex ? 0 : -1}
                className={rowClasses.join(" ")}
                style={{
                  transform: `translateY(${vi.start}px)`,
                  height: `${vi.size}px`,
                }}
                onFocus={() => setFocusedIndex(vi.index)}
                onClick={(e) => handleRowClick(e, data.rowId, vi.index)}
                onDoubleClick={(e) => onOpenRowDetails(data, e.currentTarget)}
                onKeyDown={(e) => handleRowKeyDown(e, data, vi.index)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setFocusedIndex(vi.index);
                  if (!selectedIds.has(data.rowId)) {
                    lastAnchorRef.current = data.rowId;
                    onSelectRows(new Set([data.rowId]), data.rowId);
                  }
                  onOpenRowMenu({ x: e.clientX, y: e.clientY }, data, e.currentTarget);
                }}
              >
                {tableRow.getVisibleCells().map((cell) => (
                  <div
                    key={cell.id}
                    className="table-cell"
                    style={{ width: `${cell.column.getSize()}px` }}
                    role="gridcell"
                  >
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
