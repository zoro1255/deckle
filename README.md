# Deckle

*Developed by zoro.*

**Deckle** *(rename in one file: `src/config/appConfig.ts`)* is an offline-first comic book, manga, ebook, and document reader built as a responsive web app that can be installed on desktop or phone.

- **Bring your own files:** reads DRM-free files you already own. No built-in comic sources, scrapers, ads, tracking, accounts, or backend server.
- **No copy-protection bypass:** detects locked PDFs, password-protected ZIP/RAR/7z files, and copy-protected EPUBs and displays a clear unsupported message.
- **Private & read-only online drives:** connecting Google Drive, Dropbox, or OneDrive is view-only. Sign-in details stay in this browser tab's memory/`sessionStorage` only and are never included in backups.

---

## Download Android APK

Download the latest Android APK from GitHub Releases:

- **Latest release:** https://github.com/zoro1255/deckle/releases/latest
- **Direct download:** https://github.com/zoro1255/deckle/releases/latest/download/Deckle.apk

*Built automatically via GitHub Actions (`.github/workflows/android-apk.yml`) with Capacitor 9.2.1 (`io.github.zoro1255.deckle`, Android 8.0+). Currently debug-signed, so future updates built without a persistent keystore may require uninstalling the old APK first. Local files (CBZ, CBR, CB7, CBT, PDF, EPUB, TXT) work offline inside the app; Google Drive OAuth popups may not work inside the Android WebView.*

---

## Download Windows App

Download the latest Windows installer from GitHub Releases:

- **Installer (recommended, no admin rights required):** https://github.com/zoro1255/deckle/releases/latest/download/Deckle-Setup.exe
- **MSI package:** https://github.com/zoro1255/deckle/releases/latest/download/Deckle.msi

*Built automatically via GitHub Actions (`.github/workflows/windows-exe.yml`) with Tauri 2 (Windows 10/11, uses Microsoft Edge WebView2). Unsigned build: Windows SmartScreen may show a "Windows protected your PC" prompt on first launch (click **More info → Run anyway**).*

---

## Scripts & Local Setup

Prerequisites: Node.js 24+, npm 11+.

```bash
npm install
npm run dev       # Dev server at http://localhost:5173
npm run typecheck # TypeScript check
npm run test      # Unit & real-file archive tests (Vitest)
npm run build     # TypeScript check + production build + offline service worker
npm run preview   # Serve dist/ at http://localhost:4173
```

Optional fixture generator (Python 3, Pillow, PyMuPDF, WinRAR `Rar.exe` for RAR4/RAR5, Windows bsdtar `--format=7zip` for CB7):

```bash
python scripts/generate-test-files.py
```

---

## 3D Model, Textures & Licenses

