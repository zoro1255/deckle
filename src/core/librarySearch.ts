import type { LibraryItem, ReadingProgress } from '../types/library';
import { naturalCompare } from './formatDetection';

export type VolumeReadState = 'unread' | 'reading' | 'read';

/**
 * Formats the folder or origin path recorded for a book without ever guessing.
 */
export function formatSourceFolder(
  item: Pick<
    LibraryItem,
    | 'sourceFolder'
    | 'sourceRelativePath'
    | 'relativePath'
    | 'sourceFolderStatus'
    | 'sourceKind'
    | 'isDemo'
    | 'cloudRef'
  >,
): string {
  const folder =
    item.sourceFolder?.trim() ||
    item.cloudRef?.folderName?.trim() ||
    item.cloudRef?.remotePath?.trim() ||
    extractFolderFromRelativePath(item.sourceRelativePath) ||
    extractFolderFromRelativePath(item.relativePath);
  if (folder) return folder;
  if (item.sourceFolderStatus === 'sample' || item.isDemo) return 'Sample book';
  if (item.sourceFolderStatus === 'not-shared-by-browser') return 'Folder not shared by the browser';
  if (item.sourceKind === 'cloud') return 'Drive folder not recorded';
  return 'Folder not recorded';
}

/**
 * Recovers sourceFolder/sourceRelativePath automatically on update for existing books
 * using ONLY real saved data (dirHandles names, relativePath, sourceRelativePath, cloudRef).
 * Never guesses folders from shelf names or titles.
 */
export function backfillSourceFoldersFromDirHandles(
  items: LibraryItem[],
  dirHandleNames: Map<string, string>,
): { items: LibraryItem[]; changedItems: LibraryItem[] } {
  const changedItems: LibraryItem[] = [];
  const nextItems = items.map((it) => {
    if (it.sourceFolder?.trim()) return it;

    if (it.isDemo) {
      if (it.sourceFolderStatus === 'sample') return it;
      const updated: LibraryItem = { ...it, sourceFolderStatus: 'sample' };
      changedItems.push(updated);
      return updated;
    }

    if (it.sourceKind === 'cloud') {
      const cloudFolder = it.cloudRef?.folderName?.trim() || it.cloudRef?.remotePath?.trim();
      if (!cloudFolder) return it;
      const updated: LibraryItem = {
        ...it,
        sourceFolder: cloudFolder,
        sourceFolderStatus: 'cloud',
      };
      changedItems.push(updated);
      return updated;
    }

    const rootName = it.dirHandleKey ? dirHandleNames.get(it.dirHandleKey) : undefined;
    const rawRel = it.sourceRelativePath || it.relativePath;
    if (!rootName && !rawRel) return it;

    const loc = buildFolderLocation(rootName, rawRel);
    if (!loc.sourceFolder) return it;

    const updated: LibraryItem = {
      ...it,
      sourceFolder: loc.sourceFolder,
      sourceRelativePath: loc.sourceRelativePath ?? rawRel,
      sourceFolderStatus: 'recorded',
    };
    changedItems.push(updated);
    return updated;
  });

  return { items: nextItems, changedItems };
}

/**
 * Splits a relative file path (e.g. "Manga/Naruto/vol-01.cbz") into its folder ("Manga/Naruto").
 */
export function extractFolderFromRelativePath(relPath: string | undefined | null): string | undefined {
  if (!relPath) return undefined;
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const lastSlash = normalized.lastIndexOf('/');
  if (lastSlash <= 0) return undefined;
  return normalized.slice(0, lastSlash);
}

/**
 * Builds the saved folder + path pair for a file picked or dropped from a folder.
 */
export function buildFolderLocation(
  rootName: string | undefined,
  relativePath: string | undefined,
): { sourceFolder?: string; sourceRelativePath?: string } {
  const cleanRel = relativePath?.replace(/\\/g, '/').replace(/^\/+/, '');
  const cleanRoot = rootName?.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (cleanRel) {
    const fullRel = cleanRoot && !cleanRel.startsWith(`${cleanRoot}/`) && cleanRel !== cleanRoot
      ? `${cleanRoot}/${cleanRel}`
      : cleanRel;
    const folder = extractFolderFromRelativePath(fullRel) || cleanRoot;
    return { sourceFolder: folder, sourceRelativePath: fullRel };
  }
  if (cleanRoot) return { sourceFolder: cleanRoot, sourceRelativePath: cleanRoot };
  return {};
}

