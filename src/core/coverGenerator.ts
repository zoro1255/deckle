import { APP_CONFIG } from '../config/appConfig';

const PALETTE = [
  { spine: '#8c3b2f', accent: '#f0b89e' },
  { spine: '#2f5d62', accent: '#b7dce0' },
  { spine: '#4a4e69', accent: '#d8d4e8' },
  { spine: '#6f5e3e', accent: '#e9dbb8' },
  { spine: '#3d405b', accent: '#f2cc8f' },
  { spine: '#5c4033', accent: '#e0c0a8' },
  { spine: '#2b4570', accent: '#a8d0e6' },
  { spine: '#475941', accent: '#cbe0bf' },
  { spine: '#6b3a5b', accent: '#e9c5da' },
  { spine: '#9b5c28', accent: '#f5d4ad' },
];

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

export function pickBookPalette(seed: string): { spine: string; accent: string } {
  return PALETTE[hashString(seed) % PALETTE.length];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const c = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

export function getContrastingTextColor(hex: string): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return '#f5f0e8';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luma > 155 ? '#1b1814' : '#f7f3ec';
}

export async function extractDominantColorFromBlob(blob: Blob): Promise<string | null> {
  if (typeof document === 'undefined') return null;
  try {
    const imgUrl = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = imgUrl;
      });
      const canvas = document.createElement('canvas');
      canvas.width = 24;
      canvas.height = 24;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, 24, 24);
      const data = ctx.getImageData(0, 0, 24, 24).data;
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let count = 0;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const a = data[i + 3];
        if (a < 180) continue;
        // Skip near-white/near-black extremes so spine has character
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        if (max > 245 && min > 235) continue;
        if (max < 18) continue;
        rSum += r;
        gSum += g;
        bSum += b;
        count++;
      }
      if (count === 0) return null;
      // Slightly darken for readable spine presence
      return rgbToHex((rSum / count) * 0.85, (gSum / count) * 0.85, (bSum / count) * 0.85);
    } finally {
      URL.revokeObjectURL(imgUrl);
    }
  } catch {
    return null;
  }
}

export async function createThumbnailBlob(
  sourceBlob: Blob,
  maxWidth: number = APP_CONFIG.thumbnailMaxWidth,
  maxHeight: number = APP_CONFIG.thumbnailMaxHeight,
): Promise<Blob | null> {
  if (typeof document === 'undefined') return null;
  try {
    const url = URL.createObjectURL(sourceBlob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = url;
      });
      const ratio = Math.min(maxWidth / Math.max(1, img.width), maxHeight / Math.max(1, img.height), 1);
      const w = Math.max(1, Math.round(img.width * ratio));
      const h = Math.max(1, Math.round(img.height * ratio));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, w, h);
      return await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/webp', 0.82),
      );
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width <= maxWidth) {
      line = next;
    } else {
      if (line) lines.push(line);
      line = word;
      if (lines.length === maxLines - 1) break;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  return lines;
}

/** Generate a crisp procedural cover image (used for DEMO items and fallback covers). */
export async function generateProceduralCoverBlob(opts: {
  title: string;
  subtitle?: string;
  badge?: string;
  baseColor: string;
  accentColor: string;
  patternSeed?: number;
  width?: number;
  height?: number;
  isDemo?: boolean;
}): Promise<Blob> {
  const w = opts.width ?? 420;
  const h = opts.height ?? 620;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, opts.baseColor);
  grad.addColorStop(1, '#141210');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Subtle geometric artwork
  const seed = opts.patternSeed ?? hashString(opts.title);
  ctx.save();
  ctx.globalAlpha = 0.22;
  ctx.fillStyle = opts.accentColor;
  for (let i = 0; i < 6; i++) {
    const cx = ((seed * (i + 3) * 97) % w);
    const cy = ((seed * (i + 5) * 131) % (h * 0.72)) + h * 0.14;
    const r = 40 + ((seed * (i + 2)) % 95);
    ctx.beginPath();
    if (i % 2 === 0) {
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
    } else {
      ctx.rect(cx - r * 0.7, cy - r * 0.7, r * 1.4, r * 1.4);
    }
    ctx.fill();
  }
  ctx.restore();

  // Inner comic frame
  ctx.strokeStyle = opts.accentColor;
  ctx.globalAlpha = 0.5;
  ctx.lineWidth = 3;
  ctx.strokeRect(22, 22, w - 44, h - 44);
  ctx.globalAlpha = 1;

  // Spine crease shadow on left
  const crease = ctx.createLinearGradient(0, 0, 22, 0);
  crease.addColorStop(0, 'rgba(0,0,0,0.45)');
  crease.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = crease;
  ctx.fillRect(0, 0, 22, h);

  // Top badge
  if (opts.badge || opts.isDemo) {
    const label = opts.isDemo ? `DEMO · ${opts.badge || 'SAMPLE'}` : opts.badge!;
    ctx.font = '700 16px Inter, system-ui, sans-serif';
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = opts.isDemo ? '#d97736' : opts.accentColor;
    ctx.fillRect(36, 40, Math.min(w - 72, tw + 24), 30);
    ctx.fillStyle = '#141210';
    ctx.fillText(label, 48, 60, w - 96);
  }

  // Title
  ctx.fillStyle = '#f8f4ed';
  ctx.font = '700 38px Newsreader, Georgia, serif';
  const titleLines = wrapCanvasText(ctx, opts.title, w - 76, 4);
  let y = h * 0.42;
  for (const line of titleLines) {
    ctx.fillText(line, 38, y);
    y += 46;
  }

  // Subtitle / author
  if (opts.subtitle) {
    ctx.fillStyle = opts.accentColor;
    ctx.font = '500 20px Inter, system-ui, sans-serif';
    const subLines = wrapCanvasText(ctx, opts.subtitle, w - 76, 2);
    y += 14;
    for (const line of subLines) {
      ctx.fillText(line, 38, y);
      y += 28;
    }
  }

  // Bottom bar
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.fillRect(22, h - 76, w - 44, 54);
  ctx.fillStyle = 'rgba(248,244,237,0.8)';
  ctx.font = '600 15px Inter, system-ui, sans-serif';
  ctx.fillText(
    opts.isDemo ? 'SAMPLE BOOK' : 'NO COVER PICTURE',
    38,
    h - 43,
    w - 76,
  );

  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (b) => {
        if (b) return resolve(b);
        canvas.toBlob(
          (fallback) =>
            fallback ? resolve(fallback) : reject(new Error('Could not generate cover blob')),
          'image/jpeg',
          0.86,
        );
      },
      'image/webp',
      0.86,
    ),
  );
}

