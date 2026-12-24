import * as THREE from 'three';
import type { DisposableTracker } from './shelfRoomBuilder';

export type PosterSlotId = 'star_chart' | 'world_map' | 'botanical' | 'periodic' | 'great_wave';

export interface PosterSlotDef {
  id: PosterSlotId;
  title: string;
  licenseNote: string;
  width: number;
  height: number;
}

export const POSTER_SLOTS: PosterSlotDef[] = [
  {
    id: 'star_chart',
    title: 'Celestial Star Chart',
    licenseNote: 'Original procedural illustration (CC0 / self-made)',
    width: 0.56,
    height: 0.72,
  },
  {
    id: 'world_map',
    title: 'Old World Map',
    licenseNote: 'Original procedural illustration (CC0 / self-made)',
    width: 0.74,
    height: 0.52,
  },
  {
    id: 'botanical',
    title: 'Botanical Plate',
    licenseNote: 'Original procedural illustration (CC0 / self-made)',
    width: 0.48,
    height: 0.64,
  },
  {
    id: 'periodic',
    title: 'Periodic Table',
    licenseNote: 'Original procedural illustration (CC0 / self-made)',
    width: 0.78,
    height: 0.48,
  },
  {
    id: 'great_wave',
    title: 'Wave Woodblock Study',
    licenseNote: 'Original procedural homage to Hokusai’s public-domain print (CC0 / self-made)',
    width: 0.68,
    height: 0.46,
  },
];

function drawStarChart(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.fillStyle = '#17294a';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(237, 233, 221, 0.35)';
  ctx.lineWidth = 2;
  ctx.strokeRect(18, 18, w - 36, h - 36);

  const cx = w / 2;
  const cy = h * 0.47;
  const r = w * 0.39;
  ctx.fillStyle = '#0e1b33';
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#c8b896';
  ctx.lineWidth = 2.5;
  ctx.stroke();

  // Coordinate circles & ecliptic
  ctx.strokeStyle = 'rgba(237, 233, 221, 0.18)';
  ctx.lineWidth = 1;
  for (const frac of [0.3, 0.6, 0.85]) {
    ctx.beginPath();
    ctx.arc(cx, cy, r * frac, 0, Math.PI * 2);
    ctx.stroke();
  }
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    ctx.stroke();
  }

  ctx.strokeStyle = 'rgba(199, 169, 242, 0.45)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.ellipse(cx + 10, cy - 10, r * 0.78, r * 0.56, -0.32, 0, Math.PI * 2);
  ctx.stroke();

  // Constellations & stars
  const stars: Array<[number, number, number]> = [];
  for (let i = 0; i < 120; i++) {
    const angle = i * 2.39996;
    const rad = Math.sqrt((i + 1) / 120) * (r - 12);
    const sx = cx + Math.cos(angle) * rad;
    const sy = cy + Math.sin(angle) * rad;
    const sz = i % 11 === 0 ? 3.2 : i % 5 === 0 ? 2 : 1.2;
    stars.push([sx, sy, sz]);
    ctx.fillStyle = i % 11 === 0 ? '#ede9dd' : i % 3 === 0 ? '#c7a9f2' : 'rgba(237,233,221,0.75)';
    ctx.beginPath();
    ctx.arc(sx, sy, sz, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = 'rgba(237, 233, 221, 0.42)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 36; i += 4) {
    ctx.beginPath();
    ctx.moveTo(stars[i][0], stars[i][1]);
    ctx.lineTo(stars[i + 1][0], stars[i + 1][1]);
    ctx.lineTo(stars[i + 2][0], stars[i + 2][1]);
    ctx.stroke();
  }

  ctx.fillStyle = '#ede9dd';
  ctx.font = 'bold 26px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.fillText('PLANISPHERIUM', cx, h * 0.90);
  ctx.font = '13px sans-serif';
  ctx.fillStyle = '#c8b896';
  ctx.fillText('NORTHERN HEMISPHERE · 0°–90°', cx, h * 0.94);
}

