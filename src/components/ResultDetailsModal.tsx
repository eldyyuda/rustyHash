import { useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { Algorithm, FileRow, MatchState } from "../types";
import {
  ALGORITHM_META,
  formatBytes,
  formatDateTime,
  formatHashDisplay,
  matchStateLabel,
  statusLabel,
} from "../lib/hashUtils";
import { useModalFocus } from "../lib/useModalFocus";
import { IconX } from "./Icons";

interface ResultDetailsModalProps {
  rows: FileRow[];
  activeAlgorithms: Algorithm[];
  identicalGroups: ReadonlyMap<number, number>;
  matchStates: ReadonlyMap<number, MatchState>;
  uppercaseHashes: boolean;
  crc32Decimal: boolean;
  onClose: () => void;
}

export function ResultDetailsModal({
  rows,
  activeAlgorithms,
  identicalGroups,
  matchStates,
  uppercaseHashes,
  crc32Decimal,
  onClose,
}: ResultDetailsModalProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  useModalFocus(cardRef, onClose);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => 360,
    overscan: 4,
  });

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="result-details-title"
      aria-describedby="result-details-count"
    >
      <div className="modal-card result-details-modal" ref={cardRef}>
        <div className="modal-header">
          <div>
            <h2 id="result-details-title" className="modal-title">
              Selected results
            </h2>
            <p id="result-details-count" className="result-details-count">
              {rows.length} {rows.length === 1 ? "file" : "files"} selected
            </p>
          </div>
          <button
            type="button"
            className="btn-icon"
            aria-label="Close result details"
            onClick={onClose}
            autoFocus
          >
            <IconX />
          </button>
        </div>

        <div
          ref={listRef}
          className="result-details-list"
          role="list"
          aria-label="Selected result data"
          tabIndex={0}
        >
          <div
            className="result-details-spacer"
            style={{ height: `${virtualizer.getTotalSize()}px` }}
          >
            {virtualizer.getVirtualItems().map((item) => {
              const row = rows[item.index];
              const matchState = matchStates.get(row.rowId) ?? "none";
              const identicalGroup = identicalGroups.get(row.rowId);

              return (
                <section
                  key={row.rowId}
                  ref={virtualizer.measureElement}
                  data-index={item.index}
                  className="result-detail-file"
                  role="listitem"
                  style={{ transform: `translateY(${item.start}px)` }}
                >
                  <h3 className="result-detail-name">{row.name}</h3>
                  <dl className="result-detail-fields">
                    <div className="result-detail-field">
                      <dt>Status</dt>
                      <dd>{statusLabel(row)}</dd>
                    </div>
                    {identicalGroup ? (
                      <div className="result-detail-field">
                        <dt>Identical group</dt>
                        <dd>{identicalGroup}</dd>
                      </div>
                    ) : null}
                    {matchState !== "none" ? (
                      <div className="result-detail-field">
                        <dt>Comparison</dt>
                        <dd>{matchStateLabel(matchState)}</dd>
                      </div>
                    ) : null}
                    <div className="result-detail-field">
                      <dt>Size</dt>
                      <dd>
                        {formatBytes(row.size)} ({row.size.toLocaleString("en-US")}{" "}
                        {row.size === 1 ? "byte" : "bytes"})
                      </dd>
                    </div>
                    <div className="result-detail-field">
                      <dt>Modified</dt>
                      <dd>{formatDateTime(row.modifiedMs)}</dd>
                    </div>
                    <div className="result-detail-field">
                      <dt>Extension</dt>
                      <dd>{row.extension || "-"}</dd>
                    </div>
                    <div className="result-detail-field">
                      <dt>Path</dt>
                      <dd className="result-detail-mono">{row.path}</dd>
                    </div>
                    {activeAlgorithms.map((algorithm) => {
                      const hash = formatHashDisplay(
                        algorithm,
                        row.hashes[algorithm],
                        uppercaseHashes,
                        crc32Decimal,
                      );
                      return (
                        <div className="result-detail-field" key={algorithm}>
                          <dt>{ALGORITHM_META[algorithm].label}</dt>
                          <dd className="result-detail-mono">
                            {hash || "Not available"}
                          </dd>
                        </div>
                      );
                    })}
                    {row.durationMs !== null ? (
                      <div className="result-detail-field">
                        <dt>Hash duration</dt>
                        <dd>{row.durationMs} ms</dd>
                      </div>
                    ) : null}
                    {row.errorMessage ? (
                      <div className="result-detail-field">
                        <dt>Error</dt>
                        <dd>{row.errorMessage}</dd>
                      </div>
                    ) : null}
                  </dl>
                </section>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
