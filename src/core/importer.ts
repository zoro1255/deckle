import { APP_CONFIG } from '../config/appConfig';
import type {
  Collection,
  FormatType,
  LibraryItem,
  SeriesOverride,
  SourceFolderStatus,
} from '../types/library';
import { pickAutoShelfId } from './shelfUtils';
import { extractFolderFromRelativePath } from './librarySearch';
import {
  classifyLibraryItem,
  detectFormatBySignature,
  hasPdfEncryptMarker,
  isImageFileName,
  naturalCompare,
  sha256Hex,
} from './formatDetection';
import { inspectArchiveBlob } from './archiveService';
import { inspectPdfBlob } from './pdfService';
import { parseSeriesFromMetadataOrFilename } from './seriesParser';
import {
  createThumbnailBlob,
  extractDominantColorFromBlob,
  generateProceduralCoverBlob,
  pickBookPalette,
} from './coverGenerator';
import {
  deleteItemRecord,
  putItem,
  saveFileBlob,
  saveFsHandle,
} from './storage';
import { detectPlatformCapabilities } from './platform';

export interface ImportTimings {
  msIdentify: number;
  msCover: number;
  msSave: number;
  msTotal: number;
}

export interface ImportOutcome {
  status: 'imported' | 'duplicate' | 'unsupported' | 'drm' | 'error' | 'cancelled';
  fileName: string;
  item?: LibraryItem;
  message: string;
  timings?: ImportTimings;
}

export interface ImportOptions {
  existingItems: LibraryItem[];
  seriesOverrides: SeriesOverride[];
  shelves?: Collection[];
  fsHandle?: FileSystemFileHandle;
  dirHandleKey?: string;
  relativePath?: string;
  sourceFolder?: string;
  sourceRelativePath?: string;
  sourceFolderStatus?: SourceFolderStatus;
  linkOnly?: boolean;
  signal?: AbortSignal;
  /** Called immediately when the placeholder book appears on the shelf (before cover/details finish). */
  onItemAppeared?: (item: LibraryItem) => void;
  /** Called when the book finishes filling in its real cover and details. */
  onItemUpdated?: (item: LibraryItem) => void;
  /** Called if a placeholder book had to be removed (locked/corrupt/unsupported/cancelled). */
  onItemRemoved?: (itemId: string) => void;
  onProgress?: (label: string, fraction: number) => void;
}

function makeId(prefix = 'item'): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function checkAborted(signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted);
}

/**
 * Add a book to the shelf immediately, then fill in its real cover, spine color,
 * page count, and title in the background without unpacking all pages.
 */
