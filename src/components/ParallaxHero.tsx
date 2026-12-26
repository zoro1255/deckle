import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, Smartphone } from 'lucide-react';
import type { LibraryItem, ReadingProgress } from '../types/library';
import { CoverImage } from './CoverImage';

interface ParallaxHeroProps {
  item: LibraryItem;
  progress?: ReadingProgress;
  effectsEnabled: boolean;
  tiltEnabled: boolean;
  onToggleTilt: (enabled: boolean) => void;
  onContinue: (item: LibraryItem) => void;
}

export const ParallaxHero: React.FC<ParallaxHeroProps> = ({
  item,
  progress,
  effectsEnabled,
  tiltEnabled,
  onToggleTilt,
  onContinue,
}) => {
  const heroRef = useRef<HTMLElement>(null);
  const [shift, setShift] = useState({ x: 0, y: 0 });
  const [tiltError, setTiltError] = useState<string | null>(null);

  const hasStarted = Boolean(progress && (progress.percent > 0 || progress.pageIndex > 0));
  const pct = progress ? Math.round(progress.percent * 100) : 0;
  const cleanTitle = item.title.replace(/^DEMO:\s*/i, '');
  const ctaLabel = hasStarted ? 'Continue reading' : 'Start reading';

  // Opt-in phone tilt parallax — never prompts iOS permission unless user turns it on
  useEffect(() => {
    if (!tiltEnabled || !effectsEnabled) {
      setShift({ x: 0, y: 0 });
      return;
    }
    const onOrient = (e: DeviceOrientationEvent) => {
      const gx = Math.max(-25, Math.min(25, e.gamma ?? 0)) / 25;
      const by = Math.max(-25, Math.min(25, (e.beta ?? 45) - 45)) / 25;
      setShift({ x: gx * 12, y: by * 8 });
    };
    window.addEventListener('deviceorientation', onOrient);
    return () => window.removeEventListener('deviceorientation', onOrient);
  }, [tiltEnabled, effectsEnabled]);

  const handleEnableTilt = async () => {
    if (tiltEnabled) {
      onToggleTilt(false);
      setTiltError(null);
      return;
    }
    try {
      const devOri = DeviceOrientationEvent as unknown as {
        requestPermission?: () => Promise<'granted' | 'denied'>;
      };
      if (typeof devOri?.requestPermission === 'function') {
        const res = await devOri.requestPermission();
        if (res !== 'granted') {
          setTiltError('Motion permission was declined.');
          return;
        }
      }
      setTiltError(null);
      onToggleTilt(true);
    } catch {
      setTiltError('Phone tilt is not available on this browser.');
    }
  };

  return (
    <section
      ref={heroRef}
      className="parallax-hero"
      aria-label="Current book"
      onPointerMove={(e) => {
        if (!effectsEnabled || e.pointerType !== 'mouse') return;
        const rect = e.currentTarget.getBoundingClientRect();
        const nx = (e.clientX - rect.left) / Math.max(1, rect.width) - 0.5;
        const ny = (e.clientY - rect.top) / Math.max(1, rect.height) - 0.5;
        setShift({ x: nx * 14, y: ny * 9 });
      }}
      onPointerLeave={() => {
        if (!tiltEnabled) setShift({ x: 0, y: 0 });
      }}
    >
      <div className="parallax-side">
        <div className="parallax-kicker">
          {hasStarted
            ? `${pct}% read · Page ${(progress?.pageIndex ?? 0) + 1} of ${item.pageCount}`
            : `${item.pageCount} pages · ${item.format.toUpperCase()}`}
        </div>
        <h2 className="parallax-side-title">{cleanTitle}</h2>
        <p className="parallax-side-sub">
          {item.series !== item.title ? item.series : item.author || 'Ready on your shelf'}
        </p>
        <div className="parallax-cta-row">
          <button
            type="button"
            className="btn-lilac"
            onClick={() => onContinue(item)}
          >
            <BookOpen size={15} /> {ctaLabel}
          </button>
          {effectsEnabled && (
            <button
              type="button"
              className={`parallax-tilt-btn ${tiltEnabled ? 'active' : ''}`}
              onClick={() => void handleEnableTilt()}
              aria-pressed={tiltEnabled}
              title="Use phone motion to shift the cover gently"
            >
              <Smartphone size={14} /> {tiltEnabled ? 'Tilt on' : 'Phone tilt'}
            </button>
          )}
        </div>
        {tiltError && <div className="parallax-note">{tiltError}</div>}
      </div>

      {/* Title is cleanly beside the cover — never hidden behind it */}
      <div className="parallax-stage">
        <button
          type="button"
          className="parallax-cover-frame"
          data-liquid-surface=""
          onClick={() => onContinue(item)}
          aria-label={`${ctaLabel}: ${cleanTitle}`}
          style={{
            transform: effectsEnabled
              ? `translate3d(${(shift.x * 0.7).toFixed(1)}px, ${(shift.y * 0.7).toFixed(1)}px, 0)`
              : undefined,
          }}
        >
          <CoverImage item={item} preferLarge className="parallax-cover-img" />
        </button>
      </div>
    </section>
  );
};
