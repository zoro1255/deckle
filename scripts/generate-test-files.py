"""Generate real test fixture files for PanelShelf verification."""
import io
import os
import shutil
import subprocess
import tarfile
import zipfile
from pathlib import Path
from PIL import Image, ImageDraw
import fitz  # PyMuPDF

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "test-fixtures"
TMP = OUT / "_tmp"

if OUT.exists():
    shutil.rmtree(OUT)
OUT.mkdir(parents=True)
TMP.mkdir(parents=True)

RAR_EXE = Path(r"C:\Program Files\WinRAR\Rar.exe")


def make_page_jpeg(label: str, color: tuple[int, int, int], size=(640, 920), quality=72) -> bytes:
    img = Image.new("RGB", size, (244, 239, 230))
    d = ImageDraw.Draw(img)
    d.rectangle([28, 28, size[0] - 28, size[1] - 28], outline=(30, 26, 22), width=6)
    d.rectangle([50, 80, size[0] - 50, size[1] // 2], fill=color)
    d.rectangle([50, size[1] // 2 + 24, size[0] - 50, size[1] - 70], fill=(224, 214, 198))
    d.text((64, 42), f"PANELSHELF TEST FIXTURE - {label}", fill=(24, 20, 16))
    d.text((80, 140), label, fill=(255, 250, 240))
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=quality)
    return buf.getvalue()


COMIC_INFO_MANGA = """<?xml version="1.0" encoding="utf-8"?>
<ComicInfo>
  <Title>Test Manga Vol. 1</Title>
  <Series>Test Fixture Manga</Series>
  <Number>1</Number>
  <Writer>Fixture Author</Writer>
  <Publisher>Local Test Suite</Publisher>
  <Year>2026</Year>
  <Manga>YesAndRightToLeft</Manga>
  <Summary>Generated test fixture with ComicInfo.xml for automated verification.</Summary>
</ComicInfo>
"""

COMIC_INFO_STD = """<?xml version="1.0" encoding="utf-8"?>
<ComicInfo>
  <Title>Multi-Page Test #1</Title>
  <Series>Fixture Anthology</Series>
  <Number>1</Number>
  <Writer>Fixture Author</Writer>
  <PageCount>220</PageCount>
  <Manga>No</Manga>
</ComicInfo>
"""


def build_multi_page_cbz() -> None:
    p = OUT / "multi-page-220.cbz"
    base_colors = [(140, 59, 47), (47, 93, 98), (74, 78, 105), (71, 89, 65)]
    with zipfile.ZipFile(p, "w", compression=zipfile.ZIP_STORED) as zf:
        zf.writestr("ComicInfo.xml", COMIC_INFO_STD)
        zf.writestr("__MACOSX/._page1.jpg", b"junk")
        zf.writestr("Thumbs.db", b"junk")
        zf.writestr(".DS_Store", b"junk")
        # Deliberately unpadded filenames to verify natural sort (page2 before page10!)
        for i in range(1, 221):
            c = base_colors[i % len(base_colors)]
            zf.writestr(f"page{i}.jpg", make_page_jpeg(f"Page {i}/220", c, size=(420, 600), quality=58))
    print(f"Created {p.name} ({p.stat().st_size // 1024} KB)")


def build_large_cbz() -> None:
    p = OUT / "sample-large-25mb.cbz"
    # High-res noisy JPEG images to exceed 25 MB reliably
    with zipfile.ZipFile(p, "w", compression=zipfile.ZIP_STORED) as zf:
        zf.writestr("ComicInfo.xml", COMIC_INFO_MANGA)
        target_bytes = 26 * 1024 * 1024
        written = 0
        idx = 1
        while written < target_bytes:
            raw = os.urandom(1800 * 900)
            img = Image.frombytes("L", (1800, 900), raw).convert("RGB")
            d = ImageDraw.Draw(img)
            d.rectangle([40, 40, 760, 140], fill=(20, 16, 12))
            d.text((64, 78), f"LARGE STREAM CBZ PAGE {idx}", fill=(255, 240, 210))
            buf = io.BytesIO()
            img.save(buf, format="JPEG", quality=90)
            data = buf.getvalue()
            zf.writestr(f"p{idx:03d}.jpg", data)
            written += len(data)
            idx += 1
    print(f"Created {p.name} ({p.stat().st_size // (1024 * 1024)} MB, {idx - 1} pages)")


def build_archive_source_dir() -> Path:
    src = TMP / "comic_pages"
    src.mkdir(parents=True, exist_ok=True)
    (src / "ComicInfo.xml").write_text(COMIC_INFO_MANGA, encoding="utf-8")
    for name, col in [("page1.jpg", (140, 59, 47)), ("page2.jpg", (47, 93, 98)), ("page10.jpg", (74, 78, 105)), ("page3.jpg", (71, 89, 65))]:
        (src / name).write_bytes(make_page_jpeg(name, col))
    return src


def build_rar_archives(src: Path) -> None:
    if not RAR_EXE.exists():
        print("WinRAR Rar.exe not found; skipping RAR4/RAR5")
        return
    rar4 = OUT / "sample-rar4.cbr"
    rar5 = OUT / "sample-rar5.cbr"
    rar_enc = OUT / "sample-encrypted.cbr"
    subprocess.run([str(RAR_EXE), "a", "-ma4", "-ep", str(rar4), str(src / "*")], check=True, stdout=subprocess.DEVNULL)
    subprocess.run([str(RAR_EXE), "a", "-ma5", "-ep", str(rar5), str(src / "*")], check=True, stdout=subprocess.DEVNULL)
    subprocess.run([str(RAR_EXE), "a", "-ma5", "-ep", "-psecret123", str(rar_enc), str(src / "*")], check=True, stdout=subprocess.DEVNULL)
    print(f"Created {rar4.name} ({rar4.stat().st_size // 1024} KB)")
    print(f"Created {rar5.name} ({rar5.stat().st_size // 1024} KB)")
    print(f"Created {rar_enc.name} ({rar_enc.stat().st_size // 1024} KB)")


def build_cbt_and_cb7(src: Path) -> None:
    cbt = OUT / "sample-comic.cbt"
    with tarfile.open(cbt, "w", format=tarfile.USTAR_FORMAT) as tf:
        for f in sorted(src.iterdir()):
            tf.add(f, arcname=f.name)
    print(f"Created {cbt.name} ({cbt.stat().st_size // 1024} KB)")

    cb7 = OUT / "sample-comic.cb7"
    # Try Windows bsdtar --format=7zip
    res = subprocess.run(
        ["tar", "--format=7zip", "-cf", str(cb7), "-C", str(src), "."],
        capture_output=True,
        text=True,
    )
    if res.returncode == 0 and cb7.exists() and cb7.stat().st_size > 0:
        print(f"Created {cb7.name} ({cb7.stat().st_size // 1024} KB)")
    else:
        print("tar --format=7zip unavailable:", res.stderr.strip())
        if cb7.exists():
            cb7.unlink()


def build_pdfs() -> None:
    # 1. Text PDF
    txt_pdf = fitz.open()
    for i in range(1, 5):
        page = txt_pdf.new_page(width=595, height=842)
        page.insert_text((60, 80), f"PanelShelf Text PDF Fixture - Page {i}", fontsize=20)
        body = (
            "This is a real multi-page text PDF created locally with PyMuPDF. "
            "It contains plenty of extractable text so the heuristic classifier places it "
            "inside the Documents section. Search keyword: observatory."
        )
        page.insert_textbox(fitz.Rect(60, 120, 535, 700), body * 5, fontsize=12)
    txt_pdf.set_toc([[1, "Page 1 Overview", 1], [1, "Page 3 Details", 3]])
    txt_pdf.set_metadata({"title": "Fixture Text Document", "author": "Test Generator"})
    p1 = OUT / "sample-text.pdf"
    txt_pdf.save(p1)
    txt_pdf.close()
    print(f"Created {p1.name} ({p1.stat().st_size // 1024} KB)")

    # 2. Image-heavy PDF (comic heuristic)
    img_pdf = fitz.open()
    for i in range(1, 5):
        page = img_pdf.new_page(width=600, height=880)
        jpg = make_page_jpeg(f"Image PDF Pg {i}", (47 + i * 25, 80, 110))
        page.insert_image(fitz.Rect(0, 0, 600, 880), stream=jpg)
    p2 = OUT / "sample-image-heavy.pdf"
    img_pdf.save(p2)
    img_pdf.close()
    print(f"Created {p2.name} ({p2.stat().st_size // 1024} KB)")

    # 3. Encrypted PDF (DRM/password rejection check)
    enc_pdf = fitz.open()
    page = enc_pdf.new_page(width=595, height=842)
    page.insert_text((60, 100), "Secret PDF content", fontsize=16)
    p3 = OUT / "sample-encrypted.pdf"
    enc_pdf.save(p3, encryption=fitz.PDF_ENCRYPT_AES_256, owner_pw="owner", user_pw="reader")
    enc_pdf.close()
    print(f"Created {p3.name} ({p3.stat().st_size // 1024} KB)")


def build_epubs() -> None:
    def write_epub(path: Path, title: str, fixed: bool = False, drm: bool = False) -> None:
        with zipfile.ZipFile(path, "w") as zf:
            zf.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
            zf.writestr(
                "META-INF/container.xml",
                '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
            )
            if drm:
                zf.writestr(
                    "META-INF/encryption.xml",
                    '<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><EncryptedData xmlns="http://www.w3.org/2001/04/xmlenc#"><EncryptionMethod Algorithm="http://ns.adobe.com/adept"/><CipherData><CipherReference URI="OEBPS/ch1.xhtml"/></CipherData></EncryptedData></encryption>',
                )
            rendition_meta = '<meta property="rendition:layout">pre-paginated</meta>' if fixed else ""
            zf.writestr(
                "OEBPS/content.opf",
                f"""<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uid" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:fixture-{path.stem}</dc:identifier>
    <dc:title>{title}</dc:title>
    <dc:creator>Fixture Author</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    {rendition_meta}
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="ch1"/><itemref idref="ch2"/></spine>
</package>""",
            )
            zf.writestr(
                "OEBPS/nav.xhtml",
                '<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>TOC</title></head><body><nav epub:type="toc"><ol><li><a href="ch1.xhtml">Chapter One</a></li><li><a href="ch2.xhtml">Chapter Two</a></li></ol></nav></body></html>',
            )
            viewport_meta = '<meta name="viewport" content="width=600, height=900"/>' if fixed else ""
            zf.writestr(
                "OEBPS/ch1.xhtml",
                f'<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Ch 1</title>{viewport_meta}</head><body><h1>Chapter One</h1><p>This is a real EPUB 3 fixture. Keyword: meridian.</p><script>window.__xss = 1;</script></body></html>',
            )
            zf.writestr(
                "OEBPS/ch2.xhtml",
                f'<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Ch 2</title>{viewport_meta}</head><body><h1>Chapter Two</h1><p>Second chapter of the test EPUB fixture.</p></body></html>',
            )
        print(f"Created {path.name} ({path.stat().st_size // 1024} KB)")

    write_epub(OUT / "sample-reflow.epub", "Fixture Reflowable EPUB", fixed=False, drm=False)
    write_epub(OUT / "sample-fixed-layout.epub", "Fixture Fixed-Layout EPUB", fixed=True, drm=False)
    write_epub(OUT / "sample-drm.epub", "Fixture DRM EPUB", fixed=False, drm=True)


def build_misc() -> None:
    txt = OUT / "sample-book.txt"
    txt.write_text(
        "Chapter 1: Morning Harbor\n\nThis is a UTF-8 plain text test fixture.\nSearch keyword: barometer.\n\nChapter 2: Evening Tide\n\nEnd of test fixture.\n",
        encoding="utf-8",
    )
    corrupt = OUT / "corrupt-archive.cbz"
    corrupt.write_bytes(b"PK\x03\x04CORRUPT_TRUNCATED_GARBAGE_BYTES_0123456789")

    # Synthetic PalmDB BOOKMOBI header (magic bytes only, to test unsupported detection)
    mobi = bytearray(128)
    mobi[60:68] = b"BOOKMOBI"
    (OUT / "sample-unsupported.mobi").write_bytes(bytes(mobi))
    print("Created sample-book.txt, corrupt-archive.cbz, sample-unsupported.mobi")


def main() -> None:
    src = build_archive_source_dir()
    build_multi_page_cbz()
    build_large_cbz()
    build_rar_archives(src)
    build_cbt_and_cb7(src)
    build_pdfs()
    build_epubs()
    build_misc()
    shutil.rmtree(TMP, ignore_errors=True)
    print("All test fixtures ready in", OUT)


if __name__ == "__main__":
    main()
