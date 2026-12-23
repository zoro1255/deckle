import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js';
import { ArchiveReader, libarchiveWasm } from 'libarchive-wasm';
import { unpackTar } from 'modern-tar';
import {
  detectFormatBySignature,
  isEpubEncryptionDrm,
  isImageFileName,
  isJunkArchiveEntry,
  naturalCompare,
} from '../core/formatDetection';
import { parseComicInfoXml } from '../core/comicInfo';

const FIXTURES = resolve(process.cwd(), 'test-fixtures');

describe('real generated archive fixtures', () => {
  it('reads 220-page CBZ with natural sort, ComicInfo.xml, and junk filtering', async () => {
    const filePath = resolve(FIXTURES, 'multi-page-220.cbz');
    if (!existsSync(filePath)) return;
    const buf = readFileSync(filePath);
    expect(detectFormatBySignature(new Uint8Array(buf.subarray(0, 64)), 'multi-page-220.cbz').isArchive).toBe(true);
    const reader = new ZipReader(new BlobReader(new Blob([buf])));
    try {
      const entries = (await reader.getEntries()).filter((e) => !e.directory);
      const images = entries
        .filter((e) => !isJunkArchiveEntry(e.filename) && isImageFileName(e.filename))
        .sort((a, b) => naturalCompare(a.filename, b.filename));
      expect(images).toHaveLength(220);
      expect(images[0].filename).toBe('page1.jpg');
      expect(images[1].filename).toBe('page2.jpg');
      expect(images[9].filename).toBe('page10.jpg');
      expect(images[219].filename).toBe('page220.jpg');
      const ci = entries.find((e) => e.filename === 'ComicInfo.xml');
      expect(ci).toBeDefined();
      const xml = await ci!.getData!(new TextWriter());
      expect(parseComicInfoXml(xml)?.series).toBe('Fixture Anthology');
    } finally {
      await reader.close();
    }
  });

  it('distinguishes reflowable EPUB, fixed-layout EPUB, and DRM EPUB', async () => {
    const reflowPath = resolve(FIXTURES, 'sample-reflow.epub');
    const fxlPath = resolve(FIXTURES, 'sample-fixed-layout.epub');
    const drmPath = resolve(FIXTURES, 'sample-drm.epub');
    if (!existsSync(reflowPath)) return;

    const readOpf = async (p: string) => {
      const reader = new ZipReader(new BlobReader(new Blob([readFileSync(p)])));
      try {
        const entries = await reader.getEntries();
        const opf = entries.find((e) => e.filename.endsWith('.opf'));
        const enc = entries.find((e) => e.filename.toLowerCase().includes('encryption.xml'));
        return {
          hasMime: entries.some((e) => e.filename === 'mimetype'),
          opfText: opf && 'getData' in opf ? await opf.getData!(new TextWriter()) : '',
          encText: enc && 'getData' in enc ? await enc.getData!(new TextWriter()) : '',
        };
      } finally {
        await reader.close();
      }
    };

    const r = await readOpf(reflowPath);
    expect(r.hasMime).toBe(true);
    expect(r.opfText).not.toContain('pre-paginated');
    expect(isEpubEncryptionDrm(r.encText).isDrm).toBe(false);

    const f = await readOpf(fxlPath);
    expect(f.opfText).toContain('pre-paginated');

    const d = await readOpf(drmPath);
    expect(isEpubEncryptionDrm(d.encText).isDrm).toBe(true);
  });

  it('decodes real RAR4 and RAR5 CBR files via libarchive-wasm', async () => {
    const rar4Path = resolve(FIXTURES, 'sample-rar4.cbr');
    const rar5Path = resolve(FIXTURES, 'sample-rar5.cbr');
    if (!existsSync(rar4Path) || !existsSync(rar5Path)) return;

    const mod = await libarchiveWasm();

    for (const [label, path, expectRar5] of [
      ['RAR4', rar4Path, false],
      ['RAR5', rar5Path, true],
    ] as const) {
      const buf = readFileSync(path);
      const sig = detectFormatBySignature(new Uint8Array(buf.subarray(0, 16)), `${label}.cbr`);
      expect(sig.format).toBe('cbr');
      expect(Boolean(sig.isRar5)).toBe(expectRar5);

      const reader = new ArchiveReader(mod, new Int8Array(buf));
      const names: string[] = [];
      try {
        for (const entry of reader.entries()) {
          if (entry.getFiletype() === 'File') {
            names.push(entry.getPathname());
            const bytes = entry.readData();
            expect(bytes && bytes.length > 0).toBe(true);
          } else {
            entry.skipData();
          }
        }
      } finally {
        reader.free();
      }
      const images = names.filter(isImageFileName).sort(naturalCompare);
      expect(images).toEqual(['page1.jpg', 'page2.jpg', 'page3.jpg', 'page10.jpg']);
    }
  });

  it('detects encrypted RAR5 CBR', async () => {
    const encPath = resolve(FIXTURES, 'sample-encrypted.cbr');
    if (!existsSync(encPath)) return;
    const mod = await libarchiveWasm();
    const buf = readFileSync(encPath);
    const reader = new ArchiveReader(mod, new Int8Array(buf));
    let encrypted = false;
    try {
      for (const entry of reader.entries()) {
        if (entry.isEncrypted()) encrypted = true;
        entry.skipData();
      }
      if (reader.hasEncryptedData()) encrypted = true;
    } finally {
      reader.free();
    }
    expect(encrypted).toBe(true);
  });

  it('decodes real CBT (TAR) archive via modern-tar', async () => {
    const cbtPath = resolve(FIXTURES, 'sample-comic.cbt');
    if (!existsSync(cbtPath)) return;
    const buf = readFileSync(cbtPath);
    expect(detectFormatBySignature(new Uint8Array(buf.subarray(0, 512)), 'sample-comic.cbt').format).toBe('cbt');
    const entries = await unpackTar(buf);
    const imgs = entries.map((e) => e.header.name).filter(isImageFileName).sort(naturalCompare);
    expect(imgs).toEqual(['page1.jpg', 'page2.jpg', 'page3.jpg', 'page10.jpg']);
  });

  it('decodes real CB7 (7z) archive via libarchive-wasm if present', async () => {
    const cb7Path = resolve(FIXTURES, 'sample-comic.cb7');
    if (!existsSync(cb7Path)) return;
    const mod = await libarchiveWasm();
    const buf = readFileSync(cb7Path);
    expect(detectFormatBySignature(new Uint8Array(buf.subarray(0, 16)), 'sample-comic.cb7').format).toBe('cb7');
    const reader = new ArchiveReader(mod, new Int8Array(buf));
    const names: string[] = [];
    try {
      for (const entry of reader.entries()) {
        if (entry.getFiletype() === 'File') {
          names.push(entry.getPathname());
          entry.readData();
        } else {
          entry.skipData();
        }
      }
    } finally {
      reader.free();
    }
    const imgs = names.filter((n) => isImageFileName(n)).map((n) => n.replace(/^\.\//, '')).sort(naturalCompare);
    expect(imgs).toEqual(['page1.jpg', 'page2.jpg', 'page3.jpg', 'page10.jpg']);
  });

  it('flags corrupt CBZ and MOBI fixtures cleanly', async () => {
    const corruptPath = resolve(FIXTURES, 'corrupt-archive.cbz');
    const mobiPath = resolve(FIXTURES, 'sample-unsupported.mobi');
    if (!existsSync(corruptPath)) return;

    const reader = new ZipReader(new BlobReader(new Blob([readFileSync(corruptPath)])));
    await expect(reader.getEntries()).rejects.toThrow();
    await reader.close();

    const mobiBuf = readFileSync(mobiPath);
    expect(detectFormatBySignature(new Uint8Array(mobiBuf), 'sample-unsupported.mobi').isKnownUnsupported).toBe(true);
  });
});
