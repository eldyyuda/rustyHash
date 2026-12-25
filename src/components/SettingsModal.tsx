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
            Pengaturan
          </h2>
          <button
            type="button"
            className="btn-icon"
            onClick={onClose}
            aria-label="Tutup pengaturan"
            autoFocus
          >
            <IconX />
          </button>
        </div>

        <div className="modal-body settings-sections">
          <section className="settings-section">
            <h3 className="section-title">Algoritma hash</h3>
            <p className="muted-text">
              Perubahan berlaku untuk file yang ditambahkan berikutnya. Minimal satu algoritma harus aktif.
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
                      {meta.weak ? <span className="tag-warn">Kompatibilitas</span> : null}
                    </span>
                  </label>
                );
              })}
            </div>
            {showWeakNotice ? (
              <div className="notice-box notice-warn" role="note">
                <IconWarn />
                <span>
                  MD5, SHA-1, dan CRC32 hanya untuk kompatibilitas dan tidak aman untuk menjamin keaslian file. Gunakan SHA-256 atau lebih kuat untuk verifikasi keamanan.
                </span>
              </div>
            ) : null}
          </section>

          <section className="settings-section">
            <h3 className="section-title">Pemindaian dan tampilan</h3>
            <label className="setting-row">
              <input
                type="checkbox"
                checked={draft.recursive}
                onChange={(e) => setDraft({ ...draft, recursive: e.target.checked })}
              />
              <span>Sertakan subfolder saat menambah folder</span>
            </label>
            <label className="setting-row">
              <input
                type="checkbox"
                checked={draft.uppercase_hashes}
                onChange={(e) => setDraft({ ...draft, uppercase_hashes: e.target.checked })}
              />
              <span>Tampilkan hash dalam huruf besar</span>
            </label>
            <label className="setting-row">
              <input
                type="checkbox"
                checked={draft.crc32_decimal}
                onChange={(e) => setDraft({ ...draft, crc32_decimal: e.target.checked })}
              />
              <span>Tampilkan CRC32 dalam format desimal</span>
            </label>

            <div className="setting-inline">
              <label htmlFor="theme-select">Tema</label>
              <select
                id="theme-select"
                className="select"
                value={draft.theme}
                onChange={(e) =>
                  setDraft({ ...draft, theme: e.target.value as ThemeMode })
                }
              >
                <option value="system">Ikuti sistem</option>
                <option value="light">Terang</option>
                <option value="dark">Gelap</option>
              </select>
            </div>

            <div className="setting-inline">
              <label htmlFor="workers-select">File paralel</label>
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
                <option value={1}>1 (disarankan untuk HDD)</option>
                <option value={2}>2 (seimbang)</option>
                <option value={3}>3</option>
                <option value={4}>4 (SSD/NVMe cepat)</option>
              </select>
            </div>
          </section>

          <section className="settings-section">
            <h3 className="section-title">Integrasi Windows Explorer</h3>
            <label className="setting-row">
              <input
                type="checkbox"
                checked={draft.context_menu_enabled}
                disabled={menuBusy}
                aria-busy={menuBusy}
                onChange={(e) => void handleContextMenuChange(e.target.checked)}
              />
              <span>
                Tampilkan &ldquo;Hitung hash dengan rustyHash&rdquo; di menu klik kanan Explorer
              </span>
            </label>
            {menuBusy ? (
              <p className="muted-text" role="status" aria-busy="true">
                Menerapkan integrasi Explorer…
              </p>
            ) : null}
            <p className="muted-text">
              Didaftarkan per pengguna (HKCU) tanpa hak administrator. Pada Windows 11, menu ini muncul di bawah Show more options.
            </p>
          </section>

          <section className="settings-section">
            <p className="muted-text">
              Privasi: hashing dan ekspor berjalan lokal. HashDesk tidak memakai jaringan atau telemetri.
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
            Batal
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={saving}
            aria-busy={saving}
          >
            {saving ? "Menyimpan…" : "Simpan"}
          </button>
        </div>
      </form>
    </div>
  );
}
