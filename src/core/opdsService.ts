/**
 * Optional OPDS 1.2 Atom catalog & WebDAV directory client.
 * NOTE: Direct browser access requires the remote server (e.g. Komga, Kavita, Nextcloud)
 * to emit permissive CORS headers for this origin. Otherwise the browser blocks the request.
 */
export interface RemoteCatalogEntry {
  id: string;
  title: string;
  author?: string;
  href: string;
  type: 'folder' | 'file';
  mimeType?: string;
  sizeBytes?: number;
}

function buildAuthHeaders(username?: string, password?: string): Record<string, string> {
  if (!username) return {};
  const token = btoa(`${username}:${password ?? ''}`);
  return { Authorization: `Basic ${token}` };
}

function mapCorsOrFetchError(err: unknown, url: string): Error {
  const msg = err instanceof Error ? err.message : String(err);
  if (/failed to fetch|networkerror|load failed|cors/i.test(msg)) {
    return new Error(
      `Could not reach ${url}. Your browser blocked this connection because the home server did not give permission to share files with this web address.`,
    );
  }
  return new Error(msg);
}

export async function fetchOpdsFeed(
  url: string,
  username?: string,
  password?: string,
): Promise<{ title: string; entries: RemoteCatalogEntry[] }> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: {
        Accept: 'application/atom+xml, application/xml, text/xml',
        ...buildAuthHeaders(username, password),
      },
    });
  } catch (err) {
    throw mapCorsOrFetchError(err, url);
  }
  if (!res.ok) {
    throw new Error(`OPDS server returned HTTP ${res.status} (${res.statusText}).`);
  }
  const xml = await res.text();
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('The server response was not valid OPDS Atom XML.');
  }
  const feedTitle = doc.querySelector('feed > title')?.textContent?.trim() || 'OPDS Catalog';
  const entries: RemoteCatalogEntry[] = [];
  const base = new URL(url);

  doc.querySelectorAll('feed > entry').forEach((node, idx) => {
    const title = node.querySelector('title')?.textContent?.trim() || `Item ${idx + 1}`;
    const author = node.querySelector('author > name')?.textContent?.trim();
    const links = Array.from(node.querySelectorAll('link'));
    const acq = links.find((l) =>
      (l.getAttribute('rel') || '').includes('opds-spec.org/acquisition'),
    );
    const nav = links.find((l) => {
      const t = l.getAttribute('type') || '';
      return t.includes('application/atom+xml');
    });
    const chosen = acq ?? nav ?? links[0];
    if (!chosen) return;
    const rawHref = chosen.getAttribute('href');
    if (!rawHref) return;
    const absHref = new URL(rawHref, base).toString();
    const mimeType = chosen.getAttribute('type') || undefined;
    entries.push({
      id: node.querySelector('id')?.textContent?.trim() || absHref,
      title,
      author,
      href: absHref,
      type: acq ? 'file' : 'folder',
      mimeType,
    });
  });

  return { title: feedTitle, entries };
}

export async function listWebDavDirectory(
  url: string,
  username?: string,
  password?: string,
): Promise<RemoteCatalogEntry[]> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'PROPFIND',
      headers: {
        Depth: '1',
        Accept: 'application/xml, text/xml',
        ...buildAuthHeaders(username, password),
      },
    });
  } catch (err) {
    throw mapCorsOrFetchError(err, url);
  }
  if (!res.ok) {
    throw new Error(`WebDAV server returned HTTP ${res.status} (${res.statusText}).`);
  }
  const xml = await res.text();
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('The WebDAV PROPFIND response was not valid XML.');
  }

  const base = new URL(url);
  const responses = Array.from(doc.getElementsByTagNameNS('*', 'response'));
  const entries: RemoteCatalogEntry[] = [];

  for (const r of responses) {
    const href = r.getElementsByTagNameNS('*', 'href')[0]?.textContent?.trim();
    if (!href) continue;
    const abs = new URL(href, base).toString();
    if (abs.replace(/\/+$/, '') === base.toString().replace(/\/+$/, '')) continue;
    const isCollection = r.getElementsByTagNameNS('*', 'collection').length > 0;
    const displayName = r.getElementsByTagNameNS('*', 'displayname')[0]?.textContent?.trim();
    const lenRaw = r.getElementsByTagNameNS('*', 'getcontentlength')[0]?.textContent?.trim();
    const contentType = r.getElementsByTagNameNS('*', 'getcontenttype')[0]?.textContent?.trim();
    const fallbackName = decodeURIComponent(abs.split('/').filter(Boolean).pop() || href);
    entries.push({
      id: abs,
      title: displayName || fallbackName,
      href: abs,
      type: isCollection ? 'folder' : 'file',
      mimeType: contentType,
      sizeBytes: lenRaw ? Number(lenRaw) : undefined,
    });
  }
  return entries;
}

export async function downloadRemoteEntry(
  url: string,
  username?: string,
  password?: string,
): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: buildAuthHeaders(username, password),
    });
  } catch (err) {
    throw mapCorsOrFetchError(err, url);
  }
  if (!res.ok) {
    throw new Error(`Failed to download remote file: HTTP ${res.status}.`);
  }
  return res.blob();
}
