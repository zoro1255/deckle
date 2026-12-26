/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

declare const __HAS_CUSTOM_BOOKCASE_GLB__: boolean;

declare module 'n8ao' {
  import type * as THREE from 'three';
  import type { Pass } from 'postprocessing';

  export interface N8AOConfiguration {
    aoSamples: number;
    aoRadius: number;
    aoTones: number;
    denoiseSamples: number;
    denoiseRadius: number;
    distanceFalloff: number;
    intensity: number;
    denoiseIterations: number;
    renderMode: 0 | 1 | 2 | 3 | 4;
    color: THREE.Color;
    gammaCorrection: boolean;
    screenSpaceRadius: boolean;
    halfRes: boolean;
    depthAwareUpsampling: boolean;
    colorMultiply: boolean;
    transparencyAware: boolean;
    accumulate: boolean;
    neuralDenoise: boolean;
    depthMips: boolean;
  }

  export class N8AOPostPass extends Pass {
    configuration: N8AOConfiguration;
    autosetGamma: boolean;
    constructor(scene: THREE.Scene, camera: THREE.Camera, width?: number, height?: number);
    setSize(width: number, height: number): void;
    dispose(): void;
  }
}

declare module 'libarchive-wasm' {
  export interface LibarchiveModule {
    _free: (ptr: number) => void;
    _malloc: (size: number) => number;
    HEAP8: Int8Array;
    locateFile: (url: string, scriptDirectory: string) => string;
  }
  export type LibarchiveWasm = { module: LibarchiveModule } & Record<string, unknown>;
  export function libarchiveWasm(
    options?: Partial<LibarchiveModule>,
  ): Promise<LibarchiveWasm>;
  export class ArchiveReaderEntry {
    getFiletype(): string;
    getPathname(): string;
    getSize(): number;
    isEncrypted(): boolean;
    readData(): Int8Array | undefined;
    skipData(): void;
  }
  export class ArchiveReader {
    constructor(libarchive: LibarchiveWasm, data: Int8Array, passphrase?: string);
    free(): void;
    hasEncryptedData(): boolean | null;
    entries(): Generator<ArchiveReaderEntry, void, unknown>;
  }
}
