import type {
  Collection,
  FormatType,
  LibraryItem,
  ReadingProgress,
  WatchedFolder,
} from '../types/library';
import { pickAutoShelfId } from '../core/shelfUtils';
import { CloudError, type CloudFile } from '../types/cloud';
import {
  classifyLibraryItem,
  detectFormatBySignature,
  isSupportedExtension,
} from '../core/formatDetection';
import { parseSeriesFromMetadataOrFilename } from '../core/seriesParser';
import {
  createThumbnailBlob,
  extractDominantColorFromBlob,
  generateProceduralCoverBlob,
  pickBookPalette,
} from '../core/coverGenerator';
import {
  deleteFileBlob,
  enforceCloudLruEviction,
  putItem,
  putWatchedFolder,
  saveFileBlob,
} from '../core/storage';
import { getCloudProvider } from './CloudProvider';

export function makeCloudProgressKey(providerId: string, fileId: string): string {
  return `cloud:${providerId}:${fileId}`;
}

function guessFormatFromCloudFile(file: CloudFile): FormatType {
  if (file.isNativeWorkspaceDoc) return 'pdf';
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (ext === 'cbz') return 'cbz';
  if (ext === 'cbr') return 'cbr';
  if (ext === 'cb7') return 'cb7';
  if (ext === 'cbt') return 'cbt';
  if (ext === 'pdf') return 'pdf';
  if (ext === 'epub') return 'epub';
  if (ext === 'txt') return 'txt';
  if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'].includes(ext)) return 'images';
  if (file.mimeType === 'application/pdf') return 'pdf';
  if (file.mimeType === 'application/epub+zip') return 'epub';
  return 'unknown';
}

/** Add a cloud file entry to the library (cloud-only until read or kept offline). */
export async function addCloudFileToLibrary(
  file: CloudFile,
  existingItems: LibraryItem[],
  shelves?: Collection[],
  folderName?: string,
): Promise<LibraryItem> {
  const resolvedFolder = folderName?.trim() || file.folderName?.trim() || undefined;
  const progressKey = makeCloudProgressKey(file.providerId, file.id);
  const existing = existingItems.find((it) => it.progressKey === progressKey);
  if (existing) {
    // Update metadata if remote changed, keep progress intact
    const updated: LibraryItem = {
      ...existing,
      title: existing.title || file.name,
      fileName: file.name,
      fileSize: file.sizeBytes ?? existing.fileSize,
      sourceFolder: resolvedFolder ?? existing.sourceFolder,
      sourceFolderStatus: resolvedFolder ? 'cloud' : existing.sourceFolderStatus ?? 'cloud',
      cloudRef: {
        ...existing.cloudRef!,
        folderName: resolvedFolder ?? existing.cloudRef?.folderName,
        modifiedTime: file.modifiedTime ?? existing.cloudRef?.modifiedTime,
        checksum: file.checksum ?? existing.cloudRef?.checksum,
        sizeBytes: file.sizeBytes ?? existing.cloudRef?.sizeBytes,
        mimeType: file.mimeType,
        isNativeWorkspaceDoc: file.isNativeWorkspaceDoc,
      },
    };
    await putItem(updated);
    return updated;
  }

  const format = guessFormatFromCloudFile(file);
  const parsed = parseSeriesFromMetadataOrFilename(file.name);
  const classification = classifyLibraryItem({ format, fileName: file.name });
  const palette = pickBookPalette(`${file.providerId}:${file.id}`);
  const itemId = `cloud-${file.providerId}-${file.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 28)}-${Date.now().toString(36)}`;
  const coverKey = `cover-${itemId}`;

  const cover = await generateProceduralCoverBlob({
    title: parsed.title,
    subtitle: `${file.providerId === 'google-drive' ? 'Google Drive' : file.providerId}`,
    badge: file.isNativeWorkspaceDoc ? 'EXPORT PDF' : format.toUpperCase(),
    baseColor: palette.spine,
    accentColor: palette.accent,
    isDemo: false,
  });
  await saveFileBlob(coverKey, cover);

  const now = Date.now();
  const item: LibraryItem = {
    id: itemId,
    progressKey,
    title: parsed.title,
    series: parsed.series,
    seriesKey: parsed.seriesKey,
    number: parsed.number,
    volume: parsed.volume,
    fileName: file.name,
    fileSize: file.sizeBytes ?? 0,
    format,
    detectedMime: file.mimeType,
    detectionConfidence: 'medium',
    detectionReason:
      'Added from cloud drive by extension/MIME. Magic bytes will be confirmed once downloaded.',
    isHeuristic: true,
    section: classification.section,
    sectionManualOverride: false,
    isManga: classification.isManga,
    isWebtoon: classification.isWebtoon,
    defaultDirection: classification.defaultDirection,
    pageCount: 1,
    coverBlobKey: coverKey,
    coverPageIndex: 0,
    spineColor: palette.spine,
    accentColor: palette.accent,
    hasCover: false,
    sourceKind: 'cloud',
    sourceFolder: resolvedFolder,
    sourceFolderStatus: 'cloud',
    offlineState: 'cloud-only',
    blobStorage: 'none',
    cloudRef: {
      providerId: file.providerId,
      accountId: file.accountId,
      fileId: file.id,
      folderName: resolvedFolder,
      modifiedTime: file.modifiedTime,
      checksum: file.checksum,
      sizeBytes: file.sizeBytes,
      mimeType: file.mimeType,
      isNativeWorkspaceDoc: file.isNativeWorkspaceDoc,
    },
    collectionIds: (() => {
      if (!shelves || classification.section === 'needs_review') return [];
      const sid = pickAutoShelfId(
        { section: classification.section, isManga: classification.isManga },
        shelves,
      );
      return sid ? [sid] : [];
    })(),
    tags: ['cloud'],
    addedAt: now,
    lastAccessAt: now,
  };
  await putItem(item);
  return item;
}

