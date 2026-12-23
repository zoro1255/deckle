/**
 * Thin typed wrapper around foliate-js (MIT, v1.0.1).
 * Chosen over epubjs (0.3.93, unmaintained since Sep 2023) because foliate-js
 * provides active ES module architecture, built-in fixed-layout rendering,
 * search, and accurate CFI progress handling.
 *
 * SECURITY NOTE: As documented in foliate-js README, EPUB content can run
 * inside blob: iframes. We strip <script> tags and inline event handlers
 * via book.transformTarget as defense-in-depth, and document CSP usage.
 */
export interface FoliateTocItem {
  label: string;
  href: string;
  subitems?: FoliateTocItem[];
}

export interface FoliateBookLike {
  sections: Array<{ id?: unknown; size?: number; linear?: string; cfi?: string }>;
  toc?: FoliateTocItem[];
  dir?: 'ltr' | 'rtl';
  metadata?: {
    title?: string | Record<string, string>;
    author?: string | Array<string | { name?: string | Record<string, string> }> | { name?: string | Record<string, string> };
    description?: string;
    publisher?: string | { name?: string };
    language?: string | string[];
  };
  rendition?: { layout?: string; spread?: string };
  getCover?: () => Promise<Blob | null>;
  transformTarget?: EventTarget;
  destroy?: () => void;
}

export interface FoliateViewElement extends HTMLElement {
  book?: FoliateBookLike;
  isFixedLayout: boolean;
  renderer?: HTMLElement & {
    setAttribute(name: string, value: string): void;
    setStyles?: (styles: string) => void;
    getContents?: () => Array<{ doc?: Document; index: number }>;
    destroy?: () => void;
  };
  open(book: File | Blob | FoliateBookLike): Promise<void>;
  init(opts: { lastLocation?: string; showTextStart?: boolean }): Promise<void>;
  goTo(target: string | number | { fraction: number }): Promise<unknown>;
  goToFraction(frac: number): Promise<void>;
  prev(): Promise<void>;
  next(): Promise<void>;
  search(opts: { query: string }): AsyncGenerator<
    | 'done'
    | { progress: number }
    | { label?: string; subitems: Array<{ cfi: string; excerpt: { pre: string; match: string; post: string } | string }> }
  >;
  clearSearch(): void;
  close(): void;
}

function pickLocalizedString(val: unknown): string | undefined {
  if (!val) return undefined;
  if (typeof val === 'string') return val.trim() || undefined;
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (typeof obj.name === 'string') return obj.name;
    const first = Object.values(obj).find((v) => typeof v === 'string');
    if (typeof first === 'string') return first.trim() || undefined;
  }
  return undefined;
}

export function extractEpubAuthor(meta?: FoliateBookLike['metadata']): string | undefined {
  if (!meta?.author) return undefined;
  if (Array.isArray(meta.author)) {
    const names = meta.author.map(pickLocalizedString).filter((x): x is string => Boolean(x));
    return names.length ? names.join(', ') : undefined;
  }
  return pickLocalizedString(meta.author);
}

export function extractEpubTitle(meta?: FoliateBookLike['metadata']): string | undefined {
  return pickLocalizedString(meta?.title);
}

/**
 * Defense-in-depth sanitizer attached to book.transformTarget to strip
 * script elements and inline event handlers from untrusted EPUB XHTML.
 */
export function attachEpubScriptSanitizer(book: FoliateBookLike): void {
  if (!book.transformTarget) return;
  book.transformTarget.addEventListener('data', (ev: Event) => {
    const detail = (ev as CustomEvent<{ data: string | Blob | Promise<string | Blob>; type: string; name: string }>).detail;
    if (!detail || !detail.type?.includes('html') && !detail.type?.includes('xml')) return;
    if (typeof detail.data === 'string') {
      detail.data = stripScriptsFromMarkup(detail.data);
    } else if (detail.data instanceof Promise) {
      detail.data = detail.data.then((resolved) =>
        typeof resolved === 'string' ? stripScriptsFromMarkup(resolved) : resolved,
      );
    }
  });
}

function stripScriptsFromMarkup(markup: string): string {
  return markup
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<script\b[^>]*\/>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
}

let viewLoaded = false;

export async function ensureFoliateViewLoaded(): Promise<{
  makeBook: (file: File | Blob) => Promise<FoliateBookLike>;
}> {
  const mod = (await import('foliate-js/view.js' as string)) as {
    makeBook: (file: File | Blob) => Promise<FoliateBookLike>;
  };
  viewLoaded = true;
  return mod;
}

export function isFoliateViewLoaded(): boolean {
  return viewLoaded;
}

export async function inspectEpubBlob(blob: Blob, fileName: string): Promise<{
  title?: string;
  author?: string;
  description?: string;
  publisher?: string;
  isFixedLayout: boolean;
  dir: 'ltr' | 'rtl';
  sectionCount: number;
  coverBlob?: Blob | null;
}> {
  const { makeBook } = await ensureFoliateViewLoaded();
  const file = new File([blob], fileName, { type: 'application/epub+zip' });
  const book = await makeBook(file);
  try {
    const coverBlob = book.getCover ? await book.getCover().catch(() => null) : null;
    return {
      title: extractEpubTitle(book.metadata),
      author: extractEpubAuthor(book.metadata),
      description: pickLocalizedString(book.metadata?.description),
      publisher: pickLocalizedString(book.metadata?.publisher),
      isFixedLayout: book.rendition?.layout === 'pre-paginated',
      dir: book.dir === 'rtl' ? 'rtl' : 'ltr',
      sectionCount: book.sections.length,
      coverBlob,
    };
  } finally {
    book.destroy?.();
  }
}
