import {
  BlobWriter,
  TextReader,
  Uint8ArrayReader,
  ZipWriter,
} from '@zip.js/zip.js';
import type { Collection, LibraryItem } from '../types/library';
import { pickAutoShelfId } from './shelfUtils';
import {
  generateProceduralCoverBlob,
  generateProceduralPageBlob,
} from './coverGenerator';
import { putItem, saveFileBlob } from './storage';

/** Build a valid minimal multi-page text PDF in pure JS (no external lib needed). */
function buildMinimalTextPdf(title: string, pages: string[][]): Blob {
  const enc = new TextEncoder();
  const objects: string[] = [];
  const addObj = (body: string) => {
    objects.push(body);
    return objects.length;
  };

  const fontId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pagesKids: number[] = [];
  const pagesPlaceholderIdx = addObj(''); // filled later

  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

  for (const lines of pages) {
    const streamLines = [
      'BT',
      '/F1 18 Tf',
      '56 760 Td',
      `(${esc(title)}) Tj`,
      '/F1 12 Tf',
      '0 -32 Td',
      ...lines.flatMap((line) => [`(${esc(line)}) Tj`, '0 -20 Td']),
      'ET',
    ].join('\n');
    const contentId = addObj(
      `<< /Length ${enc.encode(streamLines).length} >>\nstream\n${streamLines}\nendstream`,
    );
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesPlaceholderIdx} 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    pagesKids.push(pageId);
  }

  objects[pagesPlaceholderIdx - 1] = `<< /Type /Pages /Kids [${pagesKids.map((id) => `${id} 0 R`).join(' ')}] /Count ${pagesKids.length} >>`;
  const catalogId = addObj(`<< /Type /Catalog /Pages ${pagesPlaceholderIdx} 0 R >>`);

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(enc.encode(pdf).length);
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefPos = enc.encode(pdf).length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;
  return new Blob([pdf], { type: 'application/pdf' });
}

async function buildDemoCbz(opts: {
  title: string;
  series: string;
  number: string;
  pageCount: number;
  isManga?: boolean;
  isWebtoon?: boolean;
  baseColor: string;
  accentColor: string;
}): Promise<{ cbz: Blob; cover: Blob }> {
  const writer = new ZipWriter(new BlobWriter('application/zip'));
  const comicInfoXml = `<?xml version="1.0" encoding="utf-8"?>
<ComicInfo>
  <Title>${opts.title}</Title>
  <Series>${opts.series}</Series>
  <Number>${opts.number}</Number>
  <Writer>Deckle Sample</Writer>
  <Summary>Sample comic created on your device to try Deckle.</Summary>
  <PageCount>${opts.pageCount}</PageCount>
  <Manga>${opts.isManga ? 'YesAndRightToLeft' : 'No'}</Manga>
</ComicInfo>`;
  await writer.add('ComicInfo.xml', new TextReader(comicInfoXml));

  const cover = await generateProceduralCoverBlob({
    title: opts.title,
    subtitle: `${opts.series} #${opts.number}`,
    badge: opts.isManga ? 'MANGA RTL' : opts.isWebtoon ? 'WEBTOON' : 'COMIC',
    baseColor: opts.baseColor,
    accentColor: opts.accentColor,
    isDemo: true,
  });
  await writer.add('page001.png', new Uint8ArrayReader(new Uint8Array(await cover.arrayBuffer())));

  for (let p = 2; p <= opts.pageCount; p++) {
    const pageBlob = await generateProceduralPageBlob({
      title: opts.title,
      pageNumber: p,
      totalPages: opts.pageCount,
      isManga: opts.isManga,
      isWebtoon: opts.isWebtoon,
      baseColor: opts.baseColor,
      accentColor: opts.accentColor,
    });
    const name = `page${String(p).padStart(3, '0')}.jpg`;
    await writer.add(name, new Uint8ArrayReader(new Uint8Array(await pageBlob.arrayBuffer())));
  }

  const cbz = await writer.close();
  return { cbz, cover };
}