/** Check if the remote cloud file changed relative to our saved reading progress. */
export function hasRemoteFileChanged(
  item: LibraryItem,
  progress: ReadingProgress | undefined,
  remoteMeta?: CloudFile,
): boolean {
  if (!progress || !item.cloudRef) return false;
  const latestModified = remoteMeta?.modifiedTime ?? item.cloudRef.modifiedTime;
  const latestChecksum = remoteMeta?.checksum ?? item.cloudRef.checksum;
  if (
    progress.remoteChecksum &&
    latestChecksum &&
    progress.remoteChecksum !== latestChecksum
  ) {
    return true;
  }
  if (
    progress.remoteModifiedTime &&
    latestModified &&
    progress.remoteModifiedTime !== latestModified
  ) {
    return true;
  }
  return false;
}

/**
 * Download a cloud item for offline reading ("Keep offline") or on-demand read fallback.
 * Verifies magic bytes, verifies byte size if reported, supports resume via retry,
 * and enforces opt-in LRU eviction without ever deleting progress.
 */
export async function downloadCloudItemOffline(
  item: LibraryItem,
  allItems: LibraryItem[],
  opts: {
    onProgress?: (loaded: number, total?: number) => void;
    signal?: AbortSignal;
    allowLruEviction?: boolean;
    cloudCacheLimitMb?: number;
  } = {},
): Promise<{ item: LibraryItem; blob: Blob }> {
  if (!item.cloudRef) {
    throw new CloudError('UNSUPPORTED', 'Item is not linked to a cloud provider.');
  }
  const provider = getCloudProvider(item.cloudRef.providerId);
  const res = await provider.download(item.cloudRef.accountId, item.cloudRef.fileId, {
    onProgress: opts.onProgress,
    signal: opts.signal,
  });

  // Verify size when known and not exported from native Workspace doc
  if (
    !res.usedExport &&
    item.cloudRef.sizeBytes &&
    item.cloudRef.sizeBytes > 0 &&
    res.blob.size !== item.cloudRef.sizeBytes
  ) {
    throw new CloudError(
      'CORRUPT',
      `Download appears incomplete or corrupt (got ${res.blob.size} bytes, expected ${item.cloudRef.sizeBytes}). Please retry.`,
      true,
    );
  }

  // Confirm format by magic bytes after download
  const header = new Uint8Array(await res.blob.slice(0, 512).arrayBuffer());
  const sig = detectFormatBySignature(header, item.fileName);
  if (sig.isKnownUnsupported) {
    throw new CloudError('UNSUPPORTED', sig.unsupportedReason || sig.reason, false);
  }
  const confirmedFormat: FormatType =
    res.usedExport ? 'pdf' : sig.format !== 'unknown' ? sig.format : item.format;

  const blobKey = item.blobKey || `cloud-blob-${item.id}`;
  const backend = await saveFileBlob(blobKey, res.blob);

  // Extract dominant color / cover thumb if loose image
  let spineColor = item.spineColor;
  let coverBlobKey = item.coverBlobKey;
  let hasCover = item.hasCover;
  if (confirmedFormat === 'images') {
    const thumb = (await createThumbnailBlob(res.blob)) ?? res.blob;
    const dom = await extractDominantColorFromBlob(thumb);
    if (dom) spineColor = dom;
    coverBlobKey = coverBlobKey || `cover-${item.id}`;
    await saveFileBlob(coverBlobKey, thumb);
    hasCover = true;
  }

  const updated: LibraryItem = {
    ...item,
    format: confirmedFormat,
    fileSize: res.blob.size,
    offlineState: 'available-offline',
    blobStorage: backend,
    blobKey,
    spineColor,
    coverBlobKey,
    hasCover,
    detectionConfidence: sig.confidence,
    detectionReason: `Confirmed by magic bytes after download: ${sig.reason}`,
    lastAccessAt: Date.now(),
    lastError: undefined,
  };
  await putItem(updated);

  if (opts.allowLruEviction && opts.cloudCacheLimitMb && opts.cloudCacheLimitMb > 0) {
    await enforceCloudLruEviction(
      [...allItems.filter((x) => x.id !== updated.id), updated],
      opts.cloudCacheLimitMb * 1024 * 1024,
      updated.id,
    );
  }

  return { item: updated, blob: res.blob };
}

