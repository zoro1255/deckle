import React, { useMemo, useState } from 'react';
import type { PageBarPosition } from '../types/library';

interface SegmentedPageBarProps {
  currentPage: number; // 0-indexed
  totalPages: number;
  position: PageBarPosition;
  hidden?: boolean;
  onJump: (pageIndex: number) => void;
  onHoverChange?: (hovering: boolean) => void;
  onInteract?: () => void;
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
  hidden = false,
  onJump,
  onHoverChange,
  onInteract,
  maxBlocks = 60,
}) => {
  const [hoverInfo, setHoverInfo] = useState<{ label: string; x: number; y: number } | null>(null);
  const isVertical = position === 'left' || position === 'right';

  const effectiveMaxBlocks = useMemo(() => {
    if (!isVertical) return maxBlocks;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 700;
    return Math.max(8, Math.min(maxBlocks, Math.floor((vh - 96) / 26)));
  }, [isVertical, maxBlocks]);

  const segments = useMemo<Segment[]>(() => {
    const safeTotal = Math.max(1, totalPages);
    if (safeTotal <= effectiveMaxBlocks) {
      return Array.from({ length: safeTotal }, (_, i) => ({
        startPage: i,
        endPage: i,
        label: `Page ${i + 1}`,
      }));
    }
    const perGroup = safeTotal / effectiveMaxBlocks;
    return Array.from({ length: effectiveMaxBlocks }, (_, g) => {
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
  }, [totalPages, effectiveMaxBlocks]);

  if (position === 'hidden' || totalPages <= 0) return null;

  const showTip = (seg: Segment, clientX: number, clientY: number) => {
    const offsetX = position === 'left' ? 36 : position === 'right' ? -114 : -34;
    const offsetY = position === 'top' ? 32 : position === 'bottom' ? -36 : -14;
    setHoverInfo({
      label: seg.label,
      x: Math.max(8, Math.min(window.innerWidth - 116, clientX + offsetX)),
      y: Math.max(8, Math.min(window.innerHeight - 36, clientY + offsetY)),
    });
  };

  return (
    <>
      <nav
        className={`seg-bar pos-${position} ${hidden ? 'is-hidden' : ''}`}
        aria-label="Page bar"
        aria-hidden={hidden || undefined}
        onPointerEnter={() => {
          onHoverChange?.(true);
          onInteract?.();
        }}
        onPointerLeave={() => {
          setHoverInfo(null);
          onHoverChange?.(false);
        }}
        onFocus={() => {
          onHoverChange?.(true);
          onInteract?.();
        }}
        onBlur={() => onHoverChange?.(false)}
      >
        <div className="seg-blocks">
          {segments.map((seg, i) => {
            const isCurrent = currentPage >= seg.startPage && currentPage <= seg.endPage;
            const isRead = seg.endPage < currentPage || isCurrent;
            return (
              <button
                key={i}
                type="button"
                tabIndex={hidden ? -1 : 0}
                className={`seg-block ${isCurrent ? 'current' : isRead ? 'read' : ''}`}
                aria-label={`Go to ${seg.label}`}
                aria-current={isCurrent ? 'page' : undefined}
                title={seg.label}
                onClick={() => {
                  onInteract?.();
                  onJump(seg.startPage);
                }}
                onPointerEnter={(e) => showTip(seg, e.clientX, e.clientY)}
                onPointerMove={(e) => showTip(seg, e.clientX, e.clientY)}
                onTouchStart={(e) => {
                  onInteract?.();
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
