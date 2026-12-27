export type CloudProviderId = 'google-drive' | 'dropbox' | 'onedrive';
export type GoogleAccessMode = 'picker' | 'readonly';

export interface CloudAccount {
  id: string; // `${providerId}:${emailOrSub}`
  providerId: CloudProviderId;
  displayName: string;
  email?: string;
  avatarUrl?: string;
  accessMode?: GoogleAccessMode;
  linkedAt: number;
  lastUsedAt: number;
  expiresAt?: number;
  scope?: string;
}

export interface CloudFile {
  id: string;
  name: string;
  mimeType: string;
  isFolder: boolean;
  sizeBytes?: number;
  modifiedTime?: string;
  checksum?: string;
  thumbnailUrl?: string;
  parentId?: string;
  folderName?: string;
  /** True for Google Docs/Sheets/Slides requiring export endpoint. */
  isNativeWorkspaceDoc?: boolean;
  exportLinks?: Record<string, string>;
  providerId: CloudProviderId;
  accountId: string;
}

export interface CloudListResult {
  files: CloudFile[];
  nextPageToken?: string;
}

export interface CloudDownloadOptions {
  /** Inclusive byte range if partial read is desired. */
  range?: { start: number; end?: number };
  onProgress?: (loaded: number, total?: number) => void;
  signal?: AbortSignal;
  /** Optional export mimeType for Google Workspace native docs. */
  exportMimeType?: string;
}

export interface CloudDownloadResult {
  blob: Blob;
  partial: boolean;
  status: number;
  totalBytes?: number;
  rangeSupported: boolean;
  usedExport?: boolean;
  contentType?: string;
}

export type CloudErrorCode =
  | 'NOT_CONFIGURED'
  | 'AUTH_REQUIRED'
  | 'TOKEN_EXPIRED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'RATE_LIMITED'
  | 'NETWORK'
  | 'CORS_BLOCKED'
  | 'EXPORT_TOO_LARGE'
  | 'UNSUPPORTED'
  | 'CORRUPT'
  | 'CANCELLED'
  | 'UNKNOWN';

export class CloudError extends Error {
  code: CloudErrorCode;
  retryable: boolean;
  status?: number;
  constructor(code: CloudErrorCode, message: string, retryable = false, status?: number) {
    super(message);
    this.name = 'CloudError';
    this.code = code;
    this.retryable = retryable;
    this.status = status;
  }
}

export interface CloudProvider {
  readonly id: CloudProviderId;
  readonly displayName: string;
  readonly priority: 'P1' | 'P2';
  readonly isConfigured: () => boolean;
  readonly supportsFolderBrowse: (account: CloudAccount) => boolean;
  readonly supportsPicker: boolean;
  readonly supportsRangeHeaderNote: string;

  /** Link an account (opens GIS OAuth popup or PKCE redirect). */
  link(options?: { accessMode?: GoogleAccessMode; loginHint?: string }): Promise<CloudAccount>;
  /** Attempt silent re-authorization where supported. Returns null if user gesture needed. */
  trySilentReauth?(account: CloudAccount): Promise<CloudAccount | null>;
  /** Unlink locally and optionally revoke remote token where supported. */
  unlink(accountId: string, revokeRemote?: boolean): Promise<void>;
  /** Revoke provider token remotely. */
  revokeAccess(accountId: string): Promise<boolean>;
  /** Returns whether a non-expired token is available for this account. */
  isLinked(accountId: string): boolean;
  /** Lists linked accounts metadata (never contains tokens). */
  getAccounts(): CloudAccount[];
  /** List files inside a folder (or root when folderId is undefined/'root'). */
  listFolder(
    accountId: string,
    folderId?: string,
    options?: { query?: string; pageToken?: string; sortBy?: 'name' | 'modified' | 'size' },
  ): Promise<CloudListResult>;
  /** Open native picker (e.g. Google Picker for drive.file). */
  pickFiles?(accountId: string): Promise<CloudFile[]>;
  /** Fetch latest metadata for a file. */
  getFileMetadata(accountId: string, fileId: string): Promise<CloudFile>;
  /** Download full file or byte range (gracefully falls back when Range blocked by CORS). */
  download(
    accountId: string,
    fileId: string,
    options?: CloudDownloadOptions,
  ): Promise<CloudDownloadResult>;
  /** Helper to determine if an item supports true byte-range streaming from this provider. */
  getRangeFetchInfo?(
    accountId: string,
    fileId: string,
  ): Promise<{ url: string; headers: Record<string, string> } | null>;
}
