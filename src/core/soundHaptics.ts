import { detectPlatformCapabilities } from './platform';

let audioCtx: AudioContext | null = null;

/** Subtle paper-turn brush synthesized locally with Web Audio (off by default). */
export function playPageTurnSound(enabled: boolean): void {
  if (!enabled) return;
  const caps = detectPlatformCapabilities();
  if (!caps.hasWebAudio) return;
  try {
    const Ctor =
      window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    if (!audioCtx) audioCtx = new Ctor();
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume();
    }
    const duration = 0.085;
    const sampleCount = Math.floor(audioCtx.sampleRate * duration);
    const buffer = audioCtx.createBuffer(1, sampleCount, audioCtx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      const env = Math.sin((i / sampleCount) * Math.PI);
      data[i] = (Math.random() * 2 - 1) * env * 0.09;
    }
    const src = audioCtx.createBufferSource();
    src.buffer = buffer;
    const filter = audioCtx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1400;
    filter.Q.value = 0.9;
    src.connect(filter);
    filter.connect(audioCtx.destination);
    src.start();
  } catch {
    // Ignore autoplay or restricted Web Audio errors
  }
}

/** Tiny haptic tap via feature-detected Vibration API (off by default). */
export function triggerHaptic(enabled: boolean, ms = 10): void {
  if (!enabled) return;
  const caps = detectPlatformCapabilities();
  if (!caps.hasVibration) return;
  try {
    navigator.vibrate(ms);
  } catch {
    // Ignore vibration denial
  }
}
