import React, { useEffect, useRef, useState } from 'react';
import { Download, FolderSearch, Trash2, Upload, X } from 'lucide-react';
import type {
  AppSettings,
  ComicFitMode,
  ComicViewMode,
  LibraryDensity,
  LibraryItem,
  PageBarPosition,
  QualityMode,
  ReadingDirection,
  ReadingStats,
  ShelfStyle,
  SpineStyle,
  TapZoneAction,
  ThemeMode,
} from '../types/library';
import { APP_CONFIG } from '../config/appConfig';
import {
  exportBackupToJson,
  getStorageStatus,
  importBackupFromJson,
  requestPersistentStorage,
  type StorageStatus,
} from '../core/storage';
import { detectPlatformCapabilities, getDeviceStorageNotice } from '../core/platform';
import { getCloudProviders } from '../cloud/CloudProvider';
import { removeOfflineCloudCopy } from '../cloud/cloudSync';
import { checkUpscalerDeviceSupport } from '../core/pageUpscaler';
import { freeUpSpaceFromFolder } from '../core/freeUpSpace';

interface SettingsViewProps {
  settings: AppSettings;
  activeQuality?: 'high' | 'medium' | 'low';
  stats: ReadingStats;
  items: LibraryItem[];
  onUpdateSettings: (next: AppSettings) => void;
  onItemsUpdated?: (updated: LibraryItem[]) => void;
  onBackupRestored: () => Promise<void>;
  onCloudUnlinked: (accountId: string, wiped: boolean) => Promise<void>;
  onNotify: (kind: 'info' | 'ok' | 'warn' | 'error', msg: string) => void;
  onClose: () => void;
}

const ACCENT_PRESETS = ['#b45a2b', '#3f6e78', '#9e4438', '#4f7a53', '#6b6257'];

