/**
 * Single source of truth for app branding, limits, and cloud configuration.
 * Rename the application by changing APP_CONFIG.name / shortName here.
 */
export const APP_CONFIG = {
  name: 'Deckle',
  shortName: 'Deckle',
  authorCredit: 'Developed by zoro',
  tagline: 'Local and cloud reader for comics, manga, books, and PDFs',
  version: '0.3.1',
  dbName: 'panelshelf-db', // Kept stable so existing saved libraries are preserved
  dbVersion: 3,
  opfsDirName: 'panelshelf-blobs',
  backupFormatId: 'deckle-backup',
  legacyBackupFormatIds: ['panelshelf-backup'] as const,
  backupVersion: 1,

  /** Google Drive native Docs/Sheets/Slides files.export size limit (10 MB). */
  googleDriveExportLimitBytes: 10 * 1024 * 1024,

  /** Maximum pages decoded in memory simultaneously inside the comic reader. */
  comicBitmapCacheSize: 8,
  /** Number of pages ahead/behind current page to preload. */
  comicPreloadRadius: 2,

  /** Maximum cover thumbnail dimensions stored in IndexedDB (small to keep storage lean). */
  thumbnailMaxWidth: 240,
  thumbnailMaxHeight: 360,

  /** Default page-size when paginating the 3D bookshelf for large libraries. */
  shelf3DBooksPerPage: 60,
  /** Number of books per physical shelf row in 3D view. */
  shelf3DBooksPerRow: 12,
  /** If 3D FPS drops below this average for several seconds, auto-fallback to 2D. */
  shelf3DMinFpsThreshold: 18,

  /** Supported local/cloud extensions. */
  supportedExtensions: [
    'cbz',
    'cbr',
    'cb7',
    'cbt',
    'pdf',
    'epub',
    'txt',
    'jpg',
    'jpeg',
    'png',
    'webp',
    'gif',
    'avif',
  ] as const,

  /** Extensions we recognize explicitly to show a clear unsupported message. */
  knownUnsupportedExtensions: ['mobi', 'azw', 'azw3', 'fb2', 'lit', 'lrf', 'prc', 'djvu'] as const,

  /** Environment-provided public client IDs (never secrets). */
  env: {
    googleClientId: (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)?.trim() || '',
    googleApiKey: (import.meta.env.VITE_GOOGLE_API_KEY as string | undefined)?.trim() || '',
    googleAppId: (import.meta.env.VITE_GOOGLE_APP_ID as string | undefined)?.trim() || '',
    dropboxAppKey: (import.meta.env.VITE_DROPBOX_APP_KEY as string | undefined)?.trim() || '',
    oneDriveClientId: (import.meta.env.VITE_ONEDRIVE_CLIENT_ID as string | undefined)?.trim() || '',
  },
} as const;
