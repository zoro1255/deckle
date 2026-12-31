// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  canToggleFullscreen,
  enterFullscreen,
  exitFullscreen,
  isFullscreen,
  isFullscreenSync,
  subscribeFullscreenChange,
  toggleFullscreen,
} from '../core/fullscreen';

function resetDocFullscreenMock() {
  Object.defineProperty(document, 'fullscreenEnabled', {
    configurable: true,
    value: true,
  });
  Object.defineProperty(document, 'fullscreenElement', {
    configurable: true,
    writable: true,
    value: null,
  });
  Object.defineProperty(document.documentElement, 'requestFullscreen', {
    configurable: true,
    writable: true,
    value: undefined,
  });
  Object.defineProperty(document, 'exitFullscreen', {
    configurable: true,
    writable: true,
    value: undefined,
  });
}

describe('fullscreen helper', () => {
  beforeEach(() => {
    resetDocFullscreenMock();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetDocFullscreenMock();
  });

  it('reports unsupported when browser has no requestFullscreen API', () => {
    expect(canToggleFullscreen()).toBe(false);
    expect(isFullscreenSync()).toBe(false);
  });

  it('enters, exits, toggles, and notifies listeners via standard Fullscreen API', async () => {
    const req = vi.fn(async () => {
      Object.defineProperty(document, 'fullscreenElement', {
        configurable: true,
        writable: true,
        value: document.documentElement,
      });
      document.dispatchEvent(new Event('fullscreenchange'));
    });
    const exit = vi.fn(async () => {
      Object.defineProperty(document, 'fullscreenElement', {
        configurable: true,
        writable: true,
        value: null,
      });
      document.dispatchEvent(new Event('fullscreenchange'));
    });

    Object.defineProperty(document.documentElement, 'requestFullscreen', {
      configurable: true,
      writable: true,
      value: req,
    });
    Object.defineProperty(document, 'exitFullscreen', {
      configurable: true,
      writable: true,
      value: exit,
    });

    expect(canToggleFullscreen()).toBe(true);

    const events: boolean[] = [];
    const unsub = subscribeFullscreenChange((fs) => events.push(fs));

    expect(await toggleFullscreen()).toBe(true);
    expect(req).toHaveBeenCalledTimes(1);
    expect(await isFullscreen()).toBe(true);

    expect(await toggleFullscreen()).toBe(false);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(await isFullscreen()).toBe(false);

    // Calling exit when already exited is a safe no-op
    expect(await exitFullscreen()).toBe(false);
    expect(exit).toHaveBeenCalledTimes(1);

    expect(events).toEqual([true, false]);
    unsub();
  });

  it('retries requestFullscreen without options if options object throws', async () => {
    let calls = 0;
    const req = vi.fn(async (opts?: FullscreenOptions) => {
      calls += 1;
      if (opts) throw new TypeError('Options unsupported');
      Object.defineProperty(document, 'fullscreenElement', {
        configurable: true,
        writable: true,
        value: document.documentElement,
      });
    });

    Object.defineProperty(document.documentElement, 'requestFullscreen', {
      configurable: true,
      writable: true,
      value: req,
    });

    expect(await enterFullscreen()).toBe(true);
    expect(calls).toBe(2);
    expect(req).toHaveBeenNthCalledWith(1, { navigationUI: 'hide' });
    expect(req).toHaveBeenNthCalledWith(2);
  });
});
