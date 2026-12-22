# NOTES — diario di costruzione

Stato per fase: cosa funziona, cosa è stato verificato davvero (comandi + output), cosa è presupposto,
decisioni prese dove la specifica era ambigua.

## Fase 1 · Scaffold

**Cosa funziona**
- Repo git locale (`main`), `package.json` con versioni esatte (Astro 7.5.3, React 19.3.1, @astrojs/react 7.1.11,
  TypeScript 7.1.2, MapLibre 6.23.1, pmtiles 4.5.0, sql.js 1.17.0, xlsx 0.18.5, vitest 5.1.2, Playwright 1.66.1,
  better-sqlite3 13.2.0).
- `astro.config.mjs`: output statico, base da `BASE_PATH` (default `/`), `SITE_URL` da env.
- Layout `Base.astro` con CSP nei `<meta>` come da specifica; `connect-src` include solo `'self'` +
  origini delle release GitHub (`src/core/csp.ts`). Registrazione del service worker solo in produzione.
- Landing minimale `/`, `/privacy` (10 righe), `/app` con isola React `client:only="react"` (scheletro).
- `public/{sw.js,manifest.webmanifest,favicon.svg}`, `public/sw.js` già con la strategia definitiva
  (data/* SWR, `/_astro/*` cache-first, navigazioni network-first con fallback shell).
- `.github/workflows/pages.yml`: `npm ci`, `npm test`, `npm run build` con `BASE_PATH=/percorso-scuolabus`,
  upload artefatto e deploy su Pages.
- `LICENSE` MIT, `NOTICE` con OSM ODbL + Protomaps.

**Verificato davvero**
- `npm install` → 267 pacchetti, nessun errore.
- `npm run build` → build statica riuscita (vedi output sotto).
- `npx tsc --noEmit` → nessun errore.
- `npx astro preview` + richiesta HTTP a `/` e `/app/` → 200, CSP presente nell'HTML.

**Presupposto / decisioni**
- Base path: `/` in locale e negli e2e, `/percorso-scuolabus` in CI tramite `BASE_PATH` (project page).
- La CSP non ha `script-src`: vale `default-src 'self'`. Astro emette gli script come moduli esterni `/_astro/*`;
  l'unico script inline è la registrazione del SW in `Base.astro`... che verrà verificato: se la CSP lo blocca,
  si sposta in un file `public/register-sw.js`.
- Icone PNG 192/512: generate in fase 6 con ImageMagick locale (nessun servizio esterno).
- `public/sw.js` non fa precache dei bundle hashed (non noti a build time): li mette in cache al primo fetch
  (cache-first da lì in poi).
