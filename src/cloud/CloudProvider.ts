import {
  CloudError,
  type CloudProvider,
  type CloudProviderId,
} from '../types/cloud';
import { GoogleDriveProvider } from './GoogleDriveProvider';
import { DropboxProvider } from './DropboxProvider';
import { OneDriveProvider } from './OneDriveProvider';

const providers = new Map<CloudProviderId, CloudProvider>();

export function getCloudProviders(): CloudProvider[] {
  if (providers.size === 0) {
    const gd = new GoogleDriveProvider();
    const dbx = new DropboxProvider();
    const od = new OneDriveProvider();
    providers.set(gd.id, gd);
    providers.set(dbx.id, dbx);
    providers.set(od.id, od);
  }
  return Array.from(providers.values());
}

export function getCloudProvider(id: CloudProviderId): CloudProvider {
  if (providers.size === 0) getCloudProviders();
  const p = providers.get(id);
  if (!p) throw new CloudError('UNSUPPORTED', `Unknown cloud provider: ${id}`);
  return p;
}

/** Execute an async fetch operation with exponential backoff + jitter on 429/5xx. */
export async function fetchWithBackoff(
  input: RequestInfo | URL,
  init: RequestInit,
  maxRetries = 3,
): Promise<Response> {
  let attempt = 0;
  while (true) {
    let res: Response;
    try {
      res = await fetch(input, init);
    } catch (err) {
      if (init.signal?.aborted) {
        throw new CloudError('CANCELLED', 'Download cancelled.', false);
      }
      if (attempt < maxRetries) {
        await sleep(300 * Math.pow(2, attempt) + Math.random() * 200, init.signal);
        attempt++;
        continue;
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new CloudError(
        /cors|failed to fetch|load failed/i.test(msg) ? 'NETWORK' : 'NETWORK',
        `Network request failed (${msg}). Check your internet connection and retry.`,
        true,
      );
    }

    if ((res.status === 429 || res.status === 503 || res.status === 502) && attempt < maxRetries) {
      const retryAfter = Number(res.headers.get('Retry-After'));
      const delayMs =
        Number.isFinite(retryAfter) && retryAfter > 0
          ? retryAfter * 1000
          : 500 * Math.pow(2, attempt) + Math.random() * 250;
      await sleep(Math.min(delayMs, 10000), init.signal);
      attempt++;
      continue;
    }

    return res;
  }
}

function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    if (signal) {
      const onAbort = () => {
        clearTimeout(t);
        reject(new CloudError('CANCELLED', 'Cancelled.', false));
      };
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/** Read a Response body into a Blob while reporting byte progress. */
export async function readResponseBlobWithProgress(
  res: Response,
  expectedTotal?: number,
  onProgress?: (loaded: number, total?: number) => void,
): Promise<Blob> {
  const headerLen = res.headers.get('Content-Length');
  const total = expectedTotal ?? (headerLen ? Number(headerLen) : undefined);

  if (!res.body || !onProgress) {
    const b = await res.blob();
    onProgress?.(b.size, total ?? b.size);
    return b;
  }

  const reader = res.body.getReader();
  const chunks: BlobPart[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer);
      loaded += value.byteLength;
      onProgress(loaded, total);
    }
  }
  return new Blob(chunks, {
    type: res.headers.get('Content-Type') || 'application/octet-stream',
  });
}
