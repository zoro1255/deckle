/// <reference lib="webworker" />
import {
  BlobReader,
  HttpRangeReader,
  TextWriter,
  Uint8ArrayWriter,
  ZipReader,
  configure,
  type Entry,
} from '@zip.js/zip.js';
import { createTarDecoder } from 'modern-tar';
import { ArchiveReader, libarchiveWasm, type LibarchiveWasm } from 'libarchive-wasm';
import type {
  ArchiveEntrySummary,
  ArchiveWorkerRequest,
  ArchiveWorkerResponse,
  InspectArchiveResult,
} from '../types/worker';
import type { ComicInfoMetadata, FormatType } from '../types/library';
import {
  detectFormatBySignature,
  getImageMimeType,
  isEpubEncryptionDrm,
  isImageFileName,
  isJunkArchiveEntry,
  naturalCompare,
} from '../core/formatDetection';
import { parseComicInfoXml } from '../core/comicInfo';

// Already executing inside a Web Worker; keep zip.js inline without nested workers.
configure({ useWebWorkers: false });

const MAX_PAGE_CACHE = 16;

let libarchiveModulePromise: Promise<LibarchiveWasm> | null = null;

function getLibarchive(): Promise<LibarchiveWasm> {
  if (!libarchiveModulePromise) {
    const wasmUrl = `${self.location.origin}/wasm/libarchive.wasm`;
    libarchiveModulePromise = libarchiveWasm({
      locateFile: (file: string) => (file.endsWith('.wasm') ? wasmUrl : file),
    });
  }
  return libarchiveModulePromise;
}

class BoundedBufferCache {
  private map = new Map<number, { bytes: Uint8Array; mime: string; name: string }>();
  constructor(private maxItems = MAX_PAGE_CACHE) {}

  get(key: number) {
    const val = this.map.get(key);
    if (!val) return undefined;
    // Refresh LRU order
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key: number, val: { bytes: Uint8Array; mime: string; name: string }) {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, val);
    while (this.map.size > this.maxItems) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  clear() {
    this.map.clear();
  }
}

interface ZipSession {
  kind: 'zip';
  reader: ZipReader<unknown>;
  imageEntries: Entry[];
  entries: ArchiveEntrySummary[];
  comicInfo?: ComicInfoMetadata;
  streaming: boolean;
}

interface LibarchiveSession {
  kind: 'libarchive';
  buffer: Int8Array;
  imagePaths: Array<{ rawPath: string; displayName: string; size: number }>;
  entries: ArchiveEntrySummary[];
  comicInfo?: ComicInfoMetadata;
  cache: BoundedBufferCache;
}

interface TarSession {
  kind: 'tar';
  blob: Blob;
  imagePaths: Array<{ rawPath: string; displayName: string; size: number }>;
  entries: ArchiveEntrySummary[];
  comicInfo?: ComicInfoMetadata;
  cache: BoundedBufferCache;
}

type Session = ZipSession | LibarchiveSession | TarSession;
const sessions = new Map<string, Session>();

function toOwnedArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function isZipEntryEncrypted(entry: Entry): boolean {
  return Boolean((entry as Entry & { encrypted?: boolean }).encrypted);
}