/** Remove downloaded offline copy of a cloud file while preserving library entry & progress! */
export async function removeOfflineCloudCopy(item: LibraryItem): Promise<LibraryItem> {
  if (item.blobKey) await deleteFileBlob(item.blobKey);
  const updated: LibraryItem = {
    ...item,
    offlineState: 'cloud-only',
    blobStorage: 'none',
    blobKey: undefined,
  };
  await putItem(updated);
  return updated;
}

/**
 * Manually / on-open check a watched cloud folder for newly added supported files.
 * NOTE: No background sync is claimed (unreliable/unavailable across mobile browsers, especially iOS).
 */
export async function checkWatchedFolder(
  folder: WatchedFolder,
): Promise<{ folder: WatchedFolder; newFiles: CloudFile[] }> {
  const provider = getCloudProvider(folder.providerId);
  if (!provider.isLinked(folder.accountId)) {
    throw new CloudError(
      'TOKEN_EXPIRED',
      'Reconnect your cloud account to check watched folders.',
      true,
    );
  }
  const listing = await provider.listFolder(folder.accountId, folder.folderId);
  const known = new Set(folder.knownFileIds);
  const supported = listing.files.filter(
    (f) => !f.isFolder && (isSupportedExtension(f.name) || f.isNativeWorkspaceDoc),
  );
  const newFiles = supported.filter((f) => !known.has(f.id));
  const updated: WatchedFolder = {
    ...folder,
    lastCheckedAt: Date.now(),
    knownFileIds: supported.map((f) => f.id),
  };
  await putWatchedFolder(updated);
  return { folder: updated, newFiles };
}