export async function importSingleFile(
  file: File,
  opts: ImportOptions,
): Promise<ImportOutcome> {
  const {
    existingItems,
    seriesOverrides,
    fsHandle,
    dirHandleKey,
    relativePath,
    sourceFolder,
    sourceRelativePath,
    sourceFolderStatus,
    linkOnly,
    signal,
    onItemAppeared,
    onItemUpdated,
    onItemRemoved,
    onProgress,
  } = opts;

  const t0 = performance.now();

  if (checkAborted(signal)) {
    return { status: 'cancelled', fileName: file.name, message: 'Cancelled.' };
  }

  if (file.size === 0) {
    return {
      status: 'error',
      fileName: file.name,
      message: 'This file is empty (0 bytes).',
    };
  }

  let headerBytes: Uint8Array;
  try {
    headerBytes = new Uint8Array(await file.slice(0, 512).arrayBuffer());
  } catch {
    return {
      status: 'error',
      fileName: file.name,
      message: 'Could not open this file.',
    };
  }

  const sig = detectFormatBySignature(headerBytes, file.name);
  if (sig.isKnownUnsupported) {
    return {
      status: 'unsupported',
      fileName: file.name,
      message: sig.unsupportedReason || 'This file type is not supported yet.',
    };
  }

  if (sig.format === 'unknown') {
    return {
      status: 'unsupported',
      fileName: file.name,
      message: 'Deckle does not recognize this file type. Supported files: CBZ, CBR, CB7, CBT, PDF, EPUB, TXT, and images.',
    };
  }

  // Fast duplicate check using file size + first 64 KB + last 64 KB (never reads whole file!)
  const sampleFirst = await file.slice(0, 65536).arrayBuffer();
  const sampleLast =
    file.size > 65536 ? await file.slice(file.size - 65536).arrayBuffer() : new ArrayBuffer(0);
  const combined = new Uint8Array(8 + sampleFirst.byteLength + sampleLast.byteLength);
  new DataView(combined.buffer).setFloat64(0, file.size, true);
  combined.set(new Uint8Array(sampleFirst), 8);
  combined.set(new Uint8Array(sampleLast), 8 + sampleFirst.byteLength);
  const fileHash = await sha256Hex(combined.buffer);

  const dup = existingItems.find((it) => it.fileHash && it.fileHash === fileHash);
  if (dup) {
    return {
      status: 'duplicate',
      fileName: file.name,
      item: dup,
      message: `Already on your shelf as "${dup.title}".`,
    };
  }

  const tIdentify = performance.now();

  // Phase 1: Put a placeholder item on the shelf IMMEDIATELY so the user sees instant response.
  const itemId = makeId('item');
  const parsedQuick = parseSeriesFromMetadataOrFilename(file.name);
  const palette = pickBookPalette(`${parsedQuick.seriesKey}:${file.name}`);
  const quickClass = classifyLibraryItem({ format: sig.format, fileName: file.name });
  const now = Date.now();

  const placeholder: LibraryItem = {
    id: itemId,
    progressKey: `local:${itemId}`,
    title: parsedQuick.title,
    series: parsedQuick.series,
    seriesKey: parsedQuick.seriesKey,
    number: parsedQuick.number,
    volume: parsedQuick.volume,
    year: parsedQuick.year,
    fileName: file.name,
    fileSize: file.size,
    fileHash,
    format: sig.format,
    detectedMime: sig.mime,
    detectionConfidence: sig.confidence,
    detectionReason: 'Checking file details…',
    isHeuristic: true,
    section: quickClass.section,
    sectionManualOverride: false,
    isManga: quickClass.isManga,
    isWebtoon: quickClass.isWebtoon,
    defaultDirection: quickClass.defaultDirection,
    pageCount: 1,
    coverPageIndex: 0,
    spineColor: palette.spine,
    accentColor: palette.accent,
    hasCover: false,
    importPending: true,
    sourceKind: linkOnly && (fsHandle || (dirHandleKey && relativePath)) ? 'linked-handle' : 'local',
    offlineState: 'available-offline',
    blobStorage: 'none',
    collectionIds: [],
    tags: [],
    addedAt: now,
    lastAccessAt: now,
  };

  onItemAppeared?.(placeholder);
  onProgress?.(`Checking ${file.name}…`, 0.2);

  if (checkAborted(signal)) {
    onItemRemoved?.(itemId);
    return { status: 'cancelled', fileName: file.name, message: 'Cancelled.' };
  }

  // Phase 2: Save raw original file untouched (never unpack pages, never re-compress)
  // AND inspect + generate cover in parallel!
  let blobStorage: LibraryItem['blobStorage'] = 'none';
  let blobKey: string | undefined;
  let fsHandleKey: string | undefined;
  let msSave = 0;

  const saveTask = (async () => {
    const ts = performance.now();
    if (linkOnly && dirHandleKey && relativePath) {
      blobStorage = 'dir-handle';
    } else if (linkOnly && fsHandle) {
      fsHandleKey = `fsh-${itemId}`;
      await saveFsHandle(fsHandleKey, fsHandle);
      blobStorage = 'fs-handle';
    } else {
      blobKey = `blob-${itemId}`;
      blobStorage = await saveFileBlob(blobKey, file);
    }
    msSave = performance.now() - ts;
  })();

  let format: FormatType = sig.format;
  let pageCount = 1;
  let comicInfo;
  let coverAspectRatio: number | undefined;
  let spineColor = palette.spine;
  let hasCover = false;
  let coverBlobKey: string | undefined;
  let epubTitle: string | undefined;
  let epubAuthor: string | undefined;
  let pdfMeta: Awaited<ReturnType<typeof inspectPdfBlob>> | undefined;
  let entryCount: number | undefined;
  let imageEntryCount: number | undefined;
  let detectionReason = sig.reason;
  let confidence = sig.confidence;
  const tCovStart = performance.now();

  try {
    if (sig.isArchive) {
      const res = await inspectArchiveBlob(
        file,
        file.name,
        format,
        APP_CONFIG.thumbnailMaxWidth,
        APP_CONFIG.thumbnailMaxHeight,
      );
      if (res.error) {
        await saveTask.catch(() => undefined);
        if (blobKey || fsHandleKey) await deleteItemRecord(itemId).catch(() => undefined);
        onItemRemoved?.(itemId);
        return { status: 'unsupported', fileName: file.name, message: res.error };
      }
      if (res.isEncryptedOrDrm) {
        await saveTask.catch(() => undefined);
        if (blobKey || fsHandleKey) await deleteItemRecord(itemId).catch(() => undefined);
        onItemRemoved?.(itemId);
        return {
          status: 'drm',
          fileName: file.name,
          message:
            res.drmReason ||
            'This file is locked or copy-protected. Deckle cannot open locked files.',
        };
      }
      format = res.format;
      detectionReason = res.detectionReason;
      confidence = 'high';
      comicInfo = res.comicInfo;
      entryCount = res.entries.length;
      imageEntryCount = res.entries.filter((e) => e.isImage).length;
      pageCount = res.pageCount;
      coverAspectRatio = res.coverAspectRatio;
      if (res.spineColor) spineColor = res.spineColor;

      if (format === 'epub' || format === 'epub-fixed') {
        epubTitle = res.comicInfo?.title;
        epubAuthor = res.comicInfo?.writer;
      } else if (pageCount === 0) {
        await saveTask.catch(() => undefined);
        onItemRemoved?.(itemId);
        return {
          status: 'error',
          fileName: file.name,
          message: 'No picture pages were found inside this file.',
        };
      }

      if (res.coverBytes && res.coverBytes.length > 0) {
        const copy = new Uint8Array(res.coverBytes.byteLength);
        copy.set(res.coverBytes);
        const coverBlob = new Blob([copy], { type: res.coverMime || 'image/webp' });
        coverBlobKey = `cover-${itemId}`;
        await saveFileBlob(coverBlobKey, coverBlob, true);
        hasCover = true;
      }
    } else if (format === 'pdf') {
      const preCheck = new Uint8Array(
        await file.slice(0, Math.min(file.size, 262144)).arrayBuffer(),
      );
      const mightBeEncrypted = hasPdfEncryptMarker(preCheck);
      pdfMeta = await inspectPdfBlob(file);
      if (pdfMeta.isEncryptedOrDrm || (mightBeEncrypted && pdfMeta.pageCount === 0)) {
        await saveTask.catch(() => undefined);
        onItemRemoved?.(itemId);
        return {
          status: 'drm',
          fileName: file.name,
          message:
            pdfMeta.drmReason ||
            'This PDF is locked with a password. Deckle cannot open locked files.',
        };
      }
      pageCount = pdfMeta.pageCount;
      if (pdfMeta.averageAspectRatio > 0) {
        coverAspectRatio = 1 / pdfMeta.averageAspectRatio;
      }
      if (pdfMeta.coverBlob) {
        const dom = await extractDominantColorFromBlob(pdfMeta.coverBlob);
        if (dom) spineColor = dom;
        coverBlobKey = `cover-${itemId}`;
        await saveFileBlob(coverBlobKey, pdfMeta.coverBlob, true);
        hasCover = true;
      }
    } else if (format === 'txt') {
      pageCount = Math.max(1, Math.round(file.size / 1800));
    } else if (format === 'images') {
      pageCount = 1;
      const thumb =
        (await createThumbnailBlob(
          file,
          APP_CONFIG.thumbnailMaxWidth,
          APP_CONFIG.thumbnailMaxHeight,
        )) ?? file;
      const dom = await extractDominantColorFromBlob(thumb);
      if (dom) spineColor = dom;
      coverBlobKey = `cover-${itemId}`;
      await saveFileBlob(coverBlobKey, thumb, true);
      hasCover = true;
    }

    await saveTask;
  } catch (err) {
    onItemRemoved?.(itemId);
    const msg = err instanceof Error ? err.message : String(err);
    return {
      status: 'error',
      fileName: file.name,
      message: `Could not read this file — it may be damaged. (${msg})`,
    };
  }

  if (checkAborted(signal)) {
    onItemRemoved?.(itemId);
    return { status: 'cancelled', fileName: file.name, message: 'Cancelled.' };
  }

  // Fallback generated cover only when file had no cover image
  const parsedSeries = parseSeriesFromMetadataOrFilename(file.name, comicInfo);
  const title = epubTitle || pdfMeta?.title || parsedSeries.title;
  const author =
    epubAuthor || pdfMeta?.author || comicInfo?.writer || comicInfo?.penciller;

    if (!coverBlobKey) {
    coverBlobKey = `cover-${itemId}`;
    const generated = await generateProceduralCoverBlob({
      title,
      subtitle: author || parsedSeries.series,
      badge: format === 'epub-fixed' ? 'FIXED BOOK' : format.toUpperCase(),
      baseColor: spineColor,
      accentColor: palette.accent,
      width: APP_CONFIG.thumbnailMaxWidth,
      height: APP_CONFIG.thumbnailMaxHeight,
      isDemo: false,
    });
    await saveFileBlob(coverBlobKey, generated, true);
  }

  const msCover = performance.now() - tCovStart;

  const classification = classifyLibraryItem({
    format,
    fileName: file.name,
    entryCount,
    imageEntryCount,
    comicInfo,
    hasOpfFixedLayout: format === 'epub-fixed',
    pdfImageHeavy: pdfMeta?.imageHeavy,
    pdfAvgCharsPerPage: pdfMeta?.avgCharsPerPage,
    pageCount,
    averageAspectRatio: pdfMeta?.averageAspectRatio,
  });

  const seriesOverride = seriesOverrides.find((s) => s.seriesKey === parsedSeries.seriesKey);
  const autoSection = seriesOverride?.section ?? classification.section;
  const autoIsManga = seriesOverride?.isManga ?? classification.isManga;
  const autoShelfId =
    opts.shelves && autoSection !== 'needs_review'
      ? pickAutoShelfId({ section: autoSection, isManga: autoIsManga }, opts.shelves)
      : undefined;

  const resolvedSourceRel = sourceRelativePath ?? relativePath;
  const resolvedSourceFolder =
    sourceFolder?.trim() || extractFolderFromRelativePath(resolvedSourceRel) || undefined;
  const resolvedFolderStatus: SourceFolderStatus =
    sourceFolderStatus ?? (resolvedSourceFolder ? 'recorded' : 'not-shared-by-browser');

  const finalItem: LibraryItem = {
    ...placeholder,
    title,
    series: parsedSeries.series,
    seriesKey: parsedSeries.seriesKey,
    number: parsedSeries.number,
    volume: parsedSeries.volume,
    author,
    summary: comicInfo?.summary,
    publisher: comicInfo?.publisher,
    year: parsedSeries.year,
    format,
    detectionConfidence: confidence,
    detectionReason: `${detectionReason} ${classification.reason}`,
    isHeuristic: classification.isHeuristic,
    section: autoSection,
    sectionManualOverride: Boolean(seriesOverride?.section),
    isManga: autoIsManga,
    isWebtoon: seriesOverride?.isWebtoon ?? classification.isWebtoon,
    defaultDirection: seriesOverride?.direction ?? classification.defaultDirection,
    pageCount,
    coverBlobKey,
    coverAspectRatio,
    spineColor,
    hasCover,
    importPending: false,
    collectionIds: autoShelfId ? [autoShelfId] : [],
    blobStorage,
    blobKey,
    fsHandleKey,
    dirHandleKey: linkOnly && dirHandleKey && relativePath ? dirHandleKey : undefined,
    relativePath: linkOnly && dirHandleKey && relativePath ? relativePath : undefined,
    sourceFolder: resolvedSourceFolder,
    sourceRelativePath: resolvedSourceRel,
    sourceFolderStatus: resolvedFolderStatus,
    comicInfo,
  };

  await putItem(finalItem);
  onItemUpdated?.(finalItem);

  const timings: ImportTimings = {
    msIdentify: Math.round(tIdentify - t0),
    msCover: Math.round(msCover),
    msSave: Math.round(msSave),
    msTotal: Math.round(performance.now() - t0),
  };

  return {
    status: 'imported',
    fileName: file.name,
    item: finalItem,
    timings,
    message: `Added "${title}" (${format.toUpperCase()}) in ${timings.msTotal} ms.`,
  };
}

