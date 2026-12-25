import { useRef } from "react";
import { useModalFocus } from "../lib/useModalFocus";
import { IconWarn } from "./Icons";

interface ConfirmModalProps {
  title: string;
  description: string;
  items?: string[];
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmModal({
  title,
  description,
  items,
  confirmLabel,
  cancelLabel = "Cancel",
  danger = false,
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  useModalFocus(cardRef, onCancel);

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
      <div className="modal-card" ref={cardRef}>
        <div className="modal-header">
          <h2 id="confirm-title" className="modal-title">
            {danger ? (
              <span className="inline-icon danger-text">
                <IconWarn />
              </span>
            ) : null}
            {title}
          </h2>
        </div>
        <div className="modal-body">
          <p className="modal-text">{description}</p>
          {items && items.length > 0 ? (
            <ul className="confirm-list">
              {items.slice(0, 8).map((item, i) => (
                <li key={`${item}-${i}`} className="mono-text">
                  {item}
                </li>
              ))}
              {items.length > 8 ? (
                <li className="muted-text">
                  ...and {items.length - 8} more {items.length - 8 === 1 ? "file" : "files"}
                </li>
              ) : null}
            </ul>
          ) : null}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={danger ? "btn btn-danger" : "btn btn-primary"}
            onClick={onConfirm}
            autoFocus
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
