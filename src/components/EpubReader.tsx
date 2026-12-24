import React, { useEffect, useRef, useState } from 'react';
import {
  attachEpubScriptSanitizer,
  ensureFoliateViewLoaded,
  type FoliateTocItem,
  type FoliateViewElement,
} from '../core/epubService';
import type { AppSettings, ReaderFontFamily } from '../types/library';
import { playPageTurnSound, triggerHaptic } from '../core/soundHaptics';

interface EpubReaderProps {
  blob: Blob;
  fileName: string;
  initialCfi?: string;
  settings: AppSettings;
  filterCss: string;
  effectiveTheme: 'light' | 'sepia' | 'dark' | 'amoled';
  onToggleUi: () => void;
  onRelocate: (data: {
    cfi?: string;
    fraction: number;
    sectionIndex: number;
    totalSections: number;
    chapterLabel?: string;
  }) => void;
  onTocReady?: (toc: FoliateTocItem[]) => void;
  onRegisterNav?: (api: {
    goTo: (target: string | number | { fraction: number }) => Promise<void>;
    prev: () => Promise<void>;
    next: () => Promise<void>;
    search: (q: string) => Promise<Array<{ label: string; excerpt: string; target: string }>>;
  }) => void;
}

const FONT_STACK: Record<ReaderFontFamily, string> = {
  serif: 'Newsreader, Georgia, "Times New Roman", serif',
  sans: 'Inter, system-ui, -apple-system, sans-serif',
  mono: 'Inter, system-ui, -apple-system, sans-serif',
  system: 'system-ui, -apple-system, sans-serif',
};

const THEME_COLORS = {
  light: { bg: '#faf6ef', fg: '#1e1a15', link: '#b5561f' },
  sepia: { bg: '#f2e6cf', fg: '#35271a', link: '#8c4319' },
  dark: { bg: '#161412', fg: '#ebe5db', link: '#e89558' },
  amoled: { bg: '#000000', fg: '#f4f0e8', link: '#f0a065' },
};

