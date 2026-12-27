import React from 'react';
import { BookOpen } from 'lucide-react';
import type { LibraryItem, ReadingProgress } from '../types/library';
import { CoverImage } from './CoverImage';

interface ParallaxHeroProps {
  item: LibraryItem;
  progress?: ReadingProgress;
  onContinue: (item: LibraryItem) => void;
}

export const ParallaxHero: React.FC<ParallaxHeroProps> = ({
  item,
  progress,
  onContinue,
}) => {
  const hasStarted = Boolean(progress && (progress.percent > 0 || progress.pageIndex > 0));
  const pct = progress ? Math.round(progress.percent * 100) : 0;
  const cleanTitle = item.title.replace(/^DEMO:\s*/i, '');
  const ctaLabel = hasStarted ? 'Continue reading' : 'Start reading';
  const formatLabel = item.format === 'epub-fixed' ? 'Fixed book' : item.format.toUpperCase();

  return (
    <section className="parallax-hero" aria-label="Current book">
      <div className="parallax-side">
        <h2 className="parallax-side-title">{cleanTitle}</h2>
        <p className="parallax-side-sub tabular">
          {hasStarted
            ? `${pct}% read, page ${(progress?.pageIndex ?? 0) + 1} of ${item.pageCount}`
            : `${item.series !== item.title ? item.series : item.author || 'Ready on your shelf'} (${formatLabel}, ${item.pageCount} pages)`}
        </p>
        <div className="parallax-cta-row">
          <button
            type="button"
            className="btn-lilac"
            onClick={() => onContinue(item)}
          >
            <BookOpen size={15} aria-hidden="true" /> {ctaLabel}
          </button>
        </div>
      </div>

      <div className="parallax-stage">
        <button
          type="button"
          className="parallax-cover-frame"
          data-liquid-surface=""
          onClick={() => onContinue(item)}
          aria-label={`${ctaLabel}: ${cleanTitle}`}
        >
          <CoverImage item={item} preferLarge className="parallax-cover-img" />
        </button>
      </div>
    </section>
  );
};
