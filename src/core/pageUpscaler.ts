/**
 * On-device page sharpening / Anime4K-style line-art upscaler (WebGL2 GLSL).
 *
 * Inspired by bloc97/Anime4K (MIT License): uses luminance gradient line pushing
 * and gentle unsharp contrast to make small/blurry scanned comic and manga lines
 * cleaner without downloading multi-megabyte neural-network weights.
 *
 * Honest limits:
 * - Cannot recreate real detail that was never in the original image.
 * - May slightly alter very small text or fine screentone dots.
 * - Never changes the original file.
 * - Automatically turns off on weak devices or software WebGL renderers.
 */

export interface UpscaleCheckResult {
  supported: boolean;
  reason?: string;
}

const VERT_SRC = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

// Anime4K-inspired 2x line-art cleanup & directional sharpen fragment shader (MIT)
const FRAG_SRC = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform vec2 u_texel;
in vec2 v_uv;
out vec4 outColor;

float luma(vec3 c) {
  return dot(c, vec3(0.299, 0.587, 0.114));
}

void main() {
  vec2 uv = v_uv;
  vec3 c = texture(u_tex, uv).rgb;
  vec3 n = texture(u_tex, uv + vec2(0.0, -u_texel.y)).rgb;
  vec3 s = texture(u_tex, uv + vec2(0.0, u_texel.y)).rgb;
  vec3 e = texture(u_tex, uv + vec2(u_texel.x, 0.0)).rgb;
  vec3 w = texture(u_tex, uv + vec2(-u_texel.x, 0.0)).rgb;
  vec3 nw = texture(u_tex, uv + vec2(-u_texel.x, -u_texel.y)).rgb;
  vec3 ne = texture(u_tex, uv + vec2(u_texel.x, -u_texel.y)).rgb;
  vec3 sw = texture(u_tex, uv + vec2(-u_texel.x, u_texel.y)).rgb;
  vec3 se = texture(u_tex, uv + vec2(u_texel.x, u_texel.y)).rgb;

  // Sobel edge gradient (push thin dark ink lines crisply)
  float gx = -luma(nw) - 2.0 * luma(w) - luma(sw) + luma(ne) + 2.0 * luma(e) + luma(se);
  float gy = -luma(nw) - 2.0 * luma(n) - luma(ne) + luma(sw) + 2.0 * luma(s) + luma(se);
  float grad = clamp(length(vec2(gx, gy)), 0.0, 1.0);

  // Subtle unsharp mask clamped against halo ringing around text
  vec3 blur = (n + s + e + w + nw + ne + sw + se) * 0.125;
  vec3 minC = min(c, min(min(n, s), min(e, w)));
  vec3 maxC = max(c, max(max(n, s), max(e, w)));
  vec3 sharp = clamp(c + (c - blur) * (0.42 + grad * 0.25), minC, maxC);

  // Lightly deepen detected dark line art while keeping bright paper clean
  float lc = luma(sharp);
  vec3 finalRgb = mix(sharp, sharp * (1.0 - grad * 0.08 * (1.0 - lc)), step(0.12, grad));
  outColor = vec4(clamp(finalRgb, 0.0, 1.0), 1.0);
}`;

let cachedGlCheck: UpscaleCheckResult | null = null;
let sharedCanvas: HTMLCanvasElement | null = null;
let sharedGl: WebGL2RenderingContext | null = null;
let sharedProg: WebGLProgram | null = null;
let sharedVao: WebGLVertexArrayObject | null = null;

export function checkUpscalerDeviceSupport(): UpscaleCheckResult {
  if (cachedGlCheck) return cachedGlCheck;
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { supported: false, reason: 'Page clearing needs a browser screen.' };
  }

  const nav = navigator as Navigator & { deviceMemory?: number };
  if (nav.deviceMemory !== undefined && nav.deviceMemory <= 2) {
    cachedGlCheck = {
      supported: false,
      reason: 'Turned off automatically because this device has low memory.',
    };
    return cachedGlCheck;
  }
  if (nav.hardwareConcurrency !== undefined && nav.hardwareConcurrency <= 2) {
    cachedGlCheck = {
      supported: false,
      reason: 'Turned off automatically because this device has limited speed.',
    };
    return cachedGlCheck;
  }

  try {
    const test = document.createElement('canvas');
    const gl = test.getContext('webgl2');
    if (!gl) {
      cachedGlCheck = {
        supported: false,
        reason: 'Turned off automatically because your browser does not support fast graphics.',
      };
      return cachedGlCheck;
    }
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (dbg) {
      const renderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
      if (/swiftshader|llvmpipe|software|basic render/i.test(renderer)) {
        const lose = gl.getExtension('WEBGL_lose_context');
        lose?.loseContext();
        cachedGlCheck = {
          supported: false,
          reason: 'Turned off automatically because this device uses slow software graphics.',
        };
        return cachedGlCheck;
      }
    }
    const lose = gl.getExtension('WEBGL_lose_context');
    lose?.loseContext();
  } catch {
    cachedGlCheck = {
      supported: false,
      reason: 'Turned off automatically because fast graphics could not be started.',
    };
    return cachedGlCheck;
  }

  cachedGlCheck = { supported: true };
  return cachedGlCheck;
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const err = gl.getShaderInfoLog(sh) || 'Shader error';
    gl.deleteShader(sh);
    throw new Error(err);
  }
  return sh;
}

function ensurePipeline(): { gl: WebGL2RenderingContext; canvas: HTMLCanvasElement; prog: WebGLProgram; vao: WebGLVertexArrayObject } {
  if (sharedGl && sharedCanvas && sharedProg && sharedVao) {
    return { gl: sharedGl, canvas: sharedCanvas, prog: sharedProg, vao: sharedVao };
  }
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { antialias: false, preserveDrawingBuffer: true });
  if (!gl) throw new Error('WebGL2 unavailable');
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(prog) || 'Program link failed');
  }

  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);
  const vbo = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    gl.STATIC_DRAW,
  );
  const loc = gl.getAttribLocation(prog, 'a_pos');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  sharedCanvas = canvas;
  sharedGl = gl;
  sharedProg = prog;
  sharedVao = vao;
  return { gl, canvas, prog, vao };
}

export interface UpscaledResult {
  blob: Blob;
  elapsedMs: number;
  skipped: boolean;
  tooSlow?: boolean;
}

/**
 * Upscale & clean a page blob by up to 2x only when its natural width is smaller than
 * the target screen pixel width. Returns original blob skipped if already sharp enough.
 */
export async function upscalePageIfSmall(
  sourceBlob: Blob,
  targetPixelWidth: number,
  maxOutputDim = 2400,
): Promise<UpscaledResult> {
  const bmp = await createImageBitmap(sourceBlob);
  try {
    // Only run when page is actually small/blurry for this screen.
    if (bmp.width >= targetPixelWidth * 0.92 && bmp.width >= 1000) {
      return { blob: sourceBlob, elapsedMs: 0, skipped: true };
    }
    const scale = Math.min(2, maxOutputDim / Math.max(bmp.width, bmp.height));
    if (scale <= 1.05) {
      return { blob: sourceBlob, elapsedMs: 0, skipped: true };
    }

    const t0 = performance.now();
    const { gl, canvas, prog, vao } = ensurePipeline();
    const outW = Math.max(1, Math.round(bmp.width * scale));
    const outH = Math.max(1, Math.round(bmp.height * scale));
    canvas.width = outW;
    canvas.height = outH;
    gl.viewport(0, 0, outW, outH);

    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bmp);

    gl.useProgram(prog);
    gl.bindVertexArray(vao);
    gl.uniform1i(gl.getUniformLocation(prog, 'u_tex'), 0);
    gl.uniform2f(gl.getUniformLocation(prog, 'u_texel'), 1 / bmp.width, 1 / bmp.height);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.finish();
    gl.deleteTexture(tex);

    const outBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/webp', 0.9),
    );
    const elapsedMs = performance.now() - t0;
    if (!outBlob) return { blob: sourceBlob, elapsedMs, skipped: true };

    return {
      blob: outBlob,
      elapsedMs,
      skipped: false,
      tooSlow: elapsedMs > 480,
    };
  } finally {
    bmp.close();
  }
}
