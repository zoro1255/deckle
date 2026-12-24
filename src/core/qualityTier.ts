import type { AppSettings, QualityMode } from '../types/library';
import { detectPlatformCapabilities } from './platform';

export type EffectiveQuality = 'high' | 'medium' | 'low';

/**
 * Picks an automatic starting 3D & effects quality tier from safe device signals.
 * Avoids throwing on browsers that omit deviceMemory or hardwareConcurrency.
 */
export function detectInitialQualityTier(gl?: WebGLRenderingContext | WebGL2RenderingContext | null): EffectiveQuality {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const cores = nav.hardwareConcurrency || 4;
  const memGb = nav.deviceMemory || 4;
  const isSmallViewport = typeof window !== 'undefined' && window.innerWidth < 720;

  let isSoftwareRenderer = false;
  if (gl) {
    try {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      if (dbg) {
        const renderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
        if (/swiftshader|llvmpipe|software|mesa offscreen/i.test(renderer)) {
          isSoftwareRenderer = true;
        }
      }
    } catch {
      // Extension blocked by browser privacy policy — ignore cleanly
    }
  }

  if (isSoftwareRenderer || cores <= 2 || memGb <= 2) {
    return 'low';
  }
  if (isSmallViewport || cores <= 4 || memGb <= 4) {
    return 'medium';
  }
  return 'high';
}

export function resolveQualityTier(
  mode: QualityMode,
  autoTier: EffectiveQuality,
): EffectiveQuality {
  if (mode === 'auto') return autoTier;
  return mode;
}

export function stepDownQuality(current: EffectiveQuality): EffectiveQuality | null {
  if (current === 'high') return 'medium';
  if (current === 'medium') return 'low';
  return null;
}

export function shouldEnableVisualEffects(
  settings: Pick<AppSettings, 'visualEffects' | 'reduceAnimations'>,
  quality: EffectiveQuality,
): boolean {
  if (!settings.visualEffects || settings.reduceAnimations) return false;
  if (quality === 'low') return false;
  const caps = detectPlatformCapabilities();
  if (caps.prefersReducedMotion || !caps.hasWebGL) return false;
  return true;
}
