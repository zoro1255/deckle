import type { Collection, LibraryItem, LibrarySection } from '../types/library';
import { naturalCompare } from './formatDetection';

export type StarterShelfKind = 'comics' | 'manga' | 'books' | 'documents';

export const STARTER_SHELVES: ReadonlyArray<{
  id: string;
  name: string;
  systemKind: StarterShelfKind;
  color: string;
  order: number;
}> = [
  { id: 'shelf-comics', name: 'Comics', systemKind: 'comics', color: '#b45a2b', order: 0 },
  { id: 'shelf-manga', name: 'Manga', systemKind: 'manga', color: '#3f6e78', order: 1 },
  { id: 'shelf-books', name: 'Books', systemKind: 'books', color: '#4f7a53', order: 2 },
  { id: 'shelf-documents', name: 'Documents', systemKind: 'documents', color: '#6b6257', order: 3 },
];

export function sortShelves(collections: Collection[]): Collection[] {
  return [...collections].sort((a, b) => {
    const ao = a.order ?? Number.MAX_SAFE_INTEGER;
    const bo = b.order ?? Number.MAX_SAFE_INTEGER;
    if (ao !== bo) return ao - bo;
    return a.createdAt - b.createdAt;
  });
}

export function pickStarterShelfKind(
  item: Pick<LibraryItem, 'section' | 'isManga'>,
): StarterShelfKind | null {
  if (item.section === 'comics') return item.isManga ? 'manga' : 'comics';
  if (item.section === 'books') return 'books';
  if (item.section === 'documents') return 'documents';
  return null;
}

/**
 * Find the right shelf label ID for an automatically filed item.
 * Never invents genres (e.g. Fiction); matches Comics, Manga, Books, or Documents only.
 */
export function pickAutoShelfId(
  item: Pick<LibraryItem, 'section' | 'isManga'>,
  shelves: Collection[],
): string | undefined {
  const kind = pickStarterShelfKind(item);
  if (!kind) return undefined;
  const direct = shelves.find((s) => s.systemKind === kind || s.id === `shelf-${kind}`);
  if (direct) return direct.id;
  if (kind === 'manga') {
    const fallbackComics = shelves.find(
      (s) => s.systemKind === 'comics' || s.id === 'shelf-comics',
    );
    if (fallbackComics) return fallbackComics.id;
  }
  return undefined;
}

export function sectionForShelf(shelf: Collection | undefined, current: LibrarySection): LibrarySection {
  if (!shelf?.systemKind) return current;
  if (shelf.systemKind === 'manga' || shelf.systemKind === 'comics') return 'comics';
  if (shelf.systemKind === 'books') return 'books';
  if (shelf.systemKind === 'documents') return 'documents';
  return current;
}

export function createDefaultStarterShelves(now = Date.now()): Collection[] {
  return STARTER_SHELVES.map((def, idx) => ({
    id: def.id,
    name: def.name,
    color: def.color,
    createdAt: now + idx,
    order: def.order,
    systemKind: def.systemKind,
  }));
}

/**
 * Seed Comics, Manga, Books, and Documents once when starting fresh (or upgrading an existing
 * library before shelf labels existed), then assign matching items that have no shelf yet.
 */