function formatBytes(bytes: number): string {
  if (!bytes) return '0 MB';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  activeQuality,
  stats,
  items,
  onUpdateSettings,
  onItemsUpdated,
  onBackupRestored,
  onCloudUnlinked,
  onNotify,
  onClose,
}) => {
  const caps = detectPlatformCapabilities();
  const storageNotice = getDeviceStorageNotice(caps);
  const upscalerSupport = checkUpscalerDeviceSupport();
  const providers = getCloudProviders();
  const [storageStatus, setStorageStatus] = useState<StorageStatus | null>(null);
  const [cloudTick, setCloudTick] = useState(0);
  const [wipeOnUnlink, setWipeOnUnlink] = useState(true);
  const [freeingSpace, setFreeingSpace] = useState<string | null>(null);
  const backupInputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  // Accessibility: Esc closes, focus trap keeps keyboard inside dialog, focus restores on close
  useEffect(() => {
    const prevFocus = document.activeElement as HTMLElement | null;
    closeBtnRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => el.offsetParent !== null);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      prevFocus?.focus?.();
    };
  }, [onClose]);

  useEffect(() => {
    void getStorageStatus(items).then(setStorageStatus);
  }, [items]);

  const handleFreeUpSpace = async () => {
    if (!caps.hasDirectoryPicker) {
      onNotify('warn', 'Your browser does not support picking a folder to keep linked.');
      return;
    }
    try {
      const picker = (window as Window & {
        showDirectoryPicker?: (opts?: { mode?: 'read' }) => Promise<FileSystemDirectoryHandle>;
      }).showDirectoryPicker!;
      const dirHandle = await picker({ mode: 'read' });
      setFreeingSpace('Matching copied books with your folder…');
      const report = await freeUpSpaceFromFolder(items, dirHandle, (label) =>
        setFreeingSpace(label),
      );
      setFreeingSpace(null);
      if (report.updatedItems.length > 0) {
        onItemsUpdated?.(report.updatedItems);
      }
      setStorageStatus(await getStorageStatus(items));
      if (report.freedCount > 0) {
        onNotify(
          'ok',
          `Freed ${formatBytes(report.freedBytes)} by linking ${report.freedCount} book(s) to your folder. Your original files were never changed.`,
        );
      } else {
        onNotify(
          'info',
          'No matching original files were found in that folder, so no Deckle copies were removed.',
        );
      }
    } catch (err) {
      setFreeingSpace(null);
      if ((err as { name?: string })?.name !== 'AbortError') {
        onNotify('error', 'Could not check that folder.');
      }
    }
  };

  const handleExportBackup = async () => {
    try {
      const json = await exportBackupToJson();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${APP_CONFIG.shortName.toLowerCase()}-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      onNotify('ok', 'Backup saved. Your online account sign-ins and book files are not included.');
    } catch {
      onNotify('error', 'Could not save the backup file.');
    }
  };

  const handleImportBackup = async (file: File) => {
    try {
      const text = await file.text();
      const restored = await importBackupFromJson(text);
      await onBackupRestored();
      onNotify('ok', `Restored ${restored.items.length} book entries and your reading progress.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Could not restore that backup file.');
    }
  };

  const totalMinutes = Math.round(stats.totalReadingMs / 60000);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        className="modal-panel wide"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
      >
        <div className="modal-header">
          <h2>Settings</h2>
          <button ref={closeBtnRef} type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <section className="settings-section">
            <h3>Look and bookshelf</h3>
            <div className="setting-row">
              <div className="setting-row-meta">
                <strong>Color theme</strong>
                <span>Sets the colors across the shelf and menus.</span>
              </div>
              <select
                className="select"
                style={{ width: 'auto', minWidth: 160 }}
                value={settings.theme}
                onChange={(e) => onUpdateSettings({ ...settings, theme: e.target.value as ThemeMode })}
              >
                <option value="dark">Dark</option>
                <option value="light">Light paper</option>
                <option value="amoled">Pure black</option>
                <option value="sepia">Warm cream</option>
              </select>
            </div>

            <div className="setting-row">
              <div className="setting-row-meta">
                <strong>Highlight color</strong>
                <span>Used for buttons, bookmarks, and read pages.</span>
              </div>
              <div className="swatches" style={{ alignItems: 'center' }}>
                {ACCENT_PRESETS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`swatch ${settings.accentColor === c ? 'active' : ''}`}
                    style={{ background: c }}
                    onClick={() => onUpdateSettings({ ...settings, accentColor: c })}
                    aria-label={`Choose highlight color ${c}`}
                  />
                ))}
                <input
                  type="color"
                  value={settings.accentColor}
                  onChange={(e) => onUpdateSettings({ ...settings, accentColor: e.target.value })}
                  aria-label="Pick a custom color"
                  style={{ width: 28, height: 28, border: 'none', background: 'none', cursor: 'pointer' }}
                />
              </div>
            </div>

            <label className="check-row">
              <div className="check-row-text">
                <strong>Show the 3D wooden bookshelf</strong>
                <span>Turn off to use the simple flat grid instead.</span>
              </div>
              <input
                type="checkbox"
                checked={settings.use3DShelf}
                onChange={(e) =>
                  onUpdateSettings({ ...settings, use3DShelf: e.target.checked, autoFallbackReason: undefined })
                }
              />
            </label>

            <label className="check-row">
              <div className="check-row-text">
                <strong>Show room decorations</strong>
                <span>Shows the loft floor, rug, window light, lamp, desk, globe, telescope, chess, solar system, clock, armchair, and posters.</span>
              </div>
              <input
                type="checkbox"
                checked={settings.showRoomDecorations}
                onChange={(e) =>
                  onUpdateSettings({ ...settings, showRoomDecorations: e.target.checked })
                }
              />
            </label>

            <label className="check-row">
              <div className="check-row-text">
                <strong>Visual effects</strong>
                <span>Liquid cover ripples, gentle parallax, and dot transitions. Turns off automatically on low power or reduced motion.</span>
              </div>
              <input
                type="checkbox"
                checked={settings.visualEffects}
                onChange={(e) =>
                  onUpdateSettings({ ...settings, visualEffects: e.target.checked })
                }
              />
            </label>

            <label className="check-row">
              <div className="check-row-text">
                <strong>Phone tilt depth</strong>
                <span>Shifts the top hero cover slightly as you tilt your phone. Asks permission on iPhone only when turned on.</span>
              </div>
              <input
                type="checkbox"
                checked={settings.enableTiltParallax}
                onChange={async (e) => {
                  if (!e.target.checked) {
                    onUpdateSettings({ ...settings, enableTiltParallax: false });
                    return;
                  }
                  const devOri = DeviceOrientationEvent as unknown as {
                    requestPermission?: () => Promise<'granted' | 'denied'>;
                  };
                  if (typeof devOri?.requestPermission === 'function') {
                    try {
                      const res = await devOri.requestPermission();
                      if (res !== 'granted') {
                        onNotify('warn', 'Motion permission was declined.');
                        return;
                      }
                    } catch {
                      onNotify('warn', 'Could not enable phone tilt.');
                      return;
                    }
                  }
                  onUpdateSettings({ ...settings, enableTiltParallax: true });
                }}
              />
            </label>

            <div className="setting-row">
              <div className="setting-row-meta">
                <strong>3D quality</strong>
                <span>
                  Currently running: {(activeQuality ?? (settings.qualityMode === 'auto' ? 'high' : settings.qualityMode)).toUpperCase()}. Lowers shadows and extra props before switching to 2D.
                </span>
              </div>
              <select
                className="select"
                style={{ width: 'auto', minWidth: 160 }}
                value={settings.qualityMode}
                onChange={(e) =>
                  onUpdateSettings({ ...settings, qualityMode: e.target.value as QualityMode })
                }
              >
                <option value="auto">Automatic</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </div>

            <div className="setting-row">
              <div className="setting-row-meta"><strong>Shelf material</strong></div>
              <select
                className="select"
                style={{ width: 'auto', minWidth: 160 }}
                value={settings.shelfStyle}
                onChange={(e) => onUpdateSettings({ ...settings, shelfStyle: e.target.value as ShelfStyle })}
              >
                <option value="wood">Worn wood</option>
                <option value="metal">Dark metal</option>
                <option value="minimal">Plain dark</option>
              </select>
            </div>

            <div className="setting-row">
              <div className="setting-row-meta"><strong>Book spine style</strong></div>
              <select
                className="select"
                style={{ width: 'auto', minWidth: 160 }}
                value={settings.spineStyle}
                onChange={(e) => onUpdateSettings({ ...settings, spineStyle: e.target.value as SpineStyle })}
              >
                <option value="classic">Ruled bands</option>
                <option value="clean">Plain</option>
                <option value="textured">Cloth grain</option>
              </select>
            </div>

            <div className="setting-row">
              <div className="setting-row-meta"><strong>2D grid size</strong></div>
              <select
                className="select"
                style={{ width: 'auto', minWidth: 160 }}
                value={settings.density}
                onChange={(e) => onUpdateSettings({ ...settings, density: e.target.value as LibraryDensity })}
              >
                <option value="compact">Small</option>
                <option value="comfortable">Medium</option>
                <option value="spacious">Large</option>
              </select>
            </div>
          </section>

          <section className="settings-section">
            <h3>Reading</h3>
            <div className="setting-row">
              <div className="setting-row-meta"><strong>Default page layout</strong></div>
              <select
                className="select"
                style={{ width: 'auto', minWidth: 200 }}
                value={settings.defaultComicViewMode}
                onChange={(e) => onUpdateSettings({ ...settings, defaultComicViewMode: e.target.value as ComicViewMode })}
              >
                <option value="auto-double">Double page on wide screens</option>
                <option value="single">Single page</option>
                <option value="double">Double page</option>
                <option value="webtoon">Long strip</option>
              </select>
            </div>
            <div className="setting-row">
              <div className="setting-row-meta"><strong>Default page fit</strong></div>
              <select
                className="select"
                style={{ width: 'auto', minWidth: 200 }}
                value={settings.defaultComicFitMode}
                onChange={(e) => onUpdateSettings({ ...settings, defaultComicFitMode: e.target.value as ComicFitMode })}
              >
                <option value="fit-screen">Fit screen</option>
                <option value="fit-width">Fit width</option>
                <option value="fit-height">Fit height</option>
                <option value="original">Original size</option>
              </select>
            </div>
            <div className="setting-row">
              <div className="setting-row-meta"><strong>Default reading direction</strong></div>
              <select
                className="select"
                style={{ width: 'auto', minWidth: 200 }}
                value={settings.defaultDirection}
                onChange={(e) => onUpdateSettings({ ...settings, defaultDirection: e.target.value as ReadingDirection })}
              >
                <option value="ltr">Left to right</option>
                <option value="rtl">Right to left (manga style)</option>
              </select>
            </div>
            <label className="check-row">
              <div className="check-row-text">
                <strong>Right side always goes forward</strong>
                <span>Even in manga (right-to-left) style, clicking or tapping the right edge goes to the next page.</span>
              </div>
              <input
                type="checkbox"
                checked={settings.rightSideAlwaysForward}
                onChange={(e) =>
                  onUpdateSettings({ ...settings, rightSideAlwaysForward: e.target.checked })
                }
              />
            </label>

            <div className="setting-row">
              <div className="setting-row-meta"><strong>Page bar position</strong></div>
              <select
                className="select"
                style={{ width: 'auto', minWidth: 200 }}
                value={settings.pageBarPosition}
                onChange={(e) => onUpdateSettings({ ...settings, pageBarPosition: e.target.value as PageBarPosition })}
              >
                <option value="bottom">Bottom</option>
                <option value="top">Top</option>
                <option value="left">Left</option>
                <option value="right">Right</option>
                <option value="hidden">Hidden</option>
              </select>
            </div>
            <div className="setting-row">
              <div className="setting-row-meta"><strong>Screen tap areas</strong></div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {(['left', 'center', 'right'] as const).map((zone) => (
                  <select
                    key={zone}
                    className="select"
                    aria-label={`${zone} tap area`}
                    style={{ width: 'auto', minWidth: 112 }}
                    value={settings.tapZones[zone]}
                    onChange={(e) =>
                      onUpdateSettings({
                        ...settings,
                        tapZones: { ...settings.tapZones, [zone]: e.target.value as TapZoneAction },
                      })
                    }
                  >
                    <option value="prev">{zone}: Previous</option>
                    <option value="next">{zone}: Next</option>
                    <option value="toggle-ui">{zone}: Menu</option>
                    <option value="none">{zone}: Nothing</option>
                  </select>
                ))}
              </div>
            </div>

            <label className="check-row">
              <div className="check-row-text">
                <strong>Keep pages crisp</strong>
                <span>Uses light sharpening tuned for your screen.</span>
              </div>
              <input
                type="checkbox"
                checked={settings.sharpScaling}
                onChange={(e) => onUpdateSettings({ ...settings, sharpScaling: e.target.checked })}
              />
            </label>

            <label className="check-row">
              <div className="check-row-text">
                <strong>Make pages clearer</strong>
                <span>
                  Cleans up small or blurry lines on this device. Never changes the original file. Cannot add missing detail and may distort small text.
                </span>
              </div>
              <input
                type="checkbox"
                disabled={!upscalerSupport.supported}
                checked={settings.clearerPagesEnabled && upscalerSupport.supported}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    clearerPagesEnabled: e.target.checked,
                    clearerPagesAutoDisabledReason: undefined,
                  })
                }
              />
            </label>
            {!upscalerSupport.supported && (
              <div className="notice-box warn">{upscalerSupport.reason}</div>
            )}

            <label className="check-row">
              <div className="check-row-text">
                <strong>Play a soft sound when turning pages</strong>
                <span>Plays a quiet paper sound when you move to the next page.</span>
              </div>
              <input
                type="checkbox"
                checked={settings.enableSound}
                disabled={!caps.hasWebAudio}
                onChange={(e) => onUpdateSettings({ ...settings, enableSound: e.target.checked })}
              />
            </label>

            <label className="check-row">
              <div className="check-row-text">
                <strong>Vibrate gently on page turns</strong>
                <span>
                  {caps.hasVibration
                    ? 'Gives a tiny tap when changing pages.'
                    : 'This device or browser does not support vibration.'}
                </span>
              </div>
              <input
                type="checkbox"
                checked={settings.enableHaptics}
                disabled={!caps.hasVibration}
                onChange={(e) => onUpdateSettings({ ...settings, enableHaptics: e.target.checked })}
              />
            </label>
          </section>

          <section className="settings-section">
            <h3>Comfort and readability</h3>
            <label className="check-row">
              <div className="check-row-text">
                <strong>Stronger text and border contrast</strong>
                <span>Makes lines and labels easier to see.</span>
              </div>
              <input
                type="checkbox"
                checked={settings.highContrast}
                onChange={(e) => onUpdateSettings({ ...settings, highContrast: e.target.checked })}
              />
            </label>
            <label className="check-row">
              <div className="check-row-text">
                <strong>Reduce movement</strong>
                <span>Turns off sliding and book-opening animations.</span>
              </div>
              <input
                type="checkbox"
                checked={settings.reduceAnimations}
                onChange={(e) => onUpdateSettings({ ...settings, reduceAnimations: e.target.checked })}
              />
            </label>
            <div className="setting-row">
              <div className="setting-row-meta">
                <strong className="tabular">Button and text size ({Math.round(settings.uiScale * 100)}%)</strong>
                <span>Makes menus bigger or smaller.</span>
              </div>
              <input
                type="range"
                min={0.85}
                max={1.3}
                step={0.05}
                value={settings.uiScale}
                onChange={(e) => onUpdateSettings({ ...settings, uiScale: Number(e.target.value) })}
              />
            </div>
          </section>

          <section className="settings-section" data-tick={cloudTick}>
            <h3>Connected online drives</h3>
            <div className="notice-box">
              Deckle only reads files you own. Sign-in details stay in this browser tab until you close it and are never included in backups.
            </div>
            <label className="check-row">
              <div className="check-row-text">
                <strong>Also delete downloaded copies when disconnecting</strong>
                <span>Frees up space on this device. Your reading progress stays safe.</span>
              </div>
              <input
                type="checkbox"
                checked={wipeOnUnlink}
                onChange={(e) => setWipeOnUnlink(e.target.checked)}
              />
            </label>
            {providers.map((p) => {
              const accs = p.getAccounts();
              return (
                <div key={p.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <strong>{p.displayName}</strong>
                    <span className="badge">{p.isConfigured() ? 'Ready' : 'Needs setup'}</span>
                  </div>
                  {accs.length === 0 ? (
                    <span className="subtle" style={{ fontSize: '0.82rem' }}>Not connected.</span>
                  ) : (
                    accs.map((a) => (
                      <div key={a.id} className="import-result-row">
                        <div>
                          <strong>{a.email || a.displayName}</strong>
                          <div className="subtle">
                            {p.isLinked(a.id) ? 'Connected' : 'Sign in again to read online books'}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn btn-danger"
                          style={{ minHeight: 32, fontSize: '0.8rem' }}
                          onClick={async () => {
                            await p.unlink(a.id, true);
                            if (wipeOnUnlink) {
                              for (const it of items) {
                                if (it.cloudRef?.accountId === a.id && it.offlineState === 'available-offline') {
                                  await removeOfflineCloudCopy(it);
                                }
                              }
                            }
                            setCloudTick((t) => t + 1);
                            await onCloudUnlinked(a.id, wipeOnUnlink);
                            onNotify('ok', `Disconnected ${p.displayName}.`);
                          }}
                        >
                          <Trash2 size={14} /> Disconnect {p.displayName}
                        </button>
                      </div>
                    ))
                  )}
                </div>
              );
            })}
          </section>

          <section className="settings-section">
            <h3>Saved books and backups</h3>
            {storageNotice && <div className="notice-box warn">{storageNotice}</div>}
            <div className="stats-grid">
              <div className="stat-card">
                <div className="stat-val">{storageStatus ? formatBytes(storageStatus.usageBytes) : '—'}</div>
                <div className="stat-label">Space used</div>
              </div>
              <div className="stat-card">
                <div className="stat-val">{storageStatus ? formatBytes(storageStatus.copiedLocalBytes) : '—'}</div>
                <div className="stat-label">Copied books ({storageStatus?.copiedLocalCount ?? 0})</div>
              </div>
              <div className="stat-card">
                <div className="stat-val">{storageStatus?.linkedLocalCount ?? 0}</div>
                <div className="stat-label">Linked in place</div>
              </div>
              <div className="stat-card">
                <div className="stat-val">{storageStatus ? formatBytes(storageStatus.offlineCloudBytes) : '—'}</div>
                <div className="stat-label">Online books saved here</div>
              </div>
              <div className="stat-card">
                <div className="stat-val">{storageStatus?.persisted ? 'Yes' : 'Not yet'}</div>
                <div className="stat-label">Kept saved on device</div>
              </div>
            </div>

            {caps.hasDirectoryPicker && (storageStatus?.copiedLocalCount ?? 0) > 0 && (
              <div className="notice-box" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between', alignItems: 'center' }}>
                <span>
                  {freeingSpace || 'Already have these books in a folder? Deckle matches by size and content, checks the original reads cleanly, and removes only its own copy.'}
                </span>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={Boolean(freeingSpace)}
                  onClick={() => void handleFreeUpSpace()}
                >
                  <FolderSearch size={15} /> Free up space
                </button>
              </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {caps.hasStoragePersist && !storageStatus?.persisted && (
                <button
                  type="button"
                  className="btn"
                  onClick={async () => {
                    const ok = await requestPersistentStorage();
                    setStorageStatus(await getStorageStatus(items));
                    onNotify(
                      ok ? 'ok' : 'warn',
                      ok
                        ? 'Your browser agreed to keep your books saved on this device.'
                        : 'Your browser did not lock storage yet. Adding Deckle to your home screen usually helps.',
                    );
                  }}
                >
                  Keep my books saved on this device
                </button>
              )}
              <button type="button" className="btn btn-primary" onClick={() => void handleExportBackup()}>
                <Download size={15} /> Save backup file
              </button>
              <button type="button" className="btn" onClick={() => backupInputRef.current?.click()}>
                <Upload size={15} /> Restore backup file
              </button>
              <input
                ref={backupInputRef}
                type="file"
                accept="application/json,.json"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) void handleImportBackup(f);
                }}
              />
            </div>

            <label className="check-row">
              <div className="check-row-text">
                <strong>Remove older downloaded copies automatically when full</strong>
                <span>Frees up space by removing the downloaded copy of books you have not opened recently. Your reading progress stays safe.</span>
              </div>
              <input
                type="checkbox"
                checked={settings.allowCloudLruEviction}
                onChange={(e) => onUpdateSettings({ ...settings, allowCloudLruEviction: e.target.checked })}
              />
            </label>
            {settings.allowCloudLruEviction && (
              <div className="field">
                <label className="tabular">Space limit for downloaded online books ({settings.cloudCacheLimitMb} MB)</label>
                <input
                  type="range"
                  min={128}
                  max={4096}
                  step={128}
                  value={settings.cloudCacheLimitMb}
                  onChange={(e) => onUpdateSettings({ ...settings, cloudCacheLimitMb: Number(e.target.value) })}
                />
              </div>
            )}
          </section>

          <section className="settings-section">
            <h3>Your reading time</h3>
            <div className="stats-grid">
              <div className="stat-card">
                <div className="stat-val">{stats.totalPagesRead}</div>
                <div className="stat-label">Pages turned</div>
              </div>
              <div className="stat-card">
                <div className="stat-val">{totalMinutes}m</div>
                <div className="stat-label">Time spent reading</div>
              </div>
              <div className="stat-card">
                <div className="stat-val">{stats.currentStreakDays}d</div>
                <div className="stat-label">Days in a row</div>
              </div>
              <div className="stat-card">
                <div className="stat-val">{stats.longestStreakDays}d</div>
                <div className="stat-label">Best streak</div>
              </div>
            </div>
          </section>

          <section className="settings-section">
            <h3>About {APP_CONFIG.name}</h3>
            <div style={{ fontSize: '0.86rem', lineHeight: 1.5 }} className="muted">
              {APP_CONFIG.name} {APP_CONFIG.version}. No ads, no tracking, no account required. All books and progress stay on this device.
              <div style={{ marginTop: 8, color: 'var(--text)' }}>{APP_CONFIG.authorCredit}</div>
            </div>
          </section>
        </div>

        <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
          <span className="subtle" style={{ fontSize: '0.8rem' }}>{APP_CONFIG.authorCredit}</span>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
