export type FormatType =
  | 'cbz'
  | 'cbr'
  | 'cb7'
  | 'cbt'
  | 'images'
  | 'pdf'
  | 'epub'
  | 'epub-fixed'
  | 'txt'
  | 'unknown';

export type LibrarySection = 'comics' | 'books' | 'documents' | 'needs_review';
export type ComicSubFilter = 'all' | 'manga' | 'webtoon';

export type ReadingDirection = 'ltr' | 'rtl';
export type ComicFitMode = 'fit-screen' | 'fit-width' | 'fit-height' | 'original';
export type ComicViewMode = 'single' | 'double' | 'auto-double' | 'webtoon';
export type PageBarPosition = 'top' | 'bottom' | 'left' | 'right' | 'hidden';

export type SourceKind = 'local' | 'cloud' | 'demo' | 'linked-handle' | 'ephemeral';
export type OfflineState = 'available-offline' | 'cloud-only' | 'downloading' | 'error';

export type ShelfStyle = 'wood' | 'metal' | 'minimal';
export type SpineStyle = 'classic' | 'clean' | 'textured';
export type LibraryDensity = 'compact' | 'comfortable' | 'spacious';
export type ThemeMode = 'light' | 'dark' | 'amoled' | 'sepia';
export type ReaderFontFamily = 'serif' | 'sans' | 'mono' | 'system';
export type QualityMode = 'auto' | 'high' | 'medium' | 'low';

export type TapZoneAction = 'prev' | 'next' | 'toggle-ui' | 'none';

export interface ComicInfoMetadata {
  title?: string;
  series?: string;
  number?: string;
  volume?: string;
  summary?: string;
  writer?: string;
  penciller?: string;
  publisher?: string;
  year?: number;
  pageCount?: number;
  manga?: 'Unknown' | 'No' | 'Yes' | 'YesAndRightToLeft';
  genre?: string;
  languageISO?: string;
  web?: string;
}

export interface CloudItemRef {
  providerId: 'google-drive' | 'dropbox' | 'onedrive';
  accountId: string;
  fileId: string;
  remotePath?: string;
  modifiedTime?: string;
  checksum?: string;
  sizeBytes?: number;
  mimeType?: string;
  isNativeWorkspaceDoc?: boolean;
}

export interface BookmarkEntry {
  id: string;
  itemId: string;
  progressKey: string;
  label: string;
  pageIndex?: number;
  scrollRatio?: number;
  cfi?: string;
  createdAt: number;
}

export interface ReadingProgress {
  /** Keyed by `local:<itemId>` or `cloud:<providerId>:<fileId>`. */
  progressKey: string;
  itemId: string;
  pageIndex: number;
  totalPages: number;
  scrollOffsetRatio: number;
  cfi?: string;
  chapterIndex?: number;
  zoom: number;
  viewMode?: ComicViewMode;
  fitMode?: ComicFitMode;
  direction?: ReadingDirection;
  percent: number;
  updatedAt: number;
  finished: boolean;
  /** Snapshot of remote version when last read, to detect changed cloud files. */
  remoteModifiedTime?: string;
  remoteChecksum?: string;
}

export interface SeriesOverride {
  seriesKey: string;
  direction?: ReadingDirection;
  viewMode?: ComicViewMode;
  fitMode?: ComicFitMode;
  section?: LibrarySection;
  isManga?: boolean;
  isWebtoon?: boolean;
}

export interface LibraryItem {
  id: string;
  /** Stable key used for progress/bookmarks so cloud items survive reconnects. */
  progressKey: string;
  title: string;
  series: string;
  seriesKey: string;
  number?: string;
  volume?: string;
  author?: string;
  summary?: string;
  publisher?: string;
  year?: number;

  fileName: string;
  fileSize: number;
  fileHash?: string;
  format: FormatType;
  detectedMime?: string;
  detectionConfidence: 'high' | 'medium' | 'low';
  detectionReason: string;
  isHeuristic: boolean;

  section: LibrarySection;
  sectionManualOverride: boolean;
  isManga: boolean;
  isWebtoon: boolean;
  defaultDirection: ReadingDirection;
  pageCount: number;

  coverBlobKey?: string;
  coverPageIndex: number;
  /** Cover width / height ratio so 3D books match manga/comic/novel shapes. */
  coverAspectRatio?: number;
  /** User-defined shelf position from drag to rearrange. */
  sortOrder?: number;
  /** True while cover/page count is still being filled in after quick import. */
  importPending?: boolean;
  spineColor: string;
  accentColor: string;
  hasCover: boolean;

  sourceKind: SourceKind;
  offlineState: OfflineState;
  blobStorage?: 'opfs' | 'idb' | 'none' | 'fs-handle' | 'dir-handle';
  blobKey?: string;
  /** Optional FileSystemFileHandle stored in IndexedDB when user picked "link only". */
  fsHandleKey?: string;
  /** Optional FileSystemDirectoryHandle key + relative path for zero-copy folder linking. */
  dirHandleKey?: string;
  relativePath?: string;
  cloudRef?: CloudItemRef;
  /** For loose image folders/multi-select imports, ordered blob keys. */
  imageBlobKeys?: string[];
  imageNames?: string[];

  isDemo?: boolean;
  collectionIds: string[];
  tags: string[];