| Asset | Source | Author | License | Notes |
| --- | --- | --- | --- | --- |
| `public/models/wooden_bookshelf_worn/` (`wooden_bookshelf_worn_1k.gltf`, `.bin`, 3 × 1k PBR JPG maps) | [Poly Haven — Wooden Bookshelf Worn](https://polyhaven.com/a/wooden_bookshelf_worn) | Ulan Cabanilla | **CC0 1.0 Universal** (Public Domain) | 10,106 polygons; textures compressed with Pillow (`quality=76`, progressive) down to **789 KB total**. Shelf surface Y heights and inner X bounds measured directly from vertex normals. |
| 3D Books | Procedural Three.js geometry (`src/components/Bookshelf3D.tsx`) | Deckle | Project source | Front cover (hinged around spine edge), back cover, curved spine with title & cover-derived color, recessed ruled paper block, bookmark ribbon on started books, organic lean & uneven gaps. |

---

## Upscaling Options Comparison ("Make pages clearer")

| Option | Quality | Speed | Download Size | License | Decision |
| --- | --- | --- | --- | --- | --- |
| **Default DPR scaling + light sharpening** | Clean on normal scans | Instant (0 ms) | 0 KB | Built-in | **Enabled by default** |
| **Anime4K-style WebGL2 GLSL shader** (`src/core/pageUpscaler.ts`, inspired by `bloc97/Anime4K`) | Cleaner line-art edges on small/blurry pages; minimal text warping | Fast on GPU (<15–30 ms typical) | **~8 KB code (0 KB weights)** | **MIT** | **Shipped as optional "Make pages clearer"** (current + next page only; hold `O` or button to see original; auto-disables on low-memory/low-core/software-graphics devices) |
| **Real-ESRGAN compact** (`realesr-general-x4v3`) via `onnxruntime-web@1.31.1` | Strong general denoise/upscale, can slightly warp tiny lettering | Slow on CPU/phones (seconds/page without WebGPU) | ~4.7–4.9 MB FP32 (~1.25 MB INT8) + runtime | MIT runtime / BSD-3-Clause model | Not bundled (heavy offline PWA download & phone battery cost) |
| **Real-ESRGAN `x4plus`** | Very strong on photos | Very slow on CPU/phones | ~64–67 MB FP32 (~16.7 MB INT8) | BSD-3-Clause | Not bundled (far too large for mobile PWA) |
| **Real-CUGAN** via `onnxruntime-web` | Good anime/manga line-art | Slow on CPU/phones | ~3–15 MB per weight file | Repo-specific weights terms | Not bundled |

*Honest note:* "Make pages clearer" never alters the original file, cannot recreate detail that was never in the scan, and may distort very small text.

---

## Import Performance (Before & After)

### Measured Node Fixture Timings (same files in `test-fixtures/`)

| File | Size | Entries | Read | Hash (64 KB ends) | List entries | Extract page 1 | Total |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `multi-page-220.cbz` | 3,200 KB | 224 | 9.3 ms | 1.3 ms | 18.1 ms | 15.6 ms | **44.3 ms** |
| `sample-large-25mb.cbz` | 27,696 KB | 24 | 67.3 ms | 0.5 ms | 9.5 ms | 5.0 ms | **82.2 ms** |
| `sample-rar5.cbr` | 20 KB | 5 | 1.3 ms | 0.1 ms | 8.1 ms | — | **9.5 ms** |
| `sample-comic.cb7` | 10 KB | 5 | 1.1 ms | 0.1 ms | 6.2 ms | — | **7.4 ms** |
| `sample-reflow.epub` | 2 KB | 6 | 1.3 ms | 0.1 ms | 1.4 ms | — | **2.9 ms** |

### Real Browser Changes Made to Fix Slow Import
- **Before:** Books stayed hidden off the shelf until reading + hashing + worker inspect + full-res page 1 transfer to main thread + main-thread canvas resize + full disk save + (PDF) 6-page text/op scan + (EPUB) double-opening via both `zip.js` and `foliate-js` finished **sequentially**, locking the modal with no cancel button.
- **After:**
  1. Placeholder book appears on the shelf **immediately** after reading the 512-byte header & 64 KB fingerprint.
  2. File saving runs in parallel with worker inspection; original files are **never unpacked or re-compressed**.
  3. Cover resizing (`360×540` WebP) and dominant spine color extraction run inside the **Web Worker** (`OffscreenCanvas`), never sending full-res page 1 across threads.
  4. **EPUBs are inspected in one pass** (title, author, cover, fixed-layout check directly from OPF inside `archive.worker.ts`).
  5. **PDFs inspect only page 1** during import instead of scanning 6 pages.
  6. Bounded concurrent queue (`2` at a time on touch devices, `3` on desktop) runs in the background with a **`Adding X of Y books`** tray and **Cancel** button.
- **Browser timing note:** Full multi-file browser wall-clock before-and-after numbers were not logged inside a single automated timer harness because our initial v0.1 build did not display batch ms; `App.tsx` now shows elapsed wall seconds on completion toasts (e.g. `Added 4 book(s) (0.38s).`).

---

## Pinned Packages & Licenses

Checked directly from `node_modules/*/package.json`:

| Package | Version | License | Role |
| --- | --- | --- | --- |
| `react` / `react-dom` | `19.3.1` | MIT | UI |
| `three` | `0.188.0` | MIT | 3D bookshelf (`GLTFLoader`, shadows, book meshes) |
| `@zip.js/zip.js` | `2.28.0` | BSD-3-Clause | Random-access CBZ/ZIP reader |
| `libarchive-wasm` | `1.2.0` | MIT wrapper *(libarchive BSD)* | CBR (RAR4/RAR5) & CB7 (7z) decoder |
| `modern-tar` | `0.8.7` | MIT | Streaming CBT/TAR decoder |
| `pdfjs-dist` | `6.5.438` | Apache-2.0 | PDF reader |
| `foliate-js` | `1.0.1` | MIT *(vendors `zip.js` BSD-3, `fflate` MIT)* | EPUB (reflowable + fixed-layout) |
| `idb` | `8.0.4` | ISC | Local IndexedDB wrapper |
| `lucide-react` | `1.94.0` | ISC | Single icon set across the app |
| `@fontsource/inter` | `5.3.2` | OFL-1.1 | UI font (font 1 of 2) |
| `@fontsource/newsreader` | `5.3.1` | OFL-1.1 | Title & reading font (font 2 of 2) |
| `vite` / `@vitejs/plugin-react` / `vite-plugin-pwa` | `8.4.5` / `6.3.1` / `2.0.0` | MIT | Bundler & offline PWA |
| `typescript` | `7.1.2` | Apache-2.0 | Type checking |
| `@capacitor/core` / `@capacitor/android` / `@capacitor/cli` | `9.2.1` | MIT | Android APK wrapper |
| `vitest` / `jsdom` | `5.1.2` / `31.3.0` | MIT | Tests |

*(`@fontsource/jetbrains-mono` was removed from `package.json` and `src/main.tsx` to enforce a strict two-font system; run `npm prune` locally if desired.)*

---

## Cloud Drive Setup (Google Drive)

Copy `.env.example` to `.env.local` and supply your own public client IDs (never put a client secret in any `VITE_*` variable):

1. Create a Google Cloud project in Google Cloud Console.
2. Enable **Google Drive API** and **Google Picker API**.
3. Configure the OAuth consent screen (External, add test users while testing).
4. Create a **Web application** OAuth client ID with Authorized JavaScript origins: `http://localhost:5173`, `http://localhost:4173`, and your deployed HTTPS origin.
5. Create a Browser API key restricted to your origins and the Google Picker API. Note your **Project number** (`VITE_GOOGLE_APP_ID`).
6. Fill `.env.local`:
   - `VITE_GOOGLE_CLIENT_ID`
   - `VITE_GOOGLE_API_KEY`
   - `VITE_GOOGLE_APP_ID`

### Access Modes
- **Only the files I pick (`drive.file`):** Non-sensitive scope. Selecting a folder does **not** unlock files already inside it — pick individual files (multi-select supported).
- **Let me browse my whole Google Drive (view only) (`drive.readonly`):** **Restricted scope.** Unverified public apps show a warning screen and have a 100-user limit. Public release requires Google OAuth verification and possibly an annual third-party CASA security assessment.
- Native Google Docs/Sheets/Slides export to PDF with Google's **10 MB `files.export` limit** (falls back to `exportLinks` when available).
- No refresh tokens without a backend; Deckle tries silent re-auth and otherwise asks you to sign in again without losing your reading spot.

---

## Capability Matrix

| Feature / Format | Desktop Chromium (`localhost:4173`) | Desktop Safari | Android Chrome | iOS Safari / PWA |
| --- | --- | --- | --- | --- |
| CBZ (220-page, natural sort, `ComicInfo.xml`) | **Verified** | Not tested | Not tested | Not tested |
| CBR RAR4 & RAR5 (`libarchive-wasm`) | **Verified** | Not tested | Not tested | Not tested |
| CB7 (7z) & CBT (TAR) | **Verified** | Not tested | Not tested | Not tested |
| PDF (text & image-heavy) | **Verified** | Not tested | Not tested | Not tested |
| EPUB (reflowable & fixed-layout) | **Verified** | Not tested | Not tested | Not tested |
| TXT | **Verified** | Not tested | Not tested | Not tested |
| Locked/DRM rejection & corrupt CBZ error | **Verified** | Not tested | Not tested | Not tested |
| MOBI / AZW3 / FB2 / DjVu | **Not supported** | Not supported | Not supported | Not supported |
| Real CC0 3D glTF bookshelf + pull/open anim | **Verified** | Not tested | Not tested | Not tested |
| Segmented page bar (`Bottom`/`Left`, grouped 60 blocks) | **Verified** | Not tested | Not tested | Not tested |
| Zoom + minimap + hotkey `H` | **Verified** | Not tested | Not tested | Not tested |
| Hold-`Z` / long-press magnifier | Implemented (not automated in headless test) | Not tested | Not tested | Not tested |
| "Make pages clearer" WebGL2 shader | Enabled & toggled in UI (visual effect not benchmarked on real low-res manga GPU) | Not tested | Not tested | Not tested |
| Drag to rearrange (3D & 2D) | Implemented (not automated drag test in headless) | Not tested | Not tested | Not tested |
| Google Drive / Dropbox / OneDrive live OAuth | **Not tested** *(no credentials)* | Not tested | Not tested | Not tested |

---

## Known Limitations

- **Safari 7-day storage rule:** Regular Safari tabs may clear saved data after 7 days without visiting. Installed Home Screen PWAs get isolated storage exempt from that rule. Save a backup file periodically from Settings.
- **Double-page minimap:** In double-page spread view, the zoom overview map previews the first page of the spread rather than both pages side by side.
- **Mobile `390px` tab scrolling:** Group tabs (`All`, `Comics`, `Books`, `Documents`, `Not sure what these are`) scroll horizontally; the last tab sits offscreen until swiped on narrow phones.
- **CBR / CB7 memory:** `libarchive-wasm` loads the full archive into memory to decode pages (unlike CBZ random-access).
- **No background folder checking:** Watched cloud folders only check when you open Deckle or press refresh.
- **Not tested on physical devices or live cloud accounts:** Only desktop Chromium (`1280×800` and `390×844`) and Node Vitest were run.
