import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  EffectComposer,
  EffectPass,
  GodRaysEffect,
  RenderPass,
  ToneMappingEffect,
  ToneMappingMode,
} from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  ImagePlus,
  Info,
  Pencil,
  Plus,
  RotateCcw,
  RotateCw,
  Trash2,
  X,
} from 'lucide-react';
import type {
  Collection,
  LibraryItem,
  QualityMode,
  ReadingProgress,
  ShelfStyle,
  SpineStyle,
} from '../types/library';
import { getContrastingTextColor } from '../core/coverGenerator';
import { readFileBlob, saveFileBlob } from '../core/storage';
import { detectPlatformCapabilities } from '../core/platform';
import { sortShelves, truncateShelfLabel } from '../core/shelfUtils';
import {
  ROOM_LEFT_WALL_X,
  ROOM_RIGHT_WALL_X,
  ROOM_FRONT_MAX_Z,
  ROOM_BACK_WALL_Z,
  buildReadingRoom,
  createDisposableTracker,
  createLoftEnvironmentMap,
  type DisposableTracker,
  type ReadingRoomHandles,
} from '../core/shelfRoomBuilder';
import {
  OAK_CASE_HEIGHT,
  OAK_CASE_WIDTH,
  getMeasuredOakCompartments,
  loadOrBuildReaderBookcase,
  type CompartmentSpec,
} from '../core/oakBookcaseBuilder';
import { POSTER_SLOTS, type PosterSlotId } from '../core/studyPosters';
import {
  detectInitialQualityTier,
  resolveQualityTier,
  stepDownQuality,
  type EffectiveQuality,
} from '../core/qualityTier';

interface Bookshelf3DProps {
  items: LibraryItem[];
  shelves: Collection[];
  activeShelfId?: string;
  jumpToBookId?: string | null;
  progressMap: Map<string, ReadingProgress>;
  shelfStyle: ShelfStyle;
  spineStyle: SpineStyle;
  showRoomDecorations: boolean;
  reduceAnimations: boolean;
  qualityMode: QualityMode;
  enableParallax: boolean;
  customPosters?: Record<string, string>;
  onQualityDetected?: (tier: EffectiveQuality) => void;
  onCustomPosterChanged?: (slotId: PosterSlotId, blobKey: string | null) => void;
  onOpen: (item: LibraryItem) => void;
  onDetails: (item: LibraryItem) => void;
  onMoveToShelf: (item: LibraryItem, shelfId: string) => void;
  onReorder: (dragId: string, targetId: string) => void;
  onRenameShelf: (shelfId: string, name: string) => void;
  onCreateShelf: (name: string) => void;
  onReorderShelf: (shelfId: string, dir: -1 | 1) => void;
  onDeleteShelf: (shelfId: string, targetShelfId?: string) => void;
  onFallbackTo2D: (reason: string) => void;
  registerBackHandler?: (fn: (() => boolean) | null) => void;
  onSubOverlayChange?: (open: boolean) => void;
}

const CASE_GAP = 0.16;
const CASE_STRIDE = OAK_CASE_WIDTH + CASE_GAP;
const BASE_COMPARTMENTS = getMeasuredOakCompartments();
const MAX_COVER_TEX_CACHE = 160;

interface PlacedBook {
  item: LibraryItem;
  caseIndex: number;
  comp: CompartmentSpec;
  localX: number; // relative to owning bookcase center (0)
  y: number;
  z: number;
  homeRotZ: number;
  width: number;
  height: number;
  depth: number;
  shelfId: string;
  isStarted: boolean;
  pct: number;
  signature: string;
}

interface BayPlan {
  caseIndex: number;
  comp: CompartmentSpec;
  shelfId: string;
  label: string;
  bookCount: number;
  editable: boolean;
  /** True only for the FIRST compartment of a section so labels never repeat per bay. */
  showLabel: boolean;
}

interface BookRecord {
  signature: string;
  item: LibraryItem;
  group: THREE.Group;
  frontPivot: THREE.Group;
  frontMat: THREE.MeshStandardMaterial;
  backMat: THREE.MeshStandardMaterial;
  insidePageMat: THREE.MeshStandardMaterial;
  detailsLoaded: boolean;
  homePos: THREE.Vector3;
  homeRotZ: number;
  width: number;
  height: number;
  depth: number;
  caseIndex: number;
  comp: CompartmentSpec;
  hitMesh: THREE.Mesh;
  tracker: DisposableTracker;
}

function hashSeed(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
}

function getMaxCasesForWidth(width: number): number {
  if (width < 640) return 1;
  if (width < 1120) return 2;
  return 3;
}

function createPaperEdgeTexture(
  tracker: DisposableTracker,
  maxAnisotropy: number,
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#efe6d5';
  ctx.fillRect(0, 0, c.width, c.height);
  for (let y = 0; y < c.height; y += 2) {
    ctx.fillStyle = y % 4 === 0 ? 'rgba(122, 102, 76, 0.22)' : 'rgba(255, 250, 240, 0.16)';
    ctx.fillRect(0, y, c.width, 1);
  }
  // Faint paper deckle speckle
  for (let i = 0; i < 240; i++) {
    ctx.fillStyle = i % 2 === 0 ? 'rgba(110, 92, 68, 0.08)' : 'rgba(255, 255, 255, 0.08)';
    ctx.fillRect((i * 37) % c.width, (i * 53) % c.height, 2, 1);
  }
  const tex = tracker.track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function createBookContactShadowTexture(tracker: DisposableTracker): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 64, 4, 32, 64, 58);
  grad.addColorStop(0, 'rgba(18, 12, 8, 0.45)');
  grad.addColorStop(0.65, 'rgba(18, 12, 8, 0.18)');
  grad.addColorStop(1, 'rgba(18, 12, 8, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 128);
  return tracker.track(new THREE.CanvasTexture(c));
}

