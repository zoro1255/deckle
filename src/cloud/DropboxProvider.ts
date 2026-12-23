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
  getTokenEvenIfExpired,
  getValidToken,
  loadSavedAccounts,
  removeAccountRecord,
  setToken,
  upsertAccount,
} from './tokenStore';
import { fetchWithBackoff, readResponseBlobWithProgress } from './CloudProvider';

const PKCE_KEY = 'panelshelf_dropbox_pkce';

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
  const challenge = base64Url(new Uint8Array(digest));
  return { verifier, challenge };
}

/**
 * Dropbox Provider (P2) behind the shared CloudProvider interface.
 * Uses OAuth 2.0 Authorization Code + PKCE (SPA, no client secret).
 * Status: Implemented against official Dropbox HTTP API v2 specs; NOT tested against a live Dropbox account.
 */
export class DropboxProvider implements CloudProvider {
  readonly id = 'dropbox' as const;
  readonly displayName = 'Dropbox';
  readonly priority = 'P2' as const;
  readonly supportsPicker = false;
  readonly supportsRangeHeaderNote =
    'Dropbox content download supports Range headers via content.dropboxapi.com/2/files/download (not tested live in this build).';

  isConfigured(): boolean {
    const k = APP_CONFIG.env.dropboxAppKey;
    return Boolean(k && !k.startsWith('YOUR_'));
  }

  supportsFolderBrowse(): boolean {
    return true;
  }

  getAccounts(): CloudAccount[] {
    return loadSavedAccounts('dropbox');
  }

  isLinked(accountId: string): boolean {
    return getValidToken(accountId) !== null;
  }

  async link(): Promise<CloudAccount> {
    if (!this.isConfigured()) {
      throw new CloudError(
        'NOT_CONFIGURED',
        'Dropbox is not configured yet. Add VITE_DROPBOX_APP_KEY to .env.local (see README).',
      );
    }
    const { verifier, challenge } = await createPkcePair();
    sessionStorage.setItem(PKCE_KEY, verifier);
    const redirectUri = `${window.location.origin}/?oauth_provider=dropbox`;
    const authUrl = new URL('https://www.dropbox.com/oauth2/authorize');
    authUrl.searchParams.set('client_id', APP_CONFIG.env.dropboxAppKey);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('code_challenge', challenge);
    authUrl.searchParams.set('scope', 'files.metadata.read files.content.read account_info.read');
    window.location.assign(authUrl.toString());
    // Redirect leaves page
    return new Promise(() => undefined);
  }