async function buildDemoEpub(title: string, author: string): Promise<Blob> {
  const writer = new ZipWriter(new BlobWriter('application/zip'));
  await writer.add('mimetype', new TextReader('application/epub+zip'), { level: 0 });
  await writer.add(
    'META-INF/container.xml',
    new TextReader(`<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`),
  );
  await writer.add(
    'OEBPS/content.opf',
    new TextReader(`<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uid" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:panelshelf-demo-epub-001</dc:identifier>
    <dc:title>${title}</dc:title>
    <dc:creator>${author}</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`),
  );
  await writer.add(
    'OEBPS/nav.xhtml',
    new TextReader(`<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>Contents</title></head>
<body><nav epub:type="toc"><ol>
  <li><a href="ch1.xhtml">Chapter 1: A Demo Note</a></li>
  <li><a href="ch2.xhtml">Chapter 2: Reading Controls</a></li>
</ol></nav></body></html>`),
  );
  await writer.add(
    'OEBPS/ch1.xhtml',
    new TextReader(`<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter 1</title></head>
<body>
  <h1>Chapter 1: A Demo Note</h1>
  <p><strong>Clearly labeled demo content.</strong> This EPUB was generated procedurally inside your browser so you can test typography, margins, themes, table of contents, search, and CFI position restore without importing copyrighted books.</p>
  <p>Try switching between Light, Sepia, Dark, and AMOLED themes, adjusting the font family and line height, or closing and reopening to verify your saved position.</p>
  <p>In a real library, you own the files. Drop any DRM-free EPUB onto the shelf to read it offline on any device.</p>
</body></html>`),
  );
  await writer.add(
    'OEBPS/ch2.xhtml',
    new TextReader(`<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter 2</title></head>
<body>
  <h1>Chapter 2: Reading Controls</h1>
  <p>Tap or click the center of the page to toggle the minimal toolbar. Use the left and right edges (or arrow keys) to flip pages.</p>
  <p>This sample includes the keyword <em>compass</em> so you can test full-book EPUB search directly inside the reader drawer.</p>
</body></html>`),
  );
  return writer.close();
}

/**
 * Populate a clearly labeled procedural DEMO shelf on explicit user click.
 * Never loaded automatically on first launch so the user always sees the clean empty library first.
 */
