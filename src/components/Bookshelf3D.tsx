import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { BookOpen, ChevronLeft, ChevronRight, Info, RotateCw, X } from 'lucide-react';
import type {
  LibraryItem,
  LibrarySection,
  ReadingProgress,
  ShelfStyle,
  SpineStyle,
} from '../types/library';
import { getContrastingTextColor } from '../core/coverGenerator';
import { readFileBlob } from '../core/storage';
import { detectPlatformCapabilities } from '../core/platform';

interface Bookshelf3DProps {
  items: LibraryItem[];
  progressMap: Map<string, ReadingProgress>;
  shelfStyle: ShelfStyle;
  spineStyle: SpineStyle;
  reduceAnimations: boolean;
  onOpen: (item: LibraryItem) => void;
  onDetails: (item: LibraryItem) => void;
  onMoveSection: (item: LibraryItem, section: LibrarySection) => void;
  onReorder: (dragId: string, targetId: string) => void;
  onFallbackTo2D: (reason: string) => void;
}

/** Exact shelf surface heights measured from Poly Haven wooden_bookshelf_worn_1k.gltf (meters). */
const SHELF_BAYS = [
  { y: 1.662, maxH: 0.34 },
  { y: 1.270, maxH: 0.34 },
  { y: 0.958, maxH: 0.27 },
  { y: 0.665, maxH: 0.25 },
  { y: 0.388, maxH: 0.24 },
  { y: 0.075, maxH: 0.27 },
] as const;

const INNER_LEFT_X = -0.575;
const INNER_RIGHT_X = 0.575;
const BOOKS_PER_CASE = 48;
const MODEL_URL = '/models/wooden_bookshelf_worn/wooden_bookshelf_worn_1k.gltf';

interface BookRecord {
  item: LibraryItem;
  group: THREE.Group;
  frontPivot: THREE.Group;
  homePos: THREE.Vector3;
  homeRotZ: number;
  width: number;
  height: number;
  depth: number;
  hitMesh: THREE.Mesh;
}

function hashSeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (Math.abs(h) % 10000) / 10000;
}

function createPaperEdgeTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#e7dfd0';
  ctx.fillRect(0, 0, c.width, c.height);
  for (let x = 0; x < c.width; x += 2) {
    ctx.fillStyle = x % 4 === 0 ? 'rgba(98, 82, 62, 0.22)' : 'rgba(255, 252, 245, 0.2)';
    ctx.fillRect(x, 0, 1, c.height);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSpineTexture(
  item: LibraryItem,
  spineStyle: SpineStyle,
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 512;
  const ctx = c.getContext('2d')!;

  const base = item.spineColor || '#5c4033';
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, c.width, c.height);

  // Subtle curved spine shade
  const shade = ctx.createLinearGradient(0, 0, c.width, 0);
  shade.addColorStop(0, 'rgba(0,0,0,0.34)');
  shade.addColorStop(0.24, 'rgba(255,255,255,0.09)');
  shade.addColorStop(0.76, 'rgba(0,0,0,0.02)');
  shade.addColorStop(1, 'rgba(0,0,0,0.36)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, c.width, c.height);

  if (spineStyle === 'textured') {
    for (let i = 0; i < 900; i++) {
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.045)';
      ctx.fillRect((i * 47) % c.width, (i * 83) % c.height, 2, 2);
    }
  }

  const ink = getContrastingTextColor(base);

  if (spineStyle === 'classic') {
    ctx.fillStyle = ink;
    ctx.globalAlpha = 0.35;
    ctx.fillRect(10, 34, c.width - 20, 4);
    ctx.fillRect(10, 44, c.width - 20, 2);
    ctx.fillRect(10, c.height - 54, c.width - 20, 2);
    ctx.fillRect(10, c.height - 46, c.width - 20, 4);
    ctx.globalAlpha = 1;
  }

  // Spine format label near bottom
  ctx.fillStyle = ink;
  ctx.globalAlpha = 0.72;
  ctx.font = '600 18px Inter, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(
    item.format === 'epub-fixed' ? 'BOOK' : item.format.toUpperCase().slice(0, 4),
    c.width / 2,
    c.height - 78,
  );
  ctx.globalAlpha = 1;

  // Spine title
  ctx.save();
  ctx.translate(c.width / 2, c.height * 0.46);
  ctx.rotate(Math.PI / 2);
  ctx.fillStyle = ink;
  ctx.font = '600 28px Newsreader, Georgia, serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const cleanTitle = item.title.replace(/^DEMO:\s*/i, '');
  const short = cleanTitle.length > 26 ? `${cleanTitle.slice(0, 24)}…` : cleanTitle;
  ctx.fillText(short, 0, 0, 330);
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createBackCoverTexture(
  item: LibraryItem,
  progress?: ReadingProgress,
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 384;
  c.height = 576;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = '#1f1c19';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = item.spineColor || '#5c4033';
  ctx.fillRect(0, 0, c.width, 16);

  ctx.fillStyle = '#efe9df';
  ctx.font = '700 26px Newsreader, Georgia, serif';
  const words = item.title.split(/\s+/);
  let y = 74;
  let line = '';
  let lines = 0;
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (ctx.measureText(next).width <= c.width - 64) {
      line = next;
    } else {
      ctx.fillText(line, 32, y);
      y += 32;
      line = w;
      if (++lines >= 3) break;
    }
  }
  if (line && lines < 3) ctx.fillText(line, 32, y);

  y += 40;
  ctx.fillStyle = '#b4a99a';
  ctx.font = '500 18px Inter, system-ui, sans-serif';
  ctx.fillText(item.series + (item.number ? ` #${item.number}` : ''), 32, y, c.width - 64);

  if (item.author) {
    y += 26;
    ctx.fillText(item.author, 32, y, c.width - 64);
  }

  y += 42;
  ctx.font = '500 16px Inter, system-ui, sans-serif';
  ctx.fillStyle = '#ded6c9';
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

  ctx.fillStyle = '#38322c';
  ctx.fillRect(32, y + 8, c.width - 64, 10);
  ctx.fillStyle = '#b45a2b';
  ctx.fillRect(32, y + 8, Math.round((c.width - 64) * Math.min(1, progress?.percent ?? 0)), 10);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Shared singleton GLTF bookcase template so switching pages never re-fetches the model. */
let cachedBookcaseScene: THREE.Group | null = null;
let bookcaseLoadPromise: Promise<THREE.Group> | null = null;

function loadBookcaseModel(): Promise<THREE.Group> {
  if (cachedBookcaseScene) return Promise.resolve(cachedBookcaseScene);
  if (!bookcaseLoadPromise) {
    const loader = new GLTFLoader();
    bookcaseLoadPromise = new Promise((resolve, reject) => {
      loader.load(
        MODEL_URL,
        (gltf) => {
          cachedBookcaseScene = gltf.scene;
          resolve(gltf.scene);
        },
        undefined,
        (err) => reject(err),
      );
    });
  }
  return bookcaseLoadPromise;
}

