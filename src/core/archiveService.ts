import type { ComicInfoMetadata, FormatType } from '../types/library';
import type {
  ArchiveEntrySummary,
  ArchiveWorkerRequest,
  ArchiveWorkerResponse,
  InspectArchiveResult,
} from '../types/worker';

let workerInstance: Worker | null = null;
let nextRequestId = 1;
const pending = new Map<
  number,
  { resolve: (res: ArchiveWorkerResponse) => void; reject: (err: Error) => void }
>();

function getWorker(): Worker {
  if (!workerInstance) {
    workerInstance = new Worker(new URL('../workers/archive.worker.ts', import.meta.url), {
      type: 'module',
    });
    workerInstance.onmessage = (e: MessageEvent<ArchiveWorkerResponse>) => {
      const res = e.data;
      const entry = pending.get(res.id);
      if (!entry) return;
      pending.delete(res.id);
      if (res.ok) entry.resolve(res);
      else entry.reject(new Error(res.error));
    };
    workerInstance.onerror = (err) => {
      const message = err.message || 'Archive worker crashed unexpectedly.';
      for (const [, p] of pending) p.reject(new Error(message));
      pending.clear();
      workerInstance = null;
    };
  }
  return workerInstance;
}

function send(req: ArchiveWorkerRequest): Promise<ArchiveWorkerResponse> {
  return new Promise((resolve, reject) => {
    pending.set(req.id, { resolve, reject });
    getWorker().postMessage(req);
  });
}

export async function inspectArchiveBlob(
  blob: Blob,
  fileName: string,
  hintFormat?: FormatType,
  maxCoverWidth = 360,
  maxCoverHeight = 540,
): Promise<InspectArchiveResult> {
  const res = await send({
    id: nextRequestId++,
    type: 'inspect',
    source: { kind: 'blob', blob, fileName, hintFormat },
    maxCoverWidth,
    maxCoverHeight,
  });
  if (!res.ok || res.type !== 'inspect') throw new Error('Unexpected worker response.');
  return res.result;
}

export interface OpenedArchiveSession {
  sessionId: string;
  entries: ArchiveEntrySummary[];
  pageCount: number;
  comicInfo?: ComicInfoMetadata;
  streaming: boolean;
  getPageBlob(pageIndex: number): Promise<{ blob: Blob; name: string }>;
  getThumbnailBlob(pageIndex: number, maxWidth?: number, maxHeight?: number): Promise<Blob>;
  close(): Promise<void>;
}

export async function openArchiveSession(
  source:
    | { kind: 'blob'; blob: Blob; fileName: string; format: FormatType }
    | {
        kind: 'http-range';
        url: string;
        headers: Record<string, string>;
        fileName: string;
        format: FormatType;
      },
): Promise<OpenedArchiveSession> {
  const sessionId = `arch-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  const res = await send({
    id: nextRequestId++,
    type: 'open',
    sessionId,
    source,
  });
  if (!res.ok || res.type !== 'open') throw new Error('Unexpected worker response.');

  let closed = false;

  return {
    sessionId,
    entries: res.entries,
    pageCount: res.pageCount,
    comicInfo: res.comicInfo,
    streaming: res.streaming,
    async getPageBlob(pageIndex: number) {
      if (closed) throw new Error('Archive session closed.');
      const r = await send({
        id: nextRequestId++,
        type: 'extract-page',
        sessionId,
        pageIndex,
      });
      if (!r.ok || r.type !== 'extract-page') throw new Error('Failed to extract page.');
      return { blob: new Blob([r.bytes], { type: r.mime }), name: r.name };
    },
    async getThumbnailBlob(pageIndex: number, maxWidth = 180, maxHeight = 260) {
      if (closed) throw new Error('Archive session closed.');
      const r = await send({
        id: nextRequestId++,
        type: 'extract-thumbnail',
        sessionId,
        pageIndex,
        maxWidth,
        maxHeight,
      });
      if (!r.ok || r.type !== 'extract-thumbnail') {
        throw new Error('Failed to extract thumbnail.');
      }
      return new Blob([r.bytes], { type: r.mime });
    },
    async close() {
      if (closed) return;
      closed = true;
      try {
        await send({ id: nextRequestId++, type: 'close', sessionId });
      } catch {
        // Ignore close errors
      }
    },
  };
}
