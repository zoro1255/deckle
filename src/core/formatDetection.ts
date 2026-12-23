import type {
  ComicInfoMetadata,
  FormatType,
  LibrarySection,
  ReadingDirection,
} from '../types/library';
import { APP_CONFIG } from '../config/appConfig';

export interface SignatureDetection {
  format: FormatType;
  mime: string;
  confidence: 'high' | 'medium' | 'low';
  reason: string;
  isArchive: boolean;
  isRar4?: boolean;
  isRar5?: boolean;
  isKnownUnsupported?: boolean;
  unsupportedReason?: string;
}

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'bmp']);

const JUNK_NAMES = new Set([
  'thumbs.db',
  'desktop.ini',
  '.ds_store',
  'comicinfo.xml',
]);

export function getExtension(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() || '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

export function isJunkArchiveEntry(entryPath: string): boolean {
  const normalized = entryPath.replace(/\\/g, '/');
  if (!normalized || normalized.endsWith('/')) return true;
  const parts = normalized.split('/');
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === '__macosx' || lower === '.git' || lower === '.svn') return true;
  }
  const fileName = parts[parts.length - 1].toLowerCase();
  if (fileName.startsWith('._')) return true;
  if (JUNK_NAMES.has(fileName)) return true;
  if (fileName === '.ds_store') return true;
  return false;
}

export function isImageFileName(fileName: string): boolean {
  if (isJunkArchiveEntry(fileName)) return false;
  return IMAGE_EXTENSIONS.has(getExtension(fileName));
}

export function getImageMimeType(fileName: string): string {
  const ext = getExtension(fileName);
  switch (ext) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    case 'avif':
      return 'image/avif';
    case 'bmp':
      return 'image/bmp';
    default:
      return 'application/octet-stream';
  }
}

const naturalCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});

/**
 * Natural sort for archive/folder page filenames (e.g. page2 before page10).
 * Compares directory path segments first, then basename numerically.
 */
export function naturalCompare(a: string, b: string): number {
  const na = a.replace(/\\/g, '/');
  const nb = b.replace(/\\/g, '/');
  const cmp = naturalCollator.compare(na, nb);
  if (cmp !== 0) return cmp;
  return na < nb ? -1 : na > nb ? 1 : 0;
}

export function naturalSortPaths(paths: string[]): string[] {
  return [...paths].sort(naturalCompare);
}

function bytesMatch(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  for (let i = 0; i < signature.length; i++) {
    if (bytes[offset + i] !== signature[i]) return false;
  }
  return true;
}

