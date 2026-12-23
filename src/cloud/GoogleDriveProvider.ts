import { APP_CONFIG } from '../config/appConfig';
import {
  CloudError,
  type CloudAccount,
  type CloudDownloadOptions,
  type CloudDownloadResult,
  type CloudFile,
  type CloudListResult,
  type CloudProvider,
  type GoogleAccessMode,
} from '../types/cloud';
import {
  clearToken,
  getTokenEvenIfExpired,
  getValidToken,
  loadSavedAccounts,
  removeAccountRecord,
  setToken,
  upsertAccount,
} from './tokenStore';
import { fetchWithBackoff, readResponseBlobWithProgress } from './CloudProvider';

const GIS_SCRIPT_URL = 'https://accounts.google.com/gsi/client';
const GAPI_SCRIPT_URL = 'https://apis.google.com/js/api.js';
const DRIVE_API = 'https://www.googleapis.com/drive/v3';

const SCOPE_FILE = 'https://www.googleapis.com/auth/drive.file';
const SCOPE_READONLY = 'https://www.googleapis.com/auth/drive.readonly';

const NATIVE_EXPORT_MAP: Record<string, string> = {
  'application/vnd.google-apps.document': 'application/pdf',
  'application/vnd.google-apps.spreadsheet': 'application/pdf',
  'application/vnd.google-apps.presentation': 'application/pdf',
  'application/vnd.google-apps.drawing': 'application/pdf',
};

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

interface GoogleGlobals {
  google?: {
    accounts?: {
      oauth2?: {
        initTokenClient: (cfg: {
          client_id: string;
          scope: string;
          callback: (resp: GoogleTokenResponse) => void;
          error_callback?: (err: { type?: string; message?: string }) => void;
          hint?: string;
        }) => { requestAccessToken: (override?: { prompt?: string; hint?: string }) => void };
        revoke: (token: string, done?: () => void) => void;
      };
    };
    picker?: {
      PickerBuilder: new () => GooglePickerBuilder;
      DocsView: new (viewId?: string) => GoogleDocsView;
      ViewId: { DOCS: string };
      Feature: { MULTISELECT_ENABLED: string };
      Action: { PICKED: string; CANCEL: string };
      Response: { ACTION: string; DOCUMENTS: string };
      Document: {
        ID: string;
        NAME: string;
        MIME_TYPE: string;
        SIZE_BYTES: string;
      };
    };
  };
  gapi?: {
    load: (name: string, opts: { callback: () => void; onerror?: () => void }) => void;
  };
}

interface GoogleDocsView {
  setIncludeFolders(enabled: boolean): GoogleDocsView;
  setSelectFolderEnabled(enabled: boolean): GoogleDocsView;
  setMimeTypes(mimes: string): GoogleDocsView;
}

interface GooglePickerBuilder {
  enableFeature(feature: string): GooglePickerBuilder;
  setOAuthToken(token: string): GooglePickerBuilder;
  setDeveloperKey(key: string): GooglePickerBuilder;
  setAppId(appId: string): GooglePickerBuilder;
  addView(view: GoogleDocsView): GooglePickerBuilder;
  setCallback(cb: (data: Record<string, unknown>) => void): GooglePickerBuilder;
  build(): { setVisible(visible: boolean): void };
}

function g(): GoogleGlobals {
  return window as unknown as GoogleGlobals;
}

function loadScriptOnce(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      if ((existing as HTMLScriptElement).dataset.loaded === 'true') {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error(`Failed to load ${src}`)), {
        once: true,
      });
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.defer = true;
    script.onload = () => {
      script.dataset.loaded = 'true';
      resolve();
    };
    script.onerror = () =>
      reject(new CloudError('NETWORK', `Could not load Google script (${src}).`, true));
    document.head.appendChild(script);
  });
}

async function ensureGisLoaded(): Promise<void> {
  await loadScriptOnce(GIS_SCRIPT_URL);
  if (!g().google?.accounts?.oauth2) {
    throw new CloudError(
      'UNKNOWN',
      'Google Identity Services loaded but oauth2 API is unavailable.',
    );
  }
}

async function ensurePickerLoaded(): Promise<void> {
  await loadScriptOnce(GAPI_SCRIPT_URL);
  await new Promise<void>((resolve, reject) => {
    const gapi = g().gapi;
    if (!gapi) return reject(new CloudError('UNKNOWN', 'Google API loader missing.'));
    gapi.load('picker', {
      callback: () => resolve(),
      onerror: () => reject(new CloudError('NETWORK', 'Failed to load Google Picker API.', true)),
    });
  });
}

