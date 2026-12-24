import React, { useEffect, useRef, useState } from 'react';
import { decodeTxtBlob, searchTxt, type TxtChapter } from '../core/txtService';
import type { AppSettings, ReaderFontFamily } from '../types/library';

interface TxtReaderProps {
  blob: Blob;
  initialScrollRatio: number;
  settings: AppSettings;
  filterCss: string;
  onToggleUi: () => void;
  onProgress: (scrollRatio: number) => void;
  onChaptersReady?: (chapters: TxtChapter[]) => void;
  onRegisterSearch?: (
    fn: (q: string) => Promise<Array<{ label: string; excerpt: string; target: number }>>,
  ) => void;
  jumpRatio?: { ratio: number; nonce: number } | null;
}

const FONT_CSS: Record<ReaderFontFamily, string> = {
  serif: 'var(--font-serif)',
  sans: 'var(--font-sans)',
  mono: 'var(--font-sans)',
  system: 'system-ui, sans-serif',
};

export const TxtReader: React.FC<TxtReaderProps> = ({
  blob,
  initialScrollRatio,
  settings,
  filterCss,
  onToggleUi,
  onProgress,
  onChaptersReady,
  onRegisterSearch,
  jumpRatio,
}) => {
  const [text, setText] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    decodeTxtBlob(blob)
      .then((doc) => {
        if (cancelled) return;
        setText(doc.text);
        setLoading(false);
        onChaptersReady?.(doc.chapters);
        onRegisterSearch?.(async (q: string) => {
          return searchTxt(doc.text, q).map((hit, i) => ({
            label: `Match ${i + 1} (${Math.round(hit.ratio * 100)}%)`,
            excerpt: hit.excerpt,
            target: hit.ratio,
          }));
        });
        requestAnimationFrame(() => {
          const el = stageRef.current;
          if (el && initialScrollRatio > 0) {
            el.scrollTop = initialScrollRatio * Math.max(0, el.scrollHeight - el.clientHeight);
          }
        });
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blob]);

  useEffect(() => {
    if (!jumpRatio || !stageRef.current) return;
    const el = stageRef.current;
    el.scrollTop = jumpRatio.ratio * Math.max(0, el.scrollHeight - el.clientHeight);
  }, [jumpRatio]);

  if (loading) {
    return (
      <div className="reader-state">
        <p>Loading text…</p>
      </div>
    );
  }

  return (
    <div
      ref={stageRef}
      className="txt-stage"
      style={{ filter: filterCss }}
      onScroll={(e) => {
        const el = e.currentTarget;
        const max = Math.max(1, el.scrollHeight - el.clientHeight);
        onProgress(Math.max(0, Math.min(1, el.scrollTop / max)));
      }}
      onClick={(e) => {
        const sel = window.getSelection?.()?.toString().trim();
        if (sel) return;
        const el = e.currentTarget;
        const rect = el.getBoundingClientRect();
        const rx = (e.clientX - rect.left) / Math.max(1, rect.width);
        const stepPx = Math.round(el.clientHeight * 0.88);
        if (rx < 0.30) el.scrollBy({ top: -stepPx, behavior: settings.reduceAnimations ? 'auto' : 'smooth' });
        else if (rx > 0.70) el.scrollBy({ top: stepPx, behavior: settings.reduceAnimations ? 'auto' : 'smooth' });
        else onToggleUi();
      }}
    >
      <article
        className="txt-article"
        style={{
          fontFamily: FONT_CSS[settings.readerFontFamily],
          fontSize: `${settings.readerFontSize}px`,
          lineHeight: settings.readerLineHeight,
          paddingLeft: `${settings.readerMargins}px`,
          paddingRight: `${settings.readerMargins}px`,
        }}
      >
        {text}
      </article>
    </div>
  );
};
