import type { ComicInfoMetadata, FormatType } from './library';

export interface ArchiveEntrySummary {
  index: number;
  name: string;
  size: number;
  isImage: boolean;
}

export interface InspectArchiveResult {
  format: FormatType;
  entries: ArchiveEntrySummary[];
  pageCount: number;
  comicInfo?: ComicInfoMetadata;
  hasEpubMimetype: boolean;
  hasEpubContainer: boolean;
  hasOpfFixedLayout: boolean;
  isEncryptedOrDrm: boolean;
  drmReason?: string;
  error?: string;
  detectionReason: string;
  coverBytes?: Uint8Array;
  coverMime?: string;
  coverAspectRatio?: number;
  spineColor?: string;
}

export type ArchiveWorkerRequest =
  | {
      id: number;
      type: 'inspect';
      source: { kind: 'blob'; blob: Blob; fileName: string; hintFormat?: FormatType };
      maxCoverWidth?: number;
      maxCoverHeight?: number;
    }
  | {
      id: number;
      type: 'open';
      sessionId: string;
      source:
        | { kind: 'blob'; blob: Blob; fileName: string; format: FormatType }
        | {
            kind: 'http-range';
            url: string;
            headers: Record<string, string>;
            fileName: string;
            format: FormatType;
          };
    }
  | {
      id: number;
      type: 'extract-page';
      sessionId: string;
      pageIndex: number;
    }
  | {
      id: number;
      type: 'extract-thumbnail';
      sessionId: string;
      pageIndex: number;
      maxWidth: number;
      maxHeight: number;
    }
  | {
      id: number;
      type: 'close';
      sessionId: string;
    };

export type ArchiveWorkerResponse =
  | { id: number; ok: true; type: 'inspect'; result: InspectArchiveResult }
  | {
      id: number;
      ok: true;
      type: 'open';
      entries: ArchiveEntrySummary[];
      comicInfo?: ComicInfoMetadata;
      pageCount: number;
      streaming: boolean;
    }
  | {
      id: number;
      ok: true;
      type: 'extract-page';
      bytes: ArrayBuffer;
      mime: string;
      name: string;
    }
  | {
      id: number;
      ok: true;
      type: 'extract-thumbnail';
      bytes: ArrayBuffer;
      mime: string;
    }
  | { id: number; ok: true; type: 'close' }
  | { id: number; ok: false; error: string; code?: string };