function drawWorldMap(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.fillStyle = '#e5dcc8';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#6f5c44';
  ctx.lineWidth = 4;
  ctx.strokeRect(12, 12, w - 24, h - 24);
  ctx.lineWidth = 1;
  ctx.strokeRect(20, 20, w - 40, h - 40);

  // Graticule grid
  ctx.strokeStyle = 'rgba(111, 92, 68, 0.24)';
  for (let x = 60; x < w - 30; x += 48) {
    ctx.beginPath();
    ctx.moveTo(x, 22);
    ctx.lineTo(x, h - 22);
    ctx.stroke();
  }
  for (let y = 52; y < h - 30; y += 44) {
    ctx.beginPath();
    ctx.moveTo(22, y);
    ctx.lineTo(w - 22, y);
    ctx.stroke();
  }

  // Stylized vintage two-hemisphere world chart
  const drawHemisphere = (cx: number, cy: number, r: number, blobs: Array<[number, number, number, number]>) => {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = '#d8ceb5';
    ctx.fill();
    ctx.clip();
    ctx.fillStyle = '#b49464';
    ctx.strokeStyle = '#5c462e';
    ctx.lineWidth = 1.5;
    for (const [bx, by, rx, ry] of blobs) {
      ctx.beginPath();
      ctx.ellipse(cx + bx * r, cy + by * r, rx * r, ry * r, bx * 0.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
    ctx.strokeStyle = '#4f3e29';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  };

  drawHemisphere(w * 0.30, h * 0.50, w * 0.21, [
    [-0.25, -0.35, 0.34, 0.24],
    [0.05, 0.28, 0.20, 0.34],
    [-0.4, -0.62, 0.16, 0.10],
  ]);
  drawHemisphere(w * 0.70, h * 0.50, w * 0.21, [
    [0.10, -0.32, 0.48, 0.25],
    [-0.20, 0.14, 0.24, 0.32],
    [0.42, 0.38, 0.20, 0.12],
  ]);

  ctx.fillStyle = '#3e3020';
  ctx.font = 'bold 20px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.fillText('ORBIS TERRARUM', w / 2, 46);
  ctx.font = '11px Georgia, serif';
  ctx.fillText('TWO HEMISPHERES · CARTOGRAPHIC STUDY', w / 2, h - 28);
}

function drawBotanical(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.fillStyle = '#ede9dd';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#263a30';
  ctx.lineWidth = 2;
  ctx.strokeRect(18, 18, w - 36, h - 36);

  // Main curved fern/branch stem
  ctx.strokeStyle = '#1f4432';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(w * 0.50, h * 0.80);
  ctx.bezierCurveTo(w * 0.44, h * 0.58, w * 0.56, h * 0.38, w * 0.50, h * 0.16);
  ctx.stroke();

  // Leaves
  const drawLeaf = (x: number, y: number, ang: number, len: number, wid: number, tint: string) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(ang);
    ctx.fillStyle = tint;
    ctx.strokeStyle = '#10261d';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(len * 0.48, -wid, len, 0);
    ctx.quadraticCurveTo(len * 0.48, wid, 0, 0);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(len * 0.86, 0);
    ctx.stroke();
    ctx.restore();
  };

  const pairs = 6;
  for (let i = 0; i < pairs; i++) {
    const t = i / pairs;
    const y = h * (0.72 - t * 0.50);
    const len = w * (0.28 - t * 0.11);
    const wid = len * 0.34;
    const tint = i % 2 === 0 ? '#3f6a52' : '#588267';
    drawLeaf(w * 0.5, y, -0.45 - t * 0.25, len, wid, tint);
    drawLeaf(w * 0.5, y - 10, Math.PI + 0.45 + t * 0.25, len, wid, tint);
  }
  drawLeaf(w * 0.5, h * 0.17, -Math.PI / 2, 68, 22, '#2d5740');

  ctx.fillStyle = '#10261d';
  ctx.font = 'italic 20px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.fillText('Filix Herbarium — Plate IV', w / 2, h * 0.89);
}

function drawPeriodic(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.fillStyle = '#ede9dd';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#10261d';
  ctx.lineWidth = 3;
  ctx.strokeRect(10, 10, w - 20, h - 20);

  ctx.fillStyle = '#10261d';
  ctx.font = 'bold 20px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('PERIODIC TABLE OF ELEMENTS', w / 2, 42);

  const cols = 18;
  const rows = 7;
  const padX = 24;
  const padTop = 64;
  const cellW = (w - padX * 2) / cols;
  const cellH = (h - padTop - 44) / rows;
  const symbols: Record<string, string> = {
    '0,0': 'H', '0,17': 'He', '1,0': 'Li', '1,1': 'Be', '1,12': 'B', '1,13': 'C', '1,14': 'N', '1,15': 'O', '1,16': 'F', '1,17': 'Ne',
    '2,0': 'Na', '2,1': 'Mg', '2,12': 'Al', '2,13': 'Si', '2,14': 'P', '2,15': 'S', '2,16': 'Cl', '2,17': 'Ar',
  };

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (r === 0 && c > 0 && c < 17) continue;
      if ((r === 1 || r === 2) && c > 1 && c < 12) continue;
      const x = padX + c * cellW + 1;
      const y = padTop + r * cellH + 1;
      ctx.fillStyle =
        c === 0
          ? '#b7804a'
          : c === 1
            ? '#d9b583'
            : c >= 12 && c <= 16
              ? '#c7a9f2'
              : c === 17
                ? '#17294a'
                : '#2d5a46';
      ctx.fillRect(x, y, cellW - 2, cellH - 2);
      const sym = symbols[`${r},${c}`];
      if (sym) {
        ctx.fillStyle = c === 17 || (c >= 2 && c <= 11) ? '#ede9dd' : '#10261d';
        ctx.font = 'bold 10px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(sym, x + cellW / 2 - 1, y + cellH * 0.62);
      }
    }
  }
}

