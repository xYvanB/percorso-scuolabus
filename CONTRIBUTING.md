# Contribuire a Percorso Scuolabus

Grazie! Il progetto è piccolo e si legge in un pomeriggio: app Astro + una isola React, tutto il calcolo nel
browser, nessun backend. Prima di scrivere codice guarda `README.md` (flusso e struttura) e `NOTES.md`
(diario: perché una cosa è fatta così).

## In 30 secondi

```bash
git clone https://github.com/xYvanB/percorso-scuolabus && cd percorso-scuolabus
npm ci                                    # Node 22+
gh release download data --pattern '*.sqlite.gz' --pattern '*.pmtiles' --dir public/data
npm run dev                               # http://localhost:4321
```

Senza i dataset l'app parte ma il geocoder e la mappa restano vuoti (i test unitari usano fixture committati e
sono verdi lo stesso). In alternativa ai due `--pattern`: scarica i 4 file dalla pagina delle release. Per i 3
test del geocoder sul dataset reale serve anche `gunzip -k public/data/addr-neviano.sqlite.gz`.

## Cosa deve passare prima di una PR

```bash
npx tsc --noEmit        # tipi (strict)
npm test                # vitest: solver, schedule, geocoder, net, importer, storage, export, repo
npm run test:e2e        # Playwright: build + preview da solo, ~1-2 min
npm run data:verify     # SHA-256 dei dataset contro regions.json (se li hai scaricati)
npm run build           # dist/ statico
```

La CI (`.github/workflows/ci.yml`) fa `npm ci`, `tsc`, `vitest`, `npm audit --omit=dev --audit-level=high`.
Le PR devono essere verdi lì. Niente dipendenze nuove se non servono davvero: il vincolo «zero richieste
esterne, zero CDN, zero backend» è un requisito, non un gusto (c'è un test in `repo.test.ts` che controlla gli
URL in `src/`).

## Dati veri: mai

Nei file committati, nei test, nelle issue, nelle PR e negli screenshot **mai** nomi + indirizzi di bambini veri.

- Per provare: `public/data/mock-bambini.xlsx` (sporco, con errori voluti), `modello-bambini.xlsx`, `bambini-40.csv`.
- Screenshot: usa `bambini-40.csv` o il mock e ritaglia l'header del browser.
- Se hai trovato un bug con un file vero, riducilo a 3 righe finte che lo riproducono e incolla quelle.

## Dove sta cosa

| Cosa | File |
| --- | --- |
| solver (regret-2 + relocate/swap, deterministico) | `src/core/solver.ts`, `src/core/schedule.ts` |
| grafo stradale, Dijkstra, matrice | `src/core/net.ts`, `src/core/net.worker.ts` |
| geocoder (esatto → FTS5 bm25 → Dice → fuzzy) | `src/core/geocoder.ts`, `src/core/norm.mjs` |
| import Excel/CSV, mappatura colonne | `src/core/importer.ts`, `src/core/workbook.ts` |
| export stampa/Excel/scenario | `src/core/export.ts`, `src/components/PrintSheet.tsx` |
| UI (4 fasi + mappa) | `src/components/App.tsx`, `MapView.tsx`, `basemapStyle.ts` |
| building dei dataset | `data-build/build.mjs` (+ `data-build/README.md`) |
| test | `src/core/__tests__/*.test.ts`, `tests/e2e/*.spec.ts` |

## Regole del gioco (le tre che contano)

1. **Determinismo**: solver, schedule, net e geocoder non usano `Math.random` né l'ora corrente (c'è un test).
   A parità di input e di budget ms lo stesso risultato. Se tocchi il solver, aggiungi un confronto con la forza
   bruta su 6–8 tappe (`solver.test.ts` ha già gli helper) e verifica che resti entro il ~2% dal costo ottimo.
2. **La ricerca ha un budget in ms**: su istanze grandi l'esito può variare con la macchina. Non introdurre
   dipendenze dall'ordine di iterazione di `Map`/`Set` che non sia già fissato.