interface DriveApiFile {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  md5Checksum?: string;
  thumbnailLink?: string;
  parents?: string[];
  exportLinks?: Record<string, string>;
}

function mapDriveFile(f: DriveApiFile, accountId: string): CloudFile {
  const isFolder = f.mimeType === 'application/vnd.google-apps.folder';
  const isNative = f.mimeType in NATIVE_EXPORT_MAP;
  return {
    id: f.id,
    name: f.name,
    mimeType: f.mimeType,
    isFolder,
    sizeBytes: f.size ? Number(f.size) : undefined,
    modifiedTime: f.modifiedTime,
    checksum: f.md5Checksum,
    thumbnailUrl: f.thumbnailLink,
    parentId: f.parents?.[0],
    isNativeWorkspaceDoc: isNative,
    exportLinks: f.exportLinks,
    providerId: 'google-drive',
    accountId,
  };
}

function mapDriveHttpError(status: number, bodyText: string): CloudError {
  if (status === 401) {
    return new CloudError(
      'TOKEN_EXPIRED',
      'Your Google Drive session expired. Reconnect Drive to continue — your reading position is saved.',
      true,
      401,
    );
  }
  if (status === 403) {
    if (/exportSizeLimitExceeded/i.test(bodyText)) {
      return new CloudError(
        'EXPORT_TOO_LARGE',
        'This Google Doc/Sheet exceeds Google’s 10 MB files.export limit. Download it as PDF directly from Google Drive and import it locally.',
        false,
        403,
      );
    }
    if (/rateLimitExceeded|userRateLimitExceeded/i.test(bodyText)) {
      return new CloudError(
        'RATE_LIMITED',
        'Google Drive rate limit reached. Please wait a moment and retry.',
        true,
        403,
      );
    }
    return new CloudError(
      'FORBIDDEN',
      'Access denied by Google Drive. If using Quick Pick mode, pick this file again to re-grant access.',
      false,
      403,
    );
  }
  if (status === 404) {
    return new CloudError(
      'NOT_FOUND',
      'This file was moved, deleted, or is no longer accessible in Google Drive.',
      false,
      404,
    );
  }
  if (status === 429) {
    return new CloudError(
      'RATE_LIMITED',
      'Too many requests to Google Drive. Retry in a few seconds.',
      true,
      429,
    );
  }
  return new CloudError(
    'UNKNOWN',
    `Google Drive returned HTTP ${status}.`,
    status >= 500,
    status,
  );
}

/**
 * Google Drive provider (P1).
 * Uses Google Identity Services (GIS) OAuth2 Token Client + Drive API v3 + Google Picker.
 * Strictly read-only toward the user's Drive.
 *
 * NOTE on Range headers:
 * Browser fetch() with Authorization: Bearer + Range against Drive API v3 ?alt=media
 * frequently hits CORS/preflight restrictions on Google's media redirect domains.
 * We attempt Range when requested and transparently fall back to full download with progress.
 */
export class GoogleDriveProvider implements CloudProvider {
  readonly id = 'google-drive' as const;
  readonly displayName = 'Google Drive';
  readonly priority = 'P1' as const;
  readonly supportsPicker = true;
  readonly supportsRangeHeaderNote =
    'Attempts HTTP Range requests first; falls back automatically to full download with progress if CORS/preflight blocks Google Drive media redirects.';

  isConfigured(): boolean {
    const id = APP_CONFIG.env.googleClientId;
    return Boolean(id && !id.startsWith('YOUR_'));
  }

  supportsFolderBrowse(account: CloudAccount): boolean {
    return account.accessMode === 'readonly';
  }

  getAccounts(): CloudAccount[] {
    return loadSavedAccounts('google-drive');
  }

  isLinked(accountId: string): boolean {
    return getValidToken(accountId) !== null;
  }