function createClothGrainBumpTexture(
  tracker: DisposableTracker,
  maxAnisotropy: number,
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 2) {
    ctx.fillStyle = y % 4 === 0 ? 'rgba(155,155,155,0.28)' : 'rgba(105,105,105,0.25)';
    ctx.fillRect(0, y, 128, 1);
  }
  for (let x = 0; x < 128; x += 3) {
    ctx.fillStyle = 'rgba(138,138,138,0.18)';
    ctx.fillRect(x, 0, 1, 128);
  }
  const tex = tracker.track(new THREE.CanvasTexture(c));
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function createSpineTexture(
  tracker: DisposableTracker,
  item: LibraryItem,
  spineStyle: SpineStyle,
  maxAnisotropy: number,
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 192;
  c.height = 640;
  const ctx = c.getContext('2d')!;
  const base = item.spineColor || '#4d3b2d';
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, c.width, c.height);

  // Curved cylindrical shading + subtle hinge creases
  const shade = ctx.createLinearGradient(0, 0, c.width, 0);
  shade.addColorStop(0, 'rgba(0,0,0,0.40)');
  shade.addColorStop(0.14, 'rgba(0,0,0,0.08)');
  shade.addColorStop(0.32, 'rgba(255,255,255,0.14)');
  shade.addColorStop(0.70, 'rgba(0,0,0,0.04)');
  shade.addColorStop(0.88, 'rgba(0,0,0,0.10)');
  shade.addColorStop(1, 'rgba(0,0,0,0.42)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, c.width, c.height);

  // Fine cloth / paper fiber grain
  const grainCount = spineStyle === 'textured' ? 1400 : 520;
  for (let i = 0; i < grainCount; i++) {
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.05)';
    ctx.fillRect((i * 47) % c.width, (i * 83) % c.height, 2, 2);
  }

  const ink = getContrastingTextColor(base);
  if (spineStyle === 'classic') {
    ctx.fillStyle = ink;
    ctx.globalAlpha = 0.4;
    ctx.fillRect(16, 40, c.width - 32, 5);
    ctx.fillRect(16, 52, c.width - 32, 2);
    ctx.fillRect(16, c.height - 64, c.width - 32, 2);
    ctx.fillRect(16, c.height - 54, c.width - 32, 5);
    ctx.globalAlpha = 1;
  }

  ctx.fillStyle = ink;
  ctx.globalAlpha = 0.84;
  ctx.font = '600 24px Inter, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(
    item.format === 'epub-fixed' ? 'BOOK' : item.format.toUpperCase().slice(0, 4),
    c.width / 2,
    c.height - 96,
  );
  ctx.globalAlpha = 1;

  ctx.save();
  ctx.translate(c.width / 2, c.height * 0.44);
  ctx.rotate(Math.PI / 2);
  ctx.fillStyle = ink;
  ctx.font =
    '700 38px Inter, "Noto Sans Devanagari", "Noto Sans JP", "Nirmala UI", "Yu Gothic UI", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const cleanTitle = item.title.replace(/^DEMO:\s*/i, '');
  ctx.fillText(truncateShelfLabel(cleanTitle, 24), 0, 0, 410);
  ctx.restore();

  const tex = tracker.track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function createBackCoverTexture(
  tracker: DisposableTracker,
  item: LibraryItem,
  progress?: ReadingProgress,
  maxAnisotropy = 4,
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 384;
  c.height = 576;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#10261d';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = item.spineColor || '#b7804a';
  ctx.fillRect(0, 0, c.width, 16);

  ctx.fillStyle = '#ede9dd';
  ctx.font = '400 32px Anton, "Noto Sans Devanagari", "Noto Sans JP", sans-serif';
  const words = item.title.split(/\s+/);
  let y = 80;
  let line = '';
  let lines = 0;
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (ctx.measureText(next).width <= c.width - 64) {
      line = next;
    } else {
      ctx.fillText(line, 32, y);
      y += 38;
      line = w;
      if (++lines >= 3) break;
    }
  }
  if (line && lines < 3) ctx.fillText(line, 32, y);

  y += 40;
  ctx.fillStyle = '#c7a9f2';
  ctx.font = '500 18px Inter, system-ui, sans-serif';
  ctx.fillText(item.series + (item.number ? ` #${item.number}` : ''), 32, y, c.width - 64);

  if (item.author) {
    y += 28;
    ctx.fillStyle = '#ede9dd';
    ctx.fillText(item.author, 32, y, c.width - 64);
  }

  y += 44;
  ctx.font = '500 16px Inter, system-ui, sans-serif';
  ctx.fillStyle = '#ede9dd';
  const pct = progress ? Math.round(progress.percent * 100) : 0;
  const rows = [
    `Pages: ${item.pageCount}`,
    `Progress: ${pct}%`,
    `File type: ${item.format.toUpperCase()}`,
    `Saved: ${item.sourceKind === 'cloud' ? (item.offlineState === 'available-offline' ? 'On this device' : 'Online only') : item.isDemo ? 'Sample book' : 'On this device'}`,
  ];
  for (const r of rows) {
    ctx.fillText(r, 32, y, c.width - 64);
    y += 28;
  }

  ctx.fillStyle = '#254236';
  ctx.fillRect(32, y + 10, c.width - 64, 10);
  ctx.fillStyle = '#c7a9f2';
  ctx.fillRect(32, y + 10, Math.round((c.width - 64) * Math.min(1, progress?.percent ?? 0)), 10);

  const tex = tracker.track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function createFallbackInsidePageTexture(
  tracker: DisposableTracker,
  item: LibraryItem,
  maxAnisotropy = 4,
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 384;
  c.height = 576;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#ede9dd';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.strokeStyle = '#b7804a';
  ctx.lineWidth = 4;
  ctx.strokeRect(20, 20, c.width - 40, c.height - 40);

  ctx.fillStyle = '#10261d';
  ctx.font = '400 32px Anton, "Noto Sans Devanagari", "Noto Sans JP", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(truncateShelfLabel(item.title, 20), c.width / 2, 160, c.width - 80);

  ctx.fillStyle = '#5c4e3e';
  ctx.font = '500 18px Inter, system-ui, sans-serif';
  ctx.fillText(truncateShelfLabel(item.series, 26), c.width / 2, 212, c.width - 80);
  ctx.fillText(`Page 1 of ${item.pageCount}`, c.width / 2, 252);

  const tex = tracker.track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

/**
 * Larger, sharper enamel shelf label plates (1024x128) rendered once per section.
 */
function createShelfPlateTexture(
  tracker: DisposableTracker,
  label: string,
  count: number,
  isHighlighted: boolean,
  maxAnisotropy: number,
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 128;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = isHighlighted ? '#1e4232' : '#0f241b';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.strokeStyle = isHighlighted ? '#c7a9f2' : '#d2a663';
  ctx.lineWidth = 8;
  ctx.strokeRect(5, 5, c.width - 10, c.height - 10);

  const text = truncateShelfLabel(label, 18);
  const full = `${text} (${count})`;
  ctx.fillStyle = '#f2ede1';
  ctx.font =
    '700 62px Inter, "Noto Sans Devanagari", "Noto Sans JP", "Nirmala UI", "Yu Gothic UI", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(full, c.width / 2, c.height / 2 + 2, c.width - 56);

  const tex = tracker.track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function computeShelfLayout(
  items: LibraryItem[],
  shelves: Collection[],
  activeShelfId: string | undefined,
  progressMap: Map<string, ReadingProgress>,
  spineStyle: SpineStyle,
): { caseCount: number; bays: BayPlan[]; books: PlacedBook[] } {
  const orderedShelves = sortShelves(shelves);
  const buckets: Array<{ shelfId: string; label: string; editable: boolean; items: LibraryItem[] }> = [];

  if (activeShelfId === 'needs_review') {
    buckets.push({ shelfId: 'needs_review', label: 'Not sure what these are', editable: false, items });
  } else if (activeShelfId) {
    const shelf = orderedShelves.find((s) => s.id === activeShelfId);
    buckets.push({
      shelfId: shelf?.id || activeShelfId,
      label: shelf?.name || 'Shelf',
      editable: Boolean(shelf),
      items,
    });
  } else {
    const assigned = new Set<string>();
    for (const shelf of orderedShelves) {
      const shelfItems = items.filter((it) => {
        if (assigned.has(it.id)) return false;
        if (it.collectionIds.includes(shelf.id)) {
          assigned.add(it.id);
          return true;
        }
        return false;
      });
      buckets.push({ shelfId: shelf.id, label: shelf.name, editable: true, items: shelfItems });
    }
    const leftovers = items.filter((it) => !assigned.has(it.id));
    if (leftovers.length > 0) {
      buckets.push({
        shelfId: 'needs_review',
        label: 'Not sure what these are',
        editable: false,
        items: leftovers,
      });
    }
    if (buckets.length === 0) {
      buckets.push({ shelfId: 'all', label: 'All books', editable: false, items });
    }
  }

  const bays: BayPlan[] = [];
  const books: PlacedBook[] = [];
  const sectionLabelShown = new Set<string>();
  let caseIndex = 0;
  let compCursor = 0;

  const nextCompartment = (shelfId: string, label: string, count: number, editable: boolean) => {
    if (compCursor >= BASE_COMPARTMENTS.length) {
      caseIndex++;
      compCursor = 0;
    }
    const comp = BASE_COMPARTMENTS[compCursor];
    const showLabel = !sectionLabelShown.has(shelfId);
    sectionLabelShown.add(shelfId);
    bays.push({
      caseIndex,
      comp,
      shelfId,
      label,
      bookCount: count,
      editable,
      showLabel,
    });
    const used = { caseIndex, comp };
    compCursor++;
    return used;
  };

  for (const bucket of buckets) {
    let slot = nextCompartment(bucket.shelfId, bucket.label, bucket.items.length, bucket.editable);
    let cursorX = slot.comp.minX + 0.016;

    for (const item of bucket.items) {
      const seed = hashSeed(item.id);
      const prog = progressMap.get(item.progressKey);
      const isStarted = Boolean(prog && prog.percent > 0.01 && !prog.finished);
      const pct = prog ? Math.round(prog.percent * 100) : 0;

      const pageFactor = Math.sqrt(Math.min(600, Math.max(4, item.pageCount)) / 600);
      const thickness = THREE.MathUtils.clamp(0.032 + pageFactor * 0.056, 0.032, 0.088);
      const aspect = THREE.MathUtils.clamp(
        item.coverAspectRatio ?? (item.isManga ? 0.68 : 0.66),
        0.56,
        0.82,
      );

      let maxH = slot.comp.innerHeight - 0.032;
      const rawH =
        item.isManga ? 0.255 : item.format === 'pdf' ? 0.325 : item.format === 'epub' ? 0.278 : 0.305;
      let height = Math.min(maxH, rawH + (seed - 0.5) * 0.022);
      const depth = Math.min(0.25, Math.max(0.155, height * aspect));

      const leanAngle = seed > 0.8 ? -0.045 * (seed - 0.65) * 2.0 : 0;
      const leanExtra = Math.abs(Math.sin(leanAngle)) * height;
      const gap = 0.009 + seed * 0.014;

      if (cursorX + thickness + leanExtra > slot.comp.maxX - 0.014) {
        slot = nextCompartment(bucket.shelfId, bucket.label, bucket.items.length, bucket.editable);
        maxH = slot.comp.innerHeight - 0.032;
        height = Math.min(maxH, rawH + (seed - 0.5) * 0.022);
        cursorX = slot.comp.minX + 0.016;
      }

      const localX = cursorX + thickness / 2 + leanExtra * 0.4;
      const y = slot.comp.floorY + height / 2;
      const z = slot.comp.backZ + depth / 2 + 0.014 + seed * 0.024;
      cursorX += thickness + leanExtra + gap;

      const sig = [
        item.id,
        item.title,
        item.spineColor,
        item.pageCount,
        item.coverBlobKey || '',
        item.importPending ? 'P' : 'R',
        spineStyle,
        isStarted ? '1' : '0',
        pct,
        `${thickness.toFixed(3)}x${height.toFixed(3)}x${depth.toFixed(3)}`,
      ].join('|');

      books.push({
        item,
        caseIndex: slot.caseIndex,
        comp: slot.comp,
        localX,
        y,
        z,
        homeRotZ: leanAngle,
        width: thickness,
        height,
        depth,
        shelfId: bucket.shelfId,
        isStarted,
        pct,
        signature: sig,
      });
    }
  }

  return { caseCount: Math.max(1, caseIndex + 1), bays, books };
}

export const Bookshelf3D: React.FC<Bookshelf3DProps> = ({
  items,
  shelves,
  activeShelfId,
  jumpToBookId,
  progressMap,
  shelfStyle,
  spineStyle,
  showRoomDecorations,
  reduceAnimations,
  qualityMode,
  enableParallax,
  customPosters,
  onQualityDetected,
  onCustomPosterChanged,
  onOpen,
  onDetails,
  onMoveToShelf,
  onReorder,
  onRenameShelf,
  onCreateShelf,
  onReorderShelf,
  onDeleteShelf,
  onFallbackTo2D,
  registerBackHandler,
  onSubOverlayChange,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const posterInputRef = useRef<HTMLInputElement>(null);
  const [maxCasesPerPage, setMaxCasesPerPage] = useState(() =>
    typeof window !== 'undefined' ? getMaxCasesForWidth(window.innerWidth) : 3,
  );
  const [activePageIdx, setActivePageIdx] = useState(0);
  const [caseLoadedTick, setCaseLoadedTick] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showBack, setShowBack] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [lampNotice, setLampNotice] = useState<string | null>(null);
  const [editingShelfId, setEditingShelfId] = useState<string | null>(null);
  const [editingPosterSlot, setEditingPosterSlot] = useState<PosterSlotId | null>(null);
  const [renameText, setRenameText] = useState('');
  const [newShelfText, setNewShelfText] = useState('');
  const [moveTargetId, setMoveTargetId] = useState('');
  const [autoQuality, setAutoQuality] = useState<EffectiveQuality>('high');

  const effectiveQuality = useMemo(
    () => resolveQualityTier(qualityMode, autoQuality),
    [qualityMode, autoQuality],
  );

  const layout = useMemo(
    () => computeShelfLayout(items, shelves, activeShelfId, progressMap, spineStyle),
    [items, shelves, activeShelfId, progressMap, spineStyle],
  );

  const totalPages = Math.max(1, Math.ceil(layout.caseCount / maxCasesPerPage));
  const clampedPageIdx = Math.min(activePageIdx, totalPages - 1);
  const startCaseIdx = clampedPageIdx * maxCasesPerPage;
  const endCaseIdx = Math.min(layout.caseCount, startCaseIdx + maxCasesPerPage);
  const casesOnPage = Math.max(1, endCaseIdx - startCaseIdx);
  const visibleSpanW = casesOnPage * OAK_CASE_WIDTH + (casesOnPage - 1) * CASE_GAP;

  // Jump automatically to the shelf page containing a searched book
  useEffect(() => {
    if (!jumpToBookId) return;
    const found = layout.books.find((b) => b.item.id === jumpToBookId);
    if (found) {
      const targetPage = Math.floor(found.caseIndex / maxCasesPerPage);
      setActivePageIdx((prev) => (prev === targetPage ? prev : targetPage));
    }
  }, [jumpToBookId, layout.books, maxCasesPerPage]);

  const selectedItem = useMemo(
    () => items.find((i) => i.id === selectedId) ?? null,
    [items, selectedId],
  );
  const orderedShelves = useMemo(() => sortShelves(shelves), [shelves]);
  const editingShelf = useMemo(
    () => orderedShelves.find((s) => s.id === editingShelfId) ?? null,
    [orderedShelves, editingShelfId],
  );
  const editingPosterDef = useMemo(
    () => POSTER_SLOTS.find((p) => p.id === editingPosterSlot) ?? null,
    [editingPosterSlot],
  );

  const callbacksRef = useRef({
    onOpen,
    onDetails,
    onMoveToShelf,
    onReorder,
    onFallbackTo2D,
    onQualityDetected,
  });
  callbacksRef.current = {
    onOpen,
    onDetails,
    onMoveToShelf,
    onReorder,
    onFallbackTo2D,
    onQualityDetected,
  };

  const prevPageIdxRef = useRef(clampedPageIdx);

  const runtimeRef = useRef<{
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    renderer: THREE.WebGLRenderer;
    composer: EffectComposer | null;
    n8aoPass: N8AOPostPass | null;
    effectPassHigh: EffectPass | null;
    effectPassMed: EffectPass | null;
    room: ReadingRoomHandles;
    casesGroup: THREE.Group;
    caseTracker: DisposableTracker;
    caseTemplate: THREE.Group | null;
    caseCountRendered: number;
    defaultWoodMats: Map<THREE.Mesh, THREE.Material | THREE.Material[]>;
    styleDisposables: DisposableTracker;
    booksGroup: THREE.Group;
    platesGroup: THREE.Group;
    platesTracker: DisposableTracker;
    lastPlatesSig: string;
    bookMap: Map<string, BookRecord>;
    coverTexCache: Map<string, { tex: THREE.Texture; url: string }>;
    posterTexCache: Map<string, { tex: THREE.Texture; url: string }>;
    paperMat: THREE.MeshStandardMaterial;
    clothBumpTex: THREE.CanvasTexture;
    headbandMat: THREE.MeshStandardMaterial;
    bookShadowMat: THREE.MeshBasicMaterial;
    ribbonMat: THREE.MeshStandardMaterial;
    insideEndpaperMat: THREE.MeshStandardMaterial;
    pickables: THREE.Mesh[];
    platePickables: THREE.Mesh[];
    sharedTracker: DisposableTracker;
    maxAnisotropy: number;
    slideOffsetX: number;
    targetCamY: number;
    currentCamY: number;
    minCamY: number;
    maxCamY: number;
    camZ: number;
    visibleSpanW: number;
    parallaxX: number;
    parallaxY: number;
    targetParallaxX: number;
    targetParallaxY: number;
    updateFraming: (w: number, h: number, spanW: number) => void;
    scheduleRender: () => void;
    markShadowsDirty: () => void;
    renderCount: number;
    slowFrames: number;
    quality: EffectiveQuality;
  } | null>(null);

  const uiStateRef = useRef({
    selectedId: null as string | null,
    showBack: false,
    openingId: null as string | null,
    hoveredId: null as string | null,
    dragBookId: null as string | null,
    reduceMotion: reduceAnimations,
    enableParallax,
    qualityMode,
    totalPages: 1,
    clampedPageIdx: 0,
    openShelfEdit: (_shelfId: string) => {},
    openPosterEdit: (_slotId: PosterSlotId) => {},
    selectBook: (_id: string | null, _flipBack = false) => {},
    stepPage: (_dir: -1 | 1) => {},
  });
  uiStateRef.current.selectedId = selectedId;
  uiStateRef.current.showBack = showBack;
  uiStateRef.current.openingId = openingId;
  uiStateRef.current.enableParallax = enableParallax;
  uiStateRef.current.qualityMode = qualityMode;
  uiStateRef.current.totalPages = totalPages;
  uiStateRef.current.clampedPageIdx = clampedPageIdx;
  uiStateRef.current.reduceMotion =
    reduceAnimations || detectPlatformCapabilities().prefersReducedMotion;
  uiStateRef.current.openShelfEdit = (shelfId: string) => {
    const found = orderedShelves.find((s) => s.id === shelfId);
    if (!found) return;
    setEditingPosterSlot(null);
    setEditingShelfId(found.id);
    setRenameText(found.name);
    const alt = orderedShelves.find((s) => s.id !== found.id);
    setMoveTargetId(alt?.id || '');
  };
  uiStateRef.current.openPosterEdit = (slotId: PosterSlotId) => {
    setEditingShelfId(null);
    setEditingPosterSlot(slotId);
  };
  uiStateRef.current.selectBook = (id: string | null, flipBack = false) => {
    setSelectedId(id);
    setShowBack(flipBack);
  };
  uiStateRef.current.stepPage = (dir: -1 | 1) => {
    setActivePageIdx((p) => THREE.MathUtils.clamp(p + dir, 0, Math.max(0, uiStateRef.current.totalPages - 1)));
  };

  useEffect(() => {
    if (!registerBackHandler) return;
    registerBackHandler(() => {
      if (editingPosterSlot) {
        setEditingPosterSlot(null);
        return true;
      }
      if (editingShelfId) {
        setEditingShelfId(null);
        return true;
      }
      if (selectedId) {
        setSelectedId(null);
        return true;
      }
      return false;
    });
    return () => registerBackHandler(null);
  }, [registerBackHandler, editingPosterSlot, editingShelfId, selectedId]);

  useEffect(() => {
    onSubOverlayChange?.(Boolean(selectedId || editingShelfId || editingPosterSlot));
    return () => onSubOverlayChange?.(false);
  }, [selectedId, editingShelfId, editingPosterSlot, onSubOverlayChange]);

  const scrollShelves = useCallback((deltaY: number) => {
    const rt = runtimeRef.current;
    if (!rt) return;
    rt.targetCamY = THREE.MathUtils.clamp(rt.targetCamY + deltaY, rt.minCamY, rt.maxCamY);
    rt.scheduleRender();
  }, []);

  const triggerOpenBook = (item: LibraryItem) => {
    if (uiStateRef.current.reduceMotion) {
      onOpen(item);
      return;
    }
    setOpeningId(item.id);
    setShowBack(false);
    runtimeRef.current?.scheduleRender();
    window.setTimeout(() => {
      onOpen(item);
      setOpeningId(null);
    }, 320);
  };

  // Effect #1: Create WebGLRenderer ONCE, postprocessing (N8AO + GodRays + ToneMapping), room & loop
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const caps = detectPlatformCapabilities();
    if (!caps.hasWebGL) {
      callbacksRef.current.onFallbackTo2D(
        '3D view is not available on this device, so Deckle switched to the 2D shelf for this visit.',
      );
      return;
    }

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: false,
        powerPreference: 'high-performance',
      });
    } catch {
      callbacksRef.current.onFallbackTo2D(
        '3D view could not start right now. Switched to the 2D shelf for this visit.',
      );
      return;
    }

    const startAutoTier = detectInitialQualityTier(renderer.getContext());
    const startQuality = resolveQualityTier(uiStateRef.current.qualityMode, startAutoTier);
    setAutoQuality(startAutoTier);
    callbacksRef.current.onQualityDetected?.(startQuality);

    const isPhoneInit = (container.clientWidth || window.innerWidth) < 640;
    const rawAniso = renderer.capabilities.getMaxAnisotropy();
    const maxAnisotropy = Math.max(1, isPhoneInit ? Math.min(8, rawAniso) : rawAniso);

    const sharedTracker = createDisposableTracker();
    const styleDisposables = createDisposableTracker();
    const platesTracker = createDisposableTracker();
    const caseTracker = createDisposableTracker();

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, startQuality === 'high' ? 2 : 1.5));
    const initW = Math.max(1, container.clientWidth || 800);
    const initH = Math.max(1, container.clientHeight || 560);
    renderer.setSize(initW, initH);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = startQuality !== 'low';
    renderer.shadowMap.type = THREE.PCFShadowMap; // PCFSoftShadowMap was removed in Three.js 0.187+
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = true;
    renderer.toneMapping = startQuality === 'low' ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
    renderer.toneMappingExposure = 1.06;
    renderer.domElement.className = 'shelf3d-canvas';
    renderer.domElement.setAttribute('aria-label', '3D oak bookshelf and study room');
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      callbacksRef.current.onFallbackTo2D(
        '3D view stopped responding, so Deckle switched to the 2D shelf for this visit.',
      );
    };
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#bfb4a3');

    const room = buildReadingRoom(scene, sharedTracker, maxAnisotropy);
    const envTex = createLoftEnvironmentMap(renderer, room.profile, sharedTracker);
    scene.environment = envTex;
    room.setQualityTier(startQuality);

    // Warm bounce fill light tuned for contrast (not washed out)
    const hemi = new THREE.HemisphereLight(0xf3eadc, 0x6f5136, room.profile.phase === 'night' ? 0.65 : 1.08);
    scene.add(hemi);

    const casesGroup = new THREE.Group();
    const booksGroup = new THREE.Group();
    const platesGroup = new THREE.Group();
    scene.add(casesGroup);
    scene.add(booksGroup);
    scene.add(platesGroup);

    const paperTex = createPaperEdgeTexture(sharedTracker, maxAnisotropy);
    const clothBumpTex = createClothGrainBumpTexture(sharedTracker, maxAnisotropy);
    const bookShadowTex = createBookContactShadowTexture(sharedTracker);
    const paperMat = sharedTracker.track(
      new THREE.MeshStandardMaterial({ map: paperTex, roughness: 0.94 }),
    );
    const headbandMat = sharedTracker.track(
      new THREE.MeshStandardMaterial({ color: '#ede5d2', roughness: 0.85 }),
    );
    const bookShadowMat = sharedTracker.track(
      new THREE.MeshBasicMaterial({ map: bookShadowTex, transparent: true, depthWrite: false }),
    );
    const ribbonMat = sharedTracker.track(
      new THREE.MeshStandardMaterial({ color: '#c7a9f2', roughness: 0.55 }),
    );
    const insideEndpaperMat = sharedTracker.track(
      new THREE.MeshStandardMaterial({ color: '#ede9dd', roughness: 0.88 }),
    );

    const camera = new THREE.PerspectiveCamera(38, initW / initH, 0.08, 22);

    // Build post-processing pipeline (ToneMappingEffect inside EffectComposer + N8AOPostPass + GodRaysEffect on High)
    let composer: EffectComposer | null = null;
    let n8aoPass: N8AOPostPass | null = null;
    let effectPassHigh: EffectPass | null = null;
    let effectPassMed: EffectPass | null = null;
    try {
      composer = new EffectComposer(renderer, {
        frameBufferType: THREE.HalfFloatType,
        multisampling: 0,
      });
      const renderPass = new RenderPass(scene, camera);
      composer.addPass(renderPass);

      n8aoPass = new N8AOPostPass(scene, camera, initW, initH);
      n8aoPass.configuration.gammaCorrection = false; // Keep linear until ToneMappingEffect
      n8aoPass.configuration.aoRadius = 0.24;
      n8aoPass.configuration.distanceFalloff = 0.85;
      n8aoPass.configuration.intensity = 2.4;
      n8aoPass.configuration.aoSamples = 12;
      n8aoPass.configuration.denoiseSamples = 6;
      n8aoPass.configuration.halfRes = startQuality === 'medium';
      composer.addPass(n8aoPass);

      const godRays = new GodRaysEffect(camera, room.windowGlowMesh, {
        samples: 36,
        density: 0.92,
        decay: 0.92,
        weight: 0.22,
        exposure: 0.32,
        clampMax: 0.78,
      });
      const toneMapping = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });
      effectPassHigh = new EffectPass(camera, godRays, toneMapping);
      effectPassMed = new EffectPass(camera, new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC }));
      if (startQuality === 'high') {
        composer.addPass(effectPassHigh);
        effectPassHigh.renderToScreen = true;
      } else if (startQuality === 'medium') {
        composer.addPass(effectPassMed);
        effectPassMed.renderToScreen = true;
      }
      composer.setSize(initW, initH);
      renderer.setRenderTarget(null);
    } catch {
      composer = null;
      n8aoPass = null;
      effectPassHigh = null;
      effectPassMed = null;
      renderer.setRenderTarget(null);
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
    }

    let disposed = false;
    let rafId = 0;
    let dustTimer: number | null = null;
    let lastFrameTs = 0;

    const rt = {
      scene,
      camera,
      renderer,
      composer,
      n8aoPass,
      effectPassHigh,
      effectPassMed,
      room,
      casesGroup,
      caseTracker,
      caseTemplate: null as THREE.Group | null,
      caseCountRendered: 0,
      defaultWoodMats: new Map<THREE.Mesh, THREE.Material | THREE.Material[]>(),
      styleDisposables,
      booksGroup,
      platesGroup,
      platesTracker,
      lastPlatesSig: '',
      bookMap: new Map<string, BookRecord>(),
      coverTexCache: new Map<string, { tex: THREE.Texture; url: string }>(),
      posterTexCache: new Map<string, { tex: THREE.Texture; url: string }>(),
      paperMat,
      clothBumpTex,
      headbandMat,
      bookShadowMat,
      ribbonMat,
      insideEndpaperMat,
      pickables: [] as THREE.Mesh[],
      platePickables: [] as THREE.Mesh[],
      sharedTracker,
      maxAnisotropy,
      slideOffsetX: 0,
      targetCamY: 1.02,
      currentCamY: 1.02,
      minCamY: 0.62,
      maxCamY: 1.48,
      camZ: 3.45,
      visibleSpanW: OAK_CASE_WIDTH,
      parallaxX: 0,
      parallaxY: 0,
      targetParallaxX: 0,
      targetParallaxY: 0,
      updateFraming: (_w: number, _h: number, _spanW: number) => {},
      scheduleRender: () => {},
      markShadowsDirty: () => {
        renderer.shadowMap.needsUpdate = true;
      },
      renderCount: 0,
      slowFrames: 0,
      quality: startQuality,
    };
    runtimeRef.current = rt;
    renderer.domElement.dataset.quality = rt.quality;

    const updateFraming = (w: number, h: number, spanW: number) => {
      const safeW = Math.max(1, w);
      const safeH = Math.max(1, h);
      const aspect = safeW / safeH;
      camera.aspect = aspect;
      rt.visibleSpanW = spanW;
      const isPhone = safeW < 640;
      const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));

      if (isPhone) {
        // Phone: fit FULL bookcase width with a little room visible on sides; scroll vertically between rows
        const desiredW = spanW + 0.34;
        const zByWidth = desiredW / (2 * Math.max(0.45, aspect) * tanHalfFov);
        rt.camZ = THREE.MathUtils.clamp(zByWidth, 2.55, ROOM_FRONT_MAX_Z - 0.35);
        rt.minCamY = 0.62;
        rt.maxCamY = 1.48;
        rt.targetCamY = THREE.MathUtils.clamp(rt.targetCamY, rt.minCamY, rt.maxCamY);
        rt.currentCamY = THREE.MathUtils.clamp(rt.currentCamY, rt.minCamY, rt.maxCamY);
        room.setWideDecorVisible(false);
      } else {
        // Desktop: show the WHOLE bookcase(s) with floor and room around it!
        const desiredH = OAK_CASE_HEIGHT + 0.56;
        const desiredW = spanW + 1.55;
        const zByH = desiredH / (2 * tanHalfFov);
        const zByW = desiredW / (2 * aspect * tanHalfFov);
        rt.camZ = THREE.MathUtils.clamp(Math.max(zByH, zByW), 3.35, ROOM_FRONT_MAX_Z - 0.30);
        rt.minCamY = 0.90;
        rt.maxCamY = 1.24;
        rt.targetCamY = 1.02;
        rt.currentCamY = 1.02;
        room.setWideDecorVisible(safeW >= 820);
      }

      room.setBookcaseSpan(spanW);
      camera.updateProjectionMatrix();
      renderer.setSize(safeW, safeH);
      composer?.setSize(safeW, safeH);
    };
    rt.updateFraming = updateFraming;
    updateFraming(initW, initH, OAK_CASE_WIDTH);

    const tmpPos = new THREE.Vector3();
    const tmpScale = new THREE.Vector3();

    const stepFrame = (now: number) => {
      rafId = 0;
      if (disposed) return;
      const dt = lastFrameTs > 0 ? Math.min(0.25, (now - lastFrameTs) / 1000) : 0.016;
      const dtMs = lastFrameTs > 0 ? now - lastFrameTs : 16;
      lastFrameTs = now;

      const {
        selectedId: selId,
        showBack: back,
        openingId: opId,
        hoveredId,
        reduceMotion,
      } = uiStateRef.current;
      const lerp = reduceMotion ? 1 : 0.18;
      let needsAnotherFrame = false;

      if (Math.abs(rt.targetCamY - rt.currentCamY) > 0.001) {
        rt.currentCamY += (rt.targetCamY - rt.currentCamY) * (reduceMotion ? 1 : 0.22);
        needsAnotherFrame = true;
      } else {
        rt.currentCamY = rt.targetCamY;
      }

      if (Math.abs(rt.slideOffsetX) > 0.002) {
        rt.slideOffsetX *= reduceMotion ? 0 : 0.78;
        if (Math.abs(rt.slideOffsetX) <= 0.002) rt.slideOffsetX = 0;
        else needsAnotherFrame = true;
      }
      rt.booksGroup.position.x = rt.slideOffsetX;
      rt.platesGroup.position.x = rt.slideOffsetX;

      if (
        Math.abs(rt.targetParallaxX - rt.parallaxX) > 0.0008 ||
        Math.abs(rt.targetParallaxY - rt.parallaxY) > 0.0008
      ) {
        rt.parallaxX += (rt.targetParallaxX - rt.parallaxX) * 0.12;
        rt.parallaxY += (rt.targetParallaxY - rt.parallaxY) * 0.12;
        needsAnotherFrame = true;
      }

      // Clamp camera strictly inside the loft walls!
      const camX = THREE.MathUtils.clamp(
        rt.parallaxX,
        ROOM_LEFT_WALL_X + 0.5,
        ROOM_RIGHT_WALL_X - 0.5,
      );
      const camZ = THREE.MathUtils.clamp(
        rt.camZ,
        ROOM_BACK_WALL_Z + 0.8,
        ROOM_FRONT_MAX_Z - 0.25,
      );
      camera.position.set(camX, rt.currentCamY + rt.parallaxY, camZ);
      camera.lookAt(0, rt.currentCamY - 0.05, 0);

      if (rt.quality !== 'low' && needsAnotherFrame) {
        room.animateOrrery(dt);
      }

      const showcaseDist = Math.min(1.32, camZ * 0.36);
      const visH = 2 * showcaseDist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      const visW = visH * camera.aspect;
      const showcaseZ = camZ - showcaseDist;
      const showcaseY = rt.currentCamY + visH * 0.10;

      for (const rec of rt.bookMap.values()) {
        const isSel = rec.item.id === selId;
        const isOpening = rec.item.id === opId;
        const isHover = !selId && rec.item.id === hoveredId;

        let targetRotY = 0;
        let targetRotZ = rec.homeRotZ;
        let targetHingeY = 0;
        let targetScale = 1;

        if (isOpening || isSel) {
          const maxScaleByH = (visH * 0.44) / Math.max(0.14, rec.height);
          const openSpanW = rec.depth * (isOpening ? 2.08 : 1.15);
          const maxScaleByW = (visW * 0.80) / Math.max(0.12, openSpanW);
          targetScale = Math.min(2.15, maxScaleByH, maxScaleByW);
          tmpPos.set(
            (isOpening ? rec.depth * targetScale * 0.25 : 0) - rt.slideOffsetX,
            showcaseY,
            showcaseZ,
          );
          targetRotY = -Math.PI / 2;
          targetRotZ = 0;
          targetHingeY = isOpening ? -Math.PI * 0.78 : 0;
        } else {
          tmpPos.copy(rec.homePos);
          if (isHover) {
            tmpPos.z += 0.075;
            tmpPos.y += 0.008;
            targetRotZ = 0;
          }
        }

        tmpScale.set(targetScale, targetScale, targetScale);
        rec.group.position.lerp(tmpPos, lerp);
        rec.group.scale.lerp(tmpScale, lerp);
        rec.group.rotation.y += (targetRotY - rec.group.rotation.y) * lerp;
        rec.group.rotation.z += (targetRotZ - rec.group.rotation.z) * lerp;
        rec.frontPivot.rotation.y += (targetHingeY - rec.frontPivot.rotation.y) * lerp;

        if (
          rec.group.position.distanceTo(tmpPos) > 0.0008 ||
          Math.abs(rec.group.scale.x - targetScale) > 0.001 ||
          Math.abs(rec.group.rotation.y - targetRotY) > 0.002 ||
          Math.abs(rec.group.rotation.z - targetRotZ) > 0.002 ||
          Math.abs(rec.frontPivot.rotation.y - targetHingeY) > 0.002
        ) {
          needsAnotherFrame = true;
        }

        if (isSel && back && !isOpening) {
          const backRotY = Math.PI / 2;
          rec.group.rotation.y += (backRotY - targetRotY) * lerp * 0.85;
          if (Math.abs(rec.group.rotation.y - backRotY) > 0.005) needsAnotherFrame = true;
        }
      }

      rt.renderCount++;
      renderer.domElement.dataset.renders = String(rt.renderCount);
      if (dtMs > 0) renderer.domElement.dataset.fps = String(Math.round(Math.min(120, 1000 / dtMs)));

      if (rt.composer && rt.quality !== 'low') {
        renderer.toneMapping = THREE.NoToneMapping;
        rt.composer.render();
      } else {
        renderer.setRenderTarget(null);
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.render(scene, camera);
      }

      if (needsAnotherFrame) {
        if (dtMs > 95 && document.visibilityState === 'visible') {
          rt.slowFrames++;
          if (rt.slowFrames >= 20) {
            rt.slowFrames = 0;
            const lower = uiStateRef.current.qualityMode === 'auto' ? stepDownQuality(rt.quality) : null;
            if (lower) {
              rt.quality = lower;
              renderer.domElement.dataset.quality = lower;
              renderer.shadowMap.enabled = lower !== 'low';
              room.setQualityTier(lower);
              if (rt.n8aoPass) rt.n8aoPass.configuration.halfRes = lower === 'medium';
              if (rt.composer) {
                if (rt.effectPassHigh) rt.composer.removePass(rt.effectPassHigh);
                if (rt.effectPassMed) rt.composer.removePass(rt.effectPassMed);
                if (lower === 'high' && rt.effectPassHigh) {
                  rt.composer.addPass(rt.effectPassHigh);
                  rt.effectPassHigh.renderToScreen = true;
                } else if (lower === 'medium' && rt.effectPassMed) {
                  rt.composer.addPass(rt.effectPassMed);
                  rt.effectPassMed.renderToScreen = true;
                }
              }
              renderer.setRenderTarget(null);
              rt.markShadowsDirty();
              setAutoQuality(lower);
              callbacksRef.current.onQualityDetected?.(lower);
            } else if (dtMs > 180) {
              disposed = true;
              callbacksRef.current.onFallbackTo2D(
                '3D view ran slowly on this device, so Deckle switched to the fast 2D shelf for this visit.',
              );
              return;
            }
          }
        } else {
          rt.slowFrames = Math.max(0, rt.slowFrames - 1);
        }
        rafId = requestAnimationFrame(stepFrame);
      } else {
        lastFrameTs = 0;
      }
    };

    rt.scheduleRender = () => {
      if (disposed || rafId !== 0) return;
      rafId = requestAnimationFrame(stepFrame);
    };

    // High-only dust animation capped at <=30 fps, paused whenever document is hidden
    dustTimer = window.setInterval(() => {
      if (
        disposed ||
        document.visibilityState !== 'visible' ||
        rt.quality !== 'high' ||
        !room.root.visible ||
        uiStateRef.current.reduceMotion
      ) {
        return;
      }
      room.animateDust(0.034);
      rt.scheduleRender();
    }, 34);

    // Load reader-bookshelf.glb ONLY if compiled in, else build warm oak bookcase — bump tick to re-clone!
    void loadOrBuildReaderBookcase(caseTracker, maxAnisotropy).then((built) => {
      if (disposed) return;
      rt.caseTemplate = built.root;
      rt.defaultWoodMats.clear();
      built.woodMeshes.forEach((m) => rt.defaultWoodMats.set(m, m.material));
      rt.casesGroup.clear();
      rt.casesGroup.add(built.root);
      rt.caseCountRendered = 1;
      rt.markShadowsDirty();
      setCaseLoadedTick((t) => t + 1);
      rt.scheduleRender();
    });

    // Pointer interaction (books, shelf plates, lamp, wall posters, swipe pages, vertical scroll)
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let pointerDownBookId: string | null = null;
    let pointerDownLamp = false;
    let pointerDownPos = { x: 0, y: 0 };
    let pointerLastY = 0;
    let draggedMoved = false;
    let scrollingShelf = false;

    const hitList = (clientX: number, clientY: number, targets: THREE.Object3D[]) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      return raycaster.intersectObjects(targets, false);
    };

    const onPointerDown = (e: PointerEvent) => {
      pointerDownPos = { x: e.clientX, y: e.clientY };
      pointerLastY = e.clientY;
      draggedMoved = false;
      scrollingShelf = false;
      pointerDownLamp =
        room.root.visible && hitList(e.clientX, e.clientY, [room.lampToggleHit]).length > 0;
      const bHits = hitList(e.clientX, e.clientY, rt.pickables);
      pointerDownBookId = bHits.length > 0 ? (bHits[0].object.userData.itemId as string) : null;
      if (!uiStateRef.current.selectedId && !pointerDownBookId && !pointerDownLamp) {
        scrollingShelf = true;
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (uiStateRef.current.enableParallax && !uiStateRef.current.reduceMotion && rt.quality !== 'low') {
        const nx = (e.clientX - rect.left) / Math.max(1, rect.width) - 0.5;
        const ny = (e.clientY - rect.top) / Math.max(1, rect.height) - 0.5;
        rt.targetParallaxX = nx * 0.08;
        rt.targetParallaxY = -ny * 0.04;
        rt.scheduleRender();
      }

      if (pointerDownBookId && Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y) > 8) {
        draggedMoved = true;
        uiStateRef.current.dragBookId = pointerDownBookId;
        renderer.domElement.style.cursor = 'grabbing';
        return;
      }
      if (scrollingShelf && Math.abs(e.clientY - pointerDownPos.y) > 6) {
        draggedMoved = true;
        const dy = (e.clientY - pointerLastY) * 0.004;
        pointerLastY = e.clientY;
        rt.targetCamY = THREE.MathUtils.clamp(rt.targetCamY + dy, rt.minCamY, rt.maxCamY);
        rt.scheduleRender();
        return;
      }

      if (uiStateRef.current.selectedId) return;
      const bHits = hitList(e.clientX, e.clientY, rt.pickables);
      const hid = bHits.length > 0 ? (bHits[0].object.userData.itemId as string) : null;
      if (hid !== uiStateRef.current.hoveredId) {
        uiStateRef.current.hoveredId = hid;
        renderer.domElement.style.cursor = hid ? 'pointer' : 'default';
        rt.scheduleRender();
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      const dx = e.clientX - pointerDownPos.x;
      const dy = e.clientY - pointerDownPos.y;
      if (
        scrollingShelf &&
        !pointerDownBookId &&
        Math.abs(dx) > 65 &&
        Math.abs(dx) > Math.abs(dy) * 1.6 &&
        uiStateRef.current.totalPages > 1
      ) {
        uiStateRef.current.stepPage(dx < 0 ? 1 : -1);
        scrollingShelf = false;
        return;
      }

      const bHits = hitList(e.clientX, e.clientY, rt.pickables);
      const bookTargetId = bHits.length > 0 ? (bHits[0].object.userData.itemId as string) : null;
      const pHits = hitList(e.clientX, e.clientY, rt.platePickables);
      const plateShelfId = pHits.length > 0 ? (pHits[0].object.userData.shelfId as string) : null;
      const posterHit = room.root.visible ? hitList(e.clientX, e.clientY, room.posterHits) : [];
      const posterSlot = posterHit.length > 0 ? (posterHit[0].object.userData.posterSlot as PosterSlotId) : null;

      if (pointerDownBookId && draggedMoved) {
        if (bookTargetId && bookTargetId !== pointerDownBookId) {
          const dragRec = rt.bookMap.get(pointerDownBookId);
          const dropRec = rt.bookMap.get(bookTargetId);
          const dragShelf = dragRec?.item.collectionIds[0];
          const dropShelf = dropRec?.item.collectionIds[0];
          if (dragRec && dropShelf && dragShelf !== dropShelf) {
            callbacksRef.current.onMoveToShelf(dragRec.item, dropShelf);
          } else {
            callbacksRef.current.onReorder(pointerDownBookId, bookTargetId);
          }
        } else if (plateShelfId && plateShelfId !== 'all' && plateShelfId !== 'needs_review') {
          const dragRec = rt.bookMap.get(pointerDownBookId);
          if (dragRec) callbacksRef.current.onMoveToShelf(dragRec.item, plateShelfId);
        }
        pointerDownBookId = null;
        uiStateRef.current.dragBookId = null;
        renderer.domElement.style.cursor = 'default';
        rt.scheduleRender();
        return;
      }

      pointerDownBookId = null;
      scrollingShelf = false;
      uiStateRef.current.dragBookId = null;
      if (draggedMoved) return;

      if (pointerDownLamp && hitList(e.clientX, e.clientY, [room.lampToggleHit]).length > 0) {
        const nextOn = !room.isLampOn();
        room.setLampOn(nextOn);
        setLampNotice(nextOn ? 'Lamp turned on.' : 'Lamp turned off.');
        window.setTimeout(() => setLampNotice(null), 1600);
        rt.scheduleRender();
        return;
      }

      if (!uiStateRef.current.selectedId && plateShelfId && plateShelfId !== 'all' && plateShelfId !== 'needs_review') {
        uiStateRef.current.openShelfEdit(plateShelfId);
        return;
      }

      if (!uiStateRef.current.selectedId && posterSlot) {
        uiStateRef.current.openPosterEdit(posterSlot);
        return;
      }

      if (!bookTargetId) {
        if (uiStateRef.current.selectedId) {
          uiStateRef.current.selectBook(null, false);
          rt.scheduleRender();
        }
        return;
      }

      if (bookTargetId === uiStateRef.current.selectedId) {
        setShowBack((prev) => !prev);
      } else {
        setSelectedId(bookTargetId);
        setShowBack(false);
      }
      rt.scheduleRender();
    };

    const onWheel = (e: WheelEvent) => {
      if (uiStateRef.current.selectedId) return;
      const delta = e.deltaY * -0.0014;
      const next = THREE.MathUtils.clamp(rt.targetCamY + delta, rt.minCamY, rt.maxCamY);
      if (Math.abs(next - rt.targetCamY) > 0.0001) {
        e.preventDefault();
        rt.targetCamY = next;
        rt.scheduleRender();
      }
    };

    const onPointerLeave = () => {
      rt.targetParallaxX = 0;
      rt.targetParallaxY = 0;
      if (uiStateRef.current.hoveredId) uiStateRef.current.hoveredId = null;
      rt.scheduleRender();
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('pointerleave', onPointerLeave);
    renderer.domElement.addEventListener('wheel', onWheel, { passive: false });

    let resizeRaf = 0;
    const ro = new ResizeObserver(() => {
      if (!container || disposed) return;
      cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => {
        if (!container || disposed) return;
        const cw = Math.max(1, container.clientWidth);
        const ch = Math.max(1, container.clientHeight);
        setMaxCasesPerPage(getMaxCasesForWidth(cw));
        updateFraming(cw, ch, rt.visibleSpanW);
        rt.scheduleRender();
      });
    });
    ro.observe(container);

    rt.scheduleRender();

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      cancelAnimationFrame(resizeRaf);
      if (dustTimer !== null) window.clearInterval(dustTimer);
      ro.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      renderer.domElement.removeEventListener('wheel', onWheel);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      for (const rec of rt.bookMap.values()) rec.tracker.disposeAll();
      rt.bookMap.clear();
      for (const { tex, url } of rt.coverTexCache.values()) {
        tex.dispose();
        URL.revokeObjectURL(url);
      }
      rt.coverTexCache.clear();
      for (const { tex, url } of rt.posterTexCache.values()) {
        tex.dispose();
        URL.revokeObjectURL(url);
      }
      rt.posterTexCache.clear();
      composer?.dispose();
      rt.platesTracker.disposeAll();
      rt.caseTracker.disposeAll();
      rt.styleDisposables.disposeAll();
      rt.sharedTracker.disposeAll();
      renderer.dispose();
      runtimeRef.current = null;
    };
  }, []);

  // Effect #2: Sync quality tier, room visibility, post-processing tier, and shelf style in place
  useEffect(() => {
    const rt = runtimeRef.current;
    if (!rt) return;
    rt.quality = effectiveQuality;
    rt.renderer.domElement.dataset.quality = effectiveQuality;
    rt.renderer.shadowMap.enabled = effectiveQuality !== 'low';
    rt.room.root.visible = showRoomDecorations;
    rt.room.setQualityTier(effectiveQuality);
    rt.scene.background = new THREE.Color(shelfStyle === 'minimal' ? '#17294a' : '#bfb4a3');

    if (rt.n8aoPass) rt.n8aoPass.configuration.halfRes = effectiveQuality === 'medium';
    if (rt.composer) {
      if (rt.effectPassHigh) rt.composer.removePass(rt.effectPassHigh);
      if (rt.effectPassMed) rt.composer.removePass(rt.effectPassMed);
      if (effectiveQuality === 'high' && rt.effectPassHigh) {
        rt.composer.addPass(rt.effectPassHigh);
        rt.effectPassHigh.renderToScreen = true;
      } else if (effectiveQuality === 'medium' && rt.effectPassMed) {
        rt.composer.addPass(rt.effectPassMed);
        rt.effectPassMed.renderToScreen = true;
      }
    }
    rt.renderer.setRenderTarget(null);

    rt.styleDisposables.disposeAll();
    rt.casesGroup.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      if (shelfStyle === 'wood') {
        const def = rt.defaultWoodMats.get(node);
        if (def) node.material = def;
      } else if (shelfStyle === 'metal') {
        node.material = rt.styleDisposables.track(
          new THREE.MeshStandardMaterial({ color: '#394048', metalness: 0.65, roughness: 0.36 }),
        );
      } else {
        node.material = rt.styleDisposables.track(
          new THREE.MeshStandardMaterial({ color: '#1e352b', metalness: 0.05, roughness: 0.85 }),
        );
      }
    });
    rt.markShadowsDirty();
    rt.scheduleRender();
  }, [shelfStyle, showRoomDecorations, effectiveQuality]);

  // Effect #3: Load custom user-uploaded wall poster images with max anisotropy
  useEffect(() => {
    const rt = runtimeRef.current;
    if (!rt) return;
    let cancelled = false;
    const loader = new THREE.TextureLoader();

    for (const slot of POSTER_SLOTS) {
      const key = customPosters?.[slot.id];
      if (!key) {
        rt.room.setPosterTexture(slot.id, null);
        continue;
      }
      const cached = rt.posterTexCache.get(key);
      if (cached) {
        rt.room.setPosterTexture(slot.id, cached.tex);
        continue;
      }
      void readFileBlob(key).then((blob) => {
        if (!blob || cancelled || !runtimeRef.current) return;
        const url = URL.createObjectURL(blob);
        loader.load(url, (tex) => {
          if (cancelled || !runtimeRef.current) {
            tex.dispose();
            URL.revokeObjectURL(url);
            return;
          }
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.anisotropy = rt.maxAnisotropy;
          rt.posterTexCache.set(key, { tex, url });
          rt.room.setPosterTexture(slot.id, tex);
          rt.scheduleRender();
        });
      });
    }
    return () => {
      cancelled = true;
    };
  }, [customPosters]);

  // Effect #4: Lazy-load detailed back cover + fallback inside page only on pull/open
  useEffect(() => {
    const rt = runtimeRef.current;
    if (!rt) return;
    const focusId = openingId || selectedId;
    if (focusId) {
      const rec = rt.bookMap.get(focusId);
      if (rec && !rec.detailsLoaded) {
        rec.detailsLoaded = true;
        const prog = progressMap.get(rec.item.progressKey);
        const backTex = createBackCoverTexture(rec.tracker, rec.item, prog, rt.maxAnisotropy);
        rec.backMat.map = backTex;
        rec.backMat.color.setHex(0xffffff);
        rec.backMat.needsUpdate = true;

        if (!rec.item.coverBlobKey) {
          const insideTex = createFallbackInsidePageTexture(rec.tracker, rec.item, rt.maxAnisotropy);
          rec.insidePageMat.map = insideTex;
          rec.insidePageMat.needsUpdate = true;
        }
      }
    }
    rt.scheduleRender();
  }, [selectedId, showBack, openingId, progressMap]);

  // Effect #5: Clone wall-bounded bookcases on template load & render ONLY visible shelf page + ±1 cover preload
  useEffect(() => {
    const rt = runtimeRef.current;
    if (!rt) return;
    let cancelled = false;
    const texLoader = new THREE.TextureLoader();

    // Update room framing & flanking decor for exact bookcase count on current shelf page
    const cw = Math.max(1, containerRef.current?.clientWidth || window.innerWidth);
    const ch = Math.max(1, containerRef.current?.clientHeight || 560);
    rt.updateFraming(cw, ch, visibleSpanW);

    // Slide books smoothly when moving between shelf pages (room stays completely still!)
    if (prevPageIdxRef.current !== clampedPageIdx && !uiStateRef.current.reduceMotion) {
      const dir = clampedPageIdx > prevPageIdxRef.current ? 1 : -1;
      rt.slideOffsetX = dir * Math.min(2.2, visibleSpanW * 0.55);
    }
    prevPageIdxRef.current = clampedPageIdx;

    // Fix floating books bug: re-clone immediately once `caseTemplate` finishes loading!
    if (rt.caseTemplate && rt.caseCountRendered !== casesOnPage) {
      rt.casesGroup.clear();
      for (let localIdx = 0; localIdx < casesOnPage; localIdx++) {
        const clone = localIdx === 0 ? rt.caseTemplate : rt.caseTemplate.clone(true);
        const cx = (localIdx - (casesOnPage - 1) / 2) * CASE_STRIDE;
        clone.position.set(cx, 0, 0);
        rt.casesGroup.add(clone);
      }
      rt.caseCountRendered = casesOnPage;
      rt.markShadowsDirty();
    } else if (rt.caseTemplate) {
      // Ensure centered positions stay exact even if count didn't change
      rt.casesGroup.children.forEach((child, localIdx) => {
        const cx = (localIdx - (casesOnPage - 1) / 2) * CASE_STRIDE;
        child.position.set(cx, 0, 0);
      });
    }

    // Filter bays & books to ONLY the active shelf page
    const pageBays = layout.bays.filter(
      (b) => b.caseIndex >= startCaseIdx && b.caseIndex < endCaseIdx && b.showLabel,
    );
    const nextPlatesSig = pageBays
      .map(
        (b) =>
          `${b.caseIndex - startCaseIdx}:${b.comp.index}:${b.shelfId}:${b.label}:${b.bookCount}:${editingShelfId === b.shelfId ? 1 : 0}:${casesOnPage}`,
      )
      .join('|');
    if (nextPlatesSig !== rt.lastPlatesSig) {
      rt.lastPlatesSig = nextPlatesSig;
      rt.platesGroup.clear();
      rt.platesTracker.disposeAll();
      rt.platePickables.length = 0;

      for (const b of pageBays) {
        const localCaseIdx = b.caseIndex - startCaseIdx;
        const caseCenterX = (localCaseIdx - (casesOnPage - 1) / 2) * CASE_STRIDE;
        const plateTex = createShelfPlateTexture(
          rt.platesTracker,
          b.label,
          b.bookCount,
          editingShelfId === b.shelfId,
          rt.maxAnisotropy,
        );
        const plateFrontMat = rt.platesTracker.track(
          new THREE.MeshStandardMaterial({ map: plateTex, roughness: 0.44, metalness: 0.14 }),
        );
        const plateEdgeMat = rt.platesTracker.track(
          new THREE.MeshStandardMaterial({ color: '#8f6c43', roughness: 0.42, metalness: 0.44 }),
        );
        const plateGeo = rt.platesTracker.track(
          new THREE.BoxGeometry(Math.min(b.comp.maxX - b.comp.minX - 0.04, b.comp.plateW * 1.18), 0.032, 0.011),
        );
        const plate = new THREE.Mesh(plateGeo, [
          plateEdgeMat,
          plateEdgeMat,
          plateEdgeMat,
          plateEdgeMat,
          plateFrontMat,
          plateEdgeMat,
        ]);
        const cx = caseCenterX + (b.comp.minX + b.comp.maxX) / 2;
        plate.position.set(cx, b.comp.plateY, b.comp.frontZ + 0.006);
        plate.userData.shelfId = b.shelfId;
        rt.platesGroup.add(plate);
        rt.platePickables.push(plate);
      }
    }

    const visibleBooks = layout.books.filter(
      (b) => b.caseIndex >= startCaseIdx && b.caseIndex < endCaseIdx,
    );
    const allowBookShadows = visibleBooks.length <= 80 && rt.quality !== 'low';
    const nextById = new Map<string, PlacedBook>();
    for (const pb of visibleBooks) nextById.set(pb.item.id, pb);

    let sceneChanged = false;
    for (const [id, rec] of Array.from(rt.bookMap.entries())) {
      const desired = nextById.get(id);
      if (!desired || desired.signature !== rec.signature) {
        rt.booksGroup.remove(rec.group);
        rec.tracker.disposeAll();
        rt.bookMap.delete(id);
        sceneChanged = true;
      } else {
        const localCaseIdx = desired.caseIndex - startCaseIdx;
        const caseCenterX = (localCaseIdx - (casesOnPage - 1) / 2) * CASE_STRIDE;
        const nextHome = new THREE.Vector3(caseCenterX + desired.localX, desired.y, desired.z);
        if (!rec.homePos.equals(nextHome) || rec.homeRotZ !== desired.homeRotZ) {
          sceneChanged = true;
        }
        rec.homePos.copy(nextHome);
        rec.homeRotZ = desired.homeRotZ;
        rec.caseIndex = desired.caseIndex;
        rec.comp = desired.comp;
        rec.item = desired.item;
      }
    }

    for (const pb of visibleBooks) {
      if (rt.bookMap.has(pb.item.id)) continue;
      sceneChanged = true;

      const localCaseIdx = pb.caseIndex - startCaseIdx;
      const caseCenterX = (localCaseIdx - (casesOnPage - 1) / 2) * CASE_STRIDE;
      const homePos = new THREE.Vector3(caseCenterX + pb.localX, pb.y, pb.z);

      const tracker = createDisposableTracker();
      const group = new THREE.Group();
      group.position.copy(homePos);
      group.rotation.z = pb.homeRotZ;

      const { width: thickness, height, depth, item } = pb;
      const boardT = 0.004;
      const overhang = 0.004;
      const innerT = Math.max(0.012, thickness - boardT * 2);
      const innerH = height - overhang * 2;
      const innerD = depth - overhang;

      const coverEdgeMat = tracker.track(
        new THREE.MeshStandardMaterial({
          color: item.spineColor || '#4d3b2d',
          roughness: 0.72,
          bumpMap: rt.clothBumpTex,
          bumpScale: 0.0018,
        }),
      );

      // Paper page block
      const blockMesh = new THREE.Mesh(
        tracker.track(new THREE.BoxGeometry(innerT, innerH, innerD)),
        rt.paperMat,
      );
      blockMesh.position.set(0, 0, -overhang / 2);
      blockMesh.castShadow = allowBookShadows && !item.importPending;
      blockMesh.receiveShadow = true;
      group.add(blockMesh);

      // Subtle woven headbands at top and bottom edge of the spine-block junction
      const hbGeo = tracker.track(new THREE.BoxGeometry(innerT * 0.96, 0.0055, 0.009));
      const hbTop = new THREE.Mesh(hbGeo, rt.headbandMat);
      hbTop.position.set(0, innerH / 2 - 0.002, depth / 2 - 0.009);
      const hbBot = new THREE.Mesh(hbGeo, rt.headbandMat);
      hbBot.position.set(0, -innerH / 2 + 0.002, depth / 2 - 0.009);
      group.add(hbTop, hbBot);

      // Soft contact shadow directly under book on shelf plank
      const contactSh = new THREE.Mesh(
        tracker.track(new THREE.PlaneGeometry(thickness + 0.022, depth + 0.024)),
        rt.bookShadowMat,
      );
      contactSh.rotation.x = -Math.PI / 2;
      contactSh.position.set(0, -height / 2 + 0.0014, 0.004);
      group.add(contactSh);

      // First inside page visible when opening
      const insidePageMat = tracker.track(
        new THREE.MeshStandardMaterial({ color: '#ede9dd', roughness: 0.9 }),
      );
      const insidePageMesh = new THREE.Mesh(
        tracker.track(new THREE.PlaneGeometry(innerD * 0.96, innerH * 0.96)),
        insidePageMat,
      );
      insidePageMesh.position.set(innerT / 2 + 0.0006, 0, -overhang / 2);
      insidePageMesh.rotation.y = Math.PI / 2;
      group.add(insidePageMesh);

      // Rounded cloth/paper-grained spine
      const spineMat = item.importPending
        ? coverEdgeMat
        : tracker.track(
            new THREE.MeshStandardMaterial({
              map: createSpineTexture(tracker, item, spineStyle, rt.maxAnisotropy),
              bumpMap: rt.clothBumpTex,
              bumpScale: spineStyle === 'textured' ? 0.003 : 0.0014,
              roughness: spineStyle === 'textured' ? 0.86 : 0.62,
            }),
          );
      const spineRadius = thickness / 2;
      const spineMesh = new THREE.Mesh(
        tracker.track(
          new THREE.CylinderGeometry(spineRadius, spineRadius, height, 14, 1, false, -Math.PI / 2, Math.PI),
        ),
        [spineMat, coverEdgeMat, coverEdgeMat],
      );
      spineMesh.position.set(0, 0, depth / 2 - spineRadius * 0.35);
      spineMesh.scale.set(1, 1, 0.56);
      spineMesh.castShadow = allowBookShadows && !item.importPending;
      spineMesh.receiveShadow = true;
      group.add(spineMesh);

      const backMat = tracker.track(
        new THREE.MeshStandardMaterial({ color: item.spineColor || '#10261d', roughness: 0.72 }),
      );
      const backBoard = new THREE.Mesh(
        tracker.track(new THREE.BoxGeometry(boardT, height, depth)),
        [rt.insideEndpaperMat, backMat, coverEdgeMat, coverEdgeMat, coverEdgeMat, coverEdgeMat],
      );
      backBoard.position.set(-thickness / 2 + boardT / 2, 0, 0);
      backBoard.castShadow = allowBookShadows && !item.importPending;
      backBoard.receiveShadow = true;
      group.add(backBoard);

      const frontPivot = new THREE.Group();
      frontPivot.position.set(thickness / 2 - boardT / 2, 0, depth / 2);
      const frontMat = tracker.track(
        new THREE.MeshStandardMaterial({
          color: new THREE.Color(item.spineColor || '#4d3b2d'),
          roughness: 0.62,
        }),
      );
      const frontBoard = new THREE.Mesh(
        tracker.track(new THREE.BoxGeometry(boardT, height, depth)),
        [frontMat, rt.insideEndpaperMat, coverEdgeMat, coverEdgeMat, coverEdgeMat, coverEdgeMat],
      );
      frontBoard.position.set(0, 0, -depth / 2);
      frontBoard.castShadow = allowBookShadows && !item.importPending;
      frontBoard.receiveShadow = true;
      frontPivot.add(frontBoard);
      group.add(frontPivot);

      if (pb.isStarted) {
        const rib = new THREE.Mesh(
          tracker.track(new THREE.BoxGeometry(0.008, 0.044, 0.002)),
          rt.ribbonMat,
        );
        rib.position.set(0, -height / 2 + 0.004, depth / 2 + 0.004);
        rib.rotation.x = 0.25;
        group.add(rib);
      }

      const hitMesh = new THREE.Mesh(
        tracker.track(
          new THREE.BoxGeometry(Math.max(0.038, thickness + 0.014), height + 0.012, depth + 0.015),
        ),
        tracker.track(new THREE.MeshBasicMaterial({ visible: false })),
      );
      hitMesh.userData.itemId = item.id;
      group.add(hitMesh);

      rt.booksGroup.add(group);
      rt.bookMap.set(item.id, {
        signature: pb.signature,
        item,
        group,
        frontPivot,
        frontMat,
        backMat,
        insidePageMat,
        detailsLoaded: false,
        homePos,
        homeRotZ: pb.homeRotZ,
        width: thickness,
        height,
        depth,
        caseIndex: pb.caseIndex,
        comp: pb.comp,
        hitMesh,
        tracker,
      });

      if (item.coverBlobKey) {
        const cached = rt.coverTexCache.get(item.coverBlobKey);
        if (cached) {
          frontMat.map = cached.tex;
          frontMat.color.setHex(0xffffff);
          frontMat.needsUpdate = true;
          insidePageMat.map = cached.tex;
          insidePageMat.needsUpdate = true;
        } else {
          const cKey = item.coverBlobKey;
          void readFileBlob(cKey).then((blob) => {
            if (cancelled || !blob || !runtimeRef.current) return;
            const url = URL.createObjectURL(blob);
            texLoader.load(url, (tex) => {
              if (cancelled || !runtimeRef.current) {
                tex.dispose();
                URL.revokeObjectURL(url);
                return;
              }
              tex.colorSpace = THREE.SRGBColorSpace;
              tex.anisotropy = rt.maxAnisotropy;
              rt.coverTexCache.set(cKey, { tex, url });
              frontMat.map = tex;
              frontMat.color.setHex(0xffffff);
              frontMat.needsUpdate = true;
              insidePageMat.map = tex;
              insidePageMat.needsUpdate = true;
              rt.scheduleRender();
            });
          });
        }
      }
    }

    // Preload covers ONLY for adjacent (±1) shelf pages and trim distant cache
    const adjStart = Math.max(0, (clampedPageIdx - 1) * maxCasesPerPage);
    const adjEnd = Math.min(layout.caseCount, (clampedPageIdx + 2) * maxCasesPerPage);
    const activeCoverKeys = new Set<string>();
    for (const pb of layout.books) {
      if (pb.caseIndex >= adjStart && pb.caseIndex < adjEnd && pb.item.coverBlobKey) {
        activeCoverKeys.add(pb.item.coverBlobKey);
      }
    }
    if (rt.coverTexCache.size > MAX_COVER_TEX_CACHE) {
      for (const [k, entry] of Array.from(rt.coverTexCache.entries())) {
        if (rt.coverTexCache.size <= MAX_COVER_TEX_CACHE) break;
        if (!activeCoverKeys.has(k)) {
          entry.tex.dispose();
          URL.revokeObjectURL(entry.url);
          rt.coverTexCache.delete(k);
        }
      }
    }
    for (const pb of layout.books) {
      if (pb.caseIndex >= startCaseIdx && pb.caseIndex < endCaseIdx) continue;
      if (pb.caseIndex < adjStart || pb.caseIndex >= adjEnd) continue;
      const cKey = pb.item.coverBlobKey;
      if (!cKey || rt.coverTexCache.has(cKey)) continue;
      void readFileBlob(cKey).then((blob) => {
        if (cancelled || !blob || !runtimeRef.current || rt.coverTexCache.has(cKey)) return;
        const url = URL.createObjectURL(blob);
        texLoader.load(url, (tex) => {
          if (cancelled || !runtimeRef.current || rt.coverTexCache.has(cKey)) {
            tex.dispose();
            URL.revokeObjectURL(url);
            return;
          }
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.anisotropy = rt.maxAnisotropy;
          rt.coverTexCache.set(cKey, { tex, url });
          rt.renderer.domElement.dataset.coversLoaded = String(rt.coverTexCache.size);
        });
      });
    }

    // Verify mathematical bounds for diagnostics & tests: zero books outside compartment wood or room walls
    let outOfBounds = 0;
    for (const pb of visibleBooks) {
      const localCaseIdx = pb.caseIndex - startCaseIdx;
      const caseCenterX = (localCaseIdx - (casesOnPage - 1) / 2) * CASE_STRIDE;
      const leftEdge = pb.localX - pb.width / 2;
      const rightEdge = pb.localX + pb.width / 2;
      const bottomEdge = pb.y - pb.height / 2;
      const topEdge = pb.y + pb.height / 2;
      const backEdge = pb.z - pb.depth / 2;
      const frontEdge = pb.z + pb.depth / 2;
      const worldLeft = caseCenterX + leftEdge;
      const worldRight = caseCenterX + rightEdge;

      if (
        leftEdge < pb.comp.minX - 0.002 ||
        rightEdge > pb.comp.maxX + 0.002 ||
        bottomEdge < pb.comp.floorY - 0.002 ||
        topEdge > pb.comp.floorY + pb.comp.innerHeight + 0.002 ||
        backEdge < pb.comp.backZ - 0.002 ||
        frontEdge > pb.comp.frontZ + 0.002 ||
        worldLeft < ROOM_LEFT_WALL_X ||
        worldRight > ROOM_RIGHT_WALL_X
      ) {
        outOfBounds++;
      }
    }
    const ds = rt.renderer.domElement.dataset;
    ds.shelfPage = String(clampedPageIdx + 1);
    ds.totalPages = String(totalPages);
    ds.casesOnPage = String(casesOnPage);
    ds.totalCases = String(layout.caseCount);
    ds.visibleBooks = String(visibleBooks.length);
    ds.outOfBounds = String(outOfBounds);
    ds.plates = String(pageBays.length);
    ds.coversLoaded = String(rt.coverTexCache.size);
    ds.hasCases = String(rt.caseCountRendered);

    rt.pickables.length = 0;
    for (const rec of rt.bookMap.values()) rt.pickables.push(rec.hitMesh);
    if (sceneChanged) rt.markShadowsDirty();
    rt.scheduleRender();

    return () => {
      cancelled = true;
    };
  }, [
    layout,
    spineStyle,
    progressMap,
    editingShelfId,
    clampedPageIdx,
    startCaseIdx,
    endCaseIdx,
    casesOnPage,
    visibleSpanW,
    totalPages,
    maxCasesPerPage,
    caseLoadedTick,
  ]);

  const handleUploadPoster = async (file: File) => {
    if (!editingPosterSlot) return;
    const blobKey = `poster-${editingPosterSlot}-${Date.now()}`;
    await saveFileBlob(blobKey, file, true);
    onCustomPosterChanged?.(editingPosterSlot, blobKey);
    setEditingPosterSlot(null);
  };

  const selProg = selectedItem ? progressMap.get(selectedItem.progressKey) : undefined;
  const selShelfId = selectedItem?.collectionIds[0] || '';

  return (
    <div className="shelf3d-wrap">
      <div ref={containerRef} style={{ width: '100%', height: '100%' }} />

      <input
        ref={posterInputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void handleUploadPoster(f);
        }}
      />

      {lampNotice && (
        <div className="shelf3d-pill" style={{ position: 'absolute', top: 12, right: 12, zIndex: 6 }}>
          {lampNotice}
        </div>
      )}

      {selectedItem && (
        <div className="shelf3d-overlay" onClick={() => setSelectedId(null)}>
          <div className="book-action-card" onClick={(e) => e.stopPropagation()}>
            <div className="book-action-head">
              <div style={{ minWidth: 0 }}>
                <h3>{selectedItem.title}</h3>
                <div className="book-action-meta" style={{ marginTop: 4 }}>
                  {selectedItem.isDemo && <span className="badge badge-demo">Sample</span>}
                  <span className="badge">{selectedItem.format === 'epub-fixed' ? 'Fixed book' : selectedItem.format}</span>
                  <span className="badge">
                    {selProg ? `${Math.round(selProg.percent * 100)}%` : `${selectedItem.pageCount} pages`}
                  </span>
                  <span className="badge">
                    {selectedItem.sourceKind === 'cloud'
                      ? selectedItem.offlineState === 'available-offline'
                        ? 'Saved here'
                        : 'Online only'
                      : 'On device'}
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setSelectedId(null)}
                aria-label="Put book back"
              >
                <X size={18} />
              </button>
            </div>
            <div className="book-action-buttons">
              <button type="button" className="btn btn-primary" onClick={() => triggerOpenBook(selectedItem)}>
                <BookOpen size={15} /> Open
              </button>
              <button type="button" className="btn" onClick={() => setShowBack((b) => !b)}>
                <RotateCw size={15} /> {showBack ? 'Show front' : 'Turn over'}
              </button>
              <button type="button" className="btn" onClick={() => onDetails(selectedItem)}>
                <Info size={15} /> Book info
              </button>
              <select
                className="select"
                aria-label="Move to shelf"
                value={selShelfId}
                onChange={(e) => {
                  if (e.target.value) onMoveToShelf(selectedItem, e.target.value);
                }}
                style={{ width: 'auto', minWidth: 150, minHeight: 36 }}
              >
                {!selShelfId && <option value="">Move to shelf…</option>}
                {orderedShelves.map((s) => (
                  <option key={s.id} value={s.id}>
                    Move to {truncateShelfLabel(s.name, 16)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      )}

      {editingShelf && !selectedItem && (
        <div className="shelf3d-overlay" onClick={() => setEditingShelfId(null)}>
          <div className="book-action-card" onClick={(e) => e.stopPropagation()}>
            <div className="book-action-head">
              <h3>Shelf label</h3>
              <button type="button" className="icon-btn" onClick={() => setEditingShelfId(null)} aria-label="Close shelf editor">
                <X size={18} />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!renameText.trim()) return;
                onRenameShelf(editingShelf.id, renameText.trim());
                setEditingShelfId(null);
              }}
              style={{ display: 'flex', gap: 6 }}
            >
              <input
                className="input"
                value={renameText}
                onChange={(e) => setRenameText(e.target.value)}
                aria-label="Shelf label name"
                placeholder="Shelf name (English, हिंदी, मराठी, 日本語…)"
              />
              <button type="submit" className="btn btn-primary">
                <Pencil size={14} /> Rename
              </button>
            </form>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <button type="button" className="btn" style={{ minHeight: 32 }} onClick={() => onReorderShelf(editingShelf.id, -1)}>
                <ArrowUp size={14} /> Move up
              </button>
              <button type="button" className="btn" style={{ minHeight: 32 }} onClick={() => onReorderShelf(editingShelf.id, 1)}>
                <ArrowDown size={14} /> Move down
              </button>
              {orderedShelves.length > 1 && (
                <select
                  className="select"
                  value={moveTargetId}
                  onChange={(e) => setMoveTargetId(e.target.value)}
                  aria-label="Move books here when deleting shelf"
                  style={{ width: 'auto', minHeight: 32 }}
                >
                  {orderedShelves
                    .filter((s) => s.id !== editingShelf.id)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        Move books to {truncateShelfLabel(s.name, 14)}
                      </option>
                    ))}
                </select>
              )}
              <button
                type="button"
                className="btn btn-danger"
                style={{ minHeight: 32 }}
                onClick={() => {
                  onDeleteShelf(editingShelf.id, moveTargetId || undefined);
                  setEditingShelfId(null);
                }}
              >
                <Trash2 size={14} /> Delete shelf
              </button>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                className="input"
                value={newShelfText}
                onChange={(e) => setNewShelfText(e.target.value)}
                placeholder="Add new shelf label…"
                aria-label="New shelf name"
              />
              <button
                type="button"
                className="btn"
                onClick={() => {
                  if (!newShelfText.trim()) return;
                  onCreateShelf(newShelfText.trim());
                  setNewShelfText('');
                }}
              >
                <Plus size={14} /> Add shelf
              </button>
            </div>
          </div>
        </div>
      )}

      {editingPosterDef && !selectedItem && !editingShelf && (
        <div className="shelf3d-overlay" onClick={() => setEditingPosterSlot(null)}>
          <div className="book-action-card" onClick={(e) => e.stopPropagation()}>
            <div className="book-action-head">
              <div>
                <h3>Frame: {editingPosterDef.title}</h3>
                <div className="subtle" style={{ fontSize: '0.76rem', marginTop: 4 }}>
                  {editingPosterDef.licenseNote}
                </div>
              </div>
              <button type="button" className="icon-btn" onClick={() => setEditingPosterSlot(null)} aria-label="Close frame picker">
                <X size={18} />
              </button>
            </div>
            <div className="book-action-buttons">
              <button type="button" className="btn btn-primary" onClick={() => posterInputRef.current?.click()}>
                <ImagePlus size={15} /> Choose your picture
              </button>
              {customPosters?.[editingPosterDef.id] && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    onCustomPosterChanged?.(editingPosterDef.id, null);
                    setEditingPosterSlot(null);
                  }}
                >
                  <RotateCcw size={15} /> Use default art
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {!selectedItem && !editingShelf && !editingPosterDef && (
        <div className="shelf3d-hud">
          <div className="shelf3d-pill" style={{ gap: 4 }}>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 28, height: 28 }}
              onClick={() => scrollShelves(0.28)}
              aria-label="Look at higher shelves"
            >
              <ArrowUp size={15} />
            </button>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 28, height: 28 }}
              onClick={() => scrollShelves(-0.28)}
              aria-label="Look at lower shelves"
            >
              <ArrowDown size={15} />
            </button>
            <span className="shelf3d-hint-text">Tap book, lamp, frame, or label</span>
          </div>

          {totalPages > 1 && (
            <div className="shelf3d-pill" aria-label="Shelf pages" style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 28, height: 28 }}
                disabled={clampedPageIdx === 0}
                onClick={() => setActivePageIdx((p) => Math.max(0, p - 1))}
                aria-label="Previous shelf page"
              >
                <ChevronLeft size={16} />
              </button>
              <span>
                Shelf {clampedPageIdx + 1} of {totalPages}
              </span>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 28, height: 28 }}
                disabled={clampedPageIdx >= totalPages - 1}
                onClick={() => setActivePageIdx((p) => Math.min(totalPages - 1, p + 1))}
                aria-label="Next shelf page"
              >
                <ChevronRight size={16} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