function drawGreatWaveHomage(ctx: CanvasRenderingContext2D, w: number, h: number) {
  // Warm parchment sky
  const sky = ctx.createLinearGradient(0, 0, 0, h * 0.72);
  sky.addColorStop(0, '#dfd4bb');
  sky.addColorStop(1, '#ede5d2');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  // Distant peak
  ctx.fillStyle = '#334d68';
  ctx.beginPath();
  ctx.moveTo(w * 0.52, h * 0.72);
  ctx.lineTo(w * 0.68, h * 0.44);
  ctx.lineTo(w * 0.84, h * 0.72);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#ede9dd';
  ctx.beginPath();
  ctx.moveTo(w * 0.635, h * 0.52);
  ctx.lineTo(w * 0.68, h * 0.44);
  ctx.lineTo(w * 0.725, h * 0.52);
  ctx.closePath();
  ctx.fill();

  // Deep indigo back wave
  ctx.fillStyle = '#17294a';
  ctx.beginPath();
  ctx.moveTo(0, h);
  ctx.lineTo(0, h * 0.52);
  ctx.bezierCurveTo(w * 0.25, h * 0.14, w * 0.48, h * 0.22, w * 0.54, h * 0.48);
  ctx.bezierCurveTo(w * 0.65, h * 0.82, w * 0.82, h * 0.74, w, h * 0.64);
  ctx.lineTo(w, h);
  ctx.closePath();
  ctx.fill();

  // Mid blue swell
  ctx.fillStyle = '#2d5282';
  ctx.beginPath();
  ctx.moveTo(0, h);
  ctx.lineTo(0, h * 0.62);
  ctx.bezierCurveTo(w * 0.22, h * 0.28, w * 0.42, h * 0.42, w * 0.56, h * 0.68);
  ctx.bezierCurveTo(w * 0.72, h * 0.90, w * 0.85, h * 0.72, w, h * 0.78);
  ctx.lineTo(w, h);
  ctx.closePath();
  ctx.fill();

  // White curling crest foam
  ctx.strokeStyle = '#ede9dd';
  ctx.lineWidth = 10;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(w * 0.08, h * 0.34);
  ctx.bezierCurveTo(w * 0.26, h * 0.16, w * 0.48, h * 0.22, w * 0.53, h * 0.42);
  ctx.stroke();

  ctx.fillStyle = '#ede9dd';
  for (let i = 0; i < 24; i++) {
    const t = i / 23;
    const x = w * (0.20 + t * 0.36) + Math.sin(i * 3) * 14;
    const y = h * (0.20 + Math.pow(t - 0.35, 2) * 0.75) + Math.cos(i * 4) * 10;
    ctx.beginPath();
    ctx.arc(x, y, 4 + (i % 4) * 2.5, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.strokeStyle = '#17294a';
  ctx.lineWidth = 3;
  ctx.strokeRect(10, 10, w - 20, h - 20);
}

export function createDefaultPosterTexture(
  tracker: DisposableTracker,
  slotId: PosterSlotId,
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = slotId === 'world_map' || slotId === 'periodic' || slotId === 'great_wave' ? 512 : 384;
  c.height = slotId === 'world_map' || slotId === 'periodic' || slotId === 'great_wave' ? 360 : 512;
  const ctx = c.getContext('2d')!;

  if (slotId === 'star_chart') drawStarChart(ctx, c.width, c.height);
  else if (slotId === 'world_map') drawWorldMap(ctx, c.width, c.height);
  else if (slotId === 'botanical') drawBotanical(ctx, c.width, c.height);
  else if (slotId === 'periodic') drawPeriodic(ctx, c.width, c.height);
  else drawGreatWaveHomage(ctx, c.width, c.height);

  const tex = tracker.track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