/**
 * Add multiple books concurrently (2 at a time on phones/touch, 3 on desktop)
 * while letting the user keep using the app or cancel at any time.
 */
export async function importFilesBatch(
  entries: Array<{
    file: File;
    handle?: FileSystemFileHandle;
    dirHandleKey?: string;
    relativePath?: string;
    sourceFolder?: string;
    sourceRelativePath?: string;
    sourceFolderStatus?: SourceFolderStatus;
  }>,
  opts: ImportOptions & {
    linkOnly?: boolean;
    onBatchProgress?: (done: number, total: number, currentName: string) => void;
  },
): Promise<ImportOutcome[]> {
  const caps = detectPlatformCapabilities();
  const concurrency = caps.isTouchDevice ? 2 : 3;
  const total = entries.length;
  const results: ImportOutcome[] = new Array(total);
  const rolling = [...opts.existingItems];
  let cursor = 0;
  let finished = 0;

  const worker = async () => {
    while (true) {
      if (opts.signal?.aborted) break;
      const idx = cursor++;
      if (idx >= total) break;
      const {
        file,
        handle,
        dirHandleKey,
        relativePath,
        sourceFolder,
        sourceRelativePath,
        sourceFolderStatus,
      } = entries[idx];
      opts.onBatchProgress?.(finished + 1, total, file.name);
      const canLink = Boolean(opts.linkOnly && (handle || (dirHandleKey && relativePath)));
      const res = await importSingleFile(file, {
        ...opts,
        existingItems: rolling,
        fsHandle: handle,
        dirHandleKey,
        relativePath,
        sourceFolder,
        sourceRelativePath,
        sourceFolderStatus,
        linkOnly: canLink,
      });
      results[idx] = res;
      if (res.item && res.status === 'imported') {
        rolling.push(res.item);
      }
      finished++;
      opts.onBatchProgress?.(finished, total, file.name);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, total) }, () => worker()),
  );

  return results.filter(Boolean);
}

