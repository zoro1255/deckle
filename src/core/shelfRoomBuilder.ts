import * as THREE from 'three';
import type { EffectiveQuality } from './qualityTier';
import {
  POSTER_SLOTS,
  createDefaultPosterTexture,
  type PosterSlotId,
} from './studyPosters';

export const ROOM_LEFT_WALL_X = -4.95;
export const ROOM_RIGHT_WALL_X = 4.95;
export const ROOM_BACK_WALL_Z = -0.22;
export const ROOM_FRONT_MAX_Z = 5.4;
export const ROOM_CEILING_Y = 3.35;

export interface DisposableTracker {
  track<T extends { dispose: () => void }>(item: T): T;
  disposeAll(): void;
}

export function createDisposableTracker(): DisposableTracker {
  const list: Array<{ dispose: () => void }> = [];
  return {
    track<T extends { dispose: () => void }>(item: T): T {
      list.push(item);
      return item;
    },
    disposeAll() {
      for (const item of list) {
        try {
          item.dispose();
        } catch {
          // Ignore double-dispose
        }
      }
      list.length = 0;
    },
  };
}

export interface DaylightProfile {
  phase: 'morning' | 'day' | 'evening' | 'night';
  skyTop: string;
  skyBottom: string;
  lightColor: number;
  lightIntensity: number;
  lampDefaultOn: boolean;
  stars: boolean;
}

export function getDaylightProfile(hour = new Date().getHours()): DaylightProfile {
  if (hour >= 6 && hour < 9) {
    return {
      phase: 'morning',
      skyTop: '#6c92ba',
      skyBottom: '#f2c9a0',
      lightColor: 0xffdfc0,
      lightIntensity: 2.0,
      lampDefaultOn: false,
      stars: false,
    };
  }
  if (hour >= 9 && hour < 17) {
    return {
      phase: 'day',
      skyTop: '#8db8e0',
      skyBottom: '#e9f1f7',
      lightColor: 0xf7fbff,
      lightIntensity: 2.45,
      lampDefaultOn: false,
      stars: false,
    };
  }
  if (hour >= 17 && hour < 20) {
    return {
      phase: 'evening',
      skyTop: '#2e3f69',
      skyBottom: '#df9d73',
      lightColor: 0xffbe8a,
      lightIntensity: 1.5,
      lampDefaultOn: true,
      stars: false,
    };
  }
  return {
    phase: 'night',
    skyTop: '#0d1629',
    skyBottom: '#1c2f4f',
    lightColor: 0x9ab4de,
    lightIntensity: 0.72,
    lampDefaultOn: true,
    stars: true,
  };
}

/**
 * Generates a bright Scandinavian loft HDR-style environment texture via PMREMGenerator
 * (zero external HDRI files needed, works 100% offline with physically based reflections).
 */
export function createLoftEnvironmentMap(
  renderer: THREE.WebGLRenderer,
  profile: DaylightProfile,
  tracker: DisposableTracker,
): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(profile.phase === 'night' ? '#1c2432' : '#c7baa8');

  // Ceiling skylight bounce (warmer ivory)
  const ceilGeo = new THREE.PlaneGeometry(11, 11);
  const ceilMat = new THREE.MeshBasicMaterial({
    color: profile.phase === 'night' ? '#2c394f' : '#e8dfd2',
  });
  const ceil = new THREE.Mesh(ceilGeo, ceilMat);
  ceil.position.set(0, 4, 0);
  ceil.rotation.x = Math.PI / 2;
  envScene.add(ceil);

  // Bright left arched window panels
  const winGeo = new THREE.PlaneGeometry(4, 5);
  const winMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(profile.skyBottom).multiplyScalar(profile.phase === 'night' ? 0.9 : 2.35),
  });
  const win = new THREE.Mesh(winGeo, winMat);
  win.position.set(-4.5, 1.5, 0.5);
  win.rotation.y = Math.PI / 2;
  envScene.add(win);

  // Warm oak & floor bounce below
  const floorGeo = new THREE.PlaneGeometry(11, 11);
  const floorMat = new THREE.MeshBasicMaterial({ color: '#543c28' });
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.position.set(0, -3, 0);
  floor.rotation.x = -Math.PI / 2;
  envScene.add(floor);

  // Warm lamp accent reflection on right
  const lampGeo = new THREE.SphereGeometry(0.6, 8, 8);
  const lampMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffd38b').multiplyScalar(2.0) });
  const lamp = new THREE.Mesh(lampGeo, lampMat);
  lamp.position.set(4, 0.8, 1.8);
  envScene.add(lamp);

  const rt = pmrem.fromScene(envScene, 0.04);
  ceilGeo.dispose(); ceilMat.dispose();
  winGeo.dispose(); winMat.dispose();
  floorGeo.dispose(); floorMat.dispose();
  lampGeo.dispose(); lampMat.dispose();
  pmrem.dispose();

  return tracker.track(rt.texture);
}

/** Warm aged limewash plaster wall texture (warmer, richer contrast than cool white). */
function createLoftWallTexture(tracker: DisposableTracker, maxAnisotropy: number) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#c8baa6';
  ctx.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 820; i++) {
    const x = (i * 97) % 512;
    const y = (i * 151) % 512;
    const r = 10 + (i % 38);
    ctx.fillStyle = i % 2 === 0 ? 'rgba(248, 238, 222, 0.048)' : 'rgba(98, 82, 62, 0.048)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = tracker.track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3.4, 2.0);
  tex.anisotropy = maxAnisotropy;
  return tex;
}