/**
 * Returns sorted distinct recorded folder names for the Library folder filter.
 */
export function getUniqueFolders(items: LibraryItem[]): string[] {
  const set = new Set<string>();
  for (const it of items) {
    const label = formatSourceFolder(it);
    if (
      label &&
      label !== 'Sample book' &&
      label !== 'Folder not shared by the browser' &&
      label !== 'Folder not recorded' &&
      label !== 'Drive folder not recorded'
    ) {
      set.add(label);
    }
  }
  return Array.from(set).sort(naturalCompare);
}

export interface FolderGroup {
  key: string;
  folderPath: string;
  leafName: string;
  parentPath: string;
  items: LibraryItem[];
  isSpecial: boolean;
}

const SPECIAL_FOLDER_LABELS = new Set([
  'Sample book',
  'Folder not shared by the browser',
  'Folder not recorded',
  'Drive folder not recorded',
]);

function splitFolderDisplay(fullPath: string): { leafName: string; parentPath: string } {
  const normalized = fullPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const parts = normalized.split('/').map((s) => s.trim()).filter(Boolean);
  if (parts.length <= 1) return { leafName: parts[0] || fullPath, parentPath: '' };
  return {
    leafName: parts[parts.length - 1],
    parentPath: parts.slice(0, -1).join(' / '),
  };
}

/**
 * Groups library items strictly by their recorded folder path (or honest fallback bucket).
 * Recorded folders appear first sorted naturally; fallback buckets sit below them.
 */
export function groupItemsByFolder(items: LibraryItem[]): FolderGroup[] {
  const map = new Map<string, FolderGroup>();
  for (const it of items) {
    const label = formatSourceFolder(it);
    const isSpecial = SPECIAL_FOLDER_LABELS.has(label);
    const key = isSpecial ? `special:${label}` : `folder:${normalizeText(label)}`;
    const existing = map.get(key);
    if (existing) {
      existing.items.push(it);
    } else {
      const split = isSpecial ? { leafName: label, parentPath: '' } : splitFolderDisplay(label);
      map.set(key, {
        key,
        folderPath: label,
        leafName: split.leafName,
        parentPath: split.parentPath,
        items: [it],
        isSpecial,
      });
    }
  }
  return Array.from(map.values()).sort((a, b) => {
    if (a.isSpecial !== b.isSpecial) return a.isSpecial ? 1 : -1;
    return naturalCompare(a.folderPath, b.folderPath);
  });
}

/**
 * Filters FolderGroups strictly by folder name and path (Unicode NFC, multi-word AND).
 * Example: querying "secret wars" matches "Comics/Secret Wars" and never matches unrelated folders.
 */
export function filterFoldersByQuery(groups: FolderGroup[], rawQuery: string): FolderGroup[] {
  const q = normalizeText(rawQuery.trim());
  if (!q) return groups;
  const tokens = q.split(/\s+/).filter(Boolean);
  return groups.filter((g) => {
    const hay = normalizeText(`${g.folderPath} ${g.leafName} ${g.parentPath}`);
    return tokens.every((t) => hay.includes(t));
  });
}

function normalizeText(value: string | undefined | null): string {
  return (value ?? '').normalize('NFC').toLocaleLowerCase();
}

/**
 * Unicode-safe search across title, series, volume/issue number, author, file name, and folder.
 * Supports English, Hindi, Marathi, and Japanese cleanly.
 */
