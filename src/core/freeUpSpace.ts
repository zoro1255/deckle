import type { LibraryItem } from '../types/library';
import { sha256Hex } from './formatDetection';
import { deleteFileBlob, putItem, readFileBlob, saveDirHandle } from './storage';

export interface ScannedDirFile {
  file: File;
  handle: FileSystemFileHandle;
  relativePath: string;
}

const SUPPORTED_EXT_RE = /\.(cbz|cbr|cb7|cbt|pdf|epub|txt|jpe?g|png|webp|gif|avif)$/i;

/**
 * Recursively list supported book/comic files under a picked directory handle.
 * Never modifies or deletes any user files.
 */
export async function scanDirectoryHandle(
  rootHandle: FileSystemDirectoryHandle,
  prefix = '',
  maxDepth = 5,
): Promise<ScannedDirFile[]> {
  if (maxDepth < 0) return [];
  const results: ScannedDirFile[] = [];
  const iterable = rootHandle as FileSystemDirectoryHandle & {
    entries?: () => AsyncIterable<[string, FileSystemHandle]>;
  };
  if (typeof iterable.entries !== 'function') return results;

  for await (const [name, handle] of iterable.entries()) {
    if (name.startsWith('.') || name === '__MACOSX') continue;
    const rel = prefix ? `${prefix}/${name}` : name;
    if (handle.kind === 'directory') {
      const sub = await scanDirectoryHandle(handle as FileSystemDirectoryHandle, rel, maxDepth - 1);
      results.push(...sub);
    } else if (handle.kind === 'file' && SUPPORTED_EXT_RE.test(name)) {
      try {
        const fh = handle as FileSystemFileHandle;
        const file = await fh.getFile();
        results.push({ file, handle: fh, relativePath: rel });
      } catch {
        // Skip unreadable entry cleanly
      }
    }
  }
  return results;
}

export async function computeFullContentHash(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  return sha256Hex(buf);
}

export interface FreeUpSpaceReport {
  freedCount: number;
  freedBytes: number;
  skippedCount: number;
  updatedItems: LibraryItem[];
}

/**
 * Matches already-copied local books against files in a user-picked original folder
 * by EXACT byte size + full SHA-256 content hash, confirms the original reads cleanly,
 * then deletes ONLY Deckle's internal copy and links the item to the original folder.
 * Never modifies or deletes any user file.
 */
export async function freeUpSpaceFromFolder(
  items: LibraryItem[],
  dirHandle: FileSystemDirectoryHandle,
  onProgress?: (label: string) => void,
): Promise<FreeUpSpaceReport> {
  const candidates = items.filter(
    (it) =>
      it.sourceKind === 'local' &&
      !it.isDemo &&
      it.blobKey &&
      (it.blobStorage === 'opfs' || it.blobStorage === 'idb'),
  );
  if (candidates.length === 0) {
    return { freedCount: 0, freedBytes: 0, skippedCount: 0, updatedItems: [] };
  }

  onProgress?.('Checking files in the folder you picked…');
  const scanned = await scanDirectoryHandle(dirHandle);

  // Index candidates by exact file size first (fast filter before hashing)
  const scannedBySize = new Map<number, ScannedDirFile[]>();
  for (const s of scanned) {
    const arr = scannedBySize.get(s.file.size) ?? [];
    arr.push(s);
    scannedBySize.set(s.file.size, arr);
  }

  const dirKey = `dir-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  let dirSaved = false;
  let freedCount = 0;
  let freedBytes = 0;
  let skippedCount = 0;
  const updatedItems: LibraryItem[] = [];
  const origHashCache = new Map<string, string>();

  for (let i = 0; i < candidates.length; i++) {
    const item = candidates[i];
    onProgress?.(`Checking ${i + 1} of ${candidates.length}: ${item.title}…`);

    const storedBlob = item.blobKey ? await readFileBlob(item.blobKey, item.blobStorage) : null;
    if (!storedBlob) {
      skippedCount++;
      continue;
    }

    const sizeMatches = scannedBySize.get(storedBlob.size);
    if (!sizeMatches || sizeMatches.length === 0) {
      skippedCount++;
      continue;
    }

    let storedHash: string;
    try {
      storedHash = await computeFullContentHash(storedBlob);
    } catch {
      skippedCount++;
      continue;
    }

    let matched: ScannedDirFile | null = null;
    for (const candidate of sizeMatches) {
      let candHash = origHashCache.get(candidate.relativePath);
      if (!candHash) {
        try {
          candHash = await computeFullContentHash(candidate.file);
          origHashCache.set(candidate.relativePath, candHash);
        } catch {
          continue;
        }
      }
      if (candHash === storedHash) {
        // Verify original reads cleanly before deleting Deckle's copy
        try {
          const reRead = await candidate.handle.getFile();
          const probe = await reRead.slice(0, Math.min(64, reRead.size)).arrayBuffer();
          if (reRead.size === storedBlob.size && probe.byteLength > 0) {
            matched = candidate;
            break;
          }
        } catch {
          continue;
        }
      }
    }

    if (!matched) {
      skippedCount++;
      continue;
    }

    if (!dirSaved) {
      await saveDirHandle(dirKey, dirHandle.name, dirHandle);
      dirSaved = true;
    }

    const oldBlobKey = item.blobKey!;
    const updated: LibraryItem = {
      ...item,
      sourceKind: 'linked-handle',
      blobStorage: 'dir-handle',
      blobKey: undefined,
      dirHandleKey: dirKey,
      relativePath: matched.relativePath,
      lastError: undefined,
    };
    await putItem(updated);
    await deleteFileBlob(oldBlobKey);
    updatedItems.push(updated);
    freedCount++;
    freedBytes += storedBlob.size;
  }

  return { freedCount, freedBytes, skippedCount, updatedItems };
}
