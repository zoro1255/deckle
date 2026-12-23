import type { ComicInfoMetadata } from '../types/library';

export interface ParsedSeriesInfo {
  title: string;
  series: string;
  seriesKey: string;
  number?: string;
  volume?: string;
  year?: number;
}

export function normalizeSeriesKey(series: string): string {
  return series
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'untitled';
}

function stripExtension(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() || fileName;
  return base.replace(/\.[^.]+$/, '');
}

/**
 * Derive series, title, issue/volume number, and year from ComicInfo.xml first,
 * falling back to common comic/manga/book filename patterns.
 */
export function parseSeriesFromMetadataOrFilename(
  fileName: string,
  comicInfo?: ComicInfoMetadata,
): ParsedSeriesInfo {
  if (comicInfo?.series) {
    const series = comicInfo.series.trim();
    const num = comicInfo.number?.trim();
    const title =
      comicInfo.title?.trim() ||
      (num ? `${series} #${num}` : series);
    return {
      title,
      series,
      seriesKey: normalizeSeriesKey(series),
      number: num,
      volume: comicInfo.volume?.trim(),
      year: comicInfo.year,
    };
  }

  let stem = stripExtension(fileName).replace(/_/g, ' ').trim();

  // Extract parenthetical year if present e.g. "(2024)"
  let year: number | undefined;
  const yearMatch = stem.match(/\((19|20)\d{2}\)/);
  if (yearMatch) {
    year = Number(yearMatch[0].slice(1, 5));
    stem = stem.replace(yearMatch[0], ' ');
  }

  // Drop bracketed release tags like [Digital], [Webtoon], (HQ), (c2c)
  stem = stem
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:digital|hq|hd|scan|webtoon|raw|retail|fixed|demo|c2c|v\d+[^)]*)\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Volume + chapter / issue extraction
  let volume: string | undefined;
  let number: string | undefined;
  let series = stem;

  const patterns: Array<{ re: RegExp; pick: (m: RegExpMatchArray) => { s: string; n?: string; v?: string } }> = [
    // "Series Name Vol. 02 Ch. 15"
    {
      re: /^(.+?)\s+(?:vol\.?|v)\s*(\d+)\s+(?:ch\.?|chapter|#|no\.?)\s*(\d+(?:\.\d+)?)\b.*$/i,
      pick: (m) => ({ s: m[1], v: m[2], n: m[3] }),
    },
    // "Series Name - #012" or "Series Name #012"
    {
      re: /^(.+?)(?:\s*[-–—]\s*|\s+)#\s*0*(\d+(?:\.\d+)?)\b.*$/,
      pick: (m) => ({ s: m[1], n: m[2] }),
    },
    // "Series Name Vol. 03" / "Series Name v03"
    {
      re: /^(.+?)\s+(?:vol\.?|volume|tome|v)\s*0*(\d+(?:\.\d+)?)\b.*$/i,
      pick: (m) => ({ s: m[1], v: m[2], n: m[2] }),
    },
    // "Series Name Ch. 004" / "Series Name Chapter 4" / "Series Name Ep. 12"
    {
      re: /^(.+?)\s+(?:ch\.?|chapter|ep\.?|episode|issue|no\.?)\s*0*(\d+(?:\.\d+)?)\b.*$/i,
      pick: (m) => ({ s: m[1], n: m[2] }),
    },
    // "Series Name 004" (trailing 2-4 digit issue number, avoiding bare years already stripped)
    {
      re: /^(.+?)\s*[-–—]?\s+0*(\d{1,4}(?:\.\d+)?)$/,
      pick: (m) => ({ s: m[1], n: m[2] }),
    },
  ];

  for (const { re, pick } of patterns) {
    const match = stem.match(re);
    if (match) {
      const picked = pick(match);
      const cleanSeries = picked.s.replace(/[-–—:\s]+$/, '').trim();
      if (cleanSeries.length >= 2) {
        series = cleanSeries;
        number = picked.n;
        volume = picked.v;
        break;
      }
    }
  }

  const title =
    comicInfo?.title?.trim() ||
    stem ||
    stripExtension(fileName) ||
    'Untitled';

  return {
    title,
    series: series || title,
    seriesKey: normalizeSeriesKey(series || title),
    number,
    volume,
    year: comicInfo?.year ?? year,
  };
}