export function matchesLibrarySearch(item: LibraryItem, rawQuery: string): boolean {
  const q = normalizeText(rawQuery.trim());
  if (!q) return true;
  const folderLabel = formatSourceFolder(item);
  const haystack = [
    item.title,
    item.series,
    item.number ? `vol ${item.number} #${item.number}` : '',
    item.volume ? `vol ${item.volume}` : '',
    item.author,
    item.fileName,
    item.sourceFolder,
    item.sourceRelativePath,
    item.cloudRef?.folderName,
    item.cloudRef?.remotePath,
    folderLabel,
    item.tags.join(' '),
  ]
    .filter(Boolean)
    .map(normalizeText)
    .join(' ');

  // Support multi-word AND matching so "naruto 12" or "मंगा 3" narrows cleanly
  const tokens = q.split(/\s+/).filter(Boolean);
  return tokens.every((t) => haystack.includes(t));
}

function parseSortableNumber(raw?: string): number {
  if (!raw) return Number.POSITIVE_INFINITY;
  const m = raw.match(/\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : Number.POSITIVE_INFINITY;
}

/**
 * Sort volumes inside a series strictly by numeric volume, then issue number, then natural title.
 */
export function sortSeriesVolumes(volumes: LibraryItem[]): LibraryItem[] {
  return [...volumes].sort((a, b) => {
    const va = parseSortableNumber(a.volume ?? a.number);
    const vb = parseSortableNumber(b.volume ?? b.number);
    if (va !== vb) return va - vb;

    const na = parseSortableNumber(a.number);
    const nb = parseSortableNumber(b.number);
    if (na !== nb) return na - nb;

    return naturalCompare(a.title, b.title);
  });
}

/**
 * Parses a user-entered volume jump string (e.g. "12", "#12", "Vol. 12.5").
 */
export function parseVolumeNumber(input: string): number | null {
  const cleaned = input.trim().replace(/^(?:vol\.?|volume|v|ch\.?|#)\s*/i, '');
  if (!cleaned) return null;
  const m = cleaned.match(/^\d+(?:\.\d+)?$/);
  if (!m) return null;
  const num = Number(m[0]);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

/**
 * Finds the best index matching a typed volume number in a sorted series volume list.
 */
export function findVolumeIndexByNumber(sortedVolumes: LibraryItem[], targetNum: number): number {
  const exactVol = sortedVolumes.findIndex((v) => {
    const num = parseSortableNumber(v.volume ?? v.number);
    return Number.isFinite(num) && num === targetNum;
  });
  if (exactVol >= 0) return exactVol;

  const exactNum = sortedVolumes.findIndex((v) => {
    const num = parseSortableNumber(v.number);
    return Number.isFinite(num) && num === targetNum;
  });
  if (exactNum >= 0) return exactNum;

  // Fallback to 1-based position only if integer is within range and volumes lack explicit numbers
  const hasAnyExplicit = sortedVolumes.some(
    (v) => Number.isFinite(parseSortableNumber(v.volume ?? v.number)),
  );
  if (!hasAnyExplicit && Number.isInteger(targetNum) && targetNum >= 1 && targetNum <= sortedVolumes.length) {
    return targetNum - 1;
  }
  return -1;
}

/**
 * Computes a ~7-volume slice centered around `activeIndex` so the series accordion stays fast.
 */
export function getAccordionWindow(
  total: number,
  activeIndex: number,
  maxVisible = 7,
): { start: number; end: number } {
  if (total <= 0) return { start: 0, end: 0 };
  if (total <= maxVisible) return { start: 0, end: total };
  const clampedActive = Math.max(0, Math.min(total - 1, activeIndex));
  const half = Math.floor(maxVisible / 2);
  let start = clampedActive - half;
  let end = start + maxVisible;
  if (start < 0) {
    start = 0;
    end = maxVisible;
  } else if (end > total) {
    end = total;
    start = total - maxVisible;
  }
  return { start, end };
}

export function getVolumeReadState(progress?: ReadingProgress): VolumeReadState {
  if (!progress) return 'unread';
  if (progress.finished || progress.percent >= 0.98) return 'read';
  if (progress.percent > 0.01 || progress.pageIndex > 0) return 'reading';
  return 'unread';
}

export function getVolumeDisplayLabel(item: LibraryItem, fallbackIndex: number): string {
  const raw = item.volume || item.number;
  return raw ? String(raw) : String(fallbackIndex + 1);
}
