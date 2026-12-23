export interface PlatformCapabilities {
  hasFileSystemAccess: boolean;
  hasDirectoryPicker: boolean;
  hasOPFS: boolean;
  hasIndexedDB: boolean;
  hasStoragePersist: boolean;
  hasStorageEstimate: boolean;
  hasWebGL: boolean;
  hasVibration: boolean;
  hasWebAudio: boolean;
  hasFileHandling: boolean;
  hasClipboard: boolean;
  hasWakeLock: boolean;
  isStandalonePWA: boolean;
  isIOS: boolean;
  isSafari: boolean;
  isTouchDevice: boolean;
  prefersReducedMotion: boolean;
  supportsAvif?: boolean;
}

let cachedCaps: PlatformCapabilities | null = null;

function detectWebGL(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    const gl =
      canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext('webgl', { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext('experimental-webgl');
    if (!gl) return false;
    const ext = (gl as WebGLRenderingContext).getExtension?.('WEBGL_lose_context');
    ext?.loseContext?.();
    return true;
  } catch {
    return false;
  }
}

export function detectPlatformCapabilities(): PlatformCapabilities {
  if (cachedCaps) return cachedCaps;

  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      hasFileSystemAccess: false,
      hasDirectoryPicker: false,
      hasOPFS: false,
      hasIndexedDB: false,
      hasStoragePersist: false,
      hasStorageEstimate: false,
      hasWebGL: false,
      hasVibration: false,
      hasWebAudio: false,
      hasFileHandling: false,
      hasClipboard: false,
      hasWakeLock: false,
      isStandalonePWA: false,
      isIOS: false,
      isSafari: false,
      isTouchDevice: false,
      prefersReducedMotion: false,
    };
  }

  const ua = navigator.userAgent || '';
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isSafari =
    /^((?!chrome|android|crios|fxios|edgios).)*safari/i.test(ua);
  const isStandalonePWA =
    window.matchMedia?.('(display-mode: standalone)')?.matches === true ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;

  const caps: PlatformCapabilities = {
    hasFileSystemAccess: typeof (window as Window & { showOpenFilePicker?: unknown }).showOpenFilePicker === 'function',
    hasDirectoryPicker: typeof (window as Window & { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function',
    hasOPFS: typeof navigator.storage?.getDirectory === 'function',
    hasIndexedDB: typeof indexedDB !== 'undefined',
    hasStoragePersist: typeof navigator.storage?.persist === 'function',
    hasStorageEstimate: typeof navigator.storage?.estimate === 'function',
    hasWebGL: detectWebGL(),
    hasVibration: typeof navigator.vibrate === 'function',
    hasWebAudio:
      typeof window.AudioContext === 'function' ||
      typeof (window as Window & { webkitAudioContext?: unknown }).webkitAudioContext === 'function',
    hasFileHandling: 'launchQueue' in window,
    hasClipboard: typeof navigator.clipboard?.writeText === 'function',
    hasWakeLock: 'wakeLock' in navigator,
    isStandalonePWA,
    isIOS,
    isSafari,
    isTouchDevice:
      (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) ||
      navigator.maxTouchPoints > 0,
    prefersReducedMotion:
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  };

  cachedCaps = caps;
  return caps;
}

/** Asynchronously detect AVIF decoding support in the current browser. */
export async function detectAvifSupport(): Promise<boolean> {
  if (typeof createImageBitmap !== 'function' && typeof Image === 'undefined') return false;
  // Minimal valid 1x1 AVIF data URL
  const avifData =
    'data:image/avif;base64,AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADybWV0YQAAAAAAAAAoaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAGxpYmF2aWYAAAAADnBpdG0AAAAAAAEAAAAeaWxvYwAAAABEAAABAAEAAAABAAABGgAAAB0AAAAoaWluZgAAAAAAAQAAABppbmZlAgAAAAABAABhdjAxQ29sb3IAAAAAamlwcnAAAABLaXBjbwAAABRpc3BlAAAAAAAAAAEAAAABAAAAEHBpeGkAAAAAAwgICAAAAAxhdjFDgQ0MAAAAABNjb2xybmNseAACAAIAAYAAAAAXaXBtYQAAAAAAAAABAAEEAQKDBAAAACVtZGF0EgAKCBgANogQEAwgMg8f8D///8WfhwB8+ErK42A=';
  try {
    const res = await fetch(avifData);
    const blob = await res.blob();
    if (typeof createImageBitmap === 'function') {
      const bmp = await createImageBitmap(blob);
      bmp.close();
      return true;
    }
    return await new Promise<boolean>((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img.width > 0);
      img.onerror = () => resolve(false);
      img.src = avifData;
    });
  } catch {
    return false;
  }
}

export function resetPlatformCapabilitiesCache(): void {
  cachedCaps = null;
}

export function isImageLikeBatch(fileNames: string[]): boolean {
  if (fileNames.length === 0) return false;
  return fileNames.every((n) => /\.(jpe?g|png|webp|gif|avif|bmp)$/i.test(n));
}

export function getDeviceStorageNotice(caps: PlatformCapabilities): string | null {
  if (caps.isIOS && !caps.isStandalonePWA) {
    return 'In Safari tabs on iPhone and iPad, saved books may be cleared after 7 days without opening Deckle. Add Deckle to your Home Screen to keep them safer, and save a backup file now and then.';
  }
  if (caps.isSafari && !caps.isStandalonePWA) {
    return 'In Safari tabs, saved books may be cleared after 7 days without visiting Deckle. Save a backup file periodically from Settings.';
  }
  return null;
}
