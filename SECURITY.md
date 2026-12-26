# Sicurezza

App statica, 100% nel browser: niente backend, niente account, niente telemetria. Le richieste di rete sono
solo GET stessa origine (shell, mappa `.pmtiles`, indice `.sqlite.gz`). Per questo la superficie è soprattutto
**client**: parser Excel/CSV, scenario JSON, service worker, CSP, cifratura dello scenario.

## Segnalare una vulnerabilità

1. Apri una **segnalazione privata**: scheda *Security* del repo → **Report a vulnerability**
   (https://github.com/xYvanB/percorso-scuolabus/security/advisories/new). Arriva solo a me.
2. Non aprire una issue pubblica con i dettagli prima del fix, e **non allegare mai file veri** (nomi/indirizzi
   di bambini): riduci a `mock-bambini.xlsx` o a 3 righe finte.
3. Cosa mi aiuta: versione/commit, browser, passi, file minimo, cosa succede invece di cosa dovrebbe.
   Se è una CSP bypass o un XSS, incolla il payload e la console.

Tempi: progetto amatoriale, **best effort** — di solito una prima risposta in pochi giorni, fix + advisory
pubblica quando c'è (ti cito se vuoi; dimmi come). Nessun bounty.

Versioni supportate: `main` (non ci sono release del codice: si usa il commit o `dist/`).

## Cosa è già coperto (utile per capire se è nuovo)

- **CSP** in `<meta>` generata da Astro: `default-src 'self'`, `script-src 'self' 'wasm-unsafe-eval'` + hash,
  `worker-src 'self'`, `connect-src 'self'`, `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`;
  `public/_headers` aggiunge `frame-ancestors 'none'`, `nosniff`, `Referrer-Policy: no-referrer`,
  `Permissions-Policy` e HSTS.
- **Import/export**: 5 MB, 5000 righe × 200 colonne per foglio; i testi li renderizza React (niente
  `innerHTML`); in Excel le celle sono stringhe (`aoa_to_sheet`), quindi un nome che inizia con `=` resta tale.
- **Scenario JSON**: validato in `src/core/validate.ts` (tipi, intervalli, coordinate dentro l'area, tetti:
  3000 bambini/tappe, 50 veicoli, 500 tappe finte, stringhe 300); la chiave di cache si ricalcola
  dall'indirizzo e chiede conferma prima di scrivere coordinate nuove.
- **Scenario cifrato**: PBKDF2-SHA-256 310 000 iterazioni + AES-GCM 256, salt 16 B e IV 12 B casuali,
  envelope versionato (`scuolabus-cifrato` v2).
- **Storage**: `scuolabus.*` mai nomi di bambini (solo intestazioni riconosciute, correzioni, config); cache
  indirizzi che scade il 1º settembre; «Cancella tutti i dati locali» svuota tutto.
- **Dati dei dataset**: integrità controllata con SHA-256 in `regions.json` (`npm run data:verify`, test unit) e
  URL solo relativi (`dataUrl()`).
- **Dipendibilità**: `npm audit --omit=dev --audit-level=high` in CI, Dependabot settimanale, `xlsx` pizzicato a
  mano (arriva dal CDN SheetJS, non da npm).
- **CI**: `permissions: contents: read`, dipendenze a versione esatta.

## Fuori perimetro (per non perdere tempo)

- Chi ha accesso al browser vede i nomi: i nomi stanno in memoria e nello scenario JSON che scarichi tu (in
  chiaro, se non metti la password). È il modello, non un bug.
- Il CAP dei civici è vuoto (non è nelle tile Protomaps): è un limite dei dati, non una vulnerabilità.
- Bug del solver (percorso subottimale, tappa in ordine discutibile) → issue normale col template «Bug».
- Servizi esterni: non ce ne sono, quindi niente SSRF/`postMessage` verso l'esterno, niente cookie di sessione.
