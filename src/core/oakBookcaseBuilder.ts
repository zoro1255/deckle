import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { DisposableTracker } from './shelfRoomBuilder';

export interface CompartmentSpec {
  index: number;
  row: number; // 0 = top, 1 = middle, 2 = bottom
  col: number; // 0 = wide left, 1 = narrow right
  minX: number; // inner left face in bookcase local space (m)
  maxX: number; // inner right face in bookcase local space (m)
  floorY: number; // exact top surface of shelf plank (m)
  innerHeight: number; // clearance to underside of plank above (m)
  backZ: number; // front face of plank back panel (m)
  frontZ: number; // front lip of shelf (m)
  plateY: number; // center Y of front-edge shelf label plate (below books)
  plateW: number; // width of label plate on front lip
}

export interface BuiltBookcase {
  root: THREE.Group;
  width: number;
  height: number;
  depth: number;
  compartments: CompartmentSpec[];
  woodMeshes: THREE.Mesh[];
  usedCustomGlb: boolean;
}

export const CUSTOM_BOOKCASE_GLB_URL = '/models/reader-bookshelf.glb';
const HAS_CUSTOM_BOOKCASE_GLB =
  typeof __HAS_CUSTOM_BOOKCASE_GLB__ !== 'undefined' && __HAS_CUSTOM_BOOKCASE_GLB__;

/**
 * Exact shared oak bookcase proportions inspired by the uploaded 3x2 warm oak reference:
 * light warm oak (#B7804A), thick outer frame, vertical plank back panel, low base plinth,
 * 3 rows and 2 columns (wide left ~64%, narrow right ~36%).
 */
export const OAK_CASE_WIDTH = 1.38;
export const OAK_CASE_HEIGHT = 1.94;
export const OAK_CASE_DEPTH = 0.36;
const FRAME_T = 0.044;
const PLINTH_H = 0.095;
const SHELF_T = 0.032;
const DIVIDER_T = 0.034;
const BACK_T = 0.020;

export function getMeasuredOakCompartments(): CompartmentSpec[] {
  const innerLeft = -OAK_CASE_WIDTH / 2 + FRAME_T;
  const innerRight = OAK_CASE_WIDTH / 2 - FRAME_T;
  const usableW = innerRight - innerLeft - DIVIDER_T;
  const leftW = usableW * 0.64;
  const divX = innerLeft + leftW + DIVIDER_T / 2;

  const bottomFloorY = PLINTH_H + SHELF_T;
  const topCeilingY = OAK_CASE_HEIGHT - FRAME_T;
  const usableH = topCeilingY - bottomFloorY - SHELF_T * 2;
  const rowH = usableH / 3;

  const row0Floor = bottomFloorY + rowH * 2 + SHELF_T * 2;
  const row1Floor = bottomFloorY + rowH + SHELF_T;
  const row2Floor = bottomFloorY;

  const backZ = -OAK_CASE_DEPTH / 2 + BACK_T;
  const frontZ = OAK_CASE_DEPTH / 2;

  const rows = [
    { row: 0, floorY: row0Floor },
    { row: 1, floorY: row1Floor },
    { row: 2, floorY: row2Floor },
  ];

  const comps: CompartmentSpec[] = [];
  let idx = 0;
  for (const r of rows) {
    const leftMinX = innerLeft;
    const leftMaxX = divX - DIVIDER_T / 2;
    comps.push({
      index: idx++,
      row: r.row,
      col: 0,
      minX: leftMinX,
      maxX: leftMaxX,
      floorY: r.floorY,
      innerHeight: rowH,
      backZ,
      frontZ,
      plateY: r.floorY - SHELF_T / 2,
      plateW: Math.min(0.50, (leftMaxX - leftMinX) * 0.68),
    });

    const rightMinX = divX + DIVIDER_T / 2;
    const rightMaxX = innerRight;
    comps.push({
      index: idx++,
      row: r.row,
      col: 1,
      minX: rightMinX,
      maxX: rightMaxX,
      floorY: r.floorY,
      innerHeight: rowH,
      backZ,
      frontZ,
      plateY: r.floorY - SHELF_T / 2,
      plateW: Math.min(0.32, (rightMaxX - rightMinX) * 0.78),
    });
  }
  return comps;
}