/** Worn dark mottled herringbone wood floor matching the uploaded loft reference. */
function createHerringboneFloorTextures(tracker: DisposableTracker, maxAnisotropy: number) {
  const size = 512;
  const diff = document.createElement('canvas');
  diff.width = size;
  diff.height = size;
  const d = diff.getContext('2d')!;

  const rough = document.createElement('canvas');
  rough.width = size;
  rough.height = size;
  const r = rough.getContext('2d')!;

  d.fillStyle = '#4f3f2c';
  d.fillRect(0, 0, size, size);
  r.fillStyle = '#c4c4c4';
  r.fillRect(0, 0, size, size);

  const plankW = 64;
  const plankH = 24;
  for (let row = -2; row < size / plankH + 4; row++) {
    for (let col = -2; col < size / plankW + 3; col++) {
      const idx = Math.abs(row * 17 + col * 31);
      const tone = (idx % 23) - 11;
      const diag = (row + col) % 2 === 0;
      const px = col * plankW + (row % 2) * (plankW / 2);
      const py = row * plankH;

      d.save();
      d.translate(px, py);
      d.rotate(diag ? 0.34 : -0.34);
      d.fillStyle = `rgb(${84 + tone}, ${67 + tone * 0.78}, ${46 + tone * 0.55})`;
      d.fillRect(0, 0, plankW - 2, plankH - 2);
      // Subtle distressed scuff highlight
      if (idx % 4 === 0) {
        d.fillStyle = 'rgba(130, 114, 88, 0.25)';
        d.fillRect(6, 4, plankW * 0.5, plankH * 0.45);
      }
      d.strokeStyle = 'rgba(28, 20, 12, 0.6)';
      d.lineWidth = 1.5;
      d.strokeRect(0, 0, plankW - 2, plankH - 2);
      d.restore();

      r.save();
      r.translate(px, py);
      r.rotate(diag ? 0.34 : -0.34);
      const rv = 165 + ((idx * 9) % 55);
      r.fillStyle = `rgb(${rv},${rv},${rv})`;
      r.fillRect(0, 0, plankW - 2, plankH - 2);
      r.restore();
    }
  }

  const map = tracker.track(new THREE.CanvasTexture(diff));
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(5, 4);
  map.anisotropy = maxAnisotropy;

  const roughnessMap = tracker.track(new THREE.CanvasTexture(rough));
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(5, 4);
  roughnessMap.anisotropy = maxAnisotropy;

  return { map, roughnessMap };
}