/** Generate a single procedural comic/manga page for the clearly labeled Demo Shelf. */
export async function generateProceduralPageBlob(opts: {
  title: string;
  pageNumber: number;
  totalPages: number;
  isManga?: boolean;
  isWebtoon?: boolean;
  baseColor: string;
  accentColor: string;
}): Promise<Blob> {
  const w = opts.isWebtoon ? 640 : 720;
  const h = opts.isWebtoon ? 1600 : 1040;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const bg = opts.isManga ? '#faf8f2' : '#f4efe6';
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Outer panel margin
  const m = 34;
  ctx.fillStyle = '#181614';
  ctx.font = '700 16px Inter, system-ui, sans-serif';
  ctx.fillText(
    `SAMPLE · ${opts.title} · PAGE ${opts.pageNumber} / ${opts.totalPages}`,
    m,
    26,
  );

  const panels = opts.isWebtoon ? 4 : 3;
  const gap = 22;
  const innerH = h - m * 2 - 20;
  const ph = Math.floor((innerH - gap * (panels - 1)) / panels);

  for (let i = 0; i < panels; i++) {
    const py = m + 16 + i * (ph + gap);
    const tintAlpha = 0.12 + ((opts.pageNumber + i) % 4) * 0.06;
    ctx.fillStyle = opts.baseColor;
    ctx.globalAlpha = tintAlpha;
    ctx.fillRect(m, py, w - m * 2, ph);
    ctx.globalAlpha = 1;

    ctx.strokeStyle = opts.isManga ? '#121212' : '#24201c';
    ctx.lineWidth = 5;
    ctx.strokeRect(m, py, w - m * 2, ph);

    // Decorative diagonal speed / scene lines
    ctx.save();
    ctx.beginPath();
    ctx.rect(m + 4, py + 4, w - m * 2 - 8, ph - 8);
    ctx.clip();
    ctx.strokeStyle = opts.isManga ? '#1e1e1e' : opts.baseColor;
    ctx.globalAlpha = 0.18;
    ctx.lineWidth = 3;
    const step = 48;
    for (let x = -ph; x < w + ph; x += step) {
      ctx.beginPath();
      ctx.moveTo(x + (opts.pageNumber * 13 + i * 19) % 40, py);
      ctx.lineTo(x - ph * 0.35, py + ph);
      ctx.stroke();
    }
    ctx.restore();

    // Speech bubble
    const bx = i % 2 === 0 ? m + 36 : w - m - 296;
    const by = py + 34;
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#181614';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(bx, by, 260, 74, 20);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#181614';
    ctx.font = '600 18px Inter, system-ui, sans-serif';
    const caption = opts.isManga
      ? `RTL Panel ${i + 1} · Pg ${opts.pageNumber}`
      : opts.isWebtoon
        ? `Scroll strip ${i + 1} · Pg ${opts.pageNumber}`
        : `Sample panel ${i + 1} · Pg ${opts.pageNumber}`;
    ctx.fillText(caption, bx + 20, by + 43, 220);

    // Large panel numeral
    ctx.fillStyle = opts.isManga ? 'rgba(0,0,0,0.12)' : opts.accentColor;
    ctx.globalAlpha = opts.isManga ? 1 : 0.45;
    ctx.font = '800 92px Newsreader, Georgia, serif';
    ctx.fillText(`${opts.pageNumber}.${i + 1}`, w - m - 160, py + ph - 28);
    ctx.globalAlpha = 1;
  }

  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Failed to generate demo page'))),
      'image/jpeg',
      0.86,
    ),
  );
}