3. **Niente nomi in storage**: `localStorage` può contenere solo configurazione, intestazioni di colonna e
   `via|civico|comune → lat/lon` (vedi `storage.ts` e `privacy.astro`). Se aggiungi una chiave nuova, aggiungila
   a `scuolabus.*` e alla pulizia «Cancella tutti i dati locali».

## Percorsi euristici: cosa far verificare a una persona

Il solver è **euristico** (veicoli minimi, poi km/tempo): non garantisce l'ottimo. Se cambi l'obiettivo, la
capacità, `maxRide`, le finestre orarie o le tappe finte, guarda con occhi umani il foglio di marcia che esce su
`bambini-40.csv` e su `prova-30-*.json`: orari plausibili, nessun bambino salito due volte, tappe finte visitate
in entrambe le direzioni.

Stessa cosa per il geocoder: una correzione che alza la confidenza di un caso può abbassarne un altro; la
tabella `prova-30-<id>.json` (30/30 entro 80 m) e i casi limite in `geocoder.test.ts` sono la rete di sicurezza.

## Dataset e nuovi comuni

`data-build/build.mjs` rigenera indici e manifest; il ricettario (bbox, Overpass, `pmtiles extract`, `--write`)
è in `data-build/README.md`. Cambiando `regions.json` aggiorna anche `public/data/prova-30-<id>.json` e, se
serve, `public/data/bambini-40.csv`.

## Stile e lingua

- **Interfaccia: segui `design.md`** (radice del repo) — è il design system .italia di Designers Italia
  adattato al progetto: palette, tipografia Titillium Web, componenti, allineamenti, accessibilità.
  Le IA che lavorano sul repo lo trovano anche via `AGENTS.md`.
- Tutto in italiano: UI, messaggi di errore, commenti, docs, messaggi di commit (`feat(import): …`,
  `fix(stampa): …`, `docs(README): …`, vedi `git log`).
- TypeScript senza `any` dove si può; import espliciti; niente formatter automatico obbligatorio (lo stile è
  quello del file che apri: 2 spazi, virgolette singole nel `.ts`, template literal nel JSX).
- Aggiorna la documentazione insieme al codice: `README.md` per il flusso, `docs-content.ts` per le pagine
  `/docs`, `NOTICE` + `public/licenses/` se aggiungi una libreria, e in fondo a `NOTES.md` una voce con data e
  motivo (è il diario del progetto: quelle voci restano).
- Se aggiungi una dipendenza: versione **esatta** in `package.json` (`repo.test.ts` lo controlla) e il testo
  della licenza in `public/licenses/` (il test verifica che `NOTICE` e `/licenze/` la linkino).

## Comportamento

In breve in [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md): critica il codice, mai dati veri di bambini, niente spam.

## Licenza dei contributi

Il progetto è **EUPL-1.2** (`LICENSE`, versione italiana ufficiale in `EUPL-1.2-IT.txt`). Aprendo una PR accetti che il tuo
contributo sia distribuito sotto la stessa licenza (inbound = outbound, nessun CLA da firmare). Se invece il
tuo contributo è una porzione rilevante di codice di terzi, dimmelo: si aggiunge l'attribuzione e la licenza
compatibile (l'Appendice EUPL elenca GPL/AGPL/MPL/LGPL/EPL/CC BY-SA).

## Supporto e tempi

Progetto amatoriale, senza finanziamenti: **best effort**. Le issue serie e riproducibili vengono guardate,
le PR piccole e con test passano prima. Se non rispondo per qualche settimana, non è un rifiuto: riprendi il
thread. Le decisioni di prodotto sono poche e stanno in `NOTES.md`; se vuoi cambiarne una, apri prima una issue.

## Segnalazioni

- Bug: template «Bug», con i passi e il file (finto!) ridotto al minimo.
- Vulnerabilità di sicurezza: **non** in una issue pubblica — vedi `SECURITY.md`.