function asciiSlice(bytes: Uint8Array, start: number, end: number): string {
  const safeEnd = Math.min(bytes.length, end);
  let out = '';
  for (let i = start; i < safeEnd; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

/**
 * Detect file format from magic bytes first (at least first 512 bytes recommended),
 * falling back to extension only for headerless formats like TXT.
 */
export function detectFormatBySignature(
  headerBytes: Uint8Array,
  fileName: string,
): SignatureDetection {
  const ext = getExtension(fileName);

  // Explicit check for known unsupported e-book formats (PalmDB MOBI/AZW, FB2, DjVu)
  if (headerBytes.length >= 68) {
    const palmType = asciiSlice(headerBytes, 60, 68);
    if (palmType === 'BOOKMOBI' || palmType === 'TEXtREAd') {
      return {
        format: 'unknown',
        mime: 'application/x-mobipocket-ebook',
        confidence: 'high',
        reason: 'Detected PalmDB MOBI/AZW header (unsupported in this build; convert to EPUB or PDF).',
        isArchive: false,
        isKnownUnsupported: true,
        unsupportedReason:
          'MOBI, AZW, and PRC files are not supported yet. Please convert unlocked books to EPUB or PDF.',
      };
    }
  }

  // DjVu: AT&TFORM
  if (bytesMatch(headerBytes, [0x41, 0x54, 0x26, 0x54, 0x46, 0x4f, 0x52, 0x4d])) {
    return {
      format: 'unknown',
      mime: 'image/vnd.djvu',
      confidence: 'high',
      reason: 'Detected DjVu signature (unsupported).',
      isArchive: false,
      isKnownUnsupported: true,
      unsupportedReason: 'DjVu files are not supported. Please convert to PDF or CBZ.',
    };
  }

  // PDF: %PDF-
  if (bytesMatch(headerBytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    return {
      format: 'pdf',
      mime: 'application/pdf',
      confidence: 'high',
      reason: 'Matched PDF magic bytes (%PDF-).',
      isArchive: false,
    };
  }

  // RAR5: Rar!\x1A\x07\x01\x00
  if (bytesMatch(headerBytes, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00])) {
    return {
      format: 'cbr',
      mime: 'application/vnd.rar',
      confidence: 'high',
      reason: 'Matched RAR5 magic bytes.',
      isArchive: true,
      isRar5: true,
    };
  }

  // RAR4: Rar!\x1A\x07\x00
  if (bytesMatch(headerBytes, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00])) {
    return {
      format: 'cbr',
      mime: 'application/vnd.rar',
      confidence: 'high',
      reason: 'Matched RAR4 magic bytes.',
      isArchive: true,
      isRar4: true,
    };
  }

  // 7-Zip: 37 7A BC AF 27 1C
  if (bytesMatch(headerBytes, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) {
    return {
      format: 'cb7',
      mime: 'application/x-7z-compressed',
      confidence: 'high',
      reason: 'Matched 7-Zip magic bytes.',
      isArchive: true,
    };
  }

  // ZIP family (CBZ or EPUB — caller inspects contents to distinguish!)
  if (
    bytesMatch(headerBytes, [0x50, 0x4b, 0x03, 0x04]) ||
    bytesMatch(headerBytes, [0x50, 0x4b, 0x05, 0x06]) ||
    bytesMatch(headerBytes, [0x50, 0x4b, 0x07, 0x08])
  ) {
    const looksEpub = ext === 'epub';
    return {
      format: looksEpub ? 'epub' : 'cbz',
      mime: looksEpub ? 'application/epub+zip' : 'application/zip',
      confidence: 'medium',
      reason: 'Matched ZIP signature; inspecting archive entries to distinguish CBZ vs EPUB.',
      isArchive: true,
    };
  }

  // TAR (POSIX ustar magic at offset 257)
  if (headerBytes.length >= 263 && asciiSlice(headerBytes, 257, 262) === 'ustar') {
    return {
      format: 'cbt',
      mime: 'application/x-tar',
      confidence: 'high',
      reason: 'Matched TAR (ustar) signature at byte offset 257.',
      isArchive: true,
    };
  }

  // Images
  if (bytesMatch(headerBytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return {
      format: 'images',
      mime: 'image/png',
      confidence: 'high',
      reason: 'Matched PNG signature.',
      isArchive: false,
    };
  }
  if (bytesMatch(headerBytes, [0xff, 0xd8, 0xff])) {
    return {
      format: 'images',
      mime: 'image/jpeg',
      confidence: 'high',
      reason: 'Matched JPEG signature.',
      isArchive: false,
    };
  }
  if (
    headerBytes.length >= 12 &&
    asciiSlice(headerBytes, 0, 4) === 'RIFF' &&
    asciiSlice(headerBytes, 8, 12) === 'WEBP'
  ) {
    return {
      format: 'images',
      mime: 'image/webp',
      confidence: 'high',
      reason: 'Matched WebP signature.',
      isArchive: false,
    };
  }
  if (
    asciiSlice(headerBytes, 0, 6) === 'GIF87a' ||
    asciiSlice(headerBytes, 0, 6) === 'GIF89a'
  ) {
    return {
      format: 'images',
      mime: 'image/gif',
      confidence: 'high',
      reason: 'Matched GIF signature.',
      isArchive: false,
    };
  }
  if (
    headerBytes.length >= 12 &&
    asciiSlice(headerBytes, 4, 8) === 'ftyp' &&
    ['avif', 'avis', 'mif1'].includes(asciiSlice(headerBytes, 8, 12))
  ) {
    return {
      format: 'images',
      mime: 'image/avif',
      confidence: 'high',
      reason: 'Matched AVIF signature.',
      isArchive: false,
    };
  }

  // FB2 XML check
  const textStart = asciiSlice(headerBytes, 0, Math.min(256, headerBytes.length));
  if (/<FictionBook\b/i.test(textStart) || ext === 'fb2') {
    return {
      format: 'unknown',
      mime: 'application/x-fictionbook+xml',
      confidence: 'high',
      reason: 'Detected FictionBook (FB2) XML (unsupported).',
      isArchive: false,
      isKnownUnsupported: true,
      unsupportedReason: 'FB2 files are not supported in this build. Please convert to EPUB or TXT.',
    };
  }

  // Other known unsupported extensions (e.g. AZW3 / KFX)
  if ((APP_CONFIG.knownUnsupportedExtensions as readonly string[]).includes(ext)) {
    return {
      format: 'unknown',
      mime: 'application/octet-stream',
      confidence: 'medium',
      reason: `Extension .${ext} is explicitly unsupported.`,
      isArchive: false,
      isKnownUnsupported: true,
      unsupportedReason: `.${ext.toUpperCase()} files are not supported. Non-DRM files can be converted to EPUB, PDF, or CBZ externally.`,
    };
  }

  // Plain text heuristic (UTF-8 / UTF-16 BOM or printable bytes with no NULs)
  const hasUtf8Bom = bytesMatch(headerBytes, [0xef, 0xbb, 0xbf]);
  const hasUtf16Bom =
    bytesMatch(headerBytes, [0xff, 0xfe]) || bytesMatch(headerBytes, [0xfe, 0xff]);
  if (hasUtf16Bom || ext === 'txt' || ext === 'md') {
    if (hasUtf16Bom || isLikelyPlainText(headerBytes)) {
      return {
        format: 'txt',
        mime: 'text/plain',
        confidence: ext === 'txt' ? 'high' : 'low',
        reason: hasUtf16Bom
          ? 'Detected UTF-16 BOM plain text.'
          : hasUtf8Bom
            ? 'Detected UTF-8 BOM plain text.'
            : 'Heuristic check suggests UTF-8 plain text.',
        isArchive: false,
      };
    }
  }
  if (headerBytes.length > 0 && isLikelyPlainText(headerBytes)) {
    return {
      format: 'txt',
      mime: 'text/plain',
      confidence: 'low',
      reason: 'No binary magic bytes matched; appears to be plain text (heuristic).',
      isArchive: false,
    };
  }

  return {
    format: 'unknown',
    mime: 'application/octet-stream',
    confidence: 'low',
    reason: 'Unrecognized file signature.',
    isArchive: false,
  };
}

export function isLikelyPlainText(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return true;
  const sampleLen = Math.min(bytes.length, 512);
  let suspicious = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = bytes[i];
    if (b === 0) return false;
    if (b < 0x09 || (b > 0x0d && b < 0x20)) suspicious++;
  }
  return suspicious / sampleLen < 0.05;
}

/**
 * Inspect PDF header/tail bytes for simple /Encrypt dictionary presence (fast pre-check).
 * Note: pdf.js PasswordException is the authoritative check at parse time.
 */
export function hasPdfEncryptMarker(bytes: Uint8Array): boolean {
  // Check as latin-1 string
  let str = '';
  const limit = Math.min(bytes.length, 262144);
  for (let i = 0; i < limit; i++) str += String.fromCharCode(bytes[i]);
  return /\/Encrypt\s+\d+\s+\d+\s+R\b|\/Encrypt\s*<</.test(str);
}

/**
 * Check META-INF/encryption.xml to differentiate real DRM from standard font obfuscation.
 */
export function isEpubEncryptionDrm(encryptionXml: string): {
  isDrm: boolean;
  reason?: string;
} {
  if (!encryptionXml || !encryptionXml.trim()) return { isDrm: false };
  const lower = encryptionXml.toLowerCase();
  if (lower.includes('adobe/adept') || lower.includes('adept')) {
    return {
      isDrm: true,
      reason: 'Adobe Digital Editions DRM detected (encryption.xml). DRM files are not supported.',
    };
  }
  if (lower.includes('apple.com') && lower.includes('fairplay')) {
    return {
      isDrm: true,
      reason: 'Apple FairPlay DRM detected. DRM files are not supported.',
    };
  }
  // Parse <EncryptedData> blocks: if any does NOT use IDPF or Adobe font obfuscation, treat as DRM
  const blocks = encryptionXml.match(/<[^>]*EncryptedData[\s\S]*?<\/[^>]*EncryptedData>/gi) || [];
  for (const block of blocks) {
    const b = block.toLowerCase();
    const isFontObf =
      b.includes('http://www.idpf.org/2008/embedding') ||
      b.includes('http://ns.adobe.com/pdf/enc#rc');
    if (!isFontObf) {
      return {
        isDrm: true,
        reason: 'This EPUB is locked with copy protection. Deckle cannot open locked files.',
      };
    }
  }
  return { isDrm: false };
}

export interface ClassificationInput {
  format: FormatType;
  fileName: string;
  entryCount?: number;
  imageEntryCount?: number;
  comicInfo?: ComicInfoMetadata;
  hasOpfFixedLayout?: boolean;
  pdfImageHeavy?: boolean;
  pdfAvgCharsPerPage?: number;
  pageCount?: number;
  averageAspectRatio?: number; // height / width
}

export interface ClassificationResult {
  section: LibrarySection;
  isManga: boolean;
  isWebtoon: boolean;
  defaultDirection: ReadingDirection;
  isHeuristic: boolean;
  reason: string;
  confidence: 'high' | 'medium' | 'low';
}

/**
 * Heuristic classifier assigning items to Comics, Books, Documents, or Needs review.
 * Always reports `isHeuristic` and a plain-language reason so the user knows and can override.
 */
export function classifyLibraryItem(input: ClassificationInput): ClassificationResult {
  const lowerName = input.fileName.toLowerCase();
  const hasMangaNameHint = /\bmanga\b|\bmanhwa\b|\bmanhua\b|rtl/.test(lowerName);
  const hasWebtoonNameHint = /\bwebtoon\b|\bstrip\b|\bvertical\b/.test(lowerName);
  const mangaFlag = input.comicInfo?.manga;
  const isManga =
    mangaFlag === 'Yes' ||
    mangaFlag === 'YesAndRightToLeft' ||
    hasMangaNameHint ||
    /\bmanga\b/i.test(input.comicInfo?.genre || '');
  const isWebtoon =
    hasWebtoonNameHint ||
    /\bwebtoon\b/i.test(input.comicInfo?.genre || '') ||
    (input.averageAspectRatio !== undefined && input.averageAspectRatio > 2.2);
  const defaultDirection: ReadingDirection =
    mangaFlag === 'YesAndRightToLeft' || mangaFlag === 'Yes' ? 'rtl' : 'ltr';

  if (input.format === 'cbz' || input.format === 'cbr' || input.format === 'cb7' || input.format === 'cbt') {
    const ratio =
      input.entryCount && input.entryCount > 0
        ? (input.imageEntryCount ?? 0) / input.entryCount
        : 0;
    if (input.comicInfo) {
      return {
        section: 'comics',
        isManga,
        isWebtoon,
        defaultDirection,
        isHeuristic: false,
        confidence: 'high',
        reason: 'Contains ComicInfo.xml metadata.',
      };
    }
    if (ratio >= 0.7 || (input.imageEntryCount ?? 0) > 0 && (input.entryCount ?? 0) === input.imageEntryCount) {
      return {
        section: 'comics',
        isManga,
        isWebtoon,
        defaultDirection,
        isHeuristic: true,
        confidence: 'high',
        reason: `Archive is mostly images (${input.imageEntryCount ?? 0}/${input.entryCount ?? 0}). Heuristic classification.`,
      };
    }
    return {
      section: 'needs_review',
      isManga: false,
      isWebtoon: false,
      defaultDirection: 'ltr',
      isHeuristic: true,
      confidence: 'low',
      reason: 'Archive has mixed or few image entries. Sent to Needs review.',
    };
  }

  if (input.format === 'images') {
    return {
      section: 'comics',
      isManga,
      isWebtoon,
      defaultDirection,
      isHeuristic: true,
      confidence: 'medium',
      reason: 'Imported as loose image(s).',
    };
  }

  if (input.format === 'epub-fixed' || (input.format === 'epub' && input.hasOpfFixedLayout)) {
    return {
      section: 'comics',
      isManga,
      isWebtoon,
      defaultDirection,
      isHeuristic: true,
      confidence: 'medium',
      reason: 'Fixed-layout EPUB detected (pre-paginated OPF metadata). Heuristic: grouped under Comics.',
    };
  }

  if (input.format === 'epub') {
    return {
      section: 'books',
      isManga: false,
      isWebtoon: false,
      defaultDirection: 'ltr',
      isHeuristic: false,
      confidence: 'high',
      reason: 'Reflowable EPUB package (mimetype + META-INF/container.xml).',
    };
  }

  if (input.format === 'pdf') {
    if (input.pdfImageHeavy) {
      return {
        section: 'comics',
        isManga,
        isWebtoon,
        defaultDirection,
        isHeuristic: true,
        confidence: 'medium',
        reason: `PDF pages are mostly images with little extractable text (~${Math.round(input.pdfAvgCharsPerPage ?? 0)} chars/page). Heuristic classification.`,
      };
    }
    if (input.pdfAvgCharsPerPage !== undefined && input.pdfAvgCharsPerPage > 0) {
      return {
        section: 'documents',
        isManga: false,
        isWebtoon: false,
        defaultDirection: 'ltr',
        isHeuristic: true,
        confidence: 'medium',
        reason: `PDF contains extractable text (~${Math.round(input.pdfAvgCharsPerPage)} chars/page). Heuristic classification.`,
      };
    }
    return {
      section: 'needs_review',
      isManga: false,
      isWebtoon: false,
      defaultDirection: 'ltr',
      isHeuristic: true,
      confidence: 'low',
      reason: 'Could not determine if this PDF is text or image-heavy.',
    };
  }

  if (input.format === 'txt') {
    return {
      section: 'books',
      isManga: false,
      isWebtoon: false,
      defaultDirection: 'ltr',
      isHeuristic: true,
      confidence: 'medium',
      reason: 'Plain text file placed in Books.',
    };
  }

  return {
    section: 'needs_review',
    isManga: false,
    isWebtoon: false,
    defaultDirection: 'ltr',
    isHeuristic: true,
    confidence: 'low',
    reason: 'Ambiguous or unsupported format.',
  };
}

export async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const hash = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(hash))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Lightweight non-crypto fallback if subtle is unavailable (e.g. insecure http LAN origin)
  const view = new Uint8Array(buffer);
  let h1 = 0xdeadbeef ^ view.length;
  let h2 = 0x41c6ce57 ^ view.length;
  for (let i = 0; i < view.length; i++) {
    h1 = Math.imul(h1 ^ view[i], 2654435761);
    h2 = Math.imul(h2 ^ view[i], 1597334677);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

export function isSupportedExtension(fileName: string): boolean {
  const ext = getExtension(fileName);
  return (APP_CONFIG.supportedExtensions as readonly string[]).includes(ext);
}

export function isKnownUnsupportedExtension(fileName: string): boolean {
  const ext = getExtension(fileName);
  return (APP_CONFIG.knownUnsupportedExtensions as readonly string[]).includes(ext);
}
