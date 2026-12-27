import React, { useState } from 'react';

interface EmptyLineFigureProps {
  variant: 'shelf' | 'search' | 'series';
}

/**
 * Monochrome single-stroke isometric line figure inspired by Hairline concepts.
 * Used exclusively on empty states (no text/letters inside the SVG, obeys reduced motion).
 */
export const EmptyLineFigure: React.FC<EmptyLineFigureProps> = ({ variant }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  return (
    <div
      className="empty-figure-wrap"
      aria-hidden="true"
      onPointerLeave={() => setHoverIdx(null)}
    >
      <svg
        viewBox="0 0 240 180"
        className="empty-figure-svg"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {variant === 'shelf' && (
          <>
            {/* Empty two-tier isometric oak shelf outline + subtle bright resting slot */}
            <path
              className="hl-crease"
              d="M36 96 L120 132 L204 96"
            />
            <path
              className={hoverIdx === 0 ? 'hl-hi' : 'hl-sil'}
              d="M36 62 L120 26 L204 62 L204 128 L120 164 L36 128 Z"
              onPointerEnter={() => setHoverIdx(0)}
            />
            <path
              className="hl-crease"
              d="M36 62 L120 98 L204 62"
            />
            <path
              className={hoverIdx === 1 ? 'hl-hi' : 'hl-crease'}
              d="M48 100 L120 130 L192 100"
              onPointerEnter={() => setHoverIdx(1)}
            />
            {/* Single highlighted standing book slot guide (empty rest mark) */}
            <path
              className={hoverIdx === 2 || hoverIdx === null ? 'hl-hi' : 'hl-sil'}
              d="M84 102 L98 96 L98 54 L84 60 Z"
              onPointerEnter={() => setHoverIdx(2)}
            />
            <path
              className="hl-dash"
              d="M118 118 L138 110 L138 72 L118 80 Z"
            />
          </>
        )}

        {variant === 'search' && (
          <>
            {/* Empty sheet and isometric loupe holding zero matches */}
            <path
              className="hl-sil"
              d="M44 102 L126 66 L194 96 L112 132 Z"
            />
            <path
              className="hl-crease"
              d="M44 102 L44 110 L112 140 L194 104 L194 96"
            />
            <ellipse
              cx="118"
              cy="88"
              rx="28"
              ry="16"
              className={hoverIdx === null || hoverIdx === 0 ? 'hl-hi' : 'hl-sil'}
              onPointerEnter={() => setHoverIdx(0)}
            />
            <path
              className={hoverIdx === 1 ? 'hl-hi' : 'hl-sil'}
              d="M140 98 L168 112"
              onPointerEnter={() => setHoverIdx(1)}
            />
          </>
        )}

        {variant === 'series' && (
          <>
            {/* Empty folio fan guides */}
            <path
              className="hl-crease"
              d="M68 134 L148 98 L178 112 L98 148 Z"
            />
            <path
              className={hoverIdx === 0 ? 'hl-hi' : 'hl-sil'}
              d="M58 116 L138 80 L168 94 L88 130 Z"
              onPointerEnter={() => setHoverIdx(0)}
            />
            <path
              className={hoverIdx === null || hoverIdx === 1 ? 'hl-hi' : 'hl-sil'}
              d="M48 98 L128 62 L158 76 L78 112 Z"
              onPointerEnter={() => setHoverIdx(1)}
            />
          </>
        )}
      </svg>
    </div>
  );
};
