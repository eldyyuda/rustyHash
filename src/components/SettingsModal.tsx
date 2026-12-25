import { useEffect, useRef, useState } from "react";
import type { Algorithm, AppSettings, ThemeMode } from "../types";
import { ALGORITHM_META, ALL_ALGORITHMS, hasWeakAlgorithm } from "../lib/hashUtils";
import { useModalFocus } from "../lib/useModalFocus";
import { IconWarn, IconX } from "./Icons";

interface SettingsModalProps {
  settings: AppSettings;
  onSave: (next: AppSettings) => Promise<void>;
  onToggleContextMenu: (enabled: boolean) => Promise<boolean>;
  onClose: () => void;
}

export function SettingsModal({
  settings,
  onSave,
  onToggleContextMenu,
  onClose,
}: SettingsModalProps) {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [menuBusy, setMenuBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  useModalFocus(formRef, onClose);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const toggleAlgorithm = (alg: Algorithm) => {
    setDraft((prev) => {
      const exists = prev.algorithms.includes(alg);
      if (exists && prev.algorithms.length === 1) {
        return prev;
      }
      const nextAlgs = exists
        ? prev.algorithms.filter((a) => a !== alg)
        : ALL_ALGORITHMS.filter((a) => a === alg || prev.algorithms.includes(a));
      return { ...prev, algorithms: nextAlgs };
    });
  };

  const handleContextMenuChange = async (enabled: boolean) => {
    setMenuBusy(true);
    setError(null);
    try {
      const actual = await onToggleContextMenu(enabled);
      setDraft((prev) => ({ ...prev, context_menu_enabled: actual }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setMenuBusy(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await onSave(draft);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const showWeakNotice = hasWeakAlgorithm(draft.algorithms);

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <form
        className="modal-card modal-settings"
        ref={formRef}
        onSubmit={handleSubmit}
        aria-busy={saving || menuBusy}
      >
        <div className="modal-header">
          <h2 id="settings-title" className="modal-title">
            Settings
          </h2>
          <button
            type="button"
            className="btn-icon"
            onClick={onClose}
            aria-label="Close settings"
            autoFocus
          >
            <IconX />
          </button>
        </div>

        <div className="modal-body settings-sections">
          <section className="settings-section">
            <h3 className="section-title">Hash algorithms</h3>
            <p className="muted-text">
              Changes apply to files added from now on. Keep at least one algorithm enabled.
            </p>
            <div className="alg-grid">
              {ALL_ALGORITHMS.map((alg) => {
                const meta = ALGORITHM_META[alg];
                const checked = draft.algorithms.includes(alg);
                return (
                  <label key={alg} className="alg-option">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={checked && draft.algorithms.length === 1}
                      onChange={() => toggleAlgorithm(alg)}
                    />
                    <span className="alg-label">
                      <strong>{meta.label}</strong>
                      {meta.weak ? <span className="tag-warn">Compatibility</span> : null}
                    </span>
                  </label>
                );
              })}
            </div>
            {showWeakNotice ? (
              <div className="notice-box notice-warn" role="note">
                <IconWarn />
                <span>
                  MD5, SHA-1, and CRC32 are for compatibility only and are not secure for verifying file authenticity. Use SHA-256 or stronger for security checks.
                </span>
              </div>
            ) : null}
          </section>

          <section className="settings-section">
            <h3 className="section-title">Scanning and display</h3>
            <label className="setting-row">
              <input
                type="checkbox"
                checked={draft.recursive}
                onChange={(e) => setDraft({ ...draft, recursive: e.target.checked })}
              />
              <span>Include subfolders when adding a folder</span>
            </label>
            <label className="setting-row">
              <input
                type="checkbox"
                checked={draft.uppercase_hashes}
                onChange={(e) => setDraft({ ...draft, uppercase_hashes: e.target.checked })}
              />
              <span>Show hashes in uppercase</span>
            </label>
            <label className="setting-row">
              <input
                type="checkbox"
                checked={draft.crc32_decimal}
                onChange={(e) => setDraft({ ...draft, crc32_decimal: e.target.checked })}
              />
              <span>Show CRC32 as a decimal number</span>
            </label>

            <div className="setting-inline">
              <label htmlFor="theme-select">Theme</label>
              <select
                id="theme-select"
                className="select"
                value={draft.theme}
                onChange={(e) =>
                  setDraft({ ...draft, theme: e.target.value as ThemeMode })
                }
              >
                <option value="system">System</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
            </div>

            <div className="setting-inline">
              <label htmlFor="workers-select">Concurrent files</label>
              <select
                id="workers-select"
                className="select"
                value={draft.worker_threads}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    worker_threads: Number.parseInt(e.target.value, 10) || 2,
                  })
                }
              >
                <option value={1}>1 (recommended for HDDs)</option>
                <option value={2}>2 (balanced)</option>
                <option value={3}>3</option>
                <option value={4}>4 (fast SSD/NVMe)</option>
              </select>
            </div>
          </section>

          <section className="settings-section">
            <h3 className="section-title">Windows Explorer integration</h3>
            <label className="setting-row">
              <input
                type="checkbox"
                checked={draft.context_menu_enabled}
                disabled={menuBusy}
                aria-busy={menuBusy}
                onChange={(e) => void handleContextMenuChange(e.target.checked)}
              />
              <span>
                Show &ldquo;Calculate hash with rustyHash&rdquo; in the Explorer context menu
              </span>
            </label>
            {menuBusy ? (
              <p className="muted-text" role="status" aria-busy="true">
                Updating Explorer integration…
              </p>
            ) : null}
            <p className="muted-text">
              rustyHash adds this menu for the current user (HKCU), without administrator rights. On Windows 11, it appears under Show more options.
            </p>
          </section>

          <section className="settings-section">
            <p className="muted-text">
              Hashing and exports run locally. rustyHash does not use network access or telemetry.
            </p>
          </section>

          {error ? (
            <div className="notice-box notice-danger" role="alert">
              <IconWarn />
              <span>{error}</span>
            </div>
          ) : null}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={saving}
            aria-busy={saving}
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </div>
  );
}