  private async requestToken(
    scope: string,
    prompt: string,
    hint?: string,
  ): Promise<GoogleTokenResponse> {
    if (!this.isConfigured()) {
      throw new CloudError(
        'NOT_CONFIGURED',
        'Google Drive is not configured yet. Add VITE_GOOGLE_CLIENT_ID to .env.local (see README Cloud Setup Guide).',
      );
    }
    await ensureGisLoaded();
    return new Promise((resolve, reject) => {
      const oauth2 = g().google!.accounts!.oauth2!;
      const client = oauth2.initTokenClient({
        client_id: APP_CONFIG.env.googleClientId,
        scope,
        hint,
        callback: (resp) => {
          if (resp.error || !resp.access_token) {
            const msg =
              resp.error === 'access_denied'
                ? 'Google Drive sign-in was cancelled or denied.'
                : resp.error_description || resp.error || 'No access token returned.';
            reject(new CloudError('AUTH_REQUIRED', msg, resp.error !== 'access_denied'));
            return;
          }
          resolve(resp);
        },
        error_callback: (err) => {
          reject(
            new CloudError(
              'AUTH_REQUIRED',
              err?.type === 'popup_closed'
                ? 'Google sign-in popup was closed before completing.'
                : `Google sign-in could not complete (${err?.type || 'popup_error'}). On iOS home-screen PWAs, popups may be blocked — try opening in Safari if needed.`,
              true,
            ),
          );
        },
      });
      client.requestAccessToken({ prompt, hint });
    });
  }

  private async fetchDriveUser(accessToken: string): Promise<{
    displayName: string;
    email?: string;
    avatarUrl?: string;
  }> {
    try {
      const res = await fetchWithBackoff(
        `${DRIVE_API}/about?fields=user(displayName,emailAddress,photoLink)`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
        1,
      );
      if (!res.ok) return { displayName: 'Google Account' };
      const data = (await res.json()) as {
        user?: { displayName?: string; emailAddress?: string; photoLink?: string };
      };
      return {
        displayName: data.user?.displayName || data.user?.emailAddress || 'Google Account',
        email: data.user?.emailAddress,
        avatarUrl: data.user?.photoLink,
      };
    } catch {
      return { displayName: 'Google Account' };
    }
  }

  async link(options?: {
    accessMode?: GoogleAccessMode;
    loginHint?: string;
  }): Promise<CloudAccount> {
    const mode: GoogleAccessMode = options?.accessMode ?? 'picker';
    const scope = mode === 'readonly' ? SCOPE_READONLY : SCOPE_FILE;
    const tok = await this.requestToken(scope, 'select_account', options?.loginHint);
    const user = await this.fetchDriveUser(tok.access_token!);
    const accountId = `google-drive:${user.email || user.displayName}:${mode}`;
    const expiresAt = setToken(
      accountId,
      tok.access_token!,
      Number(tok.expires_in ?? 3500),
      tok.scope ?? scope,
    );
    const account: CloudAccount = {
      id: accountId,
      providerId: 'google-drive',
      displayName: user.displayName,
      email: user.email,
      avatarUrl: user.avatarUrl,
      accessMode: mode,
      linkedAt: Date.now(),
      lastUsedAt: Date.now(),
      expiresAt,
      scope: tok.scope ?? scope,
    };
    upsertAccount(account);
    return account;
  }

  async trySilentReauth(account: CloudAccount): Promise<CloudAccount | null> {
    if (!this.isConfigured()) return null;
    const scope = account.accessMode === 'readonly' ? SCOPE_READONLY : SCOPE_FILE;
    try {
      const tok = await this.requestToken(scope, 'none', account.email);
      const expiresAt = setToken(
        account.id,
        tok.access_token!,
        Number(tok.expires_in ?? 3500),
        tok.scope ?? scope,
      );
      const updated: CloudAccount = {
        ...account,
        lastUsedAt: Date.now(),
        expiresAt,
      };
      upsertAccount(updated);
      return updated;
    } catch {
      return null;
    }
  }

  async revokeAccess(accountId: string): Promise<boolean> {
    const token = getTokenEvenIfExpired(accountId);
    if (!token) return false;
    try {
      await ensureGisLoaded();
      await new Promise<void>((resolve) => {
        g().google!.accounts!.oauth2!.revoke(token, () => resolve());
      });
      return true;
    } catch {
      return false;
    }
  }

  async unlink(accountId: string, revokeRemote = true): Promise<void> {
    if (revokeRemote) {
      await this.revokeAccess(accountId).catch(() => false);
    }
    removeAccountRecord(accountId);
  }

  private requireToken(accountId: string): string {
    const token = getValidToken(accountId);
    if (!token) {
      throw new CloudError(
        'TOKEN_EXPIRED',
        'Google Drive access expired or is not connected. Reconnect Drive to continue.',
        true,
        401,
      );
    }
    return token;
  }