/**
 * Generates crisp warm light oak PBR textures (diffuse, roughness, subtle bump) with
 * vertical plank seams and gentle baked ambient-occlusion shading at joints.
 */
function createOakTextures(
  tracker: DisposableTracker,
  verticalPlanks: boolean,
  maxAnisotropy: number,
) {
  const size = 512;
  const diffCanvas = document.createElement('canvas');
  diffCanvas.width = size;
  diffCanvas.height = size;
  const dCtx = diffCanvas.getContext('2d')!;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d')!;

  // Light warm oak base matching #B7804A reference
  dCtx.fillStyle = '#bc8a57';
  dCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#b4b4b4'; // ~0.7 roughness satin oak
  rCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  if (verticalPlanks) {
    const plankCount = 8;
    const pw = size / plankCount;
    for (let p = 0; p < plankCount; p++) {
      const shade = ((p * 37) % 19) - 9;
      dCtx.fillStyle = `rgb(${180 + shade}, ${128 + shade * 0.75}, ${78 + shade * 0.5})`;
      dCtx.fillRect(p * pw, 0, pw, size);

      // Grain streaks along Y
      for (let i = 0; i < 36; i++) {
        const gx = p * pw + ((i * 29 + p * 17) % pw);
        const alpha = 0.04 + ((i * 11) % 7) * 0.012;
        dCtx.strokeStyle = i % 2 === 0 ? `rgba(110, 68, 34, ${alpha})` : `rgba(222, 184, 140, ${alpha})`;
        dCtx.lineWidth = 1 + (i % 3);
        dCtx.beginPath();
        dCtx.moveTo(gx, 0);
        dCtx.bezierCurveTo(
          gx + Math.sin(i + p) * 6,
          size * 0.33,
          gx - Math.cos(i * 0.7) * 5,
          size * 0.66,
          gx,
          size,
        );
        dCtx.stroke();

        bCtx.strokeStyle = `rgba(105,105,105,${alpha * 2})`;
        bCtx.beginPath();
        bCtx.moveTo(gx, 0);
        bCtx.lineTo(gx, size);
        bCtx.stroke();
      }

      // Plank V-groove seam
      dCtx.fillStyle = 'rgba(72, 42, 20, 0.58)';
      dCtx.fillRect(p * pw, 0, 2.5, size);
      dCtx.fillStyle = 'rgba(235, 200, 158, 0.22)';
      dCtx.fillRect(p * pw + 2.5, 0, 1.5, size);
      bCtx.fillStyle = '#202020';
      bCtx.fillRect(p * pw, 0, 3, size);
      rCtx.fillStyle = '#dfdfdf';
      rCtx.fillRect(p * pw, 0, 3, size);
    }

    // Subtle baked AO along top/bottom shelf joints
    const topAo = dCtx.createLinearGradient(0, 0, 0, 48);
    topAo.addColorStop(0, 'rgba(62, 38, 18, 0.34)');
    topAo.addColorStop(1, 'rgba(62, 38, 18, 0)');
    dCtx.fillStyle = topAo;
    dCtx.fillRect(0, 0, size, 48);

    const botAo = dCtx.createLinearGradient(0, size - 36, 0, size);
    botAo.addColorStop(0, 'rgba(62, 38, 18, 0)');
    botAo.addColorStop(1, 'rgba(62, 38, 18, 0.22)');
    dCtx.fillStyle = botAo;
    dCtx.fillRect(0, size - 36, size, 36);
  } else {
    // Smooth oak frame & shelf grain along X with gentle worn whitewash highlights like reference edges
    for (let i = 0; i < 110; i++) {
      const gy = (i * 4.7) % size;
      const alpha = 0.05 + (i % 6) * 0.014;
      dCtx.strokeStyle = i % 3 === 0 ? `rgba(228, 198, 165, ${alpha})` : `rgba(122, 76, 38, ${alpha})`;
      dCtx.lineWidth = 1.5 + (i % 3);
      dCtx.beginPath();
      dCtx.moveTo(0, gy);
      dCtx.bezierCurveTo(
        size * 0.3,
        gy + Math.sin(i * 0.8) * 5,
        size * 0.7,
        gy - Math.cos(i * 0.6) * 4,
        size,
        gy,
      );
      dCtx.stroke();

      rCtx.strokeStyle = i % 2 === 0 ? 'rgba(155,155,155,0.28)' : 'rgba(205,205,205,0.28)';
      rCtx.beginPath();
      rCtx.moveTo(0, gy);
      rCtx.lineTo(size, gy);
      rCtx.stroke();

      bCtx.strokeStyle = i % 2 === 0 ? 'rgba(145,145,145,0.22)' : 'rgba(105,105,105,0.22)';
      bCtx.beginPath();
      bCtx.moveTo(0, gy);
      bCtx.lineTo(size, gy);
      bCtx.stroke();
    }
    // Slight brushed pale tint along very edges
    const edgeGradL = dCtx.createLinearGradient(0, 0, 32, 0);
    edgeGradL.addColorStop(0, 'rgba(226, 214, 200, 0.25)');
    edgeGradL.addColorStop(1, 'rgba(226, 214, 200, 0)');
    dCtx.fillStyle = edgeGradL;
    dCtx.fillRect(0, 0, 32, size);
    const edgeGradR = dCtx.createLinearGradient(size - 32, 0, size, 0);
    edgeGradR.addColorStop(0, 'rgba(226, 214, 200, 0)');
    edgeGradR.addColorStop(1, 'rgba(226, 214, 200, 0.25)');
    dCtx.fillStyle = edgeGradR;
    dCtx.fillRect(size - 32, 0, 32, size);
  }

  const map = tracker.track(new THREE.CanvasTexture(diffCanvas));
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = maxAnisotropy;

  const roughnessMap = tracker.track(new THREE.CanvasTexture(roughCanvas));
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.anisotropy = maxAnisotropy;

  const bumpMap = tracker.track(new THREE.CanvasTexture(bumpCanvas));
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.anisotropy = maxAnisotropy;

  return { map, roughnessMap, bumpMap };
}