export const Bookshelf3D: React.FC<Bookshelf3DProps> = ({
  items,
  progressMap,
  shelfStyle,
  spineStyle,
  reduceAnimations,
  onOpen,
  onDetails,
  onMoveSection,
  onReorder,
  onFallbackTo2D,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [shelfPage, setShelfPage] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showBack, setShowBack] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [modelNote, setModelNote] = useState<string | null>(null);

  const totalShelfPages = Math.max(1, Math.ceil(items.length / BOOKS_PER_CASE));
  const clampedPage = Math.min(shelfPage, totalShelfPages - 1);

  const visibleItems = useMemo(
    () => items.slice(clampedPage * BOOKS_PER_CASE, (clampedPage + 1) * BOOKS_PER_CASE),
    [items, clampedPage],
  );

  const selectedItem = useMemo(
    () => visibleItems.find((i) => i.id === selectedId) ?? null,
    [visibleItems, selectedId],
  );

  const stateRef = useRef({
    selectedId: null as string | null,
    showBack: false,
    openingId: null as string | null,
    hoveredId: null as string | null,
    dragId: null as string | null,
    reduceMotion: reduceAnimations,
  });
  stateRef.current.selectedId = selectedId;
  stateRef.current.showBack = showBack;
  stateRef.current.openingId = openingId;
  stateRef.current.reduceMotion =
    reduceAnimations || detectPlatformCapabilities().prefersReducedMotion;

  useEffect(() => {
    setSelectedId(null);
    setShowBack(false);
    setOpeningId(null);
  }, [clampedPage]);

  const triggerOpenBook = (item: LibraryItem) => {
    if (stateRef.current.reduceMotion) {
      onOpen(item);
      return;
    }
    setOpeningId(item.id);
    setShowBack(false);
    window.setTimeout(() => {
      onOpen(item);
      setOpeningId(null);
    }, 520);
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const caps = detectPlatformCapabilities();
    if (!caps.hasWebGL) {
      onFallbackTo2D('3D view is not available on this device, so Deckle switched to the 2D shelf.');
      return;
    }

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    } catch {
      onFallbackTo2D('3D view could not start on this device. Switched to the 2D shelf.');
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(container.clientWidth || 800, container.clientHeight || 560);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.domElement.className = 'shelf3d-canvas';
    renderer.domElement.setAttribute('aria-label', '3D wooden bookshelf');
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      onFallbackTo2D('3D view stopped working and switched to the 2D shelf.');
    };
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(shelfStyle === 'minimal' ? '#24211e' : '#1b1714');

    // Warm reading-room lighting + soft contact shadows
    const hemi = new THREE.HemisphereLight(0xfff1dc, 0x2b2017, 1.05);
    scene.add(hemi);

    const key = new THREE.DirectionalLight(0xffe0b2, 1.9);
    key.position.set(1.8, 2.9, 2.4);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 0.5;
    key.shadow.camera.far = 8;
    key.shadow.camera.left = -1.2;
    key.shadow.camera.right = 1.2;
    key.shadow.camera.top = 2.4;
    key.shadow.camera.bottom = -0.2;
    key.shadow.bias = -0.0005;
    key.shadow.normalBias = 0.015;
    scene.add(key);

    const rim = new THREE.DirectionalLight(0xeadfce, 0.55);
    rim.position.set(-1.8, 1.6, 1.6);
    scene.add(rim);

    // Subtle matte wall and floor behind the bookcase for grounding shadows
    const wallMat = new THREE.MeshStandardMaterial({ color: '#211c18', roughness: 0.96 });
    const floorMat = new THREE.MeshStandardMaterial({ color: '#171310', roughness: 0.92 });
    const wallGeo = new THREE.PlaneGeometry(6.5, 4.5);
    const wall = new THREE.Mesh(wallGeo, wallMat);
    wall.position.set(0, 1.6, -0.32);
    wall.receiveShadow = true;
    scene.add(wall);

    const floorGeo = new THREE.PlaneGeometry(6.5, 4.5);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, 0, 1.4);
    floor.receiveShadow = true;
    scene.add(floor);

    const camera = new THREE.PerspectiveCamera(
      38,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      0.08,
      20,
    );
    camera.position.set(0, 1.08, 3.35);
    camera.lookAt(0, 1.02, 0);

    const disposables: Array<{ dispose: () => void }> = [wallMat, floorMat, wallGeo, floorGeo];
    const paperTex = createPaperEdgeTexture();
    const paperMat = new THREE.MeshStandardMaterial({ map: paperTex, roughness: 0.92 });
    const ribbonMat = new THREE.MeshStandardMaterial({ color: '#b45a2b', roughness: 0.65 });
    const insidePageMat = new THREE.MeshStandardMaterial({ color: '#f2eadc', roughness: 0.9 });
    disposables.push(paperTex, paperMat, ribbonMat, insidePageMat);

    let cancelled = false;

    // Load real CC0 Poly Haven wooden bookcase GLTF (shared across page switches)
    void loadBookcaseModel()
      .then((template) => {
        if (cancelled) return;
        const shelfClone = template.clone(true);
        shelfClone.traverse((node) => {
          if (node instanceof THREE.Mesh) {
            node.castShadow = true;
            node.receiveShadow = true;
            if (shelfStyle === 'metal') {
              const metalMat = new THREE.MeshStandardMaterial({
                color: '#34363a',
                metalness: 0.68,
                roughness: 0.36,
              });
              node.material = metalMat;
              disposables.push(metalMat);
            } else if (shelfStyle === 'minimal') {
              const minMat = new THREE.MeshStandardMaterial({
                color: '#3b352f',
                metalness: 0.04,
                roughness: 0.85,
              });
              node.material = minMat;
              disposables.push(minMat);
            }
          }
        });
        scene.add(shelfClone);
        setModelNote(null);
      })
      .catch(() => {
        if (cancelled) return;
        // Honest fallback shelf planks only if GLTF failed to load
        setModelNote('Could not load the wooden bookshelf file — showing simple shelves.');
        const fallbackMat = new THREE.MeshStandardMaterial({ color: '#5a3d27', roughness: 0.82 });
        const plankGeo = new THREE.BoxGeometry(1.34, 0.028, 0.38);
        const inst = new THREE.InstancedMesh(plankGeo, fallbackMat, SHELF_BAYS.length);
        const dummy = new THREE.Object3D();
        SHELF_BAYS.forEach((b, i) => {
          dummy.position.set(0, b.y - 0.014, 0);
          dummy.updateMatrix();
          inst.setMatrixAt(i, dummy.matrix);
        });
        inst.receiveShadow = true;
        scene.add(inst);
        disposables.push(fallbackMat, plankGeo);
      });

    // Build real-feeling 3D book groups with hinged front cover, back cover, spine, page block, and bookmark ribbon
    const records: BookRecord[] = [];
    const pickables: THREE.Mesh[] = [];
    const tempCoverUrls: string[] = [];
    const texLoader = new THREE.TextureLoader();

    // Place books left-to-right across the 6 bays with realistic thickness, size, lean, and uneven gaps
    let bayIdx = 0;
    let cursorX = INNER_LEFT_X + 0.015;

    for (let idx = 0; idx < visibleItems.length; idx++) {
      const item = visibleItems[idx];
      const seed = hashSeed(item.id);
      const prog = progressMap.get(item.progressKey);
      const isStarted = Boolean(prog && prog.percent > 0.01 && !prog.finished);

      // Thickness scales naturally with page count (meters)
      const thickness = THREE.MathUtils.clamp(
        0.020 + Math.log10(Math.max(4, item.pageCount)) * 0.022,
        0.022,
        0.072,
      );

      // Size varies by cover shape & type so manga, comic issues, and novels look different
      const aspect = THREE.MathUtils.clamp(item.coverAspectRatio ?? (item.isManga ? 0.68 : 0.66), 0.56, 0.82);
      const rawH = item.isManga ? 0.19 : item.format === 'pdf' ? 0.24 : item.format === 'epub' ? 0.21 : 0.225;
      const bay = SHELF_BAYS[Math.min(bayIdx, SHELF_BAYS.length - 1)];
      const height = Math.min(bay.maxH - 0.025, rawH + (seed - 0.5) * 0.016);
      const depth = Math.min(0.24, Math.max(0.14, height * aspect));

      // Slight organic lean on occasional books
      const leanAngle = seed > 0.78 ? -0.055 * (seed - 0.6) * 2.5 : 0;
      const leanExtra = Math.abs(Math.sin(leanAngle)) * height;
      const gap = 0.008 + seed * 0.014;

      if (cursorX + thickness + leanExtra > INNER_RIGHT_X && bayIdx < SHELF_BAYS.length - 1) {
        bayIdx++;
        cursorX = INNER_LEFT_X + 0.015;
      }
      const activeBay = SHELF_BAYS[Math.min(bayIdx, SHELF_BAYS.length - 1)];
      const x = cursorX + thickness / 2 + leanExtra * 0.4;
      const y = activeBay.y + height / 2;
      const z = 0.03 + (seed - 0.5) * 0.035; // slightly uneven pull-in depth
      cursorX += thickness + leanExtra + gap;

      const group = new THREE.Group();
      group.position.set(x, y, z);
      group.rotation.z = leanAngle;

      const boardT = 0.0038;
      const coverOverhang = 0.004;
      const innerT = Math.max(0.012, thickness - boardT * 2);
      const innerH = height - coverOverhang * 2;
      const innerD = depth - coverOverhang;

      // Inner recessed page block
      const blockGeo = new THREE.BoxGeometry(innerT, innerH, innerD);
      const blockMesh = new THREE.Mesh(blockGeo, paperMat);
      blockMesh.position.set(0, 0, -coverOverhang / 2);
      blockMesh.castShadow = true;
      blockMesh.receiveShadow = true;
      group.add(blockMesh);
      disposables.push(blockGeo);

      // Spine facing +Z camera
      const spineTex = createSpineTexture(item, spineStyle);
      const spineMat = new THREE.MeshStandardMaterial({
        map: spineTex,
        roughness: spineStyle === 'textured' ? 0.85 : 0.62,
      });
      const spineGeo = new THREE.BoxGeometry(thickness, height, boardT + 0.002);
      const spineMesh = new THREE.Mesh(spineGeo, spineMat);
      spineMesh.position.set(0, 0, depth / 2 - boardT / 2);
      spineMesh.castShadow = true;
      spineMesh.receiveShadow = true;
      group.add(spineMesh);
      disposables.push(spineTex, spineMat, spineGeo);

      // Back cover board (-X side)
      const backTex = createBackCoverTexture(item, prog);
      const backMat = new THREE.MeshStandardMaterial({ map: backTex, roughness: 0.72 });
      const backBoardGeo = new THREE.BoxGeometry(boardT, height, depth);
      const backBoard = new THREE.Mesh(backBoardGeo, [
        insidePageMat,
        backMat,
        spineMat,
        spineMat,
        spineMat,
        spineMat,
      ]);
      backBoard.position.set(-thickness / 2 + boardT / 2, 0, 0);
      backBoard.castShadow = true;
      backBoard.receiveShadow = true;
      group.add(backBoard);
      disposables.push(backTex, backMat, backBoardGeo);

      // Hinged front cover pivoted at spine edge (+X, +Z) so it OPENS like a real book!
      const frontPivot = new THREE.Group();
      frontPivot.position.set(thickness / 2 - boardT / 2, 0, depth / 2);
      const frontMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(item.spineColor || '#5c4033'),
        roughness: 0.62,
      });
      const frontBoardGeo = new THREE.BoxGeometry(boardT, height, depth);
      const frontBoard = new THREE.Mesh(frontBoardGeo, [
        frontMat,
        insidePageMat,
        spineMat,
        spineMat,
        spineMat,
        spineMat,
      ]);
      frontBoard.position.set(0, 0, -depth / 2);
      frontBoard.castShadow = true;
      frontBoard.receiveShadow = true;
      frontPivot.add(frontBoard);
      group.add(frontPivot);
      disposables.push(frontMat, frontBoardGeo);

      // Bookmark ribbon on started books
      if (isStarted) {
        const ribGeo = new THREE.BoxGeometry(0.008, 0.042, 0.002);
        const rib = new THREE.Mesh(ribGeo, ribbonMat);
        rib.position.set(0, -height / 2 + 0.005, depth / 2 + 0.002);
        rib.rotation.x = 0.25;
        group.add(rib);
        disposables.push(ribGeo);
      }

      // Invisible hit box for crisp pointer picking & drag-to-rearrange
      const hitGeo = new THREE.BoxGeometry(thickness + 0.012, height + 0.01, depth + 0.01);
      const hitMat = new THREE.MeshBasicMaterial({ visible: false });
      const hitMesh = new THREE.Mesh(hitGeo, hitMat);
      hitMesh.userData.itemId = item.id;
      group.add(hitMesh);
      pickables.push(hitMesh);
      disposables.push(hitGeo, hitMat);

      scene.add(group);
      records.push({
        item,
        group,
        frontPivot,
        homePos: new THREE.Vector3(x, y, z),
        homeRotZ: leanAngle,
        width: thickness,
        height,
        depth,
        hitMesh,
      });

      // Lazy-load front cover artwork from device storage
      if (item.coverBlobKey) {
        void readFileBlob(item.coverBlobKey).then((blob) => {
          if (cancelled || !blob) return;
          const url = URL.createObjectURL(blob);
          tempCoverUrls.push(url);
          texLoader.load(url, (tex) => {
            if (cancelled) {
              tex.dispose();
              return;
            }
            tex.colorSpace = THREE.SRGBColorSpace;
            tex.anisotropy = 4;
            frontMat.map = tex;
            frontMat.color.setHex(0xffffff);
            frontMat.needsUpdate = true;
            disposables.push(tex);
          });
        });
      }
    }

    // Raycasting for hover slide-out, tap pull-off/open, and drag-to-rearrange
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let pointerDownId: string | null = null;
    let pointerDownPos = { x: 0, y: 0 };
    let draggedMoved = false;

    const pickAt = (clientX: number, clientY: number): string | null => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(pickables, false);
      return hits.length > 0 ? (hits[0].object.userData.itemId as string) : null;
    };

    const onPointerMove = (e: PointerEvent) => {
      if (pointerDownId && !stateRef.current.selectedId) {
        if (Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y) > 10) {
          draggedMoved = true;
          stateRef.current.dragId = pointerDownId;
          renderer.domElement.style.cursor = 'grabbing';
        }
        return;
      }
      if (stateRef.current.selectedId) return;
      const id = pickAt(e.clientX, e.clientY);
      stateRef.current.hoveredId = id;
      renderer.domElement.style.cursor = id ? 'grab' : 'default';
    };

    const onPointerDown = (e: PointerEvent) => {
      if (stateRef.current.selectedId) return;
      const id = pickAt(e.clientX, e.clientY);
      pointerDownId = id;
      pointerDownPos = { x: e.clientX, y: e.clientY };
      draggedMoved = false;
    };

    const onPointerUp = (e: PointerEvent) => {
      const targetId = pickAt(e.clientX, e.clientY);
      if (pointerDownId && draggedMoved && targetId && targetId !== pointerDownId) {
        onReorder(pointerDownId, targetId);
        pointerDownId = null;
        stateRef.current.dragId = null;
        renderer.domElement.style.cursor = 'grab';
        return;
      }
      pointerDownId = null;
      stateRef.current.dragId = null;

      if (draggedMoved) return;

      if (!targetId) {
        if (stateRef.current.selectedId) {
          setSelectedId(null);
          setShowBack(false);
        }
        return;
      }
      if (targetId === stateRef.current.selectedId) {
        setShowBack((prev) => !prev);
      } else {
        setSelectedId(targetId);
        setShowBack(false);
      }
    };

    const onPointerLeave = () => {
      stateRef.current.hoveredId = null;
    };

    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('pointerleave', onPointerLeave);

    let resizeRaf = 0;
    const ro = new ResizeObserver(() => {
      if (!container || cancelled) return;
      cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => {
        if (!container || cancelled) return;
        const w = Math.max(1, container.clientWidth);
        const h = Math.max(1, container.clientHeight);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      });
    });
    ro.observe(container);

    // Animation loop + frame-rate check for honest 2D fallback
    let rafId = 0;
    let frameCount = 0;
    let windowStart = performance.now();
    let slowWindows = 0;
    const showcasePos = new THREE.Vector3(0, 1.08, 2.25);
    const tmpPos = new THREE.Vector3();
    const tmpScale = new THREE.Vector3();

    const animate = () => {
      if (cancelled) return;
      rafId = requestAnimationFrame(animate);

      const { selectedId: selId, showBack: back, openingId: opId, hoveredId, reduceMotion } =
        stateRef.current;
      const lerp = reduceMotion ? 1 : 0.16;

      for (const rec of records) {
        const isSel = rec.item.id === selId;
        const isOpening = rec.item.id === opId;
        const isHover = !selId && rec.item.id === hoveredId;

        if (isOpening) {
          tmpPos.set(0, 1.08, 2.65);
          tmpScale.set(2.4, 2.4, 2.4);
          rec.group.position.lerp(tmpPos, 0.14);
          rec.group.scale.lerp(tmpScale, 0.14);
          rec.group.rotation.y += (-Math.PI / 2 - rec.group.rotation.y) * 0.2;
          rec.group.rotation.z += (0 - rec.group.rotation.z) * 0.2;
          // Swing the hinged front cover open like a real book
          rec.frontPivot.rotation.y += (Math.PI * 0.78 - rec.frontPivot.rotation.y) * 0.16;
        } else if (isSel) {
          tmpPos.copy(showcasePos);
          tmpScale.set(2.2, 2.2, 2.2);
          const rotY = back ? Math.PI / 2 : -Math.PI / 2;
          rec.group.position.lerp(tmpPos, lerp);
          rec.group.scale.lerp(tmpScale, lerp);
          rec.group.rotation.y += (rotY - rec.group.rotation.y) * lerp;
          rec.group.rotation.z += (0 - rec.group.rotation.z) * lerp;
          rec.frontPivot.rotation.y += (0 - rec.frontPivot.rotation.y) * lerp;
        } else {
          tmpPos.copy(rec.homePos);
          if (isHover) {
            tmpPos.z += 0.08;
            tmpPos.y += 0.01;
          }
          tmpScale.set(1, 1, 1);
          rec.group.position.lerp(tmpPos, lerp);
          rec.group.scale.lerp(tmpScale, lerp);
          rec.group.rotation.y += (0 - rec.group.rotation.y) * lerp;
          rec.group.rotation.z += ((isHover ? 0 : rec.homeRotZ) - rec.group.rotation.z) * lerp;
          rec.frontPivot.rotation.y += (0 - rec.frontPivot.rotation.y) * lerp;
        }
      }

      renderer.render(scene, camera);

      frameCount++;
      const now = performance.now();
      if (now - windowStart >= 2000) {
        const fps = (frameCount * 1000) / (now - windowStart);
        frameCount = 0;
        windowStart = now;
        if (fps < 14 && document.visibilityState === 'visible') {
          slowWindows++;
          if (slowWindows >= 2) {
            cancelled = true;
            onFallbackTo2D(
              `3D shelf ran slowly (${Math.round(fps)} frames/sec), so Deckle switched to the fast 2D view.`,
            );
          }
        } else {
          slowWindows = 0;
        }
      }
    };

    animate();

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      cancelAnimationFrame(resizeRaf);
      ro.disconnect();
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      for (const u of tempCoverUrls) URL.revokeObjectURL(u);
      for (const d of disposables) d.dispose();
      renderer.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleItems, shelfStyle, spineStyle, progressMap, onFallbackTo2D]);

  const selProg = selectedItem ? progressMap.get(selectedItem.progressKey) : undefined;

  return (
    <div className="shelf3d-wrap">
      <div ref={containerRef} style={{ width: '100%', height: '100%' }} />

      {modelNote && (
        <div
          className="notice-box warn"
          style={{ position: 'absolute', top: 12, left: 12, right: 12, zIndex: 6 }}
        >
          {modelNote}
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
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => triggerOpenBook(selectedItem)}
              >
                <BookOpen size={15} /> Open
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => setShowBack((b) => !b)}
              >
                <RotateCw size={15} /> {showBack ? 'Show front' : 'Turn over'}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => onDetails(selectedItem)}
              >
                <Info size={15} /> Book info
              </button>
              <select
                className="select"
                aria-label="Move to group"
                value={selectedItem.section}
                onChange={(e) => onMoveSection(selectedItem, e.target.value as LibrarySection)}
                style={{ width: 'auto', minWidth: 150, minHeight: 36 }}
              >
                <option value="comics">Move to Comics</option>
                <option value="books">Move to Books</option>
                <option value="documents">Move to Documents</option>
                <option value="needs_review">Move to Not sure</option>
              </select>
            </div>
          </div>
        </div>
      )}

      {!selectedItem && (
        <div className="shelf3d-hud">
          <span className="shelf3d-pill">
            Tap a book to pull it out · Drag a book onto another to swap places
          </span>
          {totalShelfPages > 1 && (
            <div className="shelf3d-pill">
              <button
                type="button"
                className="icon-btn"
                style={{ width: 28, height: 28 }}
                disabled={clampedPage === 0}
                onClick={() => setShelfPage((p) => Math.max(0, p - 1))}
                aria-label="Previous bookcase"
              >
                <ChevronLeft size={16} />
              </button>
              <span>
                Case {clampedPage + 1} of {totalShelfPages}
              </span>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 28, height: 28 }}
                disabled={clampedPage >= totalShelfPages - 1}
                onClick={() => setShelfPage((p) => Math.min(totalShelfPages - 1, p + 1))}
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
