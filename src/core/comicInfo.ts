import type { ComicInfoMetadata } from '../types/library';

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&amp;/g, '&');
}

function getTagValue(xml: string, tag: string): string | undefined {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const match = xml.match(re);
  if (!match) return undefined;
  const cleaned = decodeXmlEntities(match[1].trim());
  return cleaned.length > 0 ? cleaned : undefined;
}

/**
 * Parses ComicInfo.xml (ComicRack / Anansi Project schema).
 * Uses DOMParser when available (browser/jsdom) and a safe tag extractor in workers/Node.
 */
export function parseComicInfoXml(xmlText: string): ComicInfoMetadata | undefined {
  if (!xmlText || !/ComicInfo/i.test(xmlText)) return undefined;

  let read: (tag: string) => string | undefined;

  if (typeof DOMParser !== 'undefined') {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(xmlText, 'application/xml');
      if (!doc.querySelector('parsererror')) {
        read = (tag: string) => {
          const el = doc.getElementsByTagName(tag)[0];
          const val = el?.textContent?.trim();
          return val && val.length > 0 ? val : undefined;
        };
      } else {
        read = (tag) => getTagValue(xmlText, tag);
      }
    } catch {
      read = (tag) => getTagValue(xmlText, tag);
    }
  } else {
    read = (tag) => getTagValue(xmlText, tag);
  }

  const mangaRaw = read('Manga');
  let manga: ComicInfoMetadata['manga'];
  if (mangaRaw) {
    const lower = mangaRaw.toLowerCase();
    if (lower === 'yesandrighttoleft') manga = 'YesAndRightToLeft';
    else if (lower === 'yes') manga = 'Yes';
    else if (lower === 'no') manga = 'No';
    else manga = 'Unknown';
  }

  const yearRaw = read('Year');
  const yearNum = yearRaw && /^\d{4}$/.test(yearRaw) ? Number(yearRaw) : undefined;
  const pageCountRaw = read('PageCount');
  const pageCountNum =
    pageCountRaw && /^\d+$/.test(pageCountRaw) ? Number(pageCountRaw) : undefined;

  const meta: ComicInfoMetadata = {
    title: read('Title'),
    series: read('Series'),
    number: read('Number'),
    volume: read('Volume'),
    summary: read('Summary'),
    writer: read('Writer'),
    penciller: read('Penciller'),
    publisher: read('Publisher'),
    year: yearNum,
    pageCount: pageCountNum,
    manga,
    genre: read('Genre'),
    languageISO: read('LanguageISO'),
    web: read('Web'),
  };

  // Strip undefined entries for clean storage
  const cleaned: ComicInfoMetadata = {};
  (Object.keys(meta) as Array<keyof ComicInfoMetadata>).forEach((k) => {
    const v = meta[k];
    if (v !== undefined) {
      (cleaned as Record<string, unknown>)[k] = v;
    }
  });

  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}
