/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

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