export function ensureStarterShelvesAndAssign(
  existingShelves: Collection[],
  existingItems: LibraryItem[],
  shelvesInitialized: boolean | undefined,
): {
  shelves: Collection[];
  changedShelves: Collection[];
  changedItems: LibraryItem[];
  didInitialize: boolean;
} {
  let shelves = sortShelves(existingShelves);
  const changedShelves: Collection[] = [];
  let didInitialize = Boolean(shelvesInitialized);

  if (!shelvesInitialized) {
    const existingKinds = new Set(shelves.map((s) => s.systemKind).filter(Boolean));
    const existingIds = new Set(shelves.map((s) => s.id));
    const now = Date.now();
    let maxOrder = shelves.reduce((mx, s) => Math.max(mx, s.order ?? 0), -1);

    // Put starter shelves before any legacy custom lists if none existed yet
    if (shelves.length === 0) {
      shelves = createDefaultStarterShelves(now);
      changedShelves.push(...shelves);
    } else {
      const additions: Collection[] = [];
      for (const def of STARTER_SHELVES) {
        if (!existingKinds.has(def.systemKind) && !existingIds.has(def.id)) {
          maxOrder++;
          const col: Collection = {
            id: def.id,
            name: def.name,
            color: def.color,
            createdAt: now + def.order,
            order: maxOrder,
            systemKind: def.systemKind,
          };
          additions.push(col);
          changedShelves.push(col);
        }
      }
      if (additions.length > 0) {
        shelves = sortShelves([...shelves, ...additions]);
      }
    }
    didInitialize = true;
  } else {
    // Normalize missing order fields on existing shelves safely
    let dirty = false;
    shelves = shelves.map((s, idx) => {
      if (s.order === undefined) {
        dirty = true;
        const upd = { ...s, order: idx };
        changedShelves.push(upd);
        return upd;
      }
      return s;
    });
    if (dirty) shelves = sortShelves(shelves);
  }

  const shelfIds = new Set(shelves.map((s) => s.id));
  const changedItems: LibraryItem[] = [];

  for (const item of existingItems) {
    const validCols = item.collectionIds.filter((id) => shelfIds.has(id));
    if (validCols.length === 0 && item.section !== 'needs_review') {
      const autoId = pickAutoShelfId(item, shelves);
      if (autoId) {
        changedItems.push({ ...item, collectionIds: [autoId] });
        continue;
      }
    }
    if (validCols.length !== item.collectionIds.length) {
      changedItems.push({ ...item, collectionIds: validCols });
    }
  }

  return { shelves, changedShelves, changedItems, didInitialize };
}

function parseSortableNum(raw?: string): number {
  if (!raw) return Number.POSITIVE_INFINITY;
  const m = raw.match(/\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : Number.POSITIVE_INFINITY;
}

/**
 * Default sort: by series name, then numeric volume, then numeric issue/chapter number, then title.
 * If books have explicit manual `sortOrder` (set by dragging), manual order takes priority.
 */
export function sortLibraryItems(items: LibraryItem[]): LibraryItem[] {
  return [...items].sort((a, b) => {
    const aManual = a.sortOrder !== undefined;
    const bManual = b.sortOrder !== undefined;
    if (aManual && bManual && a.sortOrder !== b.sortOrder) {
      return a.sortOrder! - b.sortOrder!;
    }
    if (aManual !== bManual) {
      return aManual ? -1 : 1;
    }

    const sCmp = naturalCompare(a.series || a.title, b.series || b.title);
    if (sCmp !== 0) return sCmp;

    const va = parseSortableNum(a.volume);
    const vb = parseSortableNum(b.volume);
    if (va !== vb) return va - vb;

    const na = parseSortableNum(a.number);
    const nb = parseSortableNum(b.number);
    if (na !== nb) return na - nb;

    const numStrCmp = naturalCompare(a.number || '', b.number || '');
    if (numStrCmp !== 0) return numStrCmp;

    return naturalCompare(a.title, b.title);
  });
}

function splitGraphemes(text: string): string[] {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    return Array.from(seg.segment(text), (s) => s.segment);
  }
  return Array.from(text);
}

/**
 * Grapheme-safe label truncation supporting Latin, Devanagari (Hindi/Marathi matras),
 * and Japanese/CJK wide characters without splitting combining glyphs.
 */
export function truncateShelfLabel(text: string, maxUnits = 16): string {
  const clean = text.trim();
  if (!clean) return 'Shelf';
  const graphemes = splitGraphemes(clean);
  let used = 0;
  let out = '';
  for (let i = 0; i < graphemes.length; i++) {
    const g = graphemes[i];
    const cp = g.codePointAt(0) ?? 0;
    const isWide =
      (cp >= 0x3000 && cp <= 0x9fff) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xff01 && cp <= 0xff60);
    const weight = isWide ? 1.55 : 1;
    if (used + weight > maxUnits) {
      return `${out.trimEnd()}…`;
    }
    used += weight;
    out += g;
  }
  return clean;
}
