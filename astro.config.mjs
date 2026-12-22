import { defineConfig } from 'astro/config';
import react from '@astrojs/react';

// Base path: '/' in locale, '/percorso-scuolabus' su GitHub Pages (vedi .github/workflows/pages.yml).
const base = process.env.BASE_PATH || '/';

export default defineConfig({
  site: process.env.SITE_URL || 'http://localhost:4321',
  base,
  output: 'static',
  integrations: [react()],
  devToolbar: { enabled: false },
  build: { inlineStylesheets: 'auto' },
  vite: {
    // sql.js: il wasm viaggia come asset locale (stessa origine), niente CDN.
    assetsInclude: ['**/*.wasm'],
    worker: { format: 'es' },
  },
});
