import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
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
  buildReadingRoom,
  createDisposableTracker,
  createLoftEnvironmentMap,
  type DisposableTracker,
  type ReadingRoomHandles,
} from '../core/shelfRoomBuilder';
import {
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

interface PlacedBook {
  item: LibraryItem;
  caseIndex: number;
  compIndex: number;
  homePos: THREE.Vector3;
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

function createPaperEdgeTexture(tracker: DisposableTracker): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#efe9db';
  ctx.fillRect(0, 0, c.width, c.height);
  for (let y = 0; y < c.height; y += 2) {
    ctx.fillStyle = y % 4 === 0 ? 'rgba(130, 114, 92, 0.18)' : 'rgba(255, 255, 255, 0.12)';
    ctx.fillRect(0, y, c.width, 1);
  }
  const tex = tracker.track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSpineTexture(
  tracker: DisposableTracker,
  item: LibraryItem,
  spineStyle: SpineStyle,
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 160;
  c.height = 512;
  const ctx = c.getContext('2d')!;
  const base = item.spineColor || '#4d3b2d';
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, c.width, c.height);

  const shade = ctx.createLinearGradient(0, 0, c.width, 0);
  shade.addColorStop(0, 'rgba(0,0,0,0.34)');
  shade.addColorStop(0.28, 'rgba(255,255,255,0.12)');
  shade.addColorStop(0.72, 'rgba(0,0,0,0.03)');
  shade.addColorStop(1, 'rgba(0,0,0,0.36)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, c.width, c.height);

  if (spineStyle === 'textured') {
    for (let i = 0; i < 800; i++) {
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.045)';
      ctx.fillRect((i * 47) % c.width, (i * 83) % c.height, 2, 2);
    }
  }

  const ink = getContrastingTextColor(base);
  if (spineStyle === 'classic') {
    ctx.fillStyle = ink;
    ctx.globalAlpha = 0.36;
    ctx.fillRect(14, 34, c.width - 28, 4);
    ctx.fillRect(14, 44, c.width - 28, 2);
    ctx.fillRect(14, c.height - 54, c.width - 28, 2);
    ctx.fillRect(14, c.height - 46, c.width - 28, 4);
    ctx.globalAlpha = 1;
  }

  ctx.fillStyle = ink;
  ctx.globalAlpha = 0.80;
  ctx.font = '600 20px Inter, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(
    item.format === 'epub-fixed' ? 'BOOK' : item.format.toUpperCase().slice(0, 4),
    c.width / 2,
    c.height - 78,
  );
  ctx.globalAlpha = 1;

  ctx.save();
  ctx.translate(c.width / 2, c.height * 0.45);
  ctx.rotate(Math.PI / 2);
  ctx.fillStyle = ink;
  ctx.font =
    '700 32px Inter, "Noto Sans Devanagari", "Noto Sans JP", "Nirmala UI", "Yu Gothic UI", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const cleanTitle = item.title.replace(/^DEMO:\s*/i, '');
  ctx.fillText(truncateShelfLabel(cleanTitle, 24), 0, 0, 330);
  ctx.restore();

  const tex = tracker.track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createBackCoverTexture(
  tracker: DisposableTracker,
  item: LibraryItem,
  progress?: ReadingProgress,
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
  return tex;
}

function createFallbackInsidePageTexture(
  tracker: DisposableTracker,
  item: LibraryItem,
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
  return tex;
}

function createShelfPlateTexture(
  tracker: DisposableTracker,
  label: string,
  count: number,
  isHighlighted: boolean,
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 56;
  const ctx = c.getContext('2d')!;

  // Bottle-green enamel plate with oak/brass rim
  ctx.fillStyle = isHighlighted ? '#1e3e30' : '#10261d';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.strokeStyle = isHighlighted ? '#c7a9f2' : '#c9a063';
  ctx.lineWidth = 4;
  ctx.strokeRect(3, 3, c.width - 6, c.height - 6);

  const text = truncateShelfLabel(label, 18);
  const full = `${text} (${count})`;
  ctx.fillStyle = '#ede9dd';
  ctx.font =
    '700 32px Inter, "Noto Sans Devanagari", "Noto Sans JP", "Nirmala UI", "Yu Gothic UI", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(full, c.width / 2, c.height / 2 + 1, c.width - 28);

  const tex = tracker.track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Distributes books across one or more 3x2 oak bookcases (6 compartments each).
 * Measures every position directly from BASE_COMPARTMENTS so books sit flush on oak planks
 * and never cut into the frame, divider, or vertical plank back.
 */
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
  let caseIndex = 0;
  let compCursor = 0;

  const nextCompartment = (shelfId: string, label: string, count: number, editable: boolean) => {
    if (compCursor >= BASE_COMPARTMENTS.length) {
      caseIndex++;
      compCursor = 0;
    }
    const comp = BASE_COMPARTMENTS[compCursor];
    bays.push({
      caseIndex,
      comp,
      shelfId,
      label,
      bookCount: count,
      editable,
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
      const depth = Math.min(0.26, Math.max(0.155, height * aspect));

      const leanAngle = seed > 0.8 ? -0.045 * (seed - 0.65) * 2.0 : 0;
      const leanExtra = Math.abs(Math.sin(leanAngle)) * height;
      const gap = 0.009 + seed * 0.014;

      if (cursorX + thickness + leanExtra > slot.comp.maxX - 0.012) {
        slot = nextCompartment(bucket.shelfId, bucket.label, bucket.items.length, bucket.editable);
        maxH = slot.comp.innerHeight - 0.032;
        height = Math.min(maxH, rawH + (seed - 0.5) * 0.022);
        cursorX = slot.comp.minX + 0.016;
      }

      const caseOffsetX = slot.caseIndex * CASE_STRIDE;
      const x = caseOffsetX + cursorX + thickness / 2 + leanExtra * 0.4;
      // Book bottom rests FLUSH on floorY (0 floating, 0 cutting!)
      const y = slot.comp.floorY + height / 2;
      // Back edge stays clearly forward of backZ plank face (+0.012m clearance)
      const z = slot.comp.backZ + depth / 2 + 0.014 + seed * 0.028;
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
        compIndex: slot.comp.index,
        homePos: new THREE.Vector3(x, y, z),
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
  const [activeCaseIdx, setActiveCaseIdx] = useState(0);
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
  const totalCases = layout.caseCount;
  const clampedCaseIdx = Math.min(activeCaseIdx, totalCases - 1);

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

  const runtimeRef = useRef<{
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    renderer: THREE.WebGLRenderer;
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
    ribbonMat: THREE.MeshStandardMaterial;
    insideEndpaperMat: THREE.MeshStandardMaterial;
    pickables: THREE.Mesh[];
    platePickables: THREE.Mesh[];
    sharedTracker: DisposableTracker;
    targetCamX: number;
    currentCamX: number;
    targetCamY: number;
    currentCamY: number;
    minCamY: number;
    maxCamY: number;
    camZ: number;
    parallaxX: number;
    parallaxY: number;
    targetParallaxX: number;
    targetParallaxY: number;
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
    openShelfEdit: (_shelfId: string) => {},
    openPosterEdit: (_slotId: PosterSlotId) => {},
    selectBook: (_id: string | null, _flipBack = false) => {},
  });
  uiStateRef.current.selectedId = selectedId;
  uiStateRef.current.showBack = showBack;
  uiStateRef.current.openingId = openingId;
  uiStateRef.current.enableParallax = enableParallax;
  uiStateRef.current.qualityMode = qualityMode;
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

  useEffect(() => {
    const rt = runtimeRef.current;
    if (!rt) return;
    rt.targetCamX = clampedCaseIdx * CASE_STRIDE;
    rt.scheduleRender();
  }, [clampedCaseIdx]);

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
    // EffectsLayer handles the <0.7s dither explosion over the opening reader without delaying reading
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

  // Effect #1: Create WebGLRenderer ONCE, build Scandinavian loft study, HDRI, and demand-driven render loop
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
    setAutoQuality(startAutoTier);
    callbacksRef.current.onQualityDetected?.(resolveQualityTier(uiStateRef.current.qualityMode, startAutoTier));

    const sharedTracker = createDisposableTracker();
    const styleDisposables = createDisposableTracker();
    const platesTracker = createDisposableTracker();
    const caseTracker = createDisposableTracker();

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, startAutoTier === 'high' ? 2 : 1.5));
    renderer.setSize(container.clientWidth || 800, container.clientHeight || 560);
    renderer.shadowMap.enabled = startAutoTier !== 'low';
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = true;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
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
    scene.background = new THREE.Color('#cfd5da');

    const room = buildReadingRoom(scene, sharedTracker);
    const envTex = createLoftEnvironmentMap(renderer, room.profile, sharedTracker);
    scene.environment = envTex;
    room.setQualityTier(resolveQualityTier(uiStateRef.current.qualityMode, startAutoTier));

    // Soft daylight ambient fill so oak shelves & books stay clearly readable
    const hemi = new THREE.HemisphereLight(0xf6f8fa, 0x876747, room.profile.phase === 'night' ? 0.85 : 1.35);
    scene.add(hemi);

    const casesGroup = new THREE.Group();
    const booksGroup = new THREE.Group();
    const platesGroup = new THREE.Group();
    scene.add(casesGroup);
    scene.add(booksGroup);
    scene.add(platesGroup);

    const paperTex = createPaperEdgeTexture(sharedTracker);
    const paperMat = sharedTracker.track(
      new THREE.MeshStandardMaterial({ map: paperTex, roughness: 0.92 }),
    );
    const ribbonMat = sharedTracker.track(
      new THREE.MeshStandardMaterial({ color: '#c7a9f2', roughness: 0.55 }),
    );
    const insideEndpaperMat = sharedTracker.track(
      new THREE.MeshStandardMaterial({ color: '#ede9dd', roughness: 0.88 }),
    );

    const camera = new THREE.PerspectiveCamera(36, 1.5, 0.08, 22);

    let disposed = false;
    let rafId = 0;
    let lastFrameTs = 0;

    const rt = {
      scene,
      camera,
      renderer,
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
      ribbonMat,
      insideEndpaperMat,
      pickables: [] as THREE.Mesh[],
      platePickables: [] as THREE.Mesh[],
      sharedTracker,
      targetCamX: 0,
      currentCamX: 0,
      targetCamY: 1.06,
      currentCamY: 1.06,
      minCamY: 0.45,
      maxCamY: 1.50,
      camZ: 2.38,
      parallaxX: 0,
      parallaxY: 0,
      targetParallaxX: 0,
      targetParallaxY: 0,
      scheduleRender: () => {},
      markShadowsDirty: () => {
        renderer.shadowMap.needsUpdate = true;
      },
      renderCount: 0,
      slowFrames: 0,
      quality: resolveQualityTier(uiStateRef.current.qualityMode, startAutoTier),
    };
    runtimeRef.current = rt;
    renderer.domElement.dataset.quality = rt.quality;

    const updateFraming = (w: number, h: number) => {
      const safeW = Math.max(1, w);
      const safeH = Math.max(1, h);
      const aspect = safeW / safeH;
      camera.aspect = aspect;
      const isPhone = safeW < 640;
      rt.camZ = isPhone ? Math.max(2.38, Math.min(3.15, 2.15 / Math.max(0.58, aspect))) : 2.36;
      rt.minCamY = isPhone ? 0.56 : 0.72;
      rt.maxCamY = isPhone ? 1.48 : 1.38;
      rt.targetCamY = THREE.MathUtils.clamp(rt.targetCamY, rt.minCamY, rt.maxCamY);
      rt.currentCamY = THREE.MathUtils.clamp(rt.currentCamY, rt.minCamY, rt.maxCamY);
      room.setWideDecorVisible(safeW >= 820);
      camera.updateProjectionMatrix();
      renderer.setSize(safeW, safeH);
    };
    updateFraming(container.clientWidth || 800, container.clientHeight || 560);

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
      const lerp = reduceMotion ? 1 : 0.17;
      let needsAnotherFrame = false;

      if (Math.abs(rt.targetCamX - rt.currentCamX) > 0.001) {
        rt.currentCamX += (rt.targetCamX - rt.currentCamX) * lerp;
        needsAnotherFrame = true;
      } else {
        rt.currentCamX = rt.targetCamX;
      }

      if (Math.abs(rt.targetCamY - rt.currentCamY) > 0.001) {
        rt.currentCamY += (rt.targetCamY - rt.currentCamY) * (reduceMotion ? 1 : 0.22);
        needsAnotherFrame = true;
      } else {
        rt.currentCamY = rt.targetCamY;
      }

      if (Math.abs(rt.targetParallaxX - rt.parallaxX) > 0.0008 || Math.abs(rt.targetParallaxY - rt.parallaxY) > 0.0008) {
        rt.parallaxX += (rt.targetParallaxX - rt.parallaxX) * 0.12;
        rt.parallaxY += (rt.targetParallaxY - rt.parallaxY) * 0.12;
        needsAnotherFrame = true;
      }

      camera.position.set(
        rt.currentCamX + rt.parallaxX,
        rt.currentCamY + rt.parallaxY,
        rt.camZ,
      );
      camera.lookAt(rt.currentCamX, rt.currentCamY - 0.04, 0);

      if (rt.quality !== 'low' && needsAnotherFrame) {
        room.animateOrrery(dt);
      }

      const showcaseDist = rt.camZ < 2.3 ? 0.96 : 1.08;
      const visH = 2 * showcaseDist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      const visW = visH * camera.aspect;
      const showcaseZ = rt.camZ - showcaseDist;
      const showcaseY = rt.currentCamY + visH * 0.13;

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
            rt.currentCamX + (isOpening ? rec.depth * targetScale * 0.25 : 0),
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
      renderer.render(scene, camera);

      if (needsAnotherFrame) {
        if (dtMs > 90 && document.visibilityState === 'visible') {
          rt.slowFrames++;
          if (rt.slowFrames >= 18) {
            rt.slowFrames = 0;
            const lower = uiStateRef.current.qualityMode === 'auto' ? stepDownQuality(rt.quality) : null;
            if (lower) {
              // Step down High -> Medium -> Low gracefully BEFORE falling back to 2D!
              rt.quality = lower;
              renderer.domElement.dataset.quality = lower;
              renderer.shadowMap.enabled = lower !== 'low';
              room.setQualityTier(lower);
              rt.markShadowsDirty();
              setAutoQuality(lower);
              callbacksRef.current.onQualityDetected?.(lower);
            } else if (dtMs > 160) {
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

    // Load reader-bookshelf.glb if present, otherwise build matching warm oak 3x2 bookcase
    void loadOrBuildReaderBookcase(caseTracker).then((built) => {
      if (disposed) return;
      rt.caseTemplate = built.root;
      rt.defaultWoodMats.clear();
      built.woodMeshes.forEach((m) => rt.defaultWoodMats.set(m, m.material));
      rt.casesGroup.clear();
      rt.casesGroup.add(built.root);
      rt.caseCountRendered = 1;
      rt.markShadowsDirty();
      rt.scheduleRender();
    });

    // Pointer interaction (books, shelf plates, lamp, wall posters, gentle parallax)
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
        rt.targetParallaxY = -ny * 0.05;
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
        updateFraming(container.clientWidth, container.clientHeight);
        rt.scheduleRender();
      });
    });
    ro.observe(container);

    rt.scheduleRender();

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      cancelAnimationFrame(resizeRaf);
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
      rt.platesTracker.disposeAll();
      rt.caseTracker.disposeAll();
      rt.styleDisposables.disposeAll();
      rt.sharedTracker.disposeAll();
      renderer.dispose();
      runtimeRef.current = null;
    };
  }, []);

  // Effect #2: Sync quality tier, room visibility, and shelf style in place
  useEffect(() => {
    const rt = runtimeRef.current;
    if (!rt) return;
    rt.quality = effectiveQuality;
    rt.renderer.domElement.dataset.quality = effectiveQuality;
    rt.renderer.shadowMap.enabled = effectiveQuality !== 'low';
    rt.room.root.visible = showRoomDecorations;
    rt.room.setQualityTier(effectiveQuality);
    rt.scene.background = new THREE.Color(shelfStyle === 'minimal' ? '#17294a' : '#cfd5da');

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

  // Effect #3: Load custom user-uploaded wall poster images from IndexedDB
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
          tex.anisotropy = 4;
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
        const backTex = createBackCoverTexture(rec.tracker, rec.item, prog);
        rec.backMat.map = backTex;
        rec.backMat.color.setHex(0xffffff);
        rec.backMat.needsUpdate = true;

        if (!rec.item.coverBlobKey) {
          const insideTex = createFallbackInsidePageTexture(rec.tracker, rec.item);
          rec.insidePageMat.map = insideTex;
          rec.insidePageMat.needsUpdate = true;
        }
      }
    }
    rt.scheduleRender();
  }, [selectedId, showBack, openingId, progressMap]);

  // Effect #5: Clone side-by-side oak bookcases when full & diff ONLY changed books + shelf plates
  useEffect(() => {
    const rt = runtimeRef.current;
    if (!rt) return;
    let cancelled = false;
    const texLoader = new THREE.TextureLoader();

    // Ensure exact number of side-by-side oak bookcases exist inside the loft
    if (rt.caseTemplate && rt.caseCountRendered !== layout.caseCount) {
      rt.casesGroup.clear();
      for (let i = 0; i < layout.caseCount; i++) {
        const clone = i === 0 ? rt.caseTemplate : rt.caseTemplate.clone(true);
        clone.position.set(i * CASE_STRIDE, 0, 0);
        rt.casesGroup.add(clone);
      }
      rt.caseCountRendered = layout.caseCount;
      rt.markShadowsDirty();
    }

    // Rebuild shelf front-edge label plates only when changed
    const nextPlatesSig = layout.bays
      .map(
        (b) =>
          `${b.caseIndex}:${b.comp.index}:${b.shelfId}:${b.label}:${b.bookCount}:${editingShelfId === b.shelfId ? 1 : 0}`,
      )
      .join('|');
    if (nextPlatesSig !== rt.lastPlatesSig) {
      rt.lastPlatesSig = nextPlatesSig;
      rt.platesGroup.clear();
      rt.platesTracker.disposeAll();
      rt.platePickables.length = 0;

      for (const b of layout.bays) {
        const plateTex = createShelfPlateTexture(
          rt.platesTracker,
          b.label,
          b.bookCount,
          editingShelfId === b.shelfId,
        );
        const plateFrontMat = rt.platesTracker.track(
          new THREE.MeshStandardMaterial({ map: plateTex, roughness: 0.48, metalness: 0.14 }),
        );
        const plateEdgeMat = rt.platesTracker.track(
          new THREE.MeshStandardMaterial({ color: '#8f6c43', roughness: 0.42, metalness: 0.42 }),
        );
        const plateGeo = rt.platesTracker.track(new THREE.BoxGeometry(b.comp.plateW, 0.026, 0.01));
        const plate = new THREE.Mesh(plateGeo, [
          plateEdgeMat,
          plateEdgeMat,
          plateEdgeMat,
          plateEdgeMat,
          plateFrontMat,
          plateEdgeMat,
        ]);
        const cx = b.caseIndex * CASE_STRIDE + (b.comp.minX + b.comp.maxX) / 2;
        plate.position.set(cx, b.comp.plateY, b.comp.frontZ + 0.005);
        plate.userData.shelfId = b.shelfId;
        rt.platesGroup.add(plate);
        rt.platePickables.push(plate);
      }
    }

    let sceneChanged = false;
    const nextById = new Map<string, PlacedBook>();
    for (const pb of layout.books) nextById.set(pb.item.id, pb);

    for (const [id, rec] of Array.from(rt.bookMap.entries())) {
      const desired = nextById.get(id);
      if (!desired || desired.signature !== rec.signature) {
        rt.booksGroup.remove(rec.group);
        rec.tracker.disposeAll();
        rt.bookMap.delete(id);
        sceneChanged = true;
      } else {
        if (!rec.homePos.equals(desired.homePos) || rec.homeRotZ !== desired.homeRotZ) {
          sceneChanged = true;
        }
        rec.homePos.copy(desired.homePos);
        rec.homeRotZ = desired.homeRotZ;
        rec.item = desired.item;
      }
    }

    for (const pb of layout.books) {
      if (rt.bookMap.has(pb.item.id)) continue;
      sceneChanged = true;

      const tracker = createDisposableTracker();
      const group = new THREE.Group();
      group.position.copy(pb.homePos);
      group.rotation.z = pb.homeRotZ;

      const { width: thickness, height, depth, item } = pb;
      const boardT = 0.004;
      const overhang = 0.004;
      const innerT = Math.max(0.012, thickness - boardT * 2);
      const innerH = height - overhang * 2;
      const innerD = depth - overhang;

      const coverEdgeMat = tracker.track(
        new THREE.MeshStandardMaterial({ color: item.spineColor || '#4d3b2d', roughness: 0.72 }),
      );

      const blockMesh = new THREE.Mesh(
        tracker.track(new THREE.BoxGeometry(innerT, innerH, innerD)),
        rt.paperMat,
      );
      blockMesh.position.set(0, 0, -overhang / 2);
      blockMesh.castShadow = !item.importPending;
      blockMesh.receiveShadow = true;
      group.add(blockMesh);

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

      const spineMat = item.importPending
        ? coverEdgeMat
        : tracker.track(
            new THREE.MeshStandardMaterial({
              map: createSpineTexture(tracker, item, spineStyle),
              roughness: spineStyle === 'textured' ? 0.85 : 0.62,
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
      spineMesh.scale.set(1, 1, 0.55);
      spineMesh.castShadow = !item.importPending;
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
      backBoard.castShadow = !item.importPending;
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
      frontBoard.castShadow = !item.importPending;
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
        homePos: pb.homePos.clone(),
        homeRotZ: pb.homeRotZ,
        width: thickness,
        height,
        depth,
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
              tex.anisotropy = 4;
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

    rt.pickables.length = 0;
    for (const rec of rt.bookMap.values()) rt.pickables.push(rec.hitMesh);
    if (sceneChanged) rt.markShadowsDirty();
    rt.scheduleRender();

    return () => {
      cancelled = true;
    };
  }, [layout, spineStyle, progressMap, editingShelfId]);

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
            <span>Tap book, lamp, frame, or label</span>
          </div>

          {totalCases > 1 && (
            <div className="shelf3d-pill">
              <button
                type="button"
                className="icon-btn"
                style={{ width: 28, height: 28 }}
                disabled={clampedCaseIdx === 0}
                onClick={() => setActiveCaseIdx((p) => Math.max(0, p - 1))}
                aria-label="Previous bookcase"
              >
                <ChevronLeft size={16} />
              </button>
              <span>
                Case {clampedCaseIdx + 1} of {totalCases}
              </span>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 28, height: 28 }}
                disabled={clampedCaseIdx >= totalCases - 1}
                onClick={() => setActiveCaseIdx((p) => Math.min(totalCases - 1, p + 1))}
                aria-label="Next bookcase"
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
