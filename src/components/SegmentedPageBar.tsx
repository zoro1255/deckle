import React, { useMemo, useState } from 'react';
import type { PageBarPosition } from '../types/library';

interface SegmentedPageBarProps {
  currentPage: number; // 0-indexed
  totalPages: number;
  position: PageBarPosition;
  onJump: (pageIndex: number) => void;
  /** Maximum number of tappable blocks before pages are grouped evenly. */
  maxBlocks?: number;
}

interface Segment {
  startPage: number;
  endPage: number; // inclusive
  label: string;
}

export const SegmentedPageBar: React.FC<SegmentedPageBarProps> = ({
  currentPage,
  totalPages,
  position,
  onJump,
  maxBlocks = 60,
}) => {
  const [hoverInfo, setHoverInfo] = useState<{ label: string; x: number; y: number } | null>(null);

  const segments = useMemo<Segment[]>(() => {
    const safeTotal = Math.max(1, totalPages);
    if (safeTotal <= maxBlocks) {
      return Array.from({ length: safeTotal }, (_, i) => ({
        startPage: i,
        endPage: i,
        label: `Page ${i + 1}`,
      }));
    }
    const perGroup = safeTotal / maxBlocks;
    return Array.from({ length: maxBlocks }, (_, g) => {
      const startPage = Math.floor(g * perGroup);
      const endPage = Math.min(safeTotal - 1, Math.floor((g + 1) * perGroup) - 1);
      const actualEnd = Math.max(startPage, endPage);
      return {
        startPage,
        endPage: actualEnd,
        label:
          startPage === actualEnd
            ? `Page ${startPage + 1}`
            : `Pages ${startPage + 1}–${actualEnd + 1}`,
      };
    });
  }, [totalPages, maxBlocks]);

  if (position === 'hidden' || totalPages <= 0) return null;

  const isVertical = position === 'left' || position === 'right';

  const showTip = (seg: Segment, clientX: number, clientY: number) => {
    const offsetX = position === 'left' ? 32 : position === 'right' ? -108 : -34;
    const offsetY = position === 'top' ? 24 : position === 'bottom' ? -34 : -14;
    setHoverInfo({
      label: seg.label,
      x: Math.max(8, Math.min(window.innerWidth - 110, clientX + offsetX)),
      y: Math.max(8, Math.min(window.innerHeight - 34, clientY + offsetY)),
    });
  };

  return (
    <>
      <nav
        className={`seg-bar pos-${position}`}
        aria-label="Page bar"
        onPointerLeave={() => setHoverInfo(null)}
      >
        <div className="seg-blocks">
          {segments.map((seg, i) => {
            const isCurrent = currentPage >= seg.startPage && currentPage <= seg.endPage;
            const isRead = seg.endPage < currentPage || isCurrent;
            return (
              <button
                key={i}
                type="button"
                className={`seg-block ${isCurrent ? 'current' : isRead ? 'read' : ''}`}
                aria-label={`Go to ${seg.label}`}
                aria-current={isCurrent ? 'page' : undefined}
                title={seg.label}
                onClick={() => onJump(seg.startPage)}
                onPointerEnter={(e) => showTip(seg, e.clientX, e.clientY)}
                onPointerMove={(e) => showTip(seg, e.clientX, e.clientY)}
                onTouchStart={(e) => {
                  const t = e.touches[0];
                  if (t) showTip(seg, t.clientX, t.clientY);
                }}
              />
            );
          })}
        </div>
        {!isVertical && (
          <span className="seg-readout">
            {currentPage + 1} / {Math.max(1, totalPages)}
          </span>
        )}
      </nav>

      {hoverInfo && (
        <div
          className="seg-tooltip"
          style={{ left: hoverInfo.x, top: hoverInfo.y }}
          aria-hidden="true"
        >
          {hoverInfo.label}
        </div>
      )}
    </>
  );
};
