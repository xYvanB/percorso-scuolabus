import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import { CSP_DIRECTIVES, STYLE_RESOURCES } from './src/core/csp.mjs';

// Base path: '/' in locale, '/percorso-scuolabus' su GitHub Pages (vedi .github/workflows/pages.yml).
const base = process.env.BASE_PATH || '/';

export default defineConfig({
  site: process.env.SITE_URL || 'http://localhost:4321',
  base,
  output: 'static',
  integrations: [react()],
  security: {
    csp: {
      algorithm: 'SHA-256',
      directives: CSP_DIRECTIVES,
      scriptDirective: { resources: ["'self'", "'wasm-unsafe-eval'"] },
      styleDirective: { resources: STYLE_RESOURCES },
    },
  },
  devToolbar: { enabled: false },
  build: { inlineStylesheets: 'auto' },
  vite: {
    // sql.js: il wasm viaggia come asset locale (stessa origine), niente CDN.
    assetsInclude: ['**/*.wasm'],
    worker: { format: 'es' },
  },
});