/**
 * Import a group of loose images (e.g. from a folder or multi-select) as a single book.
 */
export async function importLooseImageSet(
  files: File[],
  folderName: string,
  onProgress?: (label: string, fraction: number) => void,
  sourceFolderMeta?: {
    sourceFolder?: string;
    sourceRelativePath?: string;
    sourceFolderStatus?: SourceFolderStatus;
  },
): Promise<ImportOutcome> {
  const t0 = performance.now();
  const images = files
    .filter((f) => isImageFileName(f.name))
    .sort((a, b) => naturalCompare(a.webkitRelativePath || a.name, b.webkitRelativePath || b.name));

  if (images.length === 0) {
    return {
      status: 'error',
      fileName: folderName,
      message: 'No picture files were found in that folder.',
    };
  }

  const itemId = makeId('images');
  const parsed = parseSeriesFromMetadataOrFilename(folderName);
  const palette = pickBookPalette(parsed.seriesKey);
  const blobKeys: string[] = [];
  const names: string[] = [];
  let totalSize = 0;

  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    onProgress?.(`Adding picture ${i + 1} of ${images.length}…`, i / images.length);
    const key = `img-${itemId}-${i}`;
    await saveFileBlob(key, img);
    blobKeys.push(key);
    names.push(img.name);
    totalSize += img.size;
  }

  const thumb = (await createThumbnailBlob(images[0], 360, 540)) ?? images[0];
  const dom = await extractDominantColorFromBlob(thumb);
  const coverBlobKey = `cover-${itemId}`;
  await saveFileBlob(coverBlobKey, thumb, true);

  const now = Date.now();
  const item: LibraryItem = {
    id: itemId,
    progressKey: `local:${itemId}`,
    title: parsed.title,
    series: parsed.series,
    seriesKey: parsed.seriesKey,
    number: parsed.number,
    volume: parsed.volume,
    fileName: folderName,
    fileSize: totalSize,
    format: 'images',
    detectedMime: 'image/*',
    detectionConfidence: 'medium',
    detectionReason: `Added ${images.length} loose pictures in natural order.`,
    isHeuristic: true,
    section: 'comics',
    sectionManualOverride: false,
    isManga: /\bmanga\b/i.test(folderName),
    isWebtoon: /\bwebtoon\b/i.test(folderName),
    defaultDirection: /\bmanga\b/i.test(folderName) ? 'rtl' : 'ltr',
    pageCount: images.length,
    coverBlobKey,
    coverPageIndex: 0,
    spineColor: dom || palette.spine,
    accentColor: palette.accent,
    hasCover: true,
    sourceKind: 'local',
    sourceFolder: sourceFolderMeta?.sourceFolder ?? folderName,
    sourceRelativePath: sourceFolderMeta?.sourceRelativePath ?? folderName,
    sourceFolderStatus: sourceFolderMeta?.sourceFolderStatus ?? 'recorded',
    offlineState: 'available-offline',
    blobStorage: 'idb',
    imageBlobKeys: blobKeys,
    imageNames: names,
    collectionIds: [],
    tags: [],
    addedAt: now,
    lastAccessAt: now,
  };

  await putItem(item);
  return {
    status: 'imported',
    fileName: folderName,
    item,
    timings: { msIdentify: 0, msCover: 0, msSave: Math.round(performance.now() - t0), msTotal: Math.round(performance.now() - t0) },
    message: `Added ${images.length} pictures as "${parsed.title}".`,
  };
}