  async pickFiles(accountId: string): Promise<CloudFile[]> {
    const token = this.requireToken(accountId);
    const apiKey = APP_CONFIG.env.googleApiKey;
    const appId = APP_CONFIG.env.googleAppId;
    if (!apiKey || apiKey.startsWith('YOUR_')) {
      throw new CloudError(
        'NOT_CONFIGURED',
        'Google Picker API key (VITE_GOOGLE_API_KEY) is missing in .env.local.',
      );
    }
    await ensurePickerLoaded();

    return new Promise<CloudFile[]>((resolve, reject) => {
      try {
        const pickerLib = g().google!.picker!;
        // Under drive.file, selecting a folder does NOT grant access to pre-existing child files.
        // We keep folder selection disabled so users select individual files reliably.
        const view = new pickerLib.DocsView(pickerLib.ViewId.DOCS)
          .setIncludeFolders(true)
          .setSelectFolderEnabled(false);

        let builder = new pickerLib.PickerBuilder()
          .enableFeature(pickerLib.Feature.MULTISELECT_ENABLED)
          .setOAuthToken(token)
          .setDeveloperKey(apiKey)
          .addView(view);

        if (appId && !appId.startsWith('YOUR_')) {
          builder = builder.setAppId(appId);
        }

        const picker = builder
          .setCallback((data) => {
            const action = data[pickerLib.Response.ACTION];
            if (action === pickerLib.Action.CANCEL) {
              resolve([]);
              return;
            }
            if (action === pickerLib.Action.PICKED) {
              const docs = (data[pickerLib.Response.DOCUMENTS] as Array<Record<string, unknown>>) || [];
              const mapped: CloudFile[] = docs.map((d) => {
                const mime = String(d[pickerLib.Document.MIME_TYPE] || '');
                return {
                  id: String(d[pickerLib.Document.ID] || ''),
                  name: String(d[pickerLib.Document.NAME] || 'Untitled'),
                  mimeType: mime,
                  isFolder: mime === 'application/vnd.google-apps.folder',
                  sizeBytes: d[pickerLib.Document.SIZE_BYTES]
                    ? Number(d[pickerLib.Document.SIZE_BYTES])
                    : undefined,
                  isNativeWorkspaceDoc: mime in NATIVE_EXPORT_MAP,
                  providerId: 'google-drive',
                  accountId,
                };
              });
              resolve(mapped.filter((f) => !f.isFolder));
            }
          })
          .build();

        picker.setVisible(true);
      } catch (err) {
        reject(
          new CloudError(
            'UNKNOWN',
            err instanceof Error ? err.message : 'Failed to open Google Picker.',
          ),
        );
      }
    });
  }