export async function installDemoLibrary(shelves?: Collection[]): Promise<LibraryItem[]> {
  const now = Date.now();
  const created: LibraryItem[] = [];

  // 1. Western Comic (CBZ)
  const comic1 = await buildDemoCbz({
    title: 'DEMO: Copper Harbor #1',
    series: 'DEMO Copper Harbor',
    number: '1',
    pageCount: 10,
    baseColor: '#8c3b2f',
    accentColor: '#f2c199',
  });
  const c1Key = 'demo-blob-comic-1';
  const c1CoverKey = 'demo-cover-comic-1';
  const c1Store = await saveFileBlob(c1Key, comic1.cbz);
  await saveFileBlob(c1CoverKey, comic1.cover, true);
  const item1: LibraryItem = {
    id: 'demo-item-comic-1',
    progressKey: 'local:demo-item-comic-1',
    title: 'DEMO: Copper Harbor #1',
    series: 'DEMO Copper Harbor',
    seriesKey: 'demo-copper-harbor',
    number: '1',
    author: 'Procedural Demo',
    summary: 'Clearly labeled procedural demo CBZ (LTR comic). Safe to delete anytime.',
    fileName: 'DEMO_Copper_Harbor_01.cbz',
    fileSize: comic1.cbz.size,
    format: 'cbz',
    detectionConfidence: 'high',
    detectionReason: 'Generated demo CBZ with ComicInfo.xml.',
    isHeuristic: false,
    section: 'comics',
    sectionManualOverride: false,
    isManga: false,
    isWebtoon: false,
    defaultDirection: 'ltr',
    pageCount: 10,
    coverBlobKey: c1CoverKey,
    coverPageIndex: 0,
    spineColor: '#8c3b2f',
    accentColor: '#f2c199',
    hasCover: true,
    sourceKind: 'demo',
    sourceFolderStatus: 'sample',
    offlineState: 'available-offline',
    blobStorage: c1Store,
    blobKey: c1Key,
    isDemo: true,
    collectionIds: (() => {
      const id = shelves ? pickAutoShelfId({ section: 'comics', isManga: false }, shelves) : undefined;
      return id ? [id] : [];
    })(),
    tags: ['demo', 'sample'],
    addedAt: now - 4000,
    lastAccessAt: now,
  };
  await putItem(item1);
  created.push(item1);

  // 2. Manga RTL (CBZ)
  const manga1 = await buildDemoCbz({
    title: 'DEMO: Paper Lanterns Vol. 1',
    series: 'DEMO Paper Lanterns',
    number: '1',
    pageCount: 12,
    isManga: true,
    baseColor: '#2f5d62',
    accentColor: '#c3e2e5',
  });
  const m1Key = 'demo-blob-manga-1';
  const m1CoverKey = 'demo-cover-manga-1';
  const m1Store = await saveFileBlob(m1Key, manga1.cbz);
  await saveFileBlob(m1CoverKey, manga1.cover, true);
  const item2: LibraryItem = {
    id: 'demo-item-manga-1',
    progressKey: 'local:demo-item-manga-1',
    title: 'DEMO: Paper Lanterns Vol. 1',
    series: 'DEMO Paper Lanterns',
    seriesKey: 'demo-paper-lanterns',
    number: '1',
    author: 'Procedural Demo',
    summary: 'Clearly labeled procedural demo Manga CBZ configured right-to-left (RTL).',
    fileName: 'DEMO_Paper_Lanterns_Vol1.cbz',
    fileSize: manga1.cbz.size,
    format: 'cbz',
    detectionConfidence: 'high',
    detectionReason: 'Generated demo CBZ with Manga=YesAndRightToLeft in ComicInfo.xml.',
    isHeuristic: false,
    section: 'comics',
    sectionManualOverride: false,
    isManga: true,
    isWebtoon: false,
    defaultDirection: 'rtl',
    pageCount: 12,
    coverBlobKey: m1CoverKey,
    coverPageIndex: 0,
    spineColor: '#2f5d62',
    accentColor: '#c3e2e5',
    hasCover: true,
    sourceKind: 'demo',
    sourceFolderStatus: 'sample',
    offlineState: 'available-offline',
    blobStorage: m1Store,
    blobKey: m1Key,
    isDemo: true,
    collectionIds: (() => {
      const id = shelves ? pickAutoShelfId({ section: 'comics', isManga: true }, shelves) : undefined;
      return id ? [id] : [];
    })(),
    tags: ['demo', 'manga'],
    addedAt: now - 3000,
    lastAccessAt: now,
  };
  await putItem(item2);
  created.push(item2);

  // 3. Webtoon Vertical Scroll (CBZ)
  const webtoon1 = await buildDemoCbz({
    title: 'DEMO: Skytrain Echoes Ep. 1',
    series: 'DEMO Skytrain Echoes',
    number: '1',
    pageCount: 6,
    isWebtoon: true,
    baseColor: '#3d405b',
    accentColor: '#f2cc8f',
  });
  const w1Key = 'demo-blob-webtoon-1';
  const w1CoverKey = 'demo-cover-webtoon-1';
  const w1Store = await saveFileBlob(w1Key, webtoon1.cbz);
  await saveFileBlob(w1CoverKey, webtoon1.cover, true);
  const item3: LibraryItem = {
    id: 'demo-item-webtoon-1',
    progressKey: 'local:demo-item-webtoon-1',
    title: 'DEMO: Skytrain Echoes Ep. 1',
    series: 'DEMO Skytrain Echoes',
    seriesKey: 'demo-skytrain-echoes',
    number: '1',
    author: 'Procedural Demo',
    summary: 'Clearly labeled procedural demo Webtoon CBZ for continuous vertical scroll testing.',
    fileName: 'DEMO_Skytrain_Echoes_Ep01_Webtoon.cbz',
    fileSize: webtoon1.cbz.size,
    format: 'cbz',
    detectionConfidence: 'medium',
    detectionReason: 'Generated demo CBZ with tall strip aspect ratios.',
    isHeuristic: true,
    section: 'comics',
    sectionManualOverride: false,
    isManga: false,
    isWebtoon: true,
    defaultDirection: 'ltr',
    pageCount: 6,
    coverBlobKey: w1CoverKey,
    coverPageIndex: 0,
    spineColor: '#3d405b',
    accentColor: '#f2cc8f',
    hasCover: true,
    sourceKind: 'demo',
    sourceFolderStatus: 'sample',
    offlineState: 'available-offline',
    blobStorage: w1Store,
    blobKey: w1Key,
    isDemo: true,
    collectionIds: (() => {
      const id = shelves ? pickAutoShelfId({ section: 'comics', isManga: false }, shelves) : undefined;
      return id ? [id] : [];
    })(),
    tags: ['demo', 'webtoon'],
    addedAt: now - 2000,
    lastAccessAt: now,
  };
  await putItem(item3);
  created.push(item3);

  // 4. Demo Reflowable EPUB
  const epubBlob = await buildDemoEpub('DEMO: The Glass Atlas', 'Procedural Demo');
  const epubCover = await generateProceduralCoverBlob({
    title: 'DEMO: The Glass Atlas',
    subtitle: 'Procedural Demo',
    badge: 'EPUB',
    baseColor: '#475941',
    accentColor: '#cbe0bf',
    isDemo: true,
  });
  const eKey = 'demo-blob-epub-1';
  const eCoverKey = 'demo-cover-epub-1';
  const eStore = await saveFileBlob(eKey, epubBlob);
  await saveFileBlob(eCoverKey, epubCover, true);
  const item4: LibraryItem = {
    id: 'demo-item-epub-1',
    progressKey: 'local:demo-item-epub-1',
    title: 'DEMO: The Glass Atlas',
    series: 'DEMO Standalone Books',
    seriesKey: 'demo-standalone-books',
    author: 'Procedural Demo',
    summary: 'Clearly labeled procedural demo EPUB testing foliate-js reflow, themes, TOC, and search.',
    fileName: 'DEMO_The_Glass_Atlas.epub',
    fileSize: epubBlob.size,
    format: 'epub',
    detectionConfidence: 'high',
    detectionReason: 'Generated demo reflowable EPUB.',
    isHeuristic: false,
    section: 'books',
    sectionManualOverride: false,
    isManga: false,
    isWebtoon: false,
    defaultDirection: 'ltr',
    pageCount: 2,
    coverBlobKey: eCoverKey,
    coverPageIndex: 0,
    spineColor: '#475941',
    accentColor: '#cbe0bf',
    hasCover: true,
    sourceKind: 'demo',
    sourceFolderStatus: 'sample',
    offlineState: 'available-offline',
    blobStorage: eStore,
    blobKey: eKey,
    isDemo: true,
    collectionIds: (() => {
      const id = shelves ? pickAutoShelfId({ section: 'books', isManga: false }, shelves) : undefined;
      return id ? [id] : [];
    })(),
    tags: ['demo', 'epub'],
    addedAt: now - 1000,
    lastAccessAt: now,
  };
  await putItem(item4);
  created.push(item4);

  // 5. Demo Document PDF
  const pdfBlob = buildMinimalTextPdf('DEMO: Field Guide to Reading', [
    [
      'This is a clearly labeled procedural DEMO PDF generated locally.',
      'It lets you test pdf.js rendering, zoom controls, search, and resume position.',
      'No copyrighted documents or external servers were used.',
    ],
    [
      'Page 2: Library sections use transparent heuristics.',
      'Image-heavy PDFs are grouped into Comics; text PDFs go to Documents.',
      'You can always change a book’s group in Book info, and Deckle remembers your choice.',
    ],
    [
      'Page 3: Cloud drives are strictly read-only.',
      'Your OAuth tokens never leave your device and are never included in backups.',
      'Keyword for search testing: lighthouse.',
    ],
  ]);
  const pdfCover = await generateProceduralCoverBlob({
    title: 'DEMO: Field Guide to Reading',
    subtitle: '3-page sample PDF',
    badge: 'PDF DOC',
    baseColor: '#2b4570',
    accentColor: '#a8d0e6',
    isDemo: true,
  });
  const pKey = 'demo-blob-pdf-1';
  const pCoverKey = 'demo-cover-pdf-1';
  const pStore = await saveFileBlob(pKey, pdfBlob);
  await saveFileBlob(pCoverKey, pdfCover, true);
  const item5: LibraryItem = {
    id: 'demo-item-pdf-1',
    progressKey: 'local:demo-item-pdf-1',
    title: 'DEMO: Field Guide to Reading',
    series: 'DEMO Documents',
    seriesKey: 'demo-documents',
    author: 'Procedural Demo',
    summary: 'Clearly labeled procedural demo text PDF.',
    fileName: 'DEMO_Field_Guide.pdf',
    fileSize: pdfBlob.size,
    format: 'pdf',
    detectionConfidence: 'medium',
    detectionReason: 'Generated demo PDF with extractable text.',
    isHeuristic: true,
    section: 'documents',
    sectionManualOverride: false,
    isManga: false,
    isWebtoon: false,
    defaultDirection: 'ltr',
    pageCount: 3,
    coverBlobKey: pCoverKey,
    coverPageIndex: 0,
    spineColor: '#2b4570',
    accentColor: '#a8d0e6',
    hasCover: true,
    sourceKind: 'demo',
    sourceFolderStatus: 'sample',
    offlineState: 'available-offline',
    blobStorage: pStore,
    blobKey: pKey,
    isDemo: true,
    collectionIds: (() => {
      const id = shelves ? pickAutoShelfId({ section: 'documents', isManga: false }, shelves) : undefined;
      return id ? [id] : [];
    })(),
    tags: ['demo', 'pdf'],
    addedAt: now - 500,
    lastAccessAt: now,
  };
  await putItem(item5);
  created.push(item5);

  // 6. Demo TXT
  const txtText = [
    'Chapter 1: DEMO Plain Text Sample',
    '',
    'This plain text sample was generated procedurally inside your browser.',
    'It is clearly labeled as demo content so you can test the TXT reader immediately.',
    '',
    'Adjust font family, text size, line spacing, and margins using the Aa controls in the reader toolbar.',
    '',
    'Chapter 2: Offline First',
    '',
    'Everything saved in Deckle stays on your device. No ads, no tracking, no account needed.',
    'Search test keyword: lantern.',
    '',
  ].join('\n');
  const txtBlob = new Blob([txtText], { type: 'text/plain;charset=utf-8' });
  const txtCover = await generateProceduralCoverBlob({
    title: 'DEMO: Notes on Quiet Rooms',
    subtitle: 'Plain text sample',
    badge: 'TXT',
    baseColor: '#6f5e3e',
    accentColor: '#e9dbb8',
    isDemo: true,
  });
  const tKey = 'demo-blob-txt-1';
  const tCoverKey = 'demo-cover-txt-1';
  const tStore = await saveFileBlob(tKey, txtBlob);
  await saveFileBlob(tCoverKey, txtCover, true);
  const item6: LibraryItem = {
    id: 'demo-item-txt-1',
    progressKey: 'local:demo-item-txt-1',
    title: 'DEMO: Notes on Quiet Rooms',
    series: 'DEMO Standalone Books',
    seriesKey: 'demo-standalone-books',
    author: 'Procedural Demo',
    summary: 'Clearly labeled procedural demo TXT file.',
    fileName: 'DEMO_Notes_on_Quiet_Rooms.txt',
    fileSize: txtBlob.size,
    format: 'txt',
    detectionConfidence: 'high',
    detectionReason: 'Generated demo plain text file.',
    isHeuristic: false,
    section: 'books',
    sectionManualOverride: false,
    isManga: false,
    isWebtoon: false,
    defaultDirection: 'ltr',
    pageCount: 2,
    coverBlobKey: tCoverKey,
    coverPageIndex: 0,
    spineColor: '#6f5e3e',
    accentColor: '#e9dbb8',
    hasCover: true,
    sourceKind: 'demo',
    sourceFolderStatus: 'sample',
    offlineState: 'available-offline',
    blobStorage: tStore,
    blobKey: tKey,
    isDemo: true,
    collectionIds: (() => {
      const id = shelves ? pickAutoShelfId({ section: 'books', isManga: false }, shelves) : undefined;
      return id ? [id] : [];
    })(),
    tags: ['demo', 'txt'],
    addedAt: now,
    lastAccessAt: now,
  };
  await putItem(item6);
  created.push(item6);

  return created;
}
