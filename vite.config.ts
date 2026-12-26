import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

import { cloudflare } from "@cloudflare/vite-plugin";

const hasCustomBookcaseGlb = fs.existsSync(
  path.resolve(process.cwd(), 'public/models/reader-bookshelf.glb'),
);

export default defineConfig({
  define: {
    __HAS_CUSTOM_BOOKCASE_GLB__: JSON.stringify(hasCustomBookcaseGlb),
  },
  plugins: [react(), VitePWA({
    registerType: 'autoUpdate',
    includeAssets: ['icons/favicon.svg', 'icons/apple-touch-icon.png'],
    workbox: {
      globPatterns: ['**/*.{js,css,html,svg,png,jpg,woff2,wasm,mjs,gltf,bin}'],
      maximumFileSizeToCacheInBytes: 12 * 1024 * 1024,
      navigateFallback: 'index.html',
      navigateFallbackDenylist: [/^\/api\//],
    },
    manifest: {
      name: 'Deckle',
      short_name: 'Deckle',
      description:
        'Read your own comics, manga, books, and PDFs offline.',
      theme_color: '#191715',
      background_color: '#191715',
      display: 'standalone',
      orientation: 'any',
      start_url: '/',
      scope: '/',
      icons: [
        {
          src: '/icons/icon-192.png',
          sizes: '192x192',
          type: 'image/png',
        },
        {
          src: '/icons/icon-512.png',
          sizes: '512x512',
          type: 'image/png',
        },
        {
          src: '/icons/icon-maskable-512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'maskable',
        },
      ],
      file_handlers: [
        {
          action: '/',
          accept: {
            'application/vnd.comicbook+zip': ['.cbz'],
            'application/vnd.comicbook-rar': ['.cbr'],
            'application/x-cb7': ['.cb7'],
            'application/x-cbt': ['.cbt'],
            'application/pdf': ['.pdf'],
            'application/epub+zip': ['.epub'],
            'text/plain': ['.txt'],
          },
        },
      ],
    },
  }), cloudflare()],
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    exclude: ['libarchive-wasm'],
  },
  server: {
    port: 5173,
    headers: {
      // Do not set COEP: require-corp so Google Identity Services / Picker / Drive API work cleanly.
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