  async listFolder(
    accountId: string,
    folderId = 'root',
    options?: { query?: string; pageToken?: string; sortBy?: 'name' | 'modified' | 'size' },
  ): Promise<CloudListResult> {
    const token = this.requireToken(accountId);
    const clauses: string[] = ['trashed = false'];
    if (options?.query?.trim()) {
      const escaped = options.query.trim().replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      clauses.push(`name contains '${escaped}'`);
    } else {
      const safeFolder = folderId.replace(/'/g, '');
      clauses.push(`'${safeFolder}' in parents`);
    }

    const orderBy =
      options?.sortBy === 'modified'
        ? 'folder,modifiedTime desc'
        : options?.sortBy === 'size'
          ? 'folder,quotaBytesUsed desc'
          : 'folder,name_natural';

    const params = new URLSearchParams({
      q: clauses.join(' and '),
      pageSize: '100',
      orderBy,
      fields:
        'nextPageToken,files(id,name,mimeType,size,modifiedTime,md5Checksum,thumbnailLink,parents,exportLinks)',
      includeItemsFromAllDrives: 'true',
      supportsAllDrives: 'true',
    });
    if (options?.pageToken) params.set('pageToken', options.pageToken);

    const res = await fetchWithBackoff(`${DRIVE_API}/files?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      if (res.status === 401) clearToken(accountId);
      throw mapDriveHttpError(res.status, body);
    }
    const data = (await res.json()) as {
      files?: DriveApiFile[];
      nextPageToken?: string;
    };
    return {
      files: (data.files ?? []).map((f) => mapDriveFile(f, accountId)),
      nextPageToken: data.nextPageToken,
    };
  }

  async getFileMetadata(accountId: string, fileId: string): Promise<CloudFile> {
    const token = this.requireToken(accountId);
    const params = new URLSearchParams({
      fields: 'id,name,mimeType,size,modifiedTime,md5Checksum,thumbnailLink,parents,exportLinks',
      supportsAllDrives: 'true',
    });
    const res = await fetchWithBackoff(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      if (res.status === 401) clearToken(accountId);
      throw mapDriveHttpError(res.status, body);
    }
    const f = (await res.json()) as DriveApiFile;
    return mapDriveFile(f, accountId);
  }

  async getRangeFetchInfo(
    accountId: string,
    fileId: string,
  ): Promise<{ url: string; headers: Record<string, string> } | null> {
    const token = getValidToken(accountId);
    if (!token) return null;
    return {
      url: `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
      headers: { Authorization: `Bearer ${token}` },
    };
  }

  async download(
    accountId: string,
    fileId: string,
    options?: CloudDownloadOptions,
  ): Promise<CloudDownloadResult> {
    const token = this.requireToken(accountId);
    const meta = await this.getFileMetadata(accountId, fileId);

    // Handle native Google Workspace files via export endpoint (10 MB limit) or exportLinks
    if (meta.isNativeWorkspaceDoc) {
      const exportMime =
        options?.exportMimeType || NATIVE_EXPORT_MAP[meta.mimeType] || 'application/pdf';
      const url = `${DRIVE_API}/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(exportMime)}`;
      const res = await fetchWithBackoff(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: options?.signal,
      });

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        // Try pre-generated exportLinks if files.export hit the 10 MB cap
        if (
          res.status === 403 &&
          /exportSizeLimitExceeded/i.test(body) &&
          meta.exportLinks?.[exportMime]
        ) {
          const linkRes = await fetchWithBackoff(meta.exportLinks[exportMime], {
            headers: { Authorization: `Bearer ${token}` },
            signal: options?.signal,
          });
          if (linkRes.ok) {
            const blob = await readResponseBlobWithProgress(linkRes, undefined, options?.onProgress);
            return {
              blob,
              partial: false,
              status: linkRes.status,
              totalBytes: blob.size,
              rangeSupported: false,
              usedExport: true,
              contentType: exportMime,
            };
          }
        }
        throw mapDriveHttpError(res.status, body);
      }

      const blob = await readResponseBlobWithProgress(res, undefined, options?.onProgress);
      return {
        blob,
        partial: false,
        status: res.status,
        totalBytes: blob.size,
        rangeSupported: false,
        usedExport: true,
        contentType: exportMime,
      };
    }

    const mediaUrl = `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;

    // Attempt Range request if caller asked for one; gracefully fall back if CORS/preflight rejects it
    if (options?.range) {
      const rangeHeader =
        options.range.end !== undefined
          ? `bytes=${options.range.start}-${options.range.end}`
          : `bytes=${options.range.start}-`;
      try {
        const res = await fetchWithBackoff(
          mediaUrl,
          {
            headers: {
              Authorization: `Bearer ${token}`,
              Range: rangeHeader,
            },
            signal: options.signal,
          },
          1,
        );
        if (res.status === 206 || res.ok) {
          const blob = await readResponseBlobWithProgress(res, meta.sizeBytes, options.onProgress);
          return {
            blob,
            partial: res.status === 206,
            status: res.status,
            totalBytes: meta.sizeBytes,
            rangeSupported: res.status === 206,
            contentType: res.headers.get('Content-Type') || meta.mimeType,
          };
        }
      } catch (err) {
        if (err instanceof CloudError && err.code === 'CANCELLED') throw err;
        // CORS or preflight blocked Range header — fall through to full download below.
      }
    }

    const res = await fetchWithBackoff(mediaUrl, {
      headers: { Authorization: `Bearer ${token}` },
      signal: options?.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      if (res.status === 401) clearToken(accountId);
      throw mapDriveHttpError(res.status, body);
    }
    const blob = await readResponseBlobWithProgress(res, meta.sizeBytes, options?.onProgress);
    return {
      blob,
      partial: false,
      status: res.status,
      totalBytes: meta.sizeBytes ?? blob.size,
      rangeSupported: false,
      contentType: res.headers.get('Content-Type') || meta.mimeType,
    };
  }
}
