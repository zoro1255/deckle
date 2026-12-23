import type { CloudAccount, CloudProviderId } from '../types/cloud';

/**
 * Local-only credential & account metadata store.
 * - OAuth access tokens are stored ONLY in memory + sessionStorage (never localStorage,
 *   never URLs, never console logs, never exported backups).
 * - Account metadata (non-secret display name, email, accessMode) is kept in localStorage
 *   so the UI remembers which account to prompt for reconnect after closing the browser.
 * - Because there is NO backend, HttpOnly cookies and refresh tokens are not possible.
 */
interface StoredToken {
  accessToken: string;
  expiresAt: number; // epoch ms
  scope?: string;
}

const ACCOUNTS_KEY = 'panelshelf_cloud_accounts_v1';
const TOKEN_PREFIX = 'panelshelf_tok_v1_';

const memoryTokens = new Map<string, StoredToken>();

function readSessionToken(accountId: string): StoredToken | null {
  try {
    const raw = sessionStorage.getItem(TOKEN_PREFIX + accountId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredToken;
    if (typeof parsed?.accessToken !== 'string' || typeof parsed?.expiresAt !== 'number') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function setToken(
  accountId: string,
  accessToken: string,
  expiresInSec: number,
  scope?: string,
): number {
  // Apply a 30-second safety margin before actual expiry
  const expiresAt = Date.now() + Math.max(0, expiresInSec - 30) * 1000;
  const rec: StoredToken = { accessToken, expiresAt, scope };
  memoryTokens.set(accountId, rec);
  try {
    sessionStorage.setItem(TOKEN_PREFIX + accountId, JSON.stringify(rec));
  } catch {
    // Private browsing or quota limit: remain in memory only
  }
  return expiresAt;
}

export function getValidToken(accountId: string): string | null {
  let rec = memoryTokens.get(accountId) ?? null;
  if (!rec) {
    rec = readSessionToken(accountId);
    if (rec) memoryTokens.set(accountId, rec);
  }
  if (!rec) return null;
  if (Date.now() >= rec.expiresAt) return null;
  return rec.accessToken;
}

export function getTokenEvenIfExpired(accountId: string): string | null {
  const mem = memoryTokens.get(accountId);
  if (mem) return mem.accessToken;
  return readSessionToken(accountId)?.accessToken ?? null;
}

export function clearToken(accountId: string): void {
  memoryTokens.delete(accountId);
  try {
    sessionStorage.removeItem(TOKEN_PREFIX + accountId);
  } catch {
    // Ignore storage error
  }
}

export function loadSavedAccounts(providerId?: CloudProviderId): CloudAccount[] {
  try {
    const raw = localStorage.getItem(ACCOUNTS_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw) as CloudAccount[];
    if (!Array.isArray(list)) return [];
    return providerId ? list.filter((a) => a.providerId === providerId) : list;
  } catch {
    return [];
  }
}

export function upsertAccount(account: CloudAccount): void {
  const all = loadSavedAccounts();
  const idx = all.findIndex((a) => a.id === account.id);
  if (idx >= 0) all[idx] = account;
  else all.push(account);
  try {
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(all));
  } catch {
    // Ignore quota error
  }
}

export function removeAccountRecord(accountId: string): void {
  const remaining = loadSavedAccounts().filter((a) => a.id !== accountId);
  try {
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(remaining));
  } catch {
    // Ignore
  }
  clearToken(accountId);
}

export function getTokenStorageDescription(): string {
  return 'Access tokens are held in memory and browser sessionStorage only (cleared when the tab/app closes). They are never logged, never placed in URLs, and never included in exported backups.';
}
