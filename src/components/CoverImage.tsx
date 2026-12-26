import React, { useEffect, useState } from 'react';
import { readFileBlob } from '../core/storage';
import { acquireLargeCoverUrl, releaseLargeCoverUrl } from '../core/coverCache';
import type { LibraryItem } from '../types/library';

const urlCache = new Map<string, { url: string; refs: number; revokeTimer?: number }>();

async function acquireCoverUrl(blobKey: string): Promise<string | null> {
  const existing = urlCache.get(blobKey);
  if (existing) {
    if (existing.revokeTimer !== undefined) {
      window.clearTimeout(existing.revokeTimer);
      existing.revokeTimer = undefined;
    }
    existing.refs++;
    return existing.url;
  }
  const blob = await readFileBlob(blobKey);
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  urlCache.set(blobKey, { url, refs: 1 });
  return url;
}

function releaseCoverUrl(blobKey: string): void {
  const existing = urlCache.get(blobKey);
  if (!existing) return;
  existing.refs--;
  if (existing.refs <= 0 && existing.revokeTimer === undefined) {
    existing.revokeTimer = window.setTimeout(() => {
      const latest = urlCache.get(blobKey);
      if (latest && latest.refs <= 0) {
        URL.revokeObjectURL(latest.url);
        urlCache.delete(blobKey);
      }
    }, 1200);
  }
}

export const CoverImage: React.FC<{
  item: LibraryItem;
  className?: string;
  alt?: string;
  preferLarge?: boolean;
}> = ({ item, className, alt, preferLarge = false }) => {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    const key = item.coverBlobKey;
    if (!key) {
      setSrc(null);
      return;
    }
    let cancelled = false;
    let acquiredKey: string | null = null;
    void acquireCoverUrl(key).then((url) => {
      if (cancelled) {
        if (url) releaseCoverUrl(key);
        return;
      }
      acquiredKey = key;
      setSrc(url);
    });
    return () => {
      cancelled = true;
      if (acquiredKey) releaseCoverUrl(acquiredKey);
    };
  }, [item.coverBlobKey]);

  const [largeSrc, setLargeSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!preferLarge || item.isDemo) {
      setLargeSrc(null);
      return;
    }
    let cancelled = false;
    let acquired = false;
    void acquireLargeCoverUrl(item).then((url) => {
      if (cancelled) {
        if (url) releaseLargeCoverUrl(item);
        return;
      }
      if (url) {
        acquired = true;
        setLargeSrc(url);
      }
    });
    return () => {
      cancelled = true;
      if (acquired) releaseLargeCoverUrl(item);
    };
  }, [preferLarge, item]);

  const displaySrc = largeSrc || src;

  if (!displaySrc) {
    return (
      <div
        className={className}
        style={{
          width: '100%',
          height: '100%',
          background: item.spineColor || '#332922',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '0.65rem',
          textAlign: 'center',
          color: '#f5efe6',
          fontSize: '0.76rem',
          fontFamily: 'var(--font-serif)',
        }}
        aria-label={alt ?? item.title}
      >
        {item.title}
      </div>
    );
  }

  return (
    <img
      src={displaySrc}
      alt={alt ?? item.title}
      className={className}
      decoding="async"
    />
  );
};