  addedAt: number;
  lastOpenedAt?: number;
  lastReadAt?: number;
  lastAccessAt: number;
  lastError?: string;
  comicInfo?: ComicInfoMetadata;
}

export interface Collection {
  id: string;
  name: string;
  color: string;
  createdAt: number;
  order?: number;
  systemKind?: 'comics' | 'manga' | 'books' | 'documents';
}

export interface WatchedFolder {
  id: string;
  providerId: 'google-drive' | 'dropbox' | 'onedrive';
  accountId: string;
  folderId: string;
  folderName: string;
  lastCheckedAt?: number;
  knownFileIds: string[];
}

export interface ReadingStats {
  totalPagesRead: number;
  totalReadingMs: number;
  sessionsCount: number;
  currentStreakDays: number;
  longestStreakDays: number;
  lastReadDate?: string; // YYYY-MM-DD local
  dailyMs: Record<string, number>;
  dailyPages: Record<string, number>;
}

export interface DisplayFilters {
  brightness: number; // 0.5 - 1.3
  sepia: number; // 0 - 1
  nightMode: boolean;
}

export interface TapZoneConfig {
  left: TapZoneAction;
  center: TapZoneAction;
  right: TapZoneAction;
}

export interface ToolbarVisibility {
  showBookmark: boolean;
  showDisplayFilters: boolean;
  showDirectionToggle: boolean;
  showFitMode: boolean;
  showSearch: boolean;
}

export interface AppSettings {
  theme: ThemeMode;
  accentColor: string;
  highContrast: boolean;
  uiScale: number; // 0.85 - 1.3
  use3DShelf: boolean;
  library2DMode: 'grid' | 'list';
  shelfStyle: ShelfStyle;
  spineStyle: SpineStyle;
  density: LibraryDensity;
  reduceAnimations: boolean;

  defaultComicViewMode: ComicViewMode;
  defaultComicFitMode: ComicFitMode;
  defaultDirection: ReadingDirection;
  pageBarPosition: PageBarPosition;
  doublePageOffset: boolean;
  webtoonGapPx: number;
  sharpScaling: boolean;
  clearerPagesEnabled: boolean;
  clearerPagesAutoDisabledReason?: string;
  pageTurnAnimation: boolean;
  rightSideAlwaysForward: boolean;
  tapZones: TapZoneConfig;
  enableSwipe: boolean;
  enableWheelTurn: boolean;
  toolbar: ToolbarVisibility;

  readerFontFamily: ReaderFontFamily;
  readerFontSize: number; // px
  readerLineHeight: number;
  readerMargins: number; // px
  readerTheme: 'match' | 'light' | 'sepia' | 'dark' | 'amoled';

  displayFilters: DisplayFilters;
  enableSound: boolean;
  enableHaptics: boolean;

  showRoomDecorations: boolean;
  visualEffects: boolean;
  enableTiltParallax: boolean;
  qualityMode: QualityMode;
  customPosters?: Record<string, string>;
  shelvesInitialized?: boolean;
  /** Opt-in automatic LRU eviction of offline cloud downloads (never deletes progress). */
  allowCloudLruEviction: boolean;
  cloudCacheLimitMb: number;
  autoFallbackReason?: string;
}

export interface BackupPayload {
  formatId: string;
  version: number;
  exportedAt: string;
  appName: string;
  appVersion: string;
  note: string;
  items: LibraryItem[];
  progress: ReadingProgress[];
  bookmarks: BookmarkEntry[];
  collections: Collection[];
  seriesOverrides: SeriesOverride[];
  watchedFolders: WatchedFolder[];
  stats: ReadingStats;
  settings: AppSettings;
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  accentColor: '#c7a9f2',
  highContrast: false,
  uiScale: 1,
  use3DShelf: true,
  library2DMode: 'grid',
  shelfStyle: 'wood',
  spineStyle: 'classic',
  density: 'comfortable',
  reduceAnimations: false,

  defaultComicViewMode: 'auto-double',
  defaultComicFitMode: 'fit-screen',
  defaultDirection: 'ltr',
  pageBarPosition: 'bottom',
  doublePageOffset: false,
  webtoonGapPx: 0,
  sharpScaling: true,
  clearerPagesEnabled: false,
  pageTurnAnimation: false,
  rightSideAlwaysForward: false,
  tapZones: {
    left: 'prev',
    center: 'toggle-ui',
    right: 'next',
  },
  enableSwipe: true,
  enableWheelTurn: true,
  toolbar: {
    showBookmark: true,
    showDisplayFilters: true,
    showDirectionToggle: true,
    showFitMode: true,
    showSearch: true,
  },

  readerFontFamily: 'serif',
  readerFontSize: 18,
  readerLineHeight: 1.65,
  readerMargins: 28,
  readerTheme: 'match',

  displayFilters: {
    brightness: 1,
    sepia: 0,
    nightMode: false,
  },
  enableSound: false,
  enableHaptics: false,

  showRoomDecorations: true,
  visualEffects: true,
  enableTiltParallax: false,
  qualityMode: 'auto',
  allowCloudLruEviction: false,
  cloudCacheLimitMb: 1024,
};

export const DEFAULT_STATS: ReadingStats = {
  totalPagesRead: 0,
  totalReadingMs: 0,
  sessionsCount: 0,
  currentStreakDays: 0,
  longestStreakDays: 0,
  dailyMs: {},
  dailyPages: {},
};