export const EpubReader: React.FC<EpubReaderProps> = ({
  blob,
  fileName,
  initialCfi,
  settings,
  filterCss,
  effectiveTheme,
  onToggleUi,
  onRelocate,
  onTocReady,
  onRegisterNav,
}) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<FoliateViewElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const applyStyles = (view: FoliateViewElement) => {
    const renderer = view.renderer;
    if (!renderer || view.isFixedLayout) return;
    const palette = THEME_COLORS[effectiveTheme];
    renderer.setAttribute('flow', 'paginated');
    renderer.setAttribute('gap', '6%');
    renderer.setAttribute('margin', `${Math.max(16, settings.readerMargins)}px`);
    renderer.setAttribute('max-inline-size', '720px');
    renderer.setStyles?.(`
      @namespace epub "http://www.idpf.org/2007/ops";
      html, body {
        color: ${palette.fg} !important;
        background: ${palette.bg} !important;
        font-family: ${FONT_STACK[settings.readerFontFamily]} !important;
        font-size: ${settings.readerFontSize}px !important;
        line-height: ${settings.readerLineHeight} !important;
      }
      a:any-link { color: ${palette.link} !important; }
      p { line-height: ${settings.readerLineHeight} !important; }
    `);
  };

  useEffect(() => {
    let cancelled = false;
    let mountedView: FoliateViewElement | null = null;
    setLoading(true);
    setError(null);

    const mount = async () => {
      try {
        const { makeBook } = await ensureFoliateViewLoaded();
        if (cancelled || !hostRef.current) return;
        const file = new File([blob], fileName, { type: 'application/epub+zip' });
        const book = await makeBook(file);
        if (cancelled) {
          book.destroy?.();
          return;
        }
        attachEpubScriptSanitizer(book);

        const view = document.createElement('foliate-view') as FoliateViewElement;
        mountedView = view;
        viewRef.current = view;
        hostRef.current.innerHTML = '';
        hostRef.current.appendChild(view);

        view.addEventListener('relocate', (ev: Event) => {
          const d = (
            ev as CustomEvent<{
              cfi?: string;
              fraction?: number;
              index?: number;
              tocItem?: { label?: string };
            }>
          ).detail;
          onRelocate({
            cfi: d.cfi,
            fraction: typeof d.fraction === 'number' ? d.fraction : 0,
            sectionIndex: typeof d.index === 'number' ? d.index : 0,
            totalSections: book.sections.length,
            chapterLabel: d.tocItem?.label,
          });
        });

        view.addEventListener('load', (ev: Event) => {
          const { doc } = (ev as CustomEvent<{ doc: Document }>).detail;
          let clickTimer: number | null = null;
          doc.addEventListener('dblclick', () => {
            if (clickTimer !== null) {
              window.clearTimeout(clickTimer);
              clickTimer = null;
            }
          });
          doc.addEventListener('click', (clickEv) => {
            if ((clickEv.target as HTMLElement)?.closest?.('a[href]')) return;
            const sel = doc.getSelection?.()?.toString().trim();
            if (sel) return;
            const hostRect = hostRef.current?.getBoundingClientRect();
            let rx = 0.5;
            if (view.isFixedLayout || !hostRect) {
              const winW = doc.defaultView?.innerWidth || window.innerWidth;
              rx = clickEv.clientX / Math.max(1, winW);
            } else {
              const w = doc.defaultView?.innerWidth || hostRect.width || window.innerWidth;
              rx = clickEv.clientX / Math.max(1, w);
            }
            if (clickTimer !== null) window.clearTimeout(clickTimer);
            clickTimer = window.setTimeout(() => {
              clickTimer = null;
              const isRtl = settings.defaultDirection === 'rtl' && !settings.rightSideAlwaysForward;
              if (rx < 0.30) {
                if (isRtl) void view.next();
                else void view.prev();
                playPageTurnSound(settings.enableSound);
                triggerHaptic(settings.enableHaptics, 8);
              } else if (rx > 0.70) {
                if (isRtl) void view.prev();
                else void view.next();
                playPageTurnSound(settings.enableSound);
                triggerHaptic(settings.enableHaptics, 8);
              } else {
                onToggleUi();
              }
            }, 220);
          });
        });

        await view.open(book);
        applyStyles(view);
        await view.init(initialCfi ? { lastLocation: initialCfi } : { showTextStart: true });
        onTocReady?.(book.toc ?? []);

        onRegisterNav?.({
          goTo: async (t) => {
            await view.goTo(t);
          },
          prev: async () => {
            await view.prev();
          },
          next: async () => {
            await view.next();
          },
          search: async (query: string) => {
            const hits: Array<{ label: string; excerpt: string; target: string }> = [];
            for await (const res of view.search({ query })) {
              if (res === 'done') break;
              if ('subitems' in res) {
                for (const s of res.subitems) {
                  const text =
                    typeof s.excerpt === 'string'
                      ? s.excerpt
                      : `${s.excerpt.pre}${s.excerpt.match}${s.excerpt.post}`;
                  hits.push({ label: res.label || 'Match', excerpt: text, target: s.cfi });
                  if (hits.length >= 40) break;
                }
              }
              if (hits.length >= 40) break;
            }
            return hits;
          },
        });
        setLoading(false);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to open EPUB.');
        setLoading(false);
      }
    };

    void mount();

    return () => {
      cancelled = true;
      try {
        mountedView?.close();
        mountedView?.book?.destroy?.();
        mountedView?.remove();
      } catch {
        // Ignore cleanup errors
      }
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blob, fileName]);

  useEffect(() => {
    if (viewRef.current) applyStyles(viewRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    settings.readerFontFamily,
    settings.readerFontSize,
    settings.readerLineHeight,
    settings.readerMargins,
    effectiveTheme,
  ]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') void viewRef.current?.next();
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') void viewRef.current?.prev();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (error) {
    return (
      <div className="reader-state">
        <h2>Cannot open EPUB</h2>
        <p>{error}</p>
      </div>
    );
  }

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%', filter: filterCss }}>
      {loading && (
        <div
          className="reader-state"
          style={{
            position: 'absolute',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            zIndex: 4,
          }}
        >
          <p>Opening EPUB…</p>
        </div>
      )}
      <div
        ref={hostRef}
        className="epub-host"
        onClick={(e) => {
          if (e.target !== hostRef.current) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const rx = (e.clientX - rect.left) / Math.max(1, rect.width);
          const isRtl = settings.defaultDirection === 'rtl' && !settings.rightSideAlwaysForward;
          if (rx < 0.30) void (isRtl ? viewRef.current?.next() : viewRef.current?.prev());
          else if (rx > 0.70) void (isRtl ? viewRef.current?.prev() : viewRef.current?.next());
          else onToggleUi();
        }}
      />
    </div>
  );
};
