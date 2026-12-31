import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';

type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => Promise<void> | void;
};

type FullscreenElement = HTMLElement & {
  webkitRequestFullscreen?: (options?: FullscreenOptions) => Promise<void> | void;
};

let cachedFullscreen = false;
const listeners = new Set<(fullscreen: boolean) => void>();

function notify(fullscreen: boolean): void {
  if (fullscreen === cachedFullscreen) return;
  cachedFullscreen = fullscreen;
  for (const fn of listeners) fn(fullscreen);
}

export function isTauriApp(): boolean {
  try {
    return isTauri();
  } catch {
    return false;
  }
}

export function getBrowserFullscreenElement(): Element | null {
  if (typeof document === 'undefined') return null;
  const doc = document as FullscreenDocument;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

export function canToggleFullscreen(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (isTauriApp()) return true;
  const doc = document as FullscreenDocument;
  const el = document.documentElement as FullscreenElement;
  const stdSupported =
    doc.fullscreenEnabled !== false && typeof el?.requestFullscreen === 'function';
  const webkitSupported =
    doc.webkitFullscreenEnabled !== false && typeof el?.webkitRequestFullscreen === 'function';
  return stdSupported || webkitSupported;
}

export function isFullscreenSync(): boolean {
  if (isTauriApp()) return cachedFullscreen;
  return getBrowserFullscreenElement() !== null;
}

export async function isFullscreen(): Promise<boolean> {
  if (isTauriApp()) {
    try {
      const fs = await getCurrentWindow().isFullscreen();
      cachedFullscreen = fs;
      return fs;
    } catch {
      return cachedFullscreen;
    }
  }
  const fs = getBrowserFullscreenElement() !== null;
  cachedFullscreen = fs;
  return fs;
}

export async function enterFullscreen(): Promise<boolean> {
  if (typeof document === 'undefined') return false;
  if (isTauriApp()) {
    await getCurrentWindow().setFullscreen(true);
    notify(true);
    return true;
  }
  const el = document.documentElement as FullscreenElement;
  if (typeof el.requestFullscreen === 'function') {
    try {
      await el.requestFullscreen({ navigationUI: 'hide' });
    } catch {
      // Retry without options for engines that reject FullscreenOptions
      await el.requestFullscreen();
    }
    const fs = getBrowserFullscreenElement() !== null;
    notify(fs);
    return fs;
  }
  if (typeof el.webkitRequestFullscreen === 'function') {
    await el.webkitRequestFullscreen();
    const fs = getBrowserFullscreenElement() !== null;
    notify(fs);
    return fs;
  }
  return false;
}

export async function exitFullscreen(): Promise<boolean> {
  if (typeof document === 'undefined') return false;
  if (isTauriApp()) {
    await getCurrentWindow().setFullscreen(false);
    notify(false);
    return false;
  }
  const doc = document as FullscreenDocument;
  if (!getBrowserFullscreenElement()) {
    notify(false);
    return false;
  }
  if (typeof doc.exitFullscreen === 'function') {
    await doc.exitFullscreen();
    const fs = getBrowserFullscreenElement() !== null;
    notify(fs);
    return fs;
  }
  if (typeof doc.webkitExitFullscreen === 'function') {
    await doc.webkitExitFullscreen();
    const fs = getBrowserFullscreenElement() !== null;
    notify(fs);
    return fs;
  }
  return getBrowserFullscreenElement() !== null;
}

export async function toggleFullscreen(): Promise<boolean> {
  const active = await isFullscreen();
  return active ? exitFullscreen() : enterFullscreen();
}

export function subscribeFullscreenChange(cb: (fullscreen: boolean) => void): () => void {
  listeners.add(cb);

  if (typeof document === 'undefined') {
    return () => {
      listeners.delete(cb);
    };
  }

  const onBrowserChange = () => {
    const fs = getBrowserFullscreenElement() !== null;
    if (fs === cachedFullscreen) {
      cb(fs);
      return;
    }
    notify(fs);
  };

  document.addEventListener('fullscreenchange', onBrowserChange);
  document.addEventListener('webkitfullscreenchange', onBrowserChange);

  let unlistenTauri: (() => void) | undefined;
  let disposed = false;

  if (isTauriApp()) {
    const win = getCurrentWindow();
    void win
      .isFullscreen()
      .then((fs) => {
        if (disposed) return;
        cachedFullscreen = fs;
        cb(fs);
      })
      .catch(() => {});
    void win
      .onResized(() => {
        void win
          .isFullscreen()
          .then((fs) => {
            if (disposed) return;
            notify(fs);
          })
          .catch(() => {});
      })
      .then((fn) => {
        if (disposed) fn();
        else unlistenTauri = fn;
      })
      .catch(() => {});
  }

  return () => {
    disposed = true;
    listeners.delete(cb);
    document.removeEventListener('fullscreenchange', onBrowserChange);
    document.removeEventListener('webkitfullscreenchange', onBrowserChange);
    unlistenTauri?.();
  };
}
