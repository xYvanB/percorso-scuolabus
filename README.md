# Percorso Scuolabus

Ottimizzatore di percorsi scuolabus **100% nel browser**: carichi Excel/CSV con gli indirizzi dei bambini,
geocodifichi con i civici OpenStreetMap locali, calcoli andata e ritorno su più scuolabus e stampi il
foglio di marcia per l'autista.

Stack: Astro statico + una isola React (`client:only="react"`), MapLibre GL JS + PMTiles, sql.js
(SQLite WASM), SheetJS, print CSS. Zero backend, zero Python.

```bash
npm install
npm run dev        # http://localhost:4321
npm run build      # dist/ statico
npm test           # vitest
npm run test:e2e   # playwright
```

Licenza MIT · dati © OpenStreetMap contributors (ODbL) · tile © Protomaps. Vedi `NOTICE`.