  /** Complete OAuth PKCE redirect when app loads with ?oauth_provider=dropbox&code=... */
  async completeRedirectIfPresent(): Promise<CloudAccount | null> {
    const url = new URL(window.location.href);
    if (url.searchParams.get('oauth_provider') !== 'dropbox') return null;
    const code = url.searchParams.get('code');
    const verifier = sessionStorage.getItem(PKCE_KEY);
    if (!code || !verifier) return null;
    sessionStorage.removeItem(PKCE_KEY);
    url.searchParams.delete('oauth_provider');
    url.searchParams.delete('code');
    window.history.replaceState({}, '', url.toString());

    const body = new URLSearchParams({
      code,
      grant_type: 'authorization_code',
      client_id: APP_CONFIG.env.dropboxAppKey,
      redirect_uri: `${window.location.origin}/?oauth_provider=dropbox`,
      code_verifier: verifier,
    });
    const res = await fetchWithBackoff('https://api.dropboxapi.com/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (!res.ok) throw new CloudError('AUTH_REQUIRED', 'Dropbox token exchange failed.');
    const tok = (await res.json()) as { access_token: string; expires_in?: number; account_id?: string };

    const infoRes = await fetchWithBackoff('https://api.dropboxapi.com/2/users/get_current_account', {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok.access_token}` },
    });
    const info = infoRes.ok
      ? ((await infoRes.json()) as { email?: string; name?: { display_name?: string }; account_id?: string })
      : {};
    const accountId = `dropbox:${info.account_id || tok.account_id || 'user'}`;
    const expiresAt = setToken(accountId, tok.access_token, Number(tok.expires_in ?? 14400));
    const account: CloudAccount = {
      id: accountId,
      providerId: 'dropbox',
      displayName: info.name?.display_name || info.email || 'Dropbox Account',
      email: info.email,
      linkedAt: Date.now(),
      lastUsedAt: Date.now(),
      expiresAt,
    };
    upsertAccount(account);
    return account;
  }

  async revokeAccess(accountId: string): Promise<boolean> {
    const token = getTokenEvenIfExpired(accountId);
    if (!token) return false;
    try {
      const res = await fetch('https://api.dropboxapi.com/2/auth/token/revoke', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async unlink(accountId: string, revokeRemote = true): Promise<void> {
    if (revokeRemote) await this.revokeAccess(accountId).catch(() => false);
    removeAccountRecord(accountId);
  }

  private requireToken(accountId: string): string {
    const token = getValidToken(accountId);
    if (!token) {
      throw new CloudError('TOKEN_EXPIRED', 'Dropbox session expired. Reconnect to continue.', true, 401);
    }
    return token;
  }

  async listFolder(
    accountId: string,
    folderId = '',
    options?: { query?: string; pageToken?: string },
  ): Promise<CloudListResult> {
    const token = this.requireToken(accountId);
    const path = folderId === 'root' ? '' : folderId;
    const endpoint = options?.pageToken
      ? 'https://api.dropboxapi.com/2/files/list_folder/continue'
      : 'https://api.dropboxapi.com/2/files/list_folder';
    const body = options?.pageToken ? { cursor: options.pageToken } : { path, recursive: false };
    const res = await fetchWithBackoff(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new CloudError('UNKNOWN', `Dropbox list_folder failed (HTTP ${res.status}).`, res.status >= 500, res.status);
    const data = (await res.json()) as {
      entries: Array<{
        '.tag': string;
        id: string;
        name: string;
        path_lower?: string;
        size?: number;
        server_modified?: string;
        content_hash?: string;
      }>;
      has_more: boolean;
      cursor?: string;
    };
    return {
      files: data.entries.map((e) => ({
        id: e.path_lower || e.id,
        name: e.name,
        mimeType: e['.tag'] === 'folder' ? 'folder' : 'application/octet-stream',
        isFolder: e['.tag'] === 'folder',
        sizeBytes: e.size,
        modifiedTime: e.server_modified,
        checksum: e.content_hash,
        providerId: 'dropbox',
        accountId,
      })),
      nextPageToken: data.has_more ? data.cursor : undefined,
    };
  }

  async getFileMetadata(accountId: string, fileId: string): Promise<CloudFile> {
    const token = this.requireToken(accountId);
    const res = await fetchWithBackoff('https://api.dropboxapi.com/2/files/get_metadata', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ path: fileId }),
    });
    if (!res.ok) throw new CloudError(res.status === 409 ? 'NOT_FOUND' : 'UNKNOWN', `Dropbox metadata failed (HTTP ${res.status}).`, false, res.status);
    const e = (await res.json()) as {
      '.tag': string;
      name: string;
      path_lower?: string;
      size?: number;
      server_modified?: string;
      content_hash?: string;
    };
    return {
      id: e.path_lower || fileId,
      name: e.name,
      mimeType: e['.tag'] === 'folder' ? 'folder' : 'application/octet-stream',
      isFolder: e['.tag'] === 'folder',
      sizeBytes: e.size,
      modifiedTime: e.server_modified,
      checksum: e.content_hash,
      providerId: 'dropbox',
      accountId,
    };
  }

  async download(
    accountId: string,
    fileId: string,
    options?: CloudDownloadOptions,
  ): Promise<CloudDownloadResult> {
    const token = this.requireToken(accountId);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      'Dropbox-API-Arg': JSON.stringify({ path: fileId }),
    };
    if (options?.range) {
      headers.Range =
        options.range.end !== undefined
          ? `bytes=${options.range.start}-${options.range.end}`
          : `bytes=${options.range.start}-`;
    }
    const res = await fetchWithBackoff('https://content.dropboxapi.com/2/files/download', {
      method: 'POST',
      headers,
      signal: options?.signal,
    });
    if (!res.ok && res.status !== 206) {
      throw new CloudError('UNKNOWN', `Dropbox download failed (HTTP ${res.status}).`, res.status >= 500, res.status);
    }
    const blob = await readResponseBlobWithProgress(res, undefined, options?.onProgress);
    return {
      blob,
      partial: res.status === 206,
      status: res.status,
      totalBytes: blob.size,
      rangeSupported: res.status === 206,
    };
  }
}