/** Calm sky canvas matching the device clock. */
function createSkyTexture(tracker: DisposableTracker, profile: DaylightProfile) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 384;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, 384);
  grad.addColorStop(0, profile.skyTop);
  grad.addColorStop(1, profile.skyBottom);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 384);

  if (profile.stars) {
    ctx.fillStyle = 'rgba(244, 240, 230, 0.9)';
    for (let i = 0; i < 42; i++) {
      const sx = (i * 59) % 256;
      const sy = (i * 41) % 240;
      ctx.fillRect(sx, sy, i % 5 === 0 ? 2.4 : 1.3, i % 5 === 0 ? 2.4 : 1.3);
    }
    ctx.fillStyle = '#ede9dd';
    ctx.beginPath();
    ctx.arc(178, 86, 20, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.beginPath();
    ctx.ellipse(90, 120, 48, 13, 0, 0, Math.PI * 2);
    ctx.ellipse(172, 168, 56, 15, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // Calm distant rooftops/horizon silhouette
  ctx.fillStyle = profile.phase === 'night' ? '#0e1726' : '#8ea2ae';
  ctx.beginPath();
  ctx.moveTo(0, 384);
  ctx.lineTo(0, 322);
  ctx.quadraticCurveTo(96, 304, 172, 320);
  ctx.quadraticCurveTo(222, 330, 256, 314);
  ctx.lineTo(256, 384);
  ctx.closePath();
  ctx.fill();

  const tex = tracker.track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Soft volumetric shaft gradient for window light beams. */
function createBeamTexture(tracker: DisposableTracker): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  const gradY = ctx.createLinearGradient(0, 0, 0, 256);
  gradY.addColorStop(0, 'rgba(255, 238, 204, 0.36)');
  gradY.addColorStop(0.55, 'rgba(255, 226, 180, 0.14)');
  gradY.addColorStop(1, 'rgba(255, 226, 180, 0)');
  ctx.fillStyle = gradY;
  ctx.fillRect(0, 0, 128, 256);
  ctx.globalCompositeOperation = 'destination-in';
  const gradX = ctx.createLinearGradient(0, 0, 128, 0);
  gradX.addColorStop(0, 'rgba(0,0,0,0)');
  gradX.addColorStop(0.28, 'rgba(0,0,0,1)');
  gradX.addColorStop(0.72, 'rgba(0,0,0,1)');
  gradX.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = gradX;
  ctx.fillRect(0, 0, 128, 256);
  return tracker.track(new THREE.CanvasTexture(c));
}

function createDustSpriteTexture(tracker: DisposableTracker): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 32;
  c.height = 32;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(16, 16, 1, 16, 16, 15);
  g.addColorStop(0, 'rgba(255, 244, 214, 0.95)');
  g.addColorStop(0.5, 'rgba(255, 234, 190, 0.32)');
  g.addColorStop(1, 'rgba(255, 234, 190, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 32, 32);
  return tracker.track(new THREE.CanvasTexture(c));
}

/** Woven bottle-green & paper editorial rug matching Deckle's palette. */
function createRugTexture(tracker: DisposableTracker, maxAnisotropy: number) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 320;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#1b352a';
  ctx.fillRect(0, 0, 512, 320);
  ctx.strokeStyle = '#ede9dd';
  ctx.lineWidth = 10;
  ctx.strokeRect(20, 20, 472, 280);
  ctx.strokeStyle = '#b7804a';
  ctx.lineWidth = 4;
  ctx.strokeRect(36, 36, 440, 248);
  ctx.strokeStyle = 'rgba(237, 233, 221, 0.14)';
  ctx.lineWidth = 2;
  for (let x = 64; x < 460; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 60);
    ctx.lineTo(x + 32, 160);
    ctx.lineTo(x, 260);
    ctx.lineTo(x - 32, 160);
    ctx.closePath();
    ctx.stroke();
  }
  const tex = tracker.track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function createChessboardTexture(tracker: DisposableTracker, maxAnisotropy: number) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  const sq = 32;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      ctx.fillStyle = (x + y) % 2 === 0 ? '#ede9dd' : '#26332c';
      ctx.fillRect(x * sq, y * sq, sq, sq);
    }
  }
  const tex = tracker.track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function createGlobeTexture(tracker: DisposableTracker, maxAnisotropy: number) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#244b6d';
  ctx.fillRect(0, 0, 256, 128);
  ctx.fillStyle = '#c4a978';
  for (const [x, y, rx, ry] of [
    [52, 42, 22, 16],
    [76, 82, 14, 22],
    [136, 38, 34, 15],
    [132, 74, 16, 22],
    [206, 88, 16, 10],
  ]) {
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0.2, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = tracker.track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

/** Soft radial floor contact shadow decal (cheap baked AO under furniture). */
function createContactShadowTex(tracker: DisposableTracker) {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 8, 64, 64, 62);
  grad.addColorStop(0, 'rgba(18, 14, 10, 0.44)');
  grad.addColorStop(1, 'rgba(18, 14, 10, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  return tracker.track(new THREE.CanvasTexture(c));
}

export interface ReadingRoomHandles {
  root: THREE.Group;
  lampToggleHit: THREE.Mesh;
  lampLight: THREE.PointLight;
  windowLight: THREE.DirectionalLight;
  windowGlowMesh: THREE.Mesh;
  posterHits: THREE.Mesh[];
  setPosterTexture: (slotId: PosterSlotId, tex: THREE.Texture | null) => void;
  setLampOn: (on: boolean) => void;
  isLampOn: () => boolean;
  setWideDecorVisible: (visible: boolean) => void;
  setBookcaseSpan: (spanWidth: number) => void;
  setQualityTier: (tier: EffectiveQuality) => void;
  animateOrrery: (dt: number) => void;
  animateDust: (dt: number) => void;
  profile: DaylightProfile;
}

export function buildReadingRoom(
  scene: THREE.Scene,
  tracker: DisposableTracker,
  maxAnisotropy = 4,
): ReadingRoomHandles {
  const profile = getDaylightProfile();
  const root = new THREE.Group();
  root.name = 'deckle-loft-study';

  const wallTex = createLoftWallTexture(tracker, maxAnisotropy);
  const wallMat = tracker.track(new THREE.MeshStandardMaterial({ map: wallTex, roughness: 0.94 }));
  const trimMat = tracker.track(new THREE.MeshStandardMaterial({ color: '#e2d9c9', roughness: 0.72 }));
  const beamMat = tracker.track(new THREE.MeshStandardMaterial({ color: '#e4dac9', roughness: 0.80 }));
  const ductMat = tracker.track(new THREE.MeshStandardMaterial({ color: '#a6aeb3', metalness: 0.76, roughness: 0.34 }));
  const brassMat = tracker.track(new THREE.MeshStandardMaterial({ color: '#be9147', metalness: 0.86, roughness: 0.26 }));
  const oakDeskMat = tracker.track(new THREE.MeshStandardMaterial({ color: '#9f6c3c', roughness: 0.65 }));
  const leatherMat = tracker.track(new THREE.MeshStandardMaterial({ color: '#61351f', roughness: 0.58, metalness: 0.08 }));
  const floorMaps = createHerringboneFloorTextures(tracker, maxAnisotropy);
  const floorMat = tracker.track(
    new THREE.MeshStandardMaterial({
      map: floorMaps.map,
      roughnessMap: floorMaps.roughnessMap,
      roughness: 0.80,
    }),
  );
  const shadowDecalTex = createContactShadowTex(tracker);
  const shadowDecalMat = tracker.track(
    new THREE.MeshBasicMaterial({ map: shadowDecalTex, transparent: true, depthWrite: false }),
  );

  const addShadowBlob = (parent: THREE.Object3D, w: number, d: number, x: number, z: number) => {
    const m = new THREE.Mesh(tracker.track(new THREE.PlaneGeometry(w, d)), shadowDecalMat);
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, 0.002, z);
    parent.add(m);
  };

  // --- Loft Shell: Back Wall, Side Walls, Floor, Ceiling (never leave bounds!) ---
  const floor = new THREE.Mesh(tracker.track(new THREE.PlaneGeometry(11.4, 7.6)), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, 0, 2.2);
  floor.receiveShadow = true;
  root.add(floor);

  const backWall = new THREE.Mesh(tracker.track(new THREE.PlaneGeometry(11.4, 4.6)), wallMat);
  backWall.position.set(0, 2.3, ROOM_BACK_WALL_Z);
  backWall.receiveShadow = true;
  root.add(backWall);

  // Baseboard molding
  const baseBoard = new THREE.Mesh(tracker.track(new THREE.BoxGeometry(11.4, 0.14, 0.03)), trimMat);
  baseBoard.position.set(0, 0.07, ROOM_BACK_WALL_Z + 0.015);
  root.add(baseBoard);

  // Subtle side walls creating Scandinavian loft enclosure
  const leftWall = new THREE.Mesh(tracker.track(new THREE.PlaneGeometry(7.6, 4.6)), wallMat);
  leftWall.position.set(ROOM_LEFT_WALL_X, 2.3, 2.2);
  leftWall.rotation.y = Math.PI / 2;
  leftWall.receiveShadow = true;
  root.add(leftWall);

  const rightWall = new THREE.Mesh(tracker.track(new THREE.PlaneGeometry(7.6, 4.6)), wallMat);
  rightWall.position.set(ROOM_RIGHT_WALL_X, 2.3, 2.2);
  rightWall.rotation.y = -Math.PI / 2;
  rightWall.receiveShadow = true;
  root.add(rightWall);

  // Ribbed loft ceiling & warm cream structural beams
  const ceiling = new THREE.Mesh(tracker.track(new THREE.PlaneGeometry(11.4, 7.6)), beamMat);
  ceiling.rotation.x = Math.PI / 2;
  ceiling.position.set(0, ROOM_CEILING_Y, 2.2);
  root.add(ceiling);

  for (const bx of [-3.0, 0, 3.0]) {
    const beam = new THREE.Mesh(tracker.track(new THREE.BoxGeometry(0.16, 0.22, 7.6)), beamMat);
    beam.position.set(bx, ROOM_CEILING_Y - 0.13, 2.2);
    root.add(beam);
  }

  // Spiral galvanized metal air duct + rectangular ceiling diffusers
  const duct = new THREE.Mesh(
    tracker.track(new THREE.CylinderGeometry(0.14, 0.14, 9.6, 18)),
    ductMat,
  );
  duct.rotation.z = Math.PI / 2;
  duct.position.set(0, 2.94, 0.72);
  root.add(duct);
  for (const dx of [-1.75, 1.75]) {
    const diff = new THREE.Mesh(tracker.track(new THREE.BoxGeometry(0.32, 0.16, 0.32)), trimMat);
    diff.position.set(dx, 2.82, 0.72);
    root.add(diff);
  }

  // Dynamic flanking groups so 1, 2, or 3 bookcases NEVER overlap window, lamp, desk, or posters
  const leftFlank = new THREE.Group();
  const rightFlank = new THREE.Group();
  root.add(leftFlank, rightFlank);

  // --- Tall Arched Window (left flank, calm device-time sky + GodRays source + light beams) ---
  const skyTex = createSkyTexture(tracker, profile);
  const skyMat = tracker.track(new THREE.MeshBasicMaterial({ map: skyTex }));
  const windowGlowMat = tracker.track(
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(profile.lightColor),
      transparent: true,
      opacity: profile.phase === 'night' ? 0.28 : 0.72,
      depthWrite: false,
    }),
  );
  let windowGlowMesh!: THREE.Mesh;
  const beamGroup = new THREE.Group();
  const beamTex = createBeamTexture(tracker);
  const lightBeamMat = tracker.track(
    new THREE.MeshBasicMaterial({
      map: beamTex,
      color: new THREE.Color(profile.lightColor),
      transparent: true,
      opacity: profile.phase === 'night' ? 0.08 : 0.22,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );

  const addArchedWindow = (wx: number, wy: number, wz: number, w: number, h: number) => {
    const winGroup = new THREE.Group();
    winGroup.position.set(wx, wy, wz);
    const r = w / 2;
    const rectH = h - r;

    const rectGlass = new THREE.Mesh(tracker.track(new THREE.PlaneGeometry(w, rectH)), skyMat);
    rectGlass.position.set(0, -r / 2, 0.005);
    winGroup.add(rectGlass);

    const archGlass = new THREE.Mesh(
      tracker.track(new THREE.CircleGeometry(r, 24, 0, Math.PI)),
      skyMat,
    );
    archGlass.position.set(0, rectH / 2 - r / 2, 0.005);
    winGroup.add(archGlass);

    // Subtle emissive pane used by GodRaysEffect on High quality
    windowGlowMesh = new THREE.Mesh(
      tracker.track(new THREE.PlaneGeometry(w * 0.92, h * 0.88)),
      windowGlowMat,
    );
    windowGlowMesh.position.set(0, -0.02, 0.012);
    winGroup.add(windowGlowMesh);

    const jambGeo = tracker.track(new THREE.BoxGeometry(0.08, h - r * 0.4, 0.11));
    const jL = new THREE.Mesh(jambGeo, trimMat);
    jL.position.set(-w / 2 - 0.04, -r * 0.25, 0.04);
    winGroup.add(jL);
    const jR = new THREE.Mesh(jambGeo, trimMat);
    jR.position.set(w / 2 + 0.04, -r * 0.25, 0.04);
    winGroup.add(jR);

    const archRing = new THREE.Mesh(
      tracker.track(new THREE.TorusGeometry(r + 0.035, 0.045, 8, 28, Math.PI)),
      trimMat,
    );
    archRing.position.set(0, rectH / 2 - r / 2, 0.05);
    winGroup.add(archRing);

    const sill = new THREE.Mesh(tracker.track(new THREE.BoxGeometry(w + 0.26, 0.06, 0.18)), trimMat);
    sill.position.set(0, -h / 2 - 0.02, 0.07);
    winGroup.add(sill);

    const mullV = new THREE.Mesh(tracker.track(new THREE.BoxGeometry(0.035, h - 0.02, 0.05)), trimMat);
    mullV.position.set(0, 0, 0.03);
    winGroup.add(mullV);

    const mullH = new THREE.Mesh(tracker.track(new THREE.BoxGeometry(w, 0.04, 0.05)), trimMat);
    mullH.position.set(0, rectH / 2 - r / 2, 0.03);
    winGroup.add(mullH);

    // Subtle slanted volumetric light shafts spilling from the arched window across the floor
    beamGroup.position.set(wx + 0.32, wy - 0.22, wz + 0.85);
    beamGroup.rotation.set(0.28, 0.22, -0.52);
    for (const [bx, bz, bw, bh] of [
      [-0.12, 0, 0.92, 2.5],
      [0.24, 0.22, 0.72, 2.3],
    ]) {
      const shaft = new THREE.Mesh(tracker.track(new THREE.PlaneGeometry(bw, bh)), lightBeamMat);
      shaft.position.set(bx, 0, bz);
      beamGroup.add(shaft);
    }
    leftFlank.add(beamGroup);

    leftFlank.add(winGroup);
  };

  addArchedWindow(-1.82, 1.50, ROOM_BACK_WALL_Z + 0.01, 0.88, 1.94);

  // Fine drifting dust motes floating inside window light beams (High only, <=30fps)
  const dustCount = 110;
  const dustPositions = new Float32Array(dustCount * 3);
  const dustBase = new Float32Array(dustCount * 3);
  const dustPhases = new Float32Array(dustCount);
  for (let i = 0; i < dustCount; i++) {
    const x = -2.2 + ((i * 73) % 100) * 0.022;
    const y = 0.3 + ((i * 41) % 100) * 0.022;
    const z = 0.1 + ((i * 59) % 100) * 0.016;
    dustPositions[i * 3] = x;
    dustPositions[i * 3 + 1] = y;
    dustPositions[i * 3 + 2] = z;
    dustBase[i * 3] = x;
    dustBase[i * 3 + 1] = y;
    dustBase[i * 3 + 2] = z;
    dustPhases[i] = (i * 1.37) % (Math.PI * 2);
  }
  const dustGeo = tracker.track(new THREE.BufferGeometry());
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPositions, 3));
  const dustMat = tracker.track(
    new THREE.PointsMaterial({
      map: createDustSpriteTexture(tracker),
      size: 0.032,
      transparent: true,
      opacity: profile.phase === 'night' ? 0.18 : 0.42,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  );
  const dustPoints = new THREE.Points(dustGeo, dustMat);
  leftFlank.add(dustPoints);

  // Window daylight streaming softly from left arched window (soft PCFShadowMap edges)
  const windowLight = new THREE.DirectionalLight(profile.lightColor, profile.lightIntensity);
  windowLight.position.set(-3.4, 2.75, 2.9);
  windowLight.castShadow = true;
  windowLight.shadow.mapSize.set(2048, 2048);
  windowLight.shadow.radius = 4;
  windowLight.shadow.camera.near = 0.5;
  windowLight.shadow.camera.far = 14;
  windowLight.shadow.camera.left = -4.6;
  windowLight.shadow.camera.right = 4.6;
  windowLight.shadow.camera.top = 3.2;
  windowLight.shadow.camera.bottom = -0.6;
  windowLight.shadow.bias = -0.0004;
  windowLight.shadow.normalBias = 0.018;
  scene.add(windowLight);

  // --- Woven Rug in front of bookcase ---
  const rugTex = createRugTexture(tracker, maxAnisotropy);
  const rug = new THREE.Mesh(
    tracker.track(new THREE.PlaneGeometry(2.5, 1.4)),
    tracker.track(new THREE.MeshStandardMaterial({ map: rugTex, roughness: 0.96 })),
  );
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(0, 0.004, 0.82);
  rug.receiveShadow = true;
  root.add(rug);

  // --- Wide-Screen / Study Props Groups (left & right flanks shift cleanly around bookcases!) ---
  const wideDecorLeft = new THREE.Group();
  const wideDecorRight = new THREE.Group();
  const extraProps = new THREE.Group();
  leftFlank.add(wideDecorLeft);
  rightFlank.add(wideDecorRight);
  wideDecorRight.add(extraProps);

  // 1. Brass Telescope on Tripod (left foreground near arched window)
  const telescope = new THREE.Group();
  telescope.position.set(-1.38, 0, 0.54);
  for (let i = 0; i < 3; i++) {
    const leg = new THREE.Mesh(tracker.track(new THREE.CylinderGeometry(0.012, 0.010, 1.12, 8)), oakDeskMat);
    const a = (i / 3) * Math.PI * 2 + 0.4;
    leg.position.set(Math.cos(a) * 0.16, 0.52, Math.sin(a) * 0.16);
    leg.rotation.set(Math.sin(a) * 0.28, 0, -Math.cos(a) * 0.28);
    telescope.add(leg);
  }
  const tube = new THREE.Mesh(tracker.track(new THREE.CylinderGeometry(0.032, 0.052, 0.72, 16)), brassMat);
  tube.position.set(0, 1.09, 0.06);
  tube.rotation.set(0.32, 0.65, -1.02);
  telescope.add(tube);
  addShadowBlob(telescope, 0.65, 0.65, 0, 0);
  wideDecorLeft.add(telescope);

  // 2. Potted Plant (left edge near window)
  const plantGroup = new THREE.Group();
  plantGroup.position.set(-1.95, 0, 0.22);
  const potMat = tracker.track(new THREE.MeshStandardMaterial({ color: '#a86744', roughness: 0.85 }));
  const pot = new THREE.Mesh(tracker.track(new THREE.CylinderGeometry(0.14, 0.10, 0.26, 16)), potMat);
  pot.position.y = 0.13;
  plantGroup.add(pot);
  const leafMat = tracker.track(new THREE.MeshStandardMaterial({ color: '#2b583f', roughness: 0.65, side: THREE.DoubleSide }));
  for (let i = 0; i < 9; i++) {
    const ang = (i / 9) * Math.PI * 2;
    const leaf = new THREE.Mesh(tracker.track(new THREE.ConeGeometry(0.065, 0.40 + (i % 3) * 0.08, 4)), leafMat);
    leaf.position.set(Math.cos(ang) * 0.06, 0.38, Math.sin(ang) * 0.06);
    leaf.rotation.set(Math.sin(ang) * 0.48, ang, -Math.cos(ang) * 0.48);
    leaf.scale.set(1, 1, 0.22);
    plantGroup.add(leaf);
  }
  addShadowBlob(plantGroup, 0.5, 0.5, 0, 0);
  wideDecorLeft.add(plantGroup);

  // 3. Tappable Floor Reading Lamp (right side of bookcase — ALWAYS clickable when room visible)
  let lampOn = profile.lampDefaultOn;
  const lampGroup = new THREE.Group();
  lampGroup.position.set(1.06, 0, 0.14);
  const base = new THREE.Mesh(tracker.track(new THREE.CylinderGeometry(0.14, 0.16, 0.04, 18)), brassMat);
  base.position.y = 0.02;
  lampGroup.add(base);
  const pole = new THREE.Mesh(tracker.track(new THREE.CylinderGeometry(0.014, 0.016, 1.48, 12)), brassMat);
  pole.position.y = 0.76;
  lampGroup.add(pole);

  const shadeMat = tracker.track(
    new THREE.MeshStandardMaterial({
      color: '#f2ead7',
      emissive: new THREE.Color('#ffcb7e'),
      emissiveIntensity: lampOn ? 0.85 : 0.02,
      roughness: 0.75,
      side: THREE.DoubleSide,
    }),
  );
  const shade = new THREE.Mesh(tracker.track(new THREE.CylinderGeometry(0.13, 0.24, 0.28, 22, 1, true)), shadeMat);
  shade.position.y = 1.48;
  lampGroup.add(shade);

  const bulbMat = tracker.track(
    new THREE.MeshBasicMaterial({ color: lampOn ? 0xffe4aa : 0x777168 }),
  );
  const bulb = new THREE.Mesh(tracker.track(new THREE.SphereGeometry(0.042, 12, 12)), bulbMat);
  bulb.position.y = 1.44;
  lampGroup.add(bulb);

  // Warm downward volumetric cone under floor lamp shade
  const lampConeMat = tracker.track(
    new THREE.MeshBasicMaterial({
      map: beamTex,
      color: 0xffd088,
      transparent: true,
      opacity: lampOn ? 0.24 : 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  const lampCone = new THREE.Mesh(
    tracker.track(new THREE.CylinderGeometry(0.18, 0.72, 1.38, 20, 1, true)),
    lampConeMat,
  );
  lampCone.position.y = 0.74;
  lampGroup.add(lampCone);

  const lampLight = new THREE.PointLight(0xffcb82, lampOn ? 3.2 : 0, 6.2, 1.4);
  lampLight.position.set(1.06, 1.42, 0.26);
  scene.add(lampLight);

  const lampToggleHit = new THREE.Mesh(
    tracker.track(new THREE.CylinderGeometry(0.30, 0.30, 1.75, 10)),
    tracker.track(new THREE.MeshBasicMaterial({ visible: false })),
  );
  lampToggleHit.position.set(0, 0.88, 0);
  lampToggleHit.userData.isLamp = true;
  lampGroup.add(lampToggleHit);
  addShadowBlob(lampGroup, 0.52, 0.52, 0, 0);
  rightFlank.add(lampGroup);

  // 4. Wooden Study Desk (right side) with Globe, Brass Orrery, Chessboard, Hourglass, Mug, Glasses, Stacked Books
  const desk = new THREE.Group();
  desk.position.set(1.68, 0, 0.44);
  const topY = 0.74;
  const desktop = new THREE.Mesh(tracker.track(new THREE.BoxGeometry(0.96, 0.042, 0.54)), oakDeskMat);
  desktop.position.y = topY;
  desktop.castShadow = true;
  desktop.receiveShadow = true;
  desk.add(desktop);

  for (const [lx, lz] of [[-0.42, -0.22], [0.42, -0.22], [-0.42, 0.22], [0.42, 0.22]]) {
    const leg = new THREE.Mesh(tracker.track(new THREE.BoxGeometry(0.045, topY, 0.045)), oakDeskMat);
    leg.position.set(lx, topY / 2, lz);
    desk.add(leg);
  }
  addShadowBlob(desk, 1.18, 0.74, 0, 0);

  // Terrestrial Globe
  const globeStand = new THREE.Mesh(tracker.track(new THREE.CylinderGeometry(0.055, 0.072, 0.03, 16)), brassMat);
  globeStand.position.set(-0.28, topY + 0.036, -0.10);
  desk.add(globeStand);
  const globeRing = new THREE.Mesh(tracker.track(new THREE.TorusGeometry(0.115, 0.008, 8, 28)), brassMat);
  globeRing.position.set(-0.28, topY + 0.16, -0.10);
  globeRing.rotation.z = 0.4;
  desk.add(globeRing);
  const globe = new THREE.Mesh(
    tracker.track(new THREE.SphereGeometry(0.102, 20, 16)),
    tracker.track(new THREE.MeshStandardMaterial({ map: createGlobeTexture(tracker, maxAnisotropy), roughness: 0.45 })),
  );
  globe.position.set(-0.28, topY + 0.16, -0.10);
  globe.rotation.z = 0.4;
  desk.add(globe);

  // Brass Solar System Orrery (gently animated when scene moves)
  const orreryGroup = new THREE.Group();
  orreryGroup.position.set(0.02, topY + 0.022, -0.12);
  const orreryBase = new THREE.Mesh(tracker.track(new THREE.CylinderGeometry(0.08, 0.095, 0.028, 16)), brassMat);
  orreryGroup.add(orreryBase);
  const sun = new THREE.Mesh(
    tracker.track(new THREE.SphereGeometry(0.032, 14, 14)),
    tracker.track(new THREE.MeshStandardMaterial({ color: '#e6b85c', emissive: '#b57b1b', emissiveIntensity: 0.5, metalness: 0.4, roughness: 0.28 })),
  );
  sun.position.y = 0.11;
  orreryGroup.add(sun);

  const orreryArm = new THREE.Group();
  orreryArm.position.y = 0.11;
  for (const [rad, sz, col, ang] of [
    [0.068, 0.009, '#c7a9f2', 0.4],
    [0.102, 0.013, '#3c6f9c', 2.2],
    [0.138, 0.011, '#b75a3c', 4.4],
  ] as const) {
    const ring = new THREE.Mesh(tracker.track(new THREE.TorusGeometry(rad, 0.0025, 6, 32)), brassMat);
    ring.rotation.x = Math.PI / 2;
    orreryArm.add(ring);
    const p = new THREE.Mesh(
      tracker.track(new THREE.SphereGeometry(sz, 10, 10)),
      tracker.track(new THREE.MeshStandardMaterial({ color: col, roughness: 0.5, metalness: 0.2 })),
    );
    p.position.set(Math.cos(ang) * rad, 0, Math.sin(ang) * rad);
    orreryArm.add(p);
  }
  orreryGroup.add(orreryArm);
  desk.add(orreryGroup);

  // Chessboard + low-poly pieces
  const board = new THREE.Mesh(
    tracker.track(new THREE.BoxGeometry(0.24, 0.018, 0.24)),
    tracker.track(new THREE.MeshStandardMaterial({ map: createChessboardTexture(tracker, maxAnisotropy), roughness: 0.5 })),
  );
  board.position.set(-0.08, topY + 0.03, 0.11);
  desk.add(board);
  for (const [px, pz, col] of [
    [-0.14, 0.04, '#ede9dd'], [-0.08, 0.05, '#ede9dd'], [-0.02, 0.04, '#1e2824'], [-0.11, 0.16, '#1e2824'],
  ] as const) {
    const piece = new THREE.Mesh(
      tracker.track(new THREE.CylinderGeometry(0.007, 0.012, 0.036, 8)),
      tracker.track(new THREE.MeshStandardMaterial({ color: col, roughness: 0.45 })),
    );
    piece.position.set(px, topY + 0.057, pz);
    desk.add(piece);
  }

  // Hourglass
  const hg = new THREE.Group();
  hg.position.set(0.24, topY + 0.022, -0.06);
  const capGeo = tracker.track(new THREE.CylinderGeometry(0.034, 0.034, 0.012, 12));
  const cBot = new THREE.Mesh(capGeo, brassMat);
  const cTop = new THREE.Mesh(capGeo, brassMat);
  cTop.position.y = 0.125;
  hg.add(cBot, cTop);
  const bulbMatGlass = tracker.track(
    new THREE.MeshPhysicalMaterial({ color: '#e9f2f7', transparent: true, opacity: 0.55, roughness: 0.15 }),
  );
  const coneA = new THREE.Mesh(tracker.track(new THREE.ConeGeometry(0.028, 0.06, 12)), bulbMatGlass);
  coneA.position.y = 0.036;
  const coneB = new THREE.Mesh(tracker.track(new THREE.ConeGeometry(0.028, 0.06, 12)), bulbMatGlass);
  coneB.rotation.x = Math.PI;
  coneB.position.y = 0.090;
  hg.add(coneA, coneB);
  desk.add(hg);

  // Stacked books, ceramic mug & reading glasses
  const stackCols = ['#17294a', '#10261d', '#b7804a'];
  stackCols.forEach((col, i) => {
    const b = new THREE.Mesh(
      tracker.track(new THREE.BoxGeometry(0.18, 0.028, 0.13)),
      tracker.track(new THREE.MeshStandardMaterial({ color: col, roughness: 0.72 })),
    );
    b.position.set(0.32, topY + 0.035 + i * 0.029, 0.11);
    b.rotation.y = (i - 1) * 0.12;
    desk.add(b);
  });

  const mug = new THREE.Mesh(
    tracker.track(new THREE.CylinderGeometry(0.030, 0.028, 0.072, 14)),
    tracker.track(new THREE.MeshStandardMaterial({ color: '#ede9dd', roughness: 0.35 })),
  );
  mug.position.set(0.14, topY + 0.056, 0.15);
  desk.add(mug);

  // Reading glasses (two delicate wire frames + bridge)
  const glasses = new THREE.Group();
  glasses.position.set(0.06, topY + 0.026, 0.21);
  const lensFrame = tracker.track(new THREE.TorusGeometry(0.017, 0.0028, 6, 16));
  const rimL = new THREE.Mesh(lensFrame, brassMat);
  rimL.rotation.x = Math.PI / 2;
  rimL.position.x = -0.022;
  const rimR = new THREE.Mesh(lensFrame, brassMat);
  rimR.rotation.x = Math.PI / 2;
  rimR.position.x = 0.022;
  glasses.add(rimL, rimR);
  desk.add(glasses);

  extraProps.add(desk);

  // 5. Cognac Leather Armchair (wide screens, right foreground angled toward desk & shelf)
  const chair = new THREE.Group();
  chair.position.set(1.26, 0, 1.06);
  chair.rotation.y = -0.78;
  const seat = new THREE.Mesh(tracker.track(new THREE.BoxGeometry(0.68, 0.24, 0.62)), leatherMat);
  seat.position.y = 0.30;
  seat.castShadow = true;
  chair.add(seat);
  const back = new THREE.Mesh(tracker.track(new THREE.BoxGeometry(0.68, 0.56, 0.16)), leatherMat);
  back.position.set(0, 0.64, -0.24);
  back.rotation.x = -0.14;
  back.castShadow = true;
  chair.add(back);
  for (const ax of [-0.30, 0.30]) {
    const arm = new THREE.Mesh(tracker.track(new THREE.BoxGeometry(0.11, 0.32, 0.60)), leatherMat);
    arm.position.set(ax, 0.44, 0.01);
    chair.add(arm);
  }
  addShadowBlob(chair, 0.9, 0.9, 0, 0);
  wideDecorRight.add(chair);

  // --- 5 Framed Public-Domain / Original Self-Made Study Posters (clickable for custom user picture!) ---
  const posterHits: THREE.Mesh[] = [];
  const posterMats = new Map<PosterSlotId, THREE.MeshStandardMaterial>();
  const defaultPosterTex = new Map<PosterSlotId, THREE.CanvasTexture>();
  const posterFrameMat = tracker.track(new THREE.MeshStandardMaterial({ color: '#1e1b18', roughness: 0.45 }));

  const placements: Array<{ slot: PosterSlotId; side: 'left' | 'right'; x: number; y: number; z: number; rotY?: number }> = [
    { slot: 'star_chart', side: 'right', x: 1.24, y: 1.98, z: -0.20 },
    { slot: 'world_map', side: 'right', x: 2.02, y: 1.54, z: -0.20 },
    { slot: 'botanical', side: 'left', x: -1.10, y: 1.98, z: -0.20 },
    { slot: 'periodic', side: 'left', x: -2.74, y: 1.56, z: -0.20 },
    { slot: 'great_wave', side: 'right', x: 1.96, y: 2.18, z: -0.20 },
  ];

  for (const p of placements) {
    const def = POSTER_SLOTS.find((s) => s.id === p.slot)!;
    const defTex = createDefaultPosterTexture(tracker, p.slot);
    defTex.anisotropy = maxAnisotropy;
    defaultPosterTex.set(p.slot, defTex);

    const frameGroup = new THREE.Group();
    frameGroup.position.set(p.x, p.y, p.z);
    if (p.rotY) frameGroup.rotation.y = p.rotY;

    const backBox = new THREE.Mesh(
      tracker.track(new THREE.BoxGeometry(def.width + 0.04, def.height + 0.04, 0.024)),
      posterFrameMat,
    );
    frameGroup.add(backBox);

    const mat = tracker.track(new THREE.MeshStandardMaterial({ map: defTex, roughness: 0.62 }));
    posterMats.set(p.slot, mat);
    const art = new THREE.Mesh(tracker.track(new THREE.PlaneGeometry(def.width, def.height)), mat);
    art.position.z = 0.014;
    art.userData.posterSlot = p.slot;
    frameGroup.add(art);
    posterHits.push(art);

    if (p.side === 'left') leftFlank.add(frameGroup);
    else rightFlank.add(frameGroup);
  }

  scene.add(root);

  let currentTier: EffectiveQuality = 'high';
  let dustClock = 0;

  return {
    root,
    lampToggleHit,
    lampLight,
    windowLight,
    windowGlowMesh,
    posterHits,
    profile,
    setPosterTexture(slotId, tex) {
      const mat = posterMats.get(slotId);
      if (!mat) return;
      if (tex) tex.anisotropy = maxAnisotropy;
      mat.map = tex ?? defaultPosterTex.get(slotId) ?? null;
      mat.needsUpdate = true;
    },
    setLampOn(on: boolean) {
      lampOn = on;
      lampLight.intensity = on ? 3.2 : 0;
      shadeMat.emissiveIntensity = on ? 0.92 : 0.02;
      bulbMat.color.setHex(on ? 0xffe4aa : 0x777168);
      lampConeMat.opacity = on && currentTier !== 'low' ? 0.24 : 0;
    },
    isLampOn: () => lampOn,
    setWideDecorVisible(visible: boolean) {
      wideDecorLeft.visible = visible;
      wideDecorRight.visible = visible;
    },
    setBookcaseSpan(spanWidth: number) {
      const delta = Math.max(0, (spanWidth - 1.38) / 2);
      const clampedDelta = Math.min(1.85, delta);
      leftFlank.position.x = -clampedDelta;
      rightFlank.position.x = clampedDelta;
      lampLight.position.x = 1.06 + clampedDelta;
      rug.scale.x = Math.min(2.6, Math.max(1, spanWidth / 1.48));
    },
    setQualityTier(tier: EffectiveQuality) {
      currentTier = tier;
      if (tier === 'high') {
        windowLight.castShadow = true;
        windowLight.shadow.mapSize.set(2048, 2048);
        windowLight.shadow.needsUpdate = true;
        extraProps.visible = true;
        beamGroup.visible = true;
        dustPoints.visible = true;
        lampCone.visible = true;
        lampConeMat.opacity = lampOn ? 0.24 : 0;
      } else if (tier === 'medium') {
        windowLight.castShadow = true;
        windowLight.shadow.mapSize.set(1024, 1024);
        windowLight.shadow.needsUpdate = true;
        extraProps.visible = true;
        beamGroup.visible = true;
        dustPoints.visible = false;
        lampCone.visible = true;
        lampConeMat.opacity = lampOn ? 0.2 : 0;
      } else {
        windowLight.castShadow = false;
        extraProps.visible = false;
        beamGroup.visible = false;
        dustPoints.visible = false;
        lampCone.visible = false;
      }
    },
    animateOrrery(dt: number) {
      orreryArm.rotation.y += dt * 0.4;
    },
    animateDust(dt: number) {
      if (currentTier !== 'high' || !dustPoints.visible) return;
      dustClock += dt;
      const attr = dustGeo.getAttribute('position') as THREE.BufferAttribute;
      const arr = attr.array as Float32Array;
      for (let i = 0; i < dustCount; i++) {
        const ph = dustPhases[i];
        arr[i * 3] = dustBase[i * 3] + Math.sin(dustClock * 0.35 + ph) * 0.04;
        arr[i * 3 + 1] = dustBase[i * 3 + 1] + Math.sin(dustClock * 0.22 + ph * 1.3) * 0.06;
        arr[i * 3 + 2] = dustBase[i * 3 + 2] + Math.cos(dustClock * 0.28 + ph * 0.7) * 0.03;
      }
      attr.needsUpdate = true;
    },
  };
}