/**
 * Soft radial-rect contact ambient occlusion texture baked onto shelf corners & base plinth.
 */
function createCornerAoTexture(tracker: DisposableTracker): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 128);
  const grad = ctx.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0, 'rgba(42, 26, 12, 0.42)');
  grad.addColorStop(0.28, 'rgba(42, 26, 12, 0.14)');
  grad.addColorStop(1, 'rgba(42, 26, 12, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 128);
  const tex = tracker.track(new THREE.CanvasTexture(c));
  return tex;
}

export function buildProceduralOakBookcase(
  tracker: DisposableTracker,
  maxAnisotropy = 4,
): BuiltBookcase {
  const root = new THREE.Group();
  root.name = 'deckle-oak-bookcase';

  const frameMaps = createOakTextures(tracker, false, maxAnisotropy);
  const backMaps = createOakTextures(tracker, true, maxAnisotropy);
  const aoTex = createCornerAoTexture(tracker);

  const frameMat = tracker.track(
    new THREE.MeshStandardMaterial({
      map: frameMaps.map,
      roughnessMap: frameMaps.roughnessMap,
      bumpMap: frameMaps.bumpMap,
      bumpScale: 0.004,
      roughness: 0.72,
      metalness: 0.04,
    }),
  );

  const backMat = tracker.track(
    new THREE.MeshStandardMaterial({
      map: backMaps.map,
      roughnessMap: backMaps.roughnessMap,
      bumpMap: backMaps.bumpMap,
      bumpScale: 0.006,
      roughness: 0.80,
      metalness: 0.02,
    }),
  );

  const innerWallMat = tracker.track(
    new THREE.MeshStandardMaterial({
      map: frameMaps.map,
      roughnessMap: frameMaps.roughnessMap,
      color: new THREE.Color('#efe4d6'), // slightly cooler/sun-faded inner sides matching ref
      roughness: 0.78,
      metalness: 0.02,
    }),
  );

  const plinthMat = tracker.track(
    new THREE.MeshStandardMaterial({
      map: frameMaps.map,
      color: new THREE.Color('#d2b08f'),
      roughness: 0.82,
    }),
  );

  const woodMeshes: THREE.Mesh[] = [];
  const addBox = (
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    mat: THREE.Material | THREE.Material[] = frameMat,
  ) => {
    const geo = tracker.track(new THREE.BoxGeometry(w, h, d));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    root.add(mesh);
    woodMeshes.push(mesh);
    return mesh;
  };

  // Base plinth (low recessed oak kickplate matching reference)
  addBox(OAK_CASE_WIDTH - 0.04, PLINTH_H, OAK_CASE_DEPTH - 0.04, 0, PLINTH_H / 2, -0.01, plinthMat);

  // Thick outer sides (inner faces get subtle light-faded oak)
  const sideH = OAK_CASE_HEIGHT - PLINTH_H;
  const sideY = PLINTH_H + sideH / 2;
  addBox(FRAME_T, sideH, OAK_CASE_DEPTH, -OAK_CASE_WIDTH / 2 + FRAME_T / 2, sideY, 0, [
    innerWallMat,
    frameMat,
    frameMat,
    frameMat,
    frameMat,
    frameMat,
  ]);
  addBox(FRAME_T, sideH, OAK_CASE_DEPTH, OAK_CASE_WIDTH / 2 - FRAME_T / 2, sideY, 0, [
    frameMat,
    innerWallMat,
    frameMat,
    frameMat,
    frameMat,
    frameMat,
  ]);

  // Top & bottom rails (slightly overhanging rounded-feel lip on top)
  addBox(OAK_CASE_WIDTH + 0.012, FRAME_T, OAK_CASE_DEPTH + 0.012, 0, OAK_CASE_HEIGHT - FRAME_T / 2, 0.004, frameMat);
  addBox(OAK_CASE_WIDTH - FRAME_T * 2, SHELF_T, OAK_CASE_DEPTH, 0, PLINTH_H + SHELF_T / 2, 0, frameMat);

  const comps = getMeasuredOakCompartments();
  const row1Floor = comps[2].floorY;
  const row0Floor = comps[0].floorY;
  const shelfW = OAK_CASE_WIDTH - FRAME_T * 2;
  const innerDepth = OAK_CASE_DEPTH - BACK_T;
  const innerZ = BACK_T / 2;

  // Two interior horizontal shelves (row dividers)
  addBox(shelfW, SHELF_T, innerDepth, 0, row1Floor - SHELF_T / 2, innerZ, frameMat);
  addBox(shelfW, SHELF_T, innerDepth, 0, row0Floor - SHELF_T / 2, innerZ, frameMat);

  // Vertical column divider (wide left column ~64%, narrow right column ~36%)
  const divX = (comps[0].maxX + comps[1].minX) / 2;
  const divH = OAK_CASE_HEIGHT - FRAME_T - (PLINTH_H + SHELF_T);
  addBox(DIVIDER_T, divH, innerDepth, divX, PLINTH_H + SHELF_T + divH / 2, innerZ, [
    innerWallMat,
    innerWallMat,
    frameMat,
    frameMat,
    frameMat,
    frameMat,
  ]);

  // Vertical plank back panel
  addBox(
    OAK_CASE_WIDTH - FRAME_T * 1.4,
    OAK_CASE_HEIGHT - PLINTH_H - FRAME_T * 0.4,
    BACK_T,
    0,
    PLINTH_H + (OAK_CASE_HEIGHT - PLINTH_H - FRAME_T * 0.4) / 2,
    -OAK_CASE_DEPTH / 2 + BACK_T / 2,
    backMat,
  );

  // Baked static contact AO strips along top inner rear edge AND bottom shelf lip of each compartment
  const aoMat = tracker.track(
    new THREE.MeshBasicMaterial({
      map: aoTex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
  );
  for (const c of comps) {
    const cw = c.maxX - c.minX;
    const stripGeo = tracker.track(new THREE.PlaneGeometry(cw, 0.095));
    const strip = new THREE.Mesh(stripGeo, aoMat);
    strip.position.set((c.minX + c.maxX) / 2, c.floorY + c.innerHeight - 0.047, c.backZ + 0.002);
    root.add(strip);

    // Subtle horizontal AO shadow on the oak plank along the back wall crease
    const floorStripGeo = tracker.track(new THREE.PlaneGeometry(cw, 0.08));
    const floorStrip = new THREE.Mesh(floorStripGeo, aoMat);
    floorStrip.rotation.x = -Math.PI / 2;
    floorStrip.position.set((c.minX + c.maxX) / 2, c.floorY + 0.0012, c.backZ + 0.04);
    root.add(floorStrip);
  }

  // Soft floor contact shadow directly beneath the bookcase plinth
  const baseAoCanvas = document.createElement('canvas');
  baseAoCanvas.width = 256;
  baseAoCanvas.height = 128;
  const bCtx = baseAoCanvas.getContext('2d')!;
  const bGrad = bCtx.createRadialGradient(128, 64, 18, 128, 64, 124);
  bGrad.addColorStop(0, 'rgba(20, 14, 8, 0.52)');
  bGrad.addColorStop(0.65, 'rgba(20, 14, 8, 0.24)');
  bGrad.addColorStop(1, 'rgba(20, 14, 8, 0)');
  bCtx.fillStyle = bGrad;
  bCtx.fillRect(0, 0, 256, 128);
  const baseAoTex = tracker.track(new THREE.CanvasTexture(baseAoCanvas));
  const baseAoMesh = new THREE.Mesh(
    tracker.track(new THREE.PlaneGeometry(OAK_CASE_WIDTH + 0.34, OAK_CASE_DEPTH + 0.34)),
    tracker.track(new THREE.MeshBasicMaterial({ map: baseAoTex, transparent: true, depthWrite: false })),
  );
  baseAoMesh.rotation.x = -Math.PI / 2;
  baseAoMesh.position.set(0, 0.0025, 0.02);
  root.add(baseAoMesh);

  return {
    root,
    width: OAK_CASE_WIDTH,
    height: OAK_CASE_HEIGHT,
    depth: OAK_CASE_DEPTH,
    compartments: comps,
    woodMeshes,
    usedCustomGlb: false,
  };
}

/**
 * Loads `public/models/reader-bookshelf.glb` ONLY when compiled into `public/models/`.
 * Avoids any failed network request when the custom GLB file is absent.
 */
export async function loadOrBuildReaderBookcase(
  tracker: DisposableTracker,
  maxAnisotropy = 4,
): Promise<BuiltBookcase> {
  if (!HAS_CUSTOM_BOOKCASE_GLB) {
    return buildProceduralOakBookcase(tracker, maxAnisotropy);
  }
  try {
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(CUSTOM_BOOKCASE_GLB_URL);
    const root = gltf.scene;
    root.name = 'reader-bookshelf-custom';
    const box = new THREE.Box3().setFromObject(root);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    const scale = OAK_CASE_HEIGHT / Math.max(0.01, size.y);
    root.scale.setScalar(scale);
    root.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);

    const woodMeshes: THREE.Mesh[] = [];
    root.traverse((n) => {
      if (n instanceof THREE.Mesh) {
        n.castShadow = true;
        n.receiveShadow = true;
        woodMeshes.push(n);
      }
    });

    const finalBox = new THREE.Box3().setFromObject(root);
    const finalSize = new THREE.Vector3();
    finalBox.getSize(finalSize);

    return {
      root,
      width: finalSize.x,
      height: finalSize.y,
      depth: finalSize.z,
      compartments: getMeasuredOakCompartments(),
      woodMeshes,
      usedCustomGlb: true,
    };
  } catch {
    return buildProceduralOakBookcase(tracker, maxAnisotropy);
  }
}
