## Cosa cambia

<!-- Una riga sul perché; se chiude una issue: «Closes #123». -->

## Come l'ho verificato

- [ ] `npx tsc --noEmit`
- [ ] `npm test`
- [ ] `npm run test:e2e` (o la spec toccata)
- [ ] `npm run build` (se ho toccato pagine/asset: il sito parte da `dist/`)

## Checklist

- [ ] **Nessun dato vero**: nessun nome+indirizzo di bambino nei file, nei test, negli screenshot o nel commit
      (per provare: `mock-bambini.xlsx` / `bambini-40.csv`).
- [ ] Se ho toccato solver/schedule/net/geocoder: resta deterministico (niente `Math.random`, niente ora corrente)
      e i test di confronto passano.
- [ ] Se ho aggiunto una chiave in `localStorage`: è sotto `scuolabus.*`, non contiene nomi, e «Cancella tutti i
      dati locali» la svuota.
- [ ] Docs aggiornate insieme al codice: `README.md`, `docs-content.ts` (/docs), e una voce in fondo a `NOTES.md`
      (data + motivo).
- [ ] Nuova dipendenza: versione esatta in `package.json` + testo licenza in `public/licenses/` + riga in `NOTICE`
      (e in `/licenze/` se è inclusa nel sito).
- [ ] La mia PR accetta la licenza EUPL-1.2 per il contributo (inbound = outbound, nessun CLA).

<!-- Non serve essere perfetti: se è una bozza scrivilo qui e la guardo lo stesso. -->
