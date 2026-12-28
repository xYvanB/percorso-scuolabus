# AGENTS.md — istruzioni per chi (o cosa) lavora su questo repo

Progetto: **Percorso Scuolabus** — ottimizzatore di percorsi scuolabus 100% nel browser
(Astro statico + un'isola React, MapLibre + PMTiles offline, sql.js-fts5, zero backend).
Interfaccia interamente in italiano. Licenza EUPL-1.2.

## Regole non negoziabili

1. **Design: leggi e applica `design.md`** (radice del repo) per ogni tocco all'interfaccia,
   anche minimo: colori, tipografia, componenti, allineamenti, accessibilità. È la
   trascrizione del design system .italia di Designers Italia adattata a questo progetto.
2. **Sicurezza/privacy**: nessun dato esce dal browser (nessun upload, nessun analytics,
   nessuna richiesta esterna). La CSP in `src/core/csp.mjs` va rispettata: niente script
   inline, niente CDN, asset self-hosted. I nomi dei bambini non finiscono mai in cache
   persistente.
3. **Offline**: ogni asset nuovo (font, immagini, dati) va nel precache di `public/sw.js`
   con la versione cache a bump, e la sua licenza in `NOTICE` + `public/licenses/`.
4. **Test**: `npm test` (vitest, unit + fixture) e `npm run test:e2e` (Playwright) devono
   restare verdi; i test e2e girano su build reale. `npx tsc --noEmit` pulito.
5. **Stile del codice**: TypeScript senza `any` dove si può, import espliciti, commenti in
   italiano che spiegano il «perché». Le decisioni di progetto e la cronologia stanno in
   `NOTES.md` (diario): quando completi un lavoro, aggiungi lì una sezione datata con
   cosa/perché/verifiche, come le precedenti.
6. **Dataset**: i file pesanti in `public/data/` non si committano; si gestiscono con le
   release (vedi README e `data-build/`).

## Dove stanno le cose

- Stile: `src/styles/global.css` (+ `print.css`) — **l'unico** posto del CSS
- App (5 fasi, React): `src/components/App.tsx`, mappa `MapView.tsx`
- Logica: `src/core/` (solver, geocoder, import/export, storage)
- Pagine statiche: `src/pages/`, layout `src/layouts/Base.astro`
- Service worker e asset runtime: `public/`
