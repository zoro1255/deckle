import { describe, expect, it } from 'vitest';
import {
  classifyLibraryItem,
  detectFormatBySignature,
  hasPdfEncryptMarker,
  isEpubEncryptionDrm,
} from '../core/formatDetection';

describe('detectFormatBySignature', () => {
  it('detects PDF magic bytes regardless of extension', () => {
    const pdf = new TextEncoder().encode('%PDF-1.7\n');
    const res = detectFormatBySignature(pdf, 'mystery.bin');
    expect(res.format).toBe('pdf');
    expect(res.confidence).toBe('high');
  });

  it('distinguishes RAR4 and RAR5 magic bytes', () => {
    const rar4 = new Uint8Array([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00, 0x00]);
    const rar5 = new Uint8Array([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00]);
    expect(detectFormatBySignature(rar4, 'a.cbr').isRar4).toBe(true);
    expect(detectFormatBySignature(rar5, 'b.cbr').isRar5).toBe(true);
  });

  it('detects 7-Zip (CB7) signature', () => {
    const z7 = new Uint8Array([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0x00, 0x04]);
    expect(detectFormatBySignature(z7, 'book.cb7').format).toBe('cb7');
  });

  it('detects ZIP family for both CBZ and EPUB', () => {
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
    expect(detectFormatBySignature(zip, 'issue.cbz').isArchive).toBe(true);
    expect(detectFormatBySignature(zip, 'novel.epub').format).toBe('epub');
  });

  it('detects TAR ustar signature at offset 257', () => {
    const tar = new Uint8Array(512);
    tar.set(new TextEncoder().encode('ustar'), 257);
    expect(detectFormatBySignature(tar, 'comic.cbt').format).toBe('cbt');
  });

  it('detects image signatures (PNG, JPEG, WebP, GIF, AVIF)', () => {
    expect(detectFormatBySignature(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'p.png').format).toBe('images');
    expect(detectFormatBySignature(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), 'p.jpg').format).toBe('images');
    const webp = new Uint8Array(12);
    webp.set(new TextEncoder().encode('RIFF'), 0);
    webp.set(new TextEncoder().encode('WEBP'), 8);
    expect(detectFormatBySignature(webp, 'p.webp').format).toBe('images');
    expect(detectFormatBySignature(new TextEncoder().encode('GIF89a'), 'p.gif').format).toBe('images');
    const avif = new Uint8Array(12);
    avif.set(new TextEncoder().encode('ftypavif'), 4);
    expect(detectFormatBySignature(avif, 'p.avif').format).toBe('images');
  });

  it('flags MOBI/AZW, FB2, and DjVu as known unsupported', () => {
    const mobi = new Uint8Array(80);
    mobi.set(new TextEncoder().encode('BOOKMOBI'), 60);
    const mRes = detectFormatBySignature(mobi, 'book.mobi');
    expect(mRes.isKnownUnsupported).toBe(true);

    const fb2 = new TextEncoder().encode('<?xml version="1.0"?><FictionBook>');
    expect(detectFormatBySignature(fb2, 'novel.fb2').isKnownUnsupported).toBe(true);

    const djvu = new TextEncoder().encode('AT&TFORM1234DJVM');
    expect(detectFormatBySignature(djvu, 'scan.djvu').isKnownUnsupported).toBe(true);
  });

  it('distinguishes plain text and rejects random binary', () => {
    expect(detectFormatBySignature(new TextEncoder().encode('Chapter 1: Hello'), 'story.txt').format).toBe('txt');
    expect(detectFormatBySignature(new Uint8Array([0, 1, 2, 3, 0, 255, 199, 0]), 'blob.bin').format).toBe('unknown');
  });
});

describe('DRM detection helpers', () => {
  it('flags real Adobe DRM in EPUB encryption.xml but allows font obfuscation', () => {
    const fontObf = `<encryption><EncryptedData><EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/></EncryptedData></encryption>`;
    expect(isEpubEncryptionDrm(fontObf).isDrm).toBe(false);

    const adept = `<encryption><EncryptedData><EncryptionMethod Algorithm="http://ns.adobe.com/adept"/></EncryptedData></encryption>`;
    expect(isEpubEncryptionDrm(adept).isDrm).toBe(true);
  });

  it('detects /Encrypt dictionary in PDF header bytes', () => {
    expect(hasPdfEncryptMarker(new TextEncoder().encode('trailer << /Root 1 0 R /Encrypt 5 0 R >>'))).toBe(true);
    expect(hasPdfEncryptMarker(new TextEncoder().encode('trailer << /Root 1 0 R >>'))).toBe(false);
  });
});

describe('classifyLibraryItem heuristics', () => {
  it('routes ComicInfo manga to comics RTL', () => {
    const res = classifyLibraryItem({
      format: 'cbz',
      fileName: 'book.cbz',
      entryCount: 20,
      imageEntryCount: 20,
      comicInfo: { manga: 'YesAndRightToLeft' },
    });
    expect(res.section).toBe('comics');
    expect(res.isManga).toBe(true);
    expect(res.defaultDirection).toBe('rtl');
    expect(res.isHeuristic).toBe(false);
  });

  it('routes fixed-layout EPUB to comics with heuristic flag', () => {
    const res = classifyLibraryItem({
      format: 'epub',
      fileName: 'graphic.epub',
      hasOpfFixedLayout: true,
    });
    expect(res.section).toBe('comics');
    expect(res.isHeuristic).toBe(true);
  });

  it('routes image-heavy PDF to comics and text PDF to documents', () => {
    expect(classifyLibraryItem({ format: 'pdf', fileName: 'a.pdf', pdfImageHeavy: true, pdfAvgCharsPerPage: 10 }).section).toBe('comics');
    expect(classifyLibraryItem({ format: 'pdf', fileName: 'b.pdf', pdfImageHeavy: false, pdfAvgCharsPerPage: 1400 }).section).toBe('documents');
  });

  it('routes mixed non-image archive to needs_review', () => {
    const res = classifyLibraryItem({
      format: 'cbz',
      fileName: 'weird.cbz',
      entryCount: 10,
      imageEntryCount: 2,
    });
    expect(res.section).toBe('needs_review');
  });
});