async function inspectZipBlob(
  blob: Blob,
  fileName: string,
): Promise<InspectArchiveResult> {
  const reader = new ZipReader(new BlobReader(blob));
  try {
    const rawEntries = await reader.getEntries();
    const files = rawEntries.filter((e) => !e.directory);

    const hasEpubMimetype = files.some(
      (e) => e.filename.replace(/\\/g, '/').toLowerCase() === 'mimetype',
    );
    const hasEpubContainer = files.some(
      (e) => e.filename.replace(/\\/g, '/').toLowerCase() === 'meta-inf/container.xml',
    );

    let isEpub = false;
    if (hasEpubMimetype) {
      const mtEntry = files.find(
        (e) => e.filename.replace(/\\/g, '/').toLowerCase() === 'mimetype',
      );
      if (mtEntry && 'getData' in mtEntry && mtEntry.getData) {
        try {
          const text = (await mtEntry.getData(new TextWriter())).trim().toLowerCase();
          isEpub = text === 'application/epub+zip';
        } catch {
          isEpub = hasEpubContainer;
        }
      }
    } else if (hasEpubContainer) {
      isEpub = true;
    }

    if (isEpub) {
      let isEncryptedOrDrm = false;
      let drmReason: string | undefined;
      const encEntry = files.find(
        (e) => e.filename.replace(/\\/g, '/').toLowerCase() === 'meta-inf/encryption.xml',
      );
      if (encEntry && 'getData' in encEntry && encEntry.getData) {
        try {
          const encXml = await encEntry.getData(new TextWriter());
          const check = isEpubEncryptionDrm(encXml);
          isEncryptedOrDrm = check.isDrm;
          drmReason = check.reason;
        } catch {
          // Ignore unreadable encryption.xml unless content fails later
        }
      }

      let hasOpfFixedLayout = false;
      const containerEntry = files.find(
        (e) => e.filename.replace(/\\/g, '/').toLowerCase() === 'meta-inf/container.xml',
      );
      let opfPath: string | undefined;
      if (containerEntry && 'getData' in containerEntry && containerEntry.getData) {
        try {
          const cxml = await containerEntry.getData(new TextWriter());
          const match = cxml.match(/full-path\s*=\s*["']([^"']+)["']/i);
          if (match) opfPath = match[1];
        } catch {
          // Fallback scan below
        }
      }
      const opfEntry =
        (opfPath &&
          files.find(
            (e) => e.filename.replace(/\\/g, '/').toLowerCase() === opfPath!.toLowerCase(),
          )) ||
        files.find((e) => e.filename.toLowerCase().endsWith('.opf'));

      if (opfEntry && 'getData' in opfEntry && opfEntry.getData) {
        try {
          const opfXml = await opfEntry.getData(new TextWriter());
          hasOpfFixedLayout =
            /rendition:layout[^>]*>\s*pre-paginated\s*</i.test(opfXml) ||
            /property=["']rendition:layout["'][^>]*>\s*pre-paginated/i.test(opfXml);
          // Read title, author, and cover image directly so import never opens the EPUB twice.
          const titleM = opfXml.match(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i);
          const creatorM = opfXml.match(/<dc:creator[^>]*>([\s\S]*?)<\/dc:creator>/i);
          const opfDir = opfEntry.filename.includes('/')
            ? opfEntry.filename.slice(0, opfEntry.filename.lastIndexOf('/') + 1)
            : '';
          let coverHref: string | undefined;
          const propCover = opfXml.match(/<item[^>]+properties=["'][^"']*cover-image[^"']*["'][^>]*href=["']([^"']+)["']/i)
            || opfXml.match(/<item[^>]+href=["']([^"']+)["'][^>]*properties=["'][^"']*cover-image[^"']*["']/i);
          if (propCover) coverHref = propCover[1];
          if (!coverHref) {
            const metaCover = opfXml.match(/<meta[^>]+name=["']cover["'][^>]+content=["']([^"']+)["']/i);
            if (metaCover) {
              const idEsc = metaCover[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              const itemM = opfXml.match(new RegExp(`<item[^>]+id=["']${idEsc}["'][^>]+href=["']([^"']+)["']`, 'i'));
              if (itemM) coverHref = itemM[1];
            }
          }
          const spineCount = (opfXml.match(/<itemref\b/gi) || []).length;
          const epubTitle = titleM ? titleM[1].replace(/<[^>]+>/g, '').trim() : undefined;
          const epubAuthor = creatorM ? creatorM[1].replace(/<[^>]+>/g, '').trim() : undefined;
          let coverBytes: Uint8Array | undefined;
          let coverMime: string | undefined;
          if (coverHref) {
            const targetPath = (opfDir + coverHref).replace(/^\//, '').toLowerCase();
            const covEntry = files.find(
              (e) => e.filename.replace(/\\/g, '/').toLowerCase() === targetPath,
            );
            if (covEntry && 'getData' in covEntry && covEntry.getData) {
              coverBytes = await covEntry.getData(new Uint8ArrayWriter());
              coverMime = getImageMimeType(covEntry.filename);
            }
          }
          const epubFormat: FormatType = hasOpfFixedLayout ? 'epub-fixed' : 'epub';
          return {
            format: epubFormat,
            entries: files.map((e, index) => ({
              index,
              name: e.filename,
              size: e.uncompressedSize ?? 0,
              isImage: isImageFileName(e.filename),
            })),
            pageCount: spineCount || files.length,
            comicInfo:
              epubTitle || epubAuthor
                ? { title: epubTitle, writer: epubAuthor }
                : undefined,
            hasEpubMimetype,
            hasEpubContainer,
            hasOpfFixedLayout,
            isEncryptedOrDrm,
            drmReason,
            detectionReason: hasOpfFixedLayout
              ? 'Book file with fixed-size pages (placed with comics).'
              : 'Standard ebook file.',
            coverBytes,
            coverMime,
          };
        } catch {
          // Fall through to basic EPUB summary
        }
      }

      const epubFormat: FormatType = hasOpfFixedLayout ? 'epub-fixed' : 'epub';
      return {
        format: epubFormat,
        entries: files.map((e, index) => ({
          index,
          name: e.filename,
          size: e.uncompressedSize ?? 0,
          isImage: isImageFileName(e.filename),
        })),
        pageCount: files.length,
        hasEpubMimetype,
        hasEpubContainer,
        hasOpfFixedLayout,
        isEncryptedOrDrm,
        drmReason,
        detectionReason: hasOpfFixedLayout
          ? 'ZIP contains EPUB package with rendition:layout=pre-paginated (fixed-layout EPUB).'
          : 'ZIP contains EPUB mimetype and/or META-INF/container.xml.',
      };
    }

    // ComicBook ZIP (CBZ)
    const encryptedEntry = files.find(isZipEntryEncrypted);
    if (encryptedEntry) {
      return {
        format: 'cbz',
        entries: [],
        pageCount: 0,
        hasEpubMimetype,
        hasEpubContainer,
        hasOpfFixedLayout: false,
        isEncryptedOrDrm: true,
        drmReason:
          'This comic file is locked with a password. Deckle cannot open locked files.',
        detectionReason: 'Encrypted ZIP entry detected.',
      };
    }

    let comicInfo: ComicInfoMetadata | undefined;
    const ciEntry = files.find(
      (e) =>
        e.filename.replace(/\\/g, '/').split('/').pop()?.toLowerCase() === 'comicinfo.xml',
    );
    if (ciEntry && 'getData' in ciEntry && ciEntry.getData) {
      try {
        const xml = await ciEntry.getData(new TextWriter());
        comicInfo = parseComicInfoXml(xml);
      } catch {
        // Ignore malformed ComicInfo.xml
      }
    }

    const usable = files.filter((e) => !isJunkArchiveEntry(e.filename));
    const images = usable
      .filter((e) => isImageFileName(e.filename))
      .sort((a, b) => naturalCompare(a.filename, b.filename));

    const summaries: ArchiveEntrySummary[] = usable.map((e, index) => ({
      index,
      name: e.filename,
      size: e.uncompressedSize ?? 0,
      isImage: isImageFileName(e.filename),
    }));

    let coverBytes: Uint8Array | undefined;
    let coverMime: string | undefined;
    if (images.length > 0 && 'getData' in images[0]) {
      try {
        coverBytes = await images[0].getData(new Uint8ArrayWriter());
        coverMime = getImageMimeType(images[0].filename);
      } catch {
        // Non-fatal
      }
    }

    return {
      format: 'cbz',
      entries: summaries,
      pageCount: images.length,
      comicInfo,
      hasEpubMimetype,
      hasEpubContainer,
      hasOpfFixedLayout: false,
      isEncryptedOrDrm: false,
      detectionReason: comicInfo
        ? `ZIP archive with ComicInfo.xml and ${images.length} images (${fileName}).`
        : `ZIP archive with ${images.length} image(s) out of ${usable.length} non-junk file(s).`,
      coverBytes,
      coverMime,
    };
  } finally {
    await reader.close();
  }
}

async function inspectTarBlob(blob: Blob): Promise<InspectArchiveResult> {
  const decoder = createTarDecoder({ strict: false });
  const stream = blob.stream().pipeThrough(decoder);
  const rawFiles: Array<{ name: string; size: number }> = [];
  let comicInfo: ComicInfoMetadata | undefined;
  let coverBytes: Uint8Array | undefined;
  let coverMime: string | undefined;
  let firstImageName: string | undefined;

  // First pass: collect file list, ComicInfo.xml, and remember alphabetically smallest image
  for await (const entry of stream) {
    const name = entry.header.name.replace(/\\/g, '/');
    const isFile = entry.header.type === 'file' || entry.header.type === undefined;
    if (!isFile || name.endsWith('/')) {
      await entry.body.cancel();
      continue;
    }
    const baseLower = name.split('/').pop()?.toLowerCase();
    if (baseLower === 'comicinfo.xml') {
      const text = await new Response(entry.body).text();
      comicInfo = parseComicInfoXml(text);
      continue;
    }
    if (isJunkArchiveEntry(name)) {
      await entry.body.cancel();
      continue;
    }
    rawFiles.push({ name, size: entry.header.size ?? 0 });
    if (isImageFileName(name)) {
      if (!firstImageName || naturalCompare(name, firstImageName) < 0) {
        firstImageName = name;
        const ab = await new Response(entry.body).arrayBuffer();
        coverBytes = new Uint8Array(ab);
        coverMime = getImageMimeType(name);
        continue;
      }
    }
    await entry.body.cancel();
  }

  const images = rawFiles.filter((f) => isImageFileName(f.name));
  return {
    format: 'cbt',
    entries: rawFiles.map((f, index) => ({
      index,
      name: f.name,
      size: f.size,
      isImage: isImageFileName(f.name),
    })),
    pageCount: images.length,
    comicInfo,
    hasEpubMimetype: false,
    hasEpubContainer: false,
    hasOpfFixedLayout: false,
    isEncryptedOrDrm: false,
    detectionReason: `TAR archive with ${images.length} image(s) out of ${rawFiles.length} file(s).`,
    coverBytes,
    coverMime,
  };
}

async function inspectLibarchiveBlob(
  blob: Blob,
  format: FormatType,
): Promise<InspectArchiveResult> {
  const mod = await getLibarchive();
  const ab = await blob.arrayBuffer();
  const buffer = new Int8Array(ab);
  const reader = new ArchiveReader(mod, buffer);
  const rawFiles: Array<{ name: string; size: number }> = [];
  let comicInfo: ComicInfoMetadata | undefined;
  let coverBytes: Uint8Array | undefined;
  let coverMime: string | undefined;
  let firstImageName: string | undefined;
  let isEncryptedOrDrm = false;

  try {
    for (const entry of reader.entries()) {
      const ft = entry.getFiletype();
      if (ft !== 'File') {
        entry.skipData();
        continue;
      }
      if (entry.isEncrypted()) {
        isEncryptedOrDrm = true;
        entry.skipData();
        continue;
      }
      const name = (entry.getPathname() || '').replace(/\\/g, '/');
      if (!name || name.endsWith('/')) {
        entry.skipData();
        continue;
      }
      const baseLower = name.split('/').pop()?.toLowerCase();
      if (baseLower === 'comicinfo.xml') {
        const data = entry.readData();
        if (data) {
          const text = new TextDecoder('utf-8', { fatal: false }).decode(
            new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
          );
          comicInfo = parseComicInfoXml(text);
        }
        continue;
      }
      if (isJunkArchiveEntry(name)) {
        entry.skipData();
        continue;
      }
      const size = entry.getSize();
      rawFiles.push({ name, size });
      if (
        isImageFileName(name) &&
        (!firstImageName || naturalCompare(name, firstImageName) < 0)
      ) {
        firstImageName = name;
        const data = entry.readData();
        if (data) {
          const copy = new Uint8Array(data.byteLength);
          copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
          coverBytes = copy;
          coverMime = getImageMimeType(name);
        }
        continue;
      }
      entry.skipData();
    }

    if (reader.hasEncryptedData()) {
      isEncryptedOrDrm = true;
    }
  } finally {
    reader.free();
  }

  if (isEncryptedOrDrm) {
    return {
      format,
      entries: [],
      pageCount: 0,
      hasEpubMimetype: false,
      hasEpubContainer: false,
      hasOpfFixedLayout: false,
      isEncryptedOrDrm: true,
      drmReason:
        'This archive is locked with a password. Deckle cannot open locked files.',
      detectionReason: 'Encrypted archive entries detected.',
    };
  }

  const images = rawFiles.filter((f) => isImageFileName(f.name));
  return {
    format,
    entries: rawFiles.map((f, index) => ({
      index,
      name: f.name,
      size: f.size,
      isImage: isImageFileName(f.name),
    })),
    pageCount: images.length,
    comicInfo,
    hasEpubMimetype: false,
    hasEpubContainer: false,
    hasOpfFixedLayout: false,
    isEncryptedOrDrm: false,
    detectionReason: `${format.toUpperCase()} archive decoded via libarchive-wasm with ${images.length} image(s).`,
    coverBytes,
    coverMime,
  };
}

async function makeWorkerCoverInfo(
  bytes: Uint8Array,
  mime: string,
  maxWidth = 360,
  maxHeight = 540,
): Promise<{
  coverBytes: Uint8Array;
  coverMime: string;
  coverAspectRatio?: number;
  spineColor?: string;
}> {
  if (typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap === 'function') {
    try {
      const blob = new Blob([toOwnedArrayBuffer(bytes)], { type: mime });
      const bmp = await createImageBitmap(blob);
      const coverAspectRatio = bmp.height > 0 ? bmp.width / bmp.height : 0.67;
      const ratio = Math.min(maxWidth / Math.max(1, bmp.width), maxHeight / Math.max(1, bmp.height), 1);
      const w = Math.max(1, Math.round(bmp.width * ratio));
      const h = Math.max(1, Math.round(bmp.height * ratio));
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d');
      let spineColor: string | undefined;
      if (ctx) {
        ctx.drawImage(bmp, 0, 0, w, h);
        // Sample dominant spine color on a tiny 16x16 canvas
        const tiny = new OffscreenCanvas(16, 16);
        const tctx = tiny.getContext('2d');
        if (tctx) {
          tctx.drawImage(bmp, 0, 0, 16, 16);
          const data = tctx.getImageData(0, 0, 16, 16).data;
          let rS = 0, gS = 0, bS = 0, cnt = 0;
          for (let i = 0; i < data.length; i += 4) {
            const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
            if (a < 180) continue;
            const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
            if ((mx > 245 && mn > 235) || mx < 18) continue;
            rS += r; gS += g; bS += b; cnt++;
          }
          if (cnt > 0) {
            const hex = (n: number) => Math.max(0, Math.min(255, Math.round(n * 0.85))).toString(16).padStart(2, '0');
            spineColor = `#${hex(rS / cnt)}${hex(gS / cnt)}${hex(bS / cnt)}`;
          }
        }
        bmp.close();
        const thumbBlob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.82 });
        return {
          coverBytes: new Uint8Array(await thumbBlob.arrayBuffer()),
          coverMime: 'image/webp',
          coverAspectRatio,
          spineColor,
        };
      }
      bmp.close();
      return { coverBytes: bytes, coverMime: mime, coverAspectRatio };
    } catch {
      // Fallback to raw bytes
    }
  }
  return { coverBytes: bytes, coverMime: mime };
}

async function handleInspect(
  blob: Blob,
  fileName: string,
  hintFormat?: FormatType,
  maxCoverWidth = 360,
  maxCoverHeight = 540,
): Promise<InspectArchiveResult> {
  const headerBuf = await blob.slice(0, 512).arrayBuffer();
  const sig = detectFormatBySignature(new Uint8Array(headerBuf), fileName);
  const fmt = hintFormat && hintFormat !== 'unknown' ? hintFormat : sig.format;

  if (sig.isKnownUnsupported) {
    return {
      format: 'unknown',
      entries: [],
      pageCount: 0,
      hasEpubMimetype: false,
      hasEpubContainer: false,
      hasOpfFixedLayout: false,
      isEncryptedOrDrm: false,
      detectionReason: sig.reason,
      error: sig.unsupportedReason || sig.reason,
    };
  }

  let res: InspectArchiveResult;
  if (fmt === 'cbz' || fmt === 'epub' || fmt === 'epub-fixed') {
    res = await inspectZipBlob(blob, fileName);
  } else if (fmt === 'cbt') {
    res = await inspectTarBlob(blob);
  } else if (fmt === 'cbr' || fmt === 'cb7') {
    res = await inspectLibarchiveBlob(blob, fmt);
  } else {
    throw new Error(`Unsupported file type: ${fmt}`);
  }

  if (res.coverBytes && res.coverBytes.length > 0) {
    const info = await makeWorkerCoverInfo(
      res.coverBytes,
      res.coverMime || 'image/jpeg',
      maxCoverWidth,
      maxCoverHeight,
    );
    res.coverBytes = info.coverBytes;
    res.coverMime = info.coverMime;
    res.coverAspectRatio = info.coverAspectRatio;
    res.spineColor = info.spineColor;
  }
  return res;
}

async function handleOpen(
  sessionId: string,
  source:
    | { kind: 'blob'; blob: Blob; fileName: string; format: FormatType }
    | {
        kind: 'http-range';
        url: string;
        headers: Record<string, string>;
        fileName: string;
        format: FormatType;
      },
) {
  // Close existing session with same id if any
  const old = sessions.get(sessionId);
  if (old) {
    if (old.kind === 'zip') await old.reader.close();
    else old.cache.clear();
    sessions.delete(sessionId);
  }

  if (source.format === 'cbz') {
    const reader =
      source.kind === 'blob'
        ? new ZipReader(new BlobReader(source.blob))
        : new ZipReader(
            new HttpRangeReader(source.url, {
              headers: Object.entries(source.headers),
            }),
          );
    const rawEntries = await reader.getEntries();
    const files = rawEntries.filter((e) => !e.directory);

    if (files.some(isZipEntryEncrypted)) {
      await reader.close();
      throw new Error(
        'This CBZ archive contains password-protected or encrypted entries.',
      );
    }

    let comicInfo: ComicInfoMetadata | undefined;
    const ciEntry = files.find(
      (e) =>
        e.filename.replace(/\\/g, '/').split('/').pop()?.toLowerCase() === 'comicinfo.xml',
    );
    if (ciEntry && 'getData' in ciEntry && ciEntry.getData) {
      try {
        comicInfo = parseComicInfoXml(await ciEntry.getData(new TextWriter()));
      } catch {
        // Ignore malformed ComicInfo
      }
    }

    const usable = files.filter((e) => !isJunkArchiveEntry(e.filename));
    const imageEntries = usable
      .filter((e) => isImageFileName(e.filename))
      .sort((a, b) => naturalCompare(a.filename, b.filename));
    const entries: ArchiveEntrySummary[] = imageEntries.map((e, index) => ({
      index,
      name: e.filename,
      size: e.uncompressedSize ?? 0,
      isImage: true,
    }));

    sessions.set(sessionId, {
      kind: 'zip',
      reader,
      imageEntries,
      entries,
      comicInfo,
      streaming: true,
    });
    return { entries, comicInfo, pageCount: imageEntries.length, streaming: true };
  }

  if (source.kind !== 'blob') {
    throw new Error(
      `Streaming HTTP range open is only supported for CBZ archives. Download ${source.format.toUpperCase()} first.`,
    );
  }

  if (source.format === 'cbt') {
    const decoder = createTarDecoder({ strict: false });
    const stream = source.blob.stream().pipeThrough(decoder);
    const found: Array<{ rawPath: string; displayName: string; size: number }> = [];
    let comicInfo: ComicInfoMetadata | undefined;
    for await (const entry of stream) {
      const name = entry.header.name.replace(/\\/g, '/');
      if (entry.header.type !== 'file' && entry.header.type !== undefined) {
        await entry.body.cancel();
        continue;
      }
      if (name.split('/').pop()?.toLowerCase() === 'comicinfo.xml') {
        comicInfo = parseComicInfoXml(await new Response(entry.body).text());
        continue;
      }
      await entry.body.cancel();
      if (isImageFileName(name)) {
        found.push({ rawPath: entry.header.name, displayName: name, size: entry.header.size ?? 0 });
      }
    }
    found.sort((a, b) => naturalCompare(a.displayName, b.displayName));
    const entries: ArchiveEntrySummary[] = found.map((f, index) => ({
      index,
      name: f.displayName,
      size: f.size,
      isImage: true,
    }));
    sessions.set(sessionId, {
      kind: 'tar',
      blob: source.blob,
      imagePaths: found,
      entries,
      comicInfo,
      cache: new BoundedBufferCache(),
    });
    return { entries, comicInfo, pageCount: found.length, streaming: false };
  }

  if (source.format === 'cbr' || source.format === 'cb7') {
    const mod = await getLibarchive();
    const ab = await source.blob.arrayBuffer();
    const buffer = new Int8Array(ab);
    const reader = new ArchiveReader(mod, buffer);
    const found: Array<{ rawPath: string; displayName: string; size: number }> = [];
    let comicInfo: ComicInfoMetadata | undefined;
    try {
      for (const entry of reader.entries()) {
        if (entry.getFiletype() !== 'File') {
          entry.skipData();
          continue;
        }
        if (entry.isEncrypted()) {
          throw new Error(
            'This archive contains encrypted/password-protected entries.',
          );
        }
        const rawPath = entry.getPathname() || '';
        const displayName = rawPath.replace(/\\/g, '/');
        if (displayName.split('/').pop()?.toLowerCase() === 'comicinfo.xml') {
          const data = entry.readData();
          if (data) {
            comicInfo = parseComicInfoXml(
              new TextDecoder('utf-8', { fatal: false }).decode(
                new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
              ),
            );
          }
          continue;
        }
        entry.skipData();
        if (isImageFileName(displayName)) {
          found.push({ rawPath, displayName, size: entry.getSize() });
        }
      }
      if (reader.hasEncryptedData()) {
        throw new Error('This archive contains encrypted/password-protected entries.');
      }
    } finally {
      reader.free();
    }
    found.sort((a, b) => naturalCompare(a.displayName, b.displayName));
    const entries: ArchiveEntrySummary[] = found.map((f, index) => ({
      index,
      name: f.displayName,
      size: f.size,
      isImage: true,
    }));
    sessions.set(sessionId, {
      kind: 'libarchive',
      buffer,
      imagePaths: found,
      entries,
      comicInfo,
      cache: new BoundedBufferCache(),
    });
    return { entries, comicInfo, pageCount: found.length, streaming: false };
  }

  throw new Error(`Unsupported archive session format: ${source.format}`);
}

async function extractPageRaw(
  session: Session,
  pageIndex: number,
): Promise<{ bytes: Uint8Array; mime: string; name: string }> {
  if (session.kind === 'zip') {
    const entry = session.imageEntries[pageIndex];
    if (!entry || !('getData' in entry) || !entry.getData) {
      throw new Error(`Page ${pageIndex + 1} not found in CBZ archive.`);
    }
    const bytes = await entry.getData(new Uint8ArrayWriter());
    return {
      bytes,
      mime: getImageMimeType(entry.filename),
      name: entry.filename,
    };
  }

  const cached = session.cache.get(pageIndex);
  if (cached) return cached;

  const target = session.imagePaths[pageIndex];
  if (!target) {
    throw new Error(`Page ${pageIndex + 1} not found in archive.`);
  }

  // Opportunistically cache nearby pages during a single sequential pass
  const want = new Map<string, number>();
  const minIdx = Math.max(0, pageIndex - 1);
  const maxIdx = Math.min(session.imagePaths.length - 1, pageIndex + 3);
  for (let i = minIdx; i <= maxIdx; i++) {
    if (!session.cache.get(i)) {
      want.set(session.imagePaths[i].rawPath, i);
    }
  }
  want.set(target.rawPath, pageIndex);

  if (session.kind === 'tar') {
    const decoder = createTarDecoder({ strict: false });
    const stream = session.blob.stream().pipeThrough(decoder);
    for await (const entry of stream) {
      const idx = want.get(entry.header.name);
      if (idx !== undefined) {
        const ab = await new Response(entry.body).arrayBuffer();
        const bytes = new Uint8Array(ab);
        const item = {
          bytes,
          mime: getImageMimeType(entry.header.name),
          name: entry.header.name,
        };
        session.cache.set(idx, item);
        want.delete(entry.header.name);
        if (want.size === 0) break;
      } else {
        await entry.body.cancel();
      }
    }
  } else {
    const mod = await getLibarchive();
    const reader = new ArchiveReader(mod, session.buffer);
    try {
      for (const entry of reader.entries()) {
        if (entry.getFiletype() !== 'File') {
          entry.skipData();
          continue;
        }
        const rawPath = entry.getPathname() || '';
        const idx = want.get(rawPath);
        if (idx !== undefined) {
          const data = entry.readData();
          if (data) {
            const bytes = new Uint8Array(data.byteLength);
            bytes.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
            session.cache.set(idx, {
              bytes,
              mime: getImageMimeType(rawPath),
              name: rawPath.replace(/\\/g, '/'),
            });
          }
          want.delete(rawPath);
          if (want.size === 0) break;
        } else {
          entry.skipData();
        }
      }
    } finally {
      reader.free();
    }
  }

  const found = session.cache.get(pageIndex);
  if (!found) {
    throw new Error(`Could not extract page ${pageIndex + 1} (${target.displayName}).`);
  }
  return found;
}

async function createWorkerThumbnail(
  bytes: Uint8Array,
  mime: string,
  maxWidth: number,
  maxHeight: number,
): Promise<{ bytes: Uint8Array; mime: string }> {
  if (typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap === 'function') {
    try {
      const blob = new Blob([toOwnedArrayBuffer(bytes)], { type: mime });
      const bmp = await createImageBitmap(blob);
      const ratio = Math.min(maxWidth / Math.max(1, bmp.width), maxHeight / Math.max(1, bmp.height), 1);
      const w = Math.max(1, Math.round(bmp.width * ratio));
      const h = Math.max(1, Math.round(bmp.height * ratio));
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(bmp, 0, 0, w, h);
        bmp.close();
        const thumbBlob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.72 });
        return { bytes: new Uint8Array(await thumbBlob.arrayBuffer()), mime: 'image/webp' };
      }
      bmp.close();
    } catch {
      // Fallback to raw image bytes
    }
  }
  return { bytes, mime };
}

self.onmessage = async (event: MessageEvent<ArchiveWorkerRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'inspect') {
      const result = await handleInspect(
        req.source.blob,
        req.source.fileName,
        req.source.hintFormat,
        req.maxCoverWidth,
        req.maxCoverHeight,
      );
      const transfer: Transferable[] = [];
      if (result.coverBytes) {
        const ab = toOwnedArrayBuffer(result.coverBytes);
        result.coverBytes = new Uint8Array(ab);
        transfer.push(ab);
      }
      const res: ArchiveWorkerResponse = {
        id: req.id,
        ok: true,
        type: 'inspect',
        result,
      };
      self.postMessage(res, { transfer });
      return;
    }

    if (req.type === 'open') {
      const opened = await handleOpen(req.sessionId, req.source);
      const res: ArchiveWorkerResponse = {
        id: req.id,
        ok: true,
        type: 'open',
        ...opened,
      };
      self.postMessage(res);
      return;
    }

    if (req.type === 'extract-page') {
      const session = sessions.get(req.sessionId);
      if (!session) throw new Error('Archive session not found or already closed.');
      const page = await extractPageRaw(session, req.pageIndex);
      const ab = toOwnedArrayBuffer(page.bytes);
      const res: ArchiveWorkerResponse = {
        id: req.id,
        ok: true,
        type: 'extract-page',
        bytes: ab,
        mime: page.mime,
        name: page.name,
      };
      self.postMessage(res, { transfer: [ab] });
      return;
    }

    if (req.type === 'extract-thumbnail') {
      const session = sessions.get(req.sessionId);
      if (!session) throw new Error('Archive session not found or already closed.');
      const page = await extractPageRaw(session, req.pageIndex);
      const thumb = await createWorkerThumbnail(
        page.bytes,
        page.mime,
        req.maxWidth,
        req.maxHeight,
      );
      const ab = toOwnedArrayBuffer(thumb.bytes);
      const res: ArchiveWorkerResponse = {
        id: req.id,
        ok: true,
        type: 'extract-thumbnail',
        bytes: ab,
        mime: thumb.mime,
      };
      self.postMessage(res, { transfer: [ab] });
      return;
    }

    if (req.type === 'close') {
      const session = sessions.get(req.sessionId);
      if (session) {
        if (session.kind === 'zip') await session.reader.close();
        else session.cache.clear();
        sessions.delete(req.sessionId);
      }
      const res: ArchiveWorkerResponse = { id: req.id, ok: true, type: 'close' };
      self.postMessage(res);
    }
  } catch (err) {
    const res: ArchiveWorkerResponse = {
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(res);
  }
};
