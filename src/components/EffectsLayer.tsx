import React, { useEffect, useImperativeHandle, useRef } from 'react';
import { readFileBlob } from '../core/storage';

export interface DitherEvent {
  kind: 'explode' | 'form';
  coverBlobKey?: string;
  fallbackColor: string;
  rect?: DOMRect;
  durationMs?: number;
}

export interface EffectsLayerHandle {
  triggerDither: (ev: DitherEvent) => void;
  clearDither: () => void;
}

interface LiquidTarget {
  el: HTMLElement;
  img: HTMLImageElement;
  tex: WebGLTexture | null;
  loaded: boolean;
  px: number;
  py: number;
  vx: number;
  vy: number;
  strength: number;
}

interface ActiveDither {
  kind: 'explode' | 'form';
  startTs: number;
  durationMs: number;
  rect: { x: number; y: number; w: number; h: number };
  tex: WebGLTexture | null;
  fallbackRgb: [number, number, number];
}

function hexToRgb01(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return [0.72, 0.50, 0.29];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

const VERT_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

// Viscous liquid displacement around moving pointer, fading smoothly to crystal-clear original
const LIQUID_FRAG = `
precision mediump float;
uniform sampler2D uTex;
uniform vec2 uPointer;
uniform vec2 uVelocity;
uniform float uStrength;
uniform vec2 uAspect;
varying vec2 vUv;

void main() {
  vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
  vec2 delta = (uv - uPointer) * uAspect;
  float dist = length(delta);
  float falloff = exp(-dist * dist * 16.0) * uStrength;
  float wave = sin(dist * 28.0 - uStrength * 7.0) * 0.008 * falloff;
  vec2 flow = -uVelocity * 0.045 * falloff + normalize(delta + vec2(0.0001)) * wave;
  vec2 sampleUv = clamp(uv + flow, 0.0, 1.0);
  vec4 col = texture2D(uTex, sampleUv);
  // Subtle chromatic edge sheen while moving liquid
  float shift = 0.004 * falloff;
  float r = texture2D(uTex, clamp(sampleUv + vec2(shift, 0.0), 0.0, 1.0)).r;
  float b = texture2D(uTex, clamp(sampleUv - vec2(shift, 0.0), 0.0, 1.0)).b;
  col.r = mix(col.r, r, min(1.0, falloff * 0.65));
  col.b = mix(col.b, b, min(1.0, falloff * 0.65));
  gl_FragColor = vec4(col.rgb, min(1.0, falloff * 2.6));
}
`;

// Bayer 4x4 halftone dither scatter / formation shader (< 0.7s, single fullscreen quad)
const DITHER_FRAG = `
precision mediump float;
uniform sampler2D uTex;
uniform int uHasTex;
uniform vec3 uFallback;
uniform float uProgress;
uniform int uReverse; // 0 = explode away, 1 = form in
uniform vec2 uGrid;
varying vec2 vUv;

float bayer4(vec2 p) {
  int x = int(mod(p.x, 4.0));
  int y = int(mod(p.y, 4.0));
  int idx = x + y * 4;
  if (idx == 0) return 0.0 / 16.0;
  if (idx == 1) return 8.0 / 16.0;
  if (idx == 2) return 2.0 / 16.0;
  if (idx == 3) return 10.0 / 16.0;
  if (idx == 4) return 12.0 / 16.0;
  if (idx == 5) return 4.0 / 16.0;
  if (idx == 6) return 14.0 / 16.0;
  if (idx == 7) return 6.0 / 16.0;
  if (idx == 8) return 3.0 / 16.0;
  if (idx == 9) return 11.0 / 16.0;
  if (idx == 10) return 1.0 / 16.0;
  if (idx == 11) return 9.0 / 16.0;
  if (idx == 12) return 15.0 / 16.0;
  if (idx == 13) return 7.0 / 16.0;
  if (idx == 14) return 13.0 / 16.0;
  return 5.0 / 16.0;
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  vec2 cell = floor(vUv * uGrid);
  vec2 cellUv = (cell + 0.5) / uGrid;
  float rand = hash21(cell);
  float threshold = bayer4(cell);

  // Radial scatter vector pulling dots outward away from center
  vec2 dir = normalize(cellUv - vec2(0.5) + vec2(0.0001));
  float t = uReverse == 1 ? (1.0 - uProgress) : uProgress;
  float scatter = t * t * (0.08 + rand * 0.22);
  vec2 srcUv = clamp(vec2(vUv.x, 1.0 - vUv.y) - dir * scatter, 0.0, 1.0);

  vec3 color = uHasTex == 1 ? texture2D(uTex, srcUv).rgb : uFallback;
  float lum = dot(color, vec3(0.299, 0.587, 0.114));
  float keepProb = (1.0 - t) * 1.18;
  float mask = step(threshold * 0.72 + rand * 0.28, keepProb);

  // Crisp circular halftone dot feel during breakup
  vec2 local = fract(vUv * uGrid) - 0.5;
  float dotRadius = mix(0.75, 0.36 + lum * 0.22, clamp(t * 1.6, 0.0, 1.0));
  float dotMask = smoothstep(dotRadius + 0.08, dotRadius - 0.04, length(local));

  float alpha = mask * dotMask * (1.0 - smoothstep(0.82, 1.0, t));
  if (alpha < 0.02) discard;
  gl_FragColor = vec4(color, alpha);
}
`;

function compileProgram(gl: WebGLRenderingContext, vSrc: string, fSrc: string): WebGLProgram | null {
  const vs = gl.createShader(gl.VERTEX_SHADER);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  if (!vs || !fs) return null;
  gl.shaderSource(vs, vSrc);
  gl.compileShader(vs);
  gl.shaderSource(fs, fSrc);
  gl.compileShader(fs);
  const prog = gl.createProgram();
  if (!prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

function rasterizeImageToTexture(
  gl: WebGLRenderingContext,
  img: HTMLImageElement,
): WebGLTexture | null {
  const nw = img.naturalWidth || img.width || 0;
  const nh = img.naturalHeight || img.height || 0;
  if (nw <= 0 || nh <= 0) return null;

  const maxDim = 512;
  const scale = Math.min(1, maxDim / Math.max(nw, nh));
  const cw = Math.max(2, Math.round(nw * scale));
  const ch = Math.max(2, Math.round(nh * scale));

  const off = document.createElement('canvas');
  off.width = cw;
  off.height = ch;
  const ctx = off.getContext('2d');
  if (!ctx) return null;
  try {
    ctx.drawImage(img, 0, 0, cw, ch);
  } catch {
    return null;
  }

  const tex = gl.createTexture();
  if (!tex) return null;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  try {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, off);
  } catch {
    gl.deleteTexture(tex);
    return null;
  }
  if (gl.getError() !== gl.NO_ERROR) {
    gl.deleteTexture(tex);
    return null;
  }
  return tex;
}

export const EffectsLayer = React.forwardRef<
  EffectsLayerHandle,
  { enabled: boolean }
>(({ enabled }, ref) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const glRef = useRef<WebGLRenderingContext | null>(null);
  const liquidProgRef = useRef<WebGLProgram | null>(null);
  const ditherProgRef = useRef<WebGLProgram | null>(null);
  const activeLiquidRef = useRef<LiquidTarget | null>(null);
  const activeDithersRef = useRef<ActiveDither[]>([]);
  const rafRef = useRef(0);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const scheduleDrawRef = useRef<() => void>(() => {});

  useImperativeHandle(ref, () => ({
    triggerDither(ev: DitherEvent) {
      if (!enabledRef.current || !glRef.current) return;
      const rect = ev.rect
        ? { x: ev.rect.left, y: ev.rect.top, w: ev.rect.width, h: ev.rect.height }
        : { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight };

      const entry: ActiveDither = {
        kind: ev.kind,
        startTs: performance.now(),
        durationMs: ev.durationMs ?? (ev.kind === 'explode' ? 620 : 440),
        rect,
        tex: null,
        fallbackRgb: hexToRgb01(ev.fallbackColor || '#10261d'),
      };

      // Only push immediately when we already have texture (never flash a solid color rectangle!)
      const pushAndStart = (tex: WebGLTexture | null) => {
        if (!glRef.current) {
          if (tex) return;
          return;
        }
        entry.tex = tex;
        entry.startTs = performance.now();
        if (ev.kind === 'explode' && canvasRef.current) {
          canvasRef.current.style.pointerEvents = 'auto';
        }
        activeDithersRef.current.push(entry);
        scheduleDrawRef.current();
      };

      if (ev.coverBlobKey) {
        void readFileBlob(ev.coverBlobKey).then((blob) => {
          if (!blob || !glRef.current) return;
          const img = new Image();
          const url = URL.createObjectURL(blob);
          img.onload = () => {
            if (glRef.current) {
              const tex = rasterizeImageToTexture(glRef.current, img);
              if (tex) pushAndStart(tex);
            }
            URL.revokeObjectURL(url);
          };
          img.onerror = () => URL.revokeObjectURL(url);
          img.src = url;
        });
      } else {
        pushAndStart(null);
      }
    },
    clearDither() {
      const gl = glRef.current;
      if (gl) {
        for (const d of activeDithersRef.current) {
          if (d.tex) gl.deleteTexture(d.tex);
        }
      }
      activeDithersRef.current = [];
      if (canvasRef.current) canvasRef.current.style.pointerEvents = 'none';
      scheduleDrawRef.current();
    },
  }));

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !enabled) return;

    const gl = canvas.getContext('webgl', { alpha: true, antialias: false, premultipliedAlpha: false });
    if (!gl) return;
    glRef.current = gl;

    const lProg = compileProgram(gl, VERT_SRC, LIQUID_FRAG);
    const dProg = compileProgram(gl, VERT_SRC, DITHER_FRAG);
    if (!lProg || !dProg) return;
    liquidProgRef.current = lProg;
    ditherProgRef.current = dProg;

    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.max(1, Math.round(window.innerWidth * dpr));
      canvas.height = Math.max(1, Math.round(window.innerHeight * dpr));
      canvas.style.width = `${window.innerWidth}px`;
      canvas.style.height = `${window.innerHeight}px`;
      scheduleDrawRef.current();
    };
    resize();
    window.addEventListener('resize', resize);

    let lastFrame = performance.now();
    let renderCount = 0;

    const draw = (now: number) => {
      rafRef.current = 0;
      const dt = Math.min(0.05, (now - lastFrame) / 1000);
      lastFrame = now;

      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const vh = window.innerHeight;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

      let keepDrawing = false;

      // 1. Draw single active liquid cover smear if moving or settling
      const liq = activeLiquidRef.current;
      if (liq && liq.loaded && liq.tex && liq.strength > 0.01) {
        const rect = liq.img.getBoundingClientRect();
        if (rect.width > 8 && rect.height > 8) {
          gl.useProgram(lProg);
          gl.bindBuffer(gl.ARRAY_BUFFER, quad);
          const posLoc = gl.getAttribLocation(lProg, 'aPos');
          gl.enableVertexAttribArray(posLoc);
          gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

          const x = Math.round(rect.left * dpr);
          const y = Math.round((vh - rect.bottom) * dpr);
          const w = Math.round(rect.width * dpr);
          const h = Math.round(rect.height * dpr);
          gl.viewport(x, y, w, h);

          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, liq.tex);
          gl.uniform1i(gl.getUniformLocation(lProg, 'uTex'), 0);
          gl.uniform2f(gl.getUniformLocation(lProg, 'uPointer'), liq.px, liq.py);
          gl.uniform2f(gl.getUniformLocation(lProg, 'uVelocity'), liq.vx, liq.vy);
          gl.uniform1f(gl.getUniformLocation(lProg, 'uStrength'), liq.strength);
          gl.uniform2f(gl.getUniformLocation(lProg, 'uAspect'), rect.width / Math.max(1, rect.height), 1);

          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }

        // Smooth decay back to zero distortion -> stops drawing automatically!
        const damp = Math.exp(-dt * 4.5);
        liq.strength *= damp;
        liq.vx *= damp;
        liq.vy *= damp;
        if (liq.strength > 0.015) {
          keepDrawing = true;
        } else {
          liq.strength = 0;
        }
      }

      // 2. Draw active Bayer dither explosions / import cover formations
      const nextDithers: ActiveDither[] = [];
      let hasExplode = false;
      for (const d of activeDithersRef.current) {
        const p = Math.min(1, (now - d.startTs) / Math.max(100, d.durationMs));
        if (p < 1) {
          keepDrawing = true;
          nextDithers.push(d);
          if (d.kind === 'explode') hasExplode = true;

          gl.useProgram(dProg);
          gl.bindBuffer(gl.ARRAY_BUFFER, quad);
          const posLoc = gl.getAttribLocation(dProg, 'aPos');
          gl.enableVertexAttribArray(posLoc);
          gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

          const x = Math.round(d.rect.x * dpr);
          const y = Math.round((vh - (d.rect.y + d.rect.h)) * dpr);
          const w = Math.max(1, Math.round(d.rect.w * dpr));
          const h = Math.max(1, Math.round(d.rect.h * dpr));
          gl.viewport(x, y, w, h);

          if (d.tex) {
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, d.tex);
            gl.uniform1i(gl.getUniformLocation(dProg, 'uTex'), 0);
            gl.uniform1i(gl.getUniformLocation(dProg, 'uHasTex'), 1);
          } else {
            gl.uniform1i(gl.getUniformLocation(dProg, 'uHasTex'), 0);
          }
          gl.uniform3f(gl.getUniformLocation(dProg, 'uFallback'), d.fallbackRgb[0], d.fallbackRgb[1], d.fallbackRgb[2]);
          gl.uniform1f(gl.getUniformLocation(dProg, 'uProgress'), p);
          gl.uniform1i(gl.getUniformLocation(dProg, 'uReverse'), d.kind === 'form' ? 1 : 0);
          gl.uniform2f(gl.getUniformLocation(dProg, 'uGrid'), Math.max(24, Math.round(d.rect.w / 6)), Math.max(24, Math.round(d.rect.h / 6)));

          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        } else if (d.tex) {
          gl.deleteTexture(d.tex);
        }
      }
      activeDithersRef.current = nextDithers;
      canvas.style.pointerEvents = hasExplode ? 'auto' : 'none';

      renderCount++;
      canvas.dataset.renders = String(renderCount);

      if (keepDrawing) {
        rafRef.current = requestAnimationFrame(draw);
      } else {
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    };

    scheduleDrawRef.current = () => {
      if (rafRef.current !== 0) return;
      rafRef.current = requestAnimationFrame(draw);
    };

    // Listen cleanly on window for liquid hover/touch-drag targets ([data-liquid-surface])
    const bindTarget = (el: HTMLElement, clientX: number, clientY: number) => {
      const img = el.querySelector('img');
      if (!img || !img.complete || img.naturalWidth === 0) return;
      const rect = img.getBoundingClientRect();
      const nx = (clientX - rect.left) / Math.max(1, rect.width);
      const ny = (clientY - rect.top) / Math.max(1, rect.height);

      let cur = activeLiquidRef.current;
      if (!cur || cur.el !== el) {
        if (cur?.tex) gl.deleteTexture(cur.tex);
        const tex = rasterizeImageToTexture(gl, img);
        cur = { el, img, tex, loaded: Boolean(tex), px: nx, py: ny, vx: 0, vy: 0, strength: 0 };
        activeLiquidRef.current = cur;
      }
      if (!cur.loaded || !cur.tex) return;

      cur.vx = Math.max(-1.2, Math.min(1.2, (nx - cur.px) * 14));
      cur.vy = Math.max(-1.2, Math.min(1.2, (ny - cur.py) * 14));
      cur.px = nx;
      cur.py = ny;
      cur.strength = 1;
      scheduleDrawRef.current();
    };

    const onPointerMove = (e: PointerEvent) => {
      // Never distort inside reader screen; on touch, only distort while actively pressing
      if ((e.target as HTMLElement)?.closest?.('.reader-root')) return;
      if (e.pointerType === 'touch' && e.buttons === 0 && e.pressure === 0) return;
      const surface = (e.target as HTMLElement)?.closest?.('[data-liquid-surface]') as HTMLElement | null;
      if (!surface) return;
      bindTarget(surface, e.clientX, e.clientY);
    };

    const onTouchMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
      const el = document.elementFromPoint(t.clientX, t.clientY) as HTMLElement | null;
      if (!el || el.closest('.reader-root')) return;
      const surface = el.closest('[data-liquid-surface]') as HTMLElement | null;
      if (surface) bindTarget(surface, t.clientX, t.clientY);
    };

    const onSkipKey = () => {
      if (activeDithersRef.current.some((d) => d.kind === 'explode')) {
        for (const d of activeDithersRef.current) if (d.tex) gl.deleteTexture(d.tex);
        activeDithersRef.current = [];
        canvas.style.pointerEvents = 'none';
        scheduleDrawRef.current();
      }
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('keydown', onSkipKey);

    return () => {
      cancelAnimationFrame(rafRef.current);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('keydown', onSkipKey);
      if (activeLiquidRef.current?.tex) gl.deleteTexture(activeLiquidRef.current.tex);
      activeLiquidRef.current = null;
      for (const d of activeDithersRef.current) if (d.tex) gl.deleteTexture(d.tex);
      activeDithersRef.current = [];
      gl.deleteBuffer(quad);
      gl.deleteProgram(lProg);
      gl.deleteProgram(dProg);
      glRef.current = null;
    };
  }, [enabled]);

  if (!enabled) return null;

  return (
    <canvas
      ref={canvasRef}
      className="effects-overlay-canvas"
      aria-hidden="true"
      onClick={() => {
        // Tap anywhere to skip active book-open dither explosion immediately
        const gl = glRef.current;
        if (!gl) return;
        for (const d of activeDithersRef.current) if (d.tex) gl.deleteTexture(d.tex);
        activeDithersRef.current = [];
        if (canvasRef.current) canvasRef.current.style.pointerEvents = 'none';
        scheduleDrawRef.current();
      }}
    />
  );
});
EffectsLayer.displayName = 'EffectsLayer';
