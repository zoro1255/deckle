import { APP_CONFIG } from '../config/appConfig';
import {
  CloudError,
  type CloudAccount,
  type CloudDownloadOptions,
  type CloudDownloadResult,
  type CloudFile,
  type CloudListResult,
  type CloudProvider,
} from '../types/cloud';
import {
  getValidToken,
  loadSavedAccounts,
  removeAccountRecord,
  setToken,
  upsertAccount,
} from './tokenStore';
import { fetchWithBackoff, readResponseBlobWithProgress } from './CloudProvider';

const PKCE_KEY = 'panelshelf_onedrive_pkce';
const GRAPH_API = 'https://graph.microsoft.com/v1.0';

function base64Url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function createPkcePair() {
  const verifierBytes = new Uint8Array(48);
  crypto.getRandomValues(verifierBytes);
  const verifier = base64Url(verifierBytes);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

/**
 * OneDrive / Microsoft Graph Provider (P2) behind the shared CloudProvider interface.
 * Uses OAuth 2.0 Authorization Code + PKCE and @microsoft.graph.downloadUrl
 * (pre-authenticated CDN URL without Authorization header to avoid 302 CORS preflight failures).
 * Status: Implemented against official Graph API v1.0 specs; NOT tested against a live OneDrive account.
 */
export class OneDriveProvider implements CloudProvider {
  readonly id = 'onedrive' as const;
  readonly displayName = 'OneDrive';
  readonly priority = 'P2' as const;
  readonly supportsPicker = false;
  readonly supportsRangeHeaderNote =
    'Fetches @microsoft.graph.downloadUrl so Range requests hit Azure Storage CDN without triggering cross-origin 302 auth preflight blocks (not tested live in this build).';

  isConfigured(): boolean {
    const id = APP_CONFIG.env.oneDriveClientId;
    return Boolean(id && !id.startsWith('YOUR_'));
  }

  supportsFolderBrowse(): boolean {
    return true;
  }

  getAccounts(): CloudAccount[] {
    return loadSavedAccounts('onedrive');
  }

  isLinked(accountId: string): boolean {
    return getValidToken(accountId) !== null;
  }

  async link(): Promise<CloudAccount> {
    if (!this.isConfigured()) {
      throw new CloudError(
        'NOT_CONFIGURED',
        'OneDrive is not configured yet. Add VITE_ONEDRIVE_CLIENT_ID to .env.local (see README).',
      );
    }
    const { verifier, challenge } = await createPkcePair();
    sessionStorage.setItem(PKCE_KEY, verifier);
    const redirectUri = `${window.location.origin}/?oauth_provider=onedrive`;
    const authUrl = new URL('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
    authUrl.searchParams.set('client_id', APP_CONFIG.env.oneDriveClientId);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_mode', 'query');
    authUrl.searchParams.set('scope', 'Files.Read User.Read');
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('code_challenge', challenge);
    window.location.assign(authUrl.toString());
    return new Promise(() => undefined);
  }

  async completeRedirectIfPresent(): Promise<CloudAccount | null> {
    const url = new URL(window.location.href);
    if (url.searchParams.get('oauth_provider') !== 'onedrive') return null;
    const code = url.searchParams.get('code');
    const verifier = sessionStorage.getItem(PKCE_KEY);
    if (!code || !verifier) return null;
    sessionStorage.removeItem(PKCE_KEY);
    url.searchParams.delete('oauth_provider');
    url.searchParams.delete('code');
    window.history.replaceState({}, '', url.toString());

    const body = new URLSearchParams({
      client_id: APP_CONFIG.env.oneDriveClientId,
      scope: 'Files.Read User.Read',
      code,
      redirect_uri: `${window.location.origin}/?oauth_provider=onedrive`,
      grant_type: 'authorization_code',
      code_verifier: verifier,
    });
    const res = await fetchWithBackoff(
      'https://login.microsoftonline.com/common/oauth2/v2.0/token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      },
    );
    if (!res.ok) throw new CloudError('AUTH_REQUIRED', 'OneDrive token exchange failed.');
    const tok = (await res.json()) as { access_token: string; expires_in?: number };
    const meRes = await fetchWithBackoff(`${GRAPH_API}/me`, {
      headers: { Authorization: `Bearer ${tok.access_token}` },
    });
    const me = meRes.ok
      ? ((await meRes.json()) as { id?: string; displayName?: string; userPrincipalName?: string })
      : {};
    const accountId = `onedrive:${me.id || 'user'}`;
    const expiresAt = setToken(accountId, tok.access_token, Number(tok.expires_in ?? 3500));
    const account: CloudAccount = {
      id: accountId,
      providerId: 'onedrive',
      displayName: me.displayName || me.userPrincipalName || 'OneDrive Account',
      email: me.userPrincipalName,
      linkedAt: Date.now(),
      lastUsedAt: Date.now(),
      expiresAt,
    };
    upsertAccount(account);
    return account;
  }

  async revokeAccess(): Promise<boolean> {
    // Microsoft Graph SPA tokens do not expose a simple client-side revoke endpoint; clear locally.
    return false;
  }

  async unlink(accountId: string): Promise<void> {
    removeAccountRecord(accountId);
  }

  private requireToken(accountId: string): string {
    const token = getValidToken(accountId);
    if (!token) {
      throw new CloudError('TOKEN_EXPIRED', 'OneDrive session expired. Reconnect to continue.', true, 401);
    }
    return token;
  }

  async listFolder(
    accountId: string,
    folderId = 'root',
    options?: { pageToken?: string },
  ): Promise<CloudListResult> {
    const token = this.requireToken(accountId);
    const url =
      options?.pageToken ||
      (folderId === 'root'
        ? `${GRAPH_API}/me/drive/root/children?$top=100`
        : `${GRAPH_API}/me/drive/items/${encodeURIComponent(folderId)}/children?$top=100`);
    const res = await fetchWithBackoff(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new CloudError('UNKNOWN', `OneDrive listing failed (HTTP ${res.status}).`, res.status >= 500, res.status);
    const data = (await res.json()) as {
      value: Array<{
        id: string;
        name: string;
        size?: number;
        lastModifiedDateTime?: string;
        folder?: object;
        file?: { mimeType?: string; hashes?: { sha256Hash?: string; quickXorHash?: string } };
      }>;
      '@odata.nextLink'?: string;
    };
    return {
      files: data.value.map((f) => ({
        id: f.id,
        name: f.name,
        mimeType: f.folder ? 'folder' : f.file?.mimeType || 'application/octet-stream',
        isFolder: Boolean(f.folder),
        sizeBytes: f.size,
        modifiedTime: f.lastModifiedDateTime,
        checksum: f.file?.hashes?.sha256Hash || f.file?.hashes?.quickXorHash,
        providerId: 'onedrive',
        accountId,
      })),
      nextPageToken: data['@odata.nextLink'],
    };
  }

  async getFileMetadata(accountId: string, fileId: string): Promise<CloudFile> {
    const token = this.requireToken(accountId);
    const res = await fetchWithBackoff(
      `${GRAPH_API}/me/drive/items/${encodeURIComponent(fileId)}?$select=id,name,size,lastModifiedDateTime,file,folder`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) throw new CloudError(res.status === 404 ? 'NOT_FOUND' : 'UNKNOWN', `OneDrive metadata failed (HTTP ${res.status}).`, false, res.status);
    const f = (await res.json()) as {
      id: string;
      name: string;
      size?: number;
      lastModifiedDateTime?: string;
      folder?: object;
      file?: { mimeType?: string; hashes?: { sha256Hash?: string } };
    };
    return {
      id: f.id,
      name: f.name,
      mimeType: f.folder ? 'folder' : f.file?.mimeType || 'application/octet-stream',
      isFolder: Boolean(f.folder),
      sizeBytes: f.size,
      modifiedTime: f.lastModifiedDateTime,
      checksum: f.file?.hashes?.sha256Hash,
      providerId: 'onedrive',
      accountId,
    };
  }

  async download(
    accountId: string,
    fileId: string,
    options?: CloudDownloadOptions,
  ): Promise<CloudDownloadResult> {
    const token = this.requireToken(accountId);
    const metaRes = await fetchWithBackoff(
      `${GRAPH_API}/me/drive/items/${encodeURIComponent(fileId)}?$select=id,name,size,@microsoft.graph.downloadUrl`,
      { headers: { Authorization: `Bearer ${token}` }, signal: options?.signal },
    );
    if (!metaRes.ok) throw new CloudError('UNKNOWN', `OneDrive download URL failed (HTTP ${metaRes.status}).`);
    const meta = (await metaRes.json()) as { size?: number; '@microsoft.graph.downloadUrl'?: string };
    const dlUrl = meta['@microsoft.graph.downloadUrl'];
    if (!dlUrl) throw new CloudError('FORBIDDEN', 'OneDrive did not return a pre-authenticated download URL.');

    const headers: Record<string, string> = {};
    if (options?.range) {
      headers.Range =
        options.range.end !== undefined
          ? `bytes=${options.range.start}-${options.range.end}`
          : `bytes=${options.range.start}-`;
    }
    // IMPORTANT: Do NOT send Authorization header to Azure CDN downloadUrl.
    const res = await fetchWithBackoff(dlUrl, { headers, signal: options?.signal });
    if (!res.ok && res.status !== 206) {
      throw new CloudError('UNKNOWN', `OneDrive CDN download failed (HTTP ${res.status}).`, res.status >= 500, res.status);
    }
    const blob = await readResponseBlobWithProgress(res, meta.size, options?.onProgress);
    return {
      blob,
      partial: res.status === 206,
      status: res.status,
      totalBytes: meta.size ?? blob.size,
      rangeSupported: res.status === 206,
    };
  }
}
