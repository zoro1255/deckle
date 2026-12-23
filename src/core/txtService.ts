export interface TxtChapter {
  index: number;
  title: string;
  startOffset: number;
  endOffset: number;
}

export interface ParsedTxtDocument {
  text: string;
  encoding: string;
  chapters: TxtChapter[];
}

/** Decode UTF-8 or UTF-16 (with BOM detection) cleanly. */
export async function decodeTxtBlob(blob: Blob): Promise<ParsedTxtDocument> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let encoding = 'utf-8';
  let text = '';

  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    encoding = 'utf-16le';
    text = new TextDecoder('utf-16le').decode(bytes.slice(2));
  } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    encoding = 'utf-16be';
    text = new TextDecoder('utf-16be').decode(bytes.slice(2));
  } else {
    text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    if (text.startsWith('\uFEFF')) text = text.slice(1);
  }

  text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  const chapters: TxtChapter[] = [];
  const headingRe = /^(?:chapter|part|book|section|act|prologue|epilogue)\b[^\n]{0,80}$|^#{1,3}\s+[^\n]{1,80}$/gim;
  let match: RegExpExecArray | null;
  while ((match = headingRe.exec(text)) !== null) {
    chapters.push({
      index: chapters.length,
      title: match[0].replace(/^#{1,3}\s+/, '').trim(),
      startOffset: match.index,
      endOffset: text.length,
    });
  }
  for (let i = 0; i < chapters.length - 1; i++) {
    chapters[i].endOffset = chapters[i + 1].startOffset;
  }

  return { text, encoding, chapters };
}

export function searchTxt(
  text: string,
  query: string,
  maxResults = 40,
): Array<{ index: number; excerpt: string; ratio: number }> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const lower = text.toLowerCase();
  const out: Array<{ index: number; excerpt: string; ratio: number }> = [];
  let pos = 0;
  while (out.length < maxResults) {
    const idx = lower.indexOf(q, pos);
    if (idx === -1) break;
    const start = Math.max(0, idx - 36);
    const end = Math.min(text.length, idx + q.length + 64);
    out.push({
      index: idx,
      excerpt: text.slice(start, end).replace(/\n+/g, ' '),
      ratio: text.length > 0 ? idx / text.length : 0,
    });
    pos = idx + Math.max(1, q.length);
  }
  return out;
}
