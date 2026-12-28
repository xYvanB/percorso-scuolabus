# design.md — Regole di design di Percorso Scuolabus

**Questo documento è vincolante per ogni modifica all'interfaccia**, umana o IA che sia.
Il linguaggio visivo è il design system **.italia** di Designers Italia
(<https://designers.italia.it/design-system/>): prima di aggiungere componenti o stili,
controlla lì come si fa; se questo file e il design system divergono, vince il design system
e questo file va aggiornato.

Riferimenti rapidi: [colori](https://designers.italia.it/design-system/fondamenti/colori/) ·
[tipografia](https://designers.italia.it/design-system/fondamenti/tipografia/) ·
[bordi e raggi](https://designers.italia.it/design-system/fondamenti/bordi-e-raggi/) ·
[componenti](https://designers.italia.it/design-system/componenti/).

Tutto lo stile vive in `src/styles/global.css` (schermo) e `src/styles/print.css` (stampa):
**niente CSS nei componenti**, niente Tailwind/Bootstrap, niente librerie di componenti o icone.
Le classi esistenti si riusano; se ne serve una nuova, si aggiunge a `global.css` con lo stesso
nome usato nel markup.

## 1. Colori (token)

Usa **solo** le variabili CSS già definite in `:root` di `global.css`. Non introdurre colori
nuovi: se serve una tinta che manca, si prende dalla palette .italia (link sopra) e si aggiunge
come variabile con un commento che ne spieghi l'uso.

| Ruolo | Variabile | Hex | Note |
|---|---|---|---|
| Primario (Blu Italia) | `--primary` | `#0066cc` | link, bottoni primari, stato attivo |
| Primario hover | `--primary-hover` | `#004d99` | hover dei bottoni primari |
| Primario attivo | `--primary-active` | `#004080` | stato premuto; marker scuola |
| Primario chiaro | `--primary-light` / `--primary-lighter` | `#4392e0` / `#bfdfff` | bordi selezione, ombre focus |
| Sfondo primario | `--primary-bg` | `#f2f7fc` | hover secondari, banner info, barra avanzamento |
| Risalto | `--accent` | `#089994` | solo su sfondi saturi, uso raro |
| Successo | `--success` / `--success-ink` / `--success-bg` | `#008055` / `#006644` / `#c8f6e7` | badge ok |
| Avviso | `--warning` / `--warning-ink` / `--warning-bg` | `#cc7a00` / `#804d00` / `#f6e4c8` | badge warn, pannelli attenzione |
| Errore | `--danger` / `--danger-ink` / `--danger-bg` | `#cc334d` / `#992639` / `#fbeff1` | badge err, bottoni distruttivi |
| Testo | `--ink` | `#262626` | testo principale |
| Testo secondario | `--ink-secondary` | `#5c6f82` | `.muted`, didascalie |
| Testo attenuato | `--muted` | `#768594` | bordi dei campi di modulo (≥ 3:1), testo grande; **mai testo o placeholder** |
| Bordi | `--line` / `--line-light` | `#d9dadb` / `#e5e5e5` | separatori, card interne |
| Sfondi | `--bg` / `--panel` | `#f5f5f5` / `#ffffff` | pagina / card e header |

I colori dei percorsi sulla mappa sono `VEHICLE_COLORS` in `src/core/format.ts`
(primo colore `#0066cc`, secondo `#cc334d`, poi tinte distanti): un veicolo nuovo prende
`VEHICLE_COLORS[indice % lunghezza]`. Il marker della scuola è `#004080`.

**Vietato**: verde istituzionale storico `#14532d` (ritirato), colori Tailwind, grigi
blu-ardesia (`#334155` ecc.) fuori da `VEHICLE_COLORS`, hardcoded hex nel CSS (usa le variabili).

## 2. Tipografia

Carattere: **Titillium Web**, self-hosted in `public/fonts/` (OFL 1.1, vedi `NOTICE`).
Pesi disponibili: 400, 600, 700 + corsivo 400. Vietato caricare font da CDN o aggiungere
famiglie diverse (la CSP e l'offline lo impediscono; un peso nuovo va scaricato in
`public/fonts/`, dichiarato con `@font-face` in `global.css` **e** aggiunto al precache in
`public/sw.js` con la versione cache a bump).

Scala (già definita per h1–h6, `.lead`, `.small`):

- h1: `clamp(1.75rem, 1.2rem + 2.2vw, 2.5rem)`, bold, letter-spacing −0.025em
- h2 1.5rem · h3 1.25rem semibold · h4 1.125rem semibold
- `.lead` 1.25rem/1.6 per il sommario sotto un h1
- corpo 16px/1.5 · `.small` 0.875rem · caption/badge 0.8125rem
- etichette dei form: `label` semibold 0.9rem; max 4 livelli di intestazione per pagina

## 3. Bordi, raggi, ombre

- Raggio base: `--radius` = **4px** (bottoni, input, card, banner). Vietato arrotondare
  oltre salvo mappe/anteprime (`--radius-lg` = 8px) e pillole (999px).
- **Distanza tra bottoni/controlli affiancati**: `--gap-btn` = **12px** (`.75rem`), unico valore
  in tutta l'app: `.row`, `.steps`, `.map-search`, `.progress-box`, `.addr-actions` (in verticale),
  `.pick-banner`, `.manual-checks`. Non scrivere `style={{ gap: … }}` inline e non lasciare
  bottoni separati da uno spazio (`{' '}`): mettili in un `.row` (o annidato `.row` in un `.row`).
- Bordi 1px; bordi «evidenti» 2px solo per `th` e stati selezionati.
- Ombra: solo `--shadow` per le card; niente ombre colorate o multiple.

## 4. Componenti

**Bottoni** — `.btn` (primario pieno blu), `.btn.secondary` (contorno blu), `.btn.danger`,
`.btn.small`. Regole ferree:

1. Un solo bottone primario per contesto d'azione; il resto secondary.
2. **Altezze allineate**: `.btn` ha `padding: .4rem 1rem` = stessa altezza degli input
   (38.8px con font 16px). Non cambiarli separatamente.
3. In una riga con campi di modulo, bottoni/checkbox/testi si allineano da soli grazie a
   `.row:has(> .field) > :not(.field) { margin-bottom: .6rem }` — non aggiungere margini a mano.
4. `.btn.small` **solo** nei contesti fitti: righe di tabelle, schede indirizzo, liste,
   «Annulla» durante il calcolo. Mai accanto a bottoni o campi a piena altezza.
5. Le etichette sono verbi chiari in seconda persona («Aggiungi tappa», non «Gestione tappe»).
6. Niente `+` davanti a un `<summary>`: il triangolo del `<details>` è già l'affordance.

**Campi di modulo** — bordo 1px `var(--muted)` (contrasto ≥ 3:1, WCAG 1.4.11), raggio 4px,
focus con `outline: 2px solid var(--primary)`. Placeholder in `var(--ink-secondary)`.
**Altezza unica** `--control-h` = `calc(1.5rem + .8rem + 2px)` ≈ 38.8px: vale per input, select
(la select nativa è 2px più alta, `select { height: var(--control-h) }` la riporta in riga) e
`input[type=color]`. `input[type=file]` è già stilizzato via `::file-selector-button`
(aspetto secondary): non nasconderlo con trucchi.
**Checkbox/radio** — `width/height: 1rem` espliciti (senza, alcuni browser li scalano col
`font-size` e la label `.small` li fa sembrare più piccoli) + `accent-color: var(--primary)`.
In una riga con un `.field` la checkbox prende `height: var(--control-h)` e si centra sul
controllo accanto (es. «carrozzine sul foglio» e la select). Più checkbox insieme stanno
nella stessa riga (`.manual-checks`), mai sparsa accanto ai campi.
**Errori nei campi** — bordo rosso con `aria-invalid="true"`, testo sotto il campo
`.field-error` (icona + frase con la soluzione) collegato con `aria-describedby`; la label
dice «(obbligatorio)» o «(facoltativo)». Mai un messaggio generico unico in fondo al form.

**Card** — `.card`: bianco, ombra `--shadow`, niente bordo, raggio 4px, padding 1rem 1.2rem.
**Badge** — pillola 999px con i colori di sistema (ok/warn/err): **solo stato breve** (≤ 2 parole:
«trovato 0.89», «in coda», «40/40 pronti»). Una frase intera non è un badge.
**Alert** — `.alert` + `.alert-info` (default) / `.alert-success` / `.alert-warning` /
`.alert-danger`: barra colorata 4px a sinistra, sfondo tinta chiara, icona SVG e `.alert-body`
(titolo `.alert-title` facoltativo + testo); chiusura `.alert-close` facoltativa. Per errori e
conferme usare l'alert (`role="alert"` per gli errori, `role="status"` per le conferme), non
il badge. In React: componente `Alert` di `App.tsx`.
**Tabelle** — `th` su sfondo `--bg` con bordo inferiore 2px; righe con bordo 1px
`--line-light`; dentro `.table-scroll` (che ha `position: relative`: le label `.sr-only`
non devono far sbordare la pagina su mobile).
**Stepper** — `nav.steps > ol.steps-list` di `.step-btn` con `.step-num` (numero o ✓):
attiva = piena `--primary`, completata (prima della attiva) = bordo/testo `--success` e
grigio-verde ✓; `aria-current="step"` e `aria-label="Passo N di M: <titolo>"`; sotto, la
riga `.step-current` «Passo N di M · <titolo>». I titoli interni delle card **non** ripetono
il numero della fase («Carica il file», non «1. Carica il file»). Vedi componente `Steps` in `App.tsx`.
**Modale** — `dialog.modal` (dialog nativo, `showModal()`): titolo `h2`, testo, `.modal-actions`
(Annulla secondary + conferma primary/danger). **Mai `window.confirm`**. In React:
`ConfirmDialog` + `askConfirm()` in `App.tsx`.
**Breadcrumb** — `nav.breadcrumb > ol`: voci separate da `/` (CSS `::before`), ultima con
`aria-current="page"` e colore `--ink-secondary`.
**Popover «?»** — componente `InfoTip`: si apre al clic, si chiude con Esc (riportando il
focus sul bottone), con la X o cliccando fuori; `aria-expanded` + `aria-controls`, pannello
`role="region"`. Niente apertura al solo passaggio del mouse.
**Banner** — `.first-row-question` (bordo sinistro 4px `--primary` su `--primary-bg`) per le
domande al volo; `.encrypted-panel` (bordo `--warning` su `--warning-bg`) per l'attenzione.
I messaggi «clicca sulla mappa…» sono `Alert` dentro `.pick-banner` (con «Annulla» accanto).

## 5. Layout

- `body` è una colonna flex `min-height: 100vh` e `main` ha `flex: 1 0 auto`: **il footer resta
  sempre attaccato al fondo della pagina**, anche quando il contenuto è corto.
- Header sticky bianco con logo SVG autobus + nav; voce attiva con `aria-current="page"`
  (sottolineatura blu). Footer `.site-foot` con `.foot-brand`, link a Licenze e Privacy.
- **Header mobile** (≤ 720px): il nav si nasconde e si apre dal bottone `.nav-toggle`
  (hamburger 44×44, `aria-expanded`, `aria-controls="site-nav"`); il pannello aperto è in
  colonna sotto l'header; si chiude con Esc, su un link o fuori. Senza JS `has-js` non viene
  aggiunta e il nav resta visibile a capo (fallback). Lo script è in `Base.astro`.
- Home: `.hero` con `.hero-kicker`, h1, `.lead`, bottoni (un primario + secondary).
- App: lista a sinistra / mappa sticky a destra (`.geo-layout`), stepper in testa.
- Larghezza contenuto `.wrap` max 1040px.

## 6. Icone e immagini

Solo **SVG inline** disegnati nel progetto (stile favicon: blu `#0066cc` + bianco).
Niente emoji nell'interfaccia: `SvgIcon`/`ICONS`/`WheelchairIcon` in `App.tsx`, `ICON_SCHOOL`/
`ICON_PIN`/`ICON_SEARCH` in `MapView.tsx`, icone hamburger in `Base.astro`. Per un'icona in
linea col testo c'è `.icon-inline` (1em). L'unico ♿ rimasto è il **testo** di stampa/Excel
(`names.ts`: serve il carattere per l'autista). Niente librerie di icone in npm.

## 7. Accessibilità (WCAG 2.1 AA, minimo)

Non opzionale: se una modifica rompe uno di questi punti, la modifica è sbagliata.

- Contrasto: testo ≥ 4.5:1, testo grande e bordi di componenti ≥ 3:1. I token della palette
  sono già verificati; non mettere testo piccolo in `--muted` e non cambiare le coppie
  testo/sfondo dei badge.
- Focus sempre visibile: `outline: 2px solid var(--primary); outline-offset: 2px`
  (già globale su interattivi, link e `summary`). Mai `outline: none` senza sostituto.
- Ogni controllo ha l'etichetta visibile o `sr-only`; ogni regione ha la landmark
  (`header/main/footer/nav` con `aria-label`); skip-link «Salta al contenuto» primo elemento.
- Messaggi di sistema: `Alert` con `role="alert"` (errori) o `role="status"` (conferme);
  campo in errore con `aria-invalid` + `aria-describedby` verso il `.field-error`.
- Modali: `dialog` nativo (Esc, focus trap e ritorno al focus li gestisce il browser);
  `aria-labelledby` sul titolo e `aria-describedby` sul testo.
- Target touch ≥ 24px (i `.btn.small` li rispettano); meglio 44px dove c'è spazio.
- Le animazioni restano transizioni ≤ 200ms di colore; niente movimento di contenuto
  (se arrivano animazioni vere: `@media (prefers-reduced-motion: reduce)` obbligatorio).
- La mappa è un'eccezione nota (canvas MapLibre): ogni azione della mappa deve avere
  un'alternativa da tastiera/modulo (es. lat/lon modificabili, ricerca via) — se aggiungi
  un'interazione sulla mappa, aggiungi anche la sua alternativa testuale.

## 8. Stampa

Il foglio di marcia (`print.css`) usa Titillium, accent `#0066cc`, tabelle con sfondo
`#f2f7fc`. Le modifiche alla stampa non devono introdurre colori nuovi o sfondi pieni scuri
(si stampa in bianco e nero).

## 9. Checklist per ogni nuova funzionalità

- [ ] Ho letto la sezione Componenti del design system .italia corrispondente
- [ ] Solo variabili/valori di questo file; niente hex o px magici nel markup
- [ ] Bottoni: altezze allineate, `small` solo nei contesti fitti, distanza `--gap-btn`
- [ ] Messaggi = `Alert` (frase), `badge` solo stato breve (≤ 2 parole)
- [ ] Errori di form sul campo (`aria-invalid` + `.field-error` + `aria-describedby`)
- [ ] Conferme = `ConfirmDialog`, non `window.confirm`
- [ ] Contrasto e focus a posto (testare con la tastiera)
- [ ] Testi in italiano, seconda persona, chiari anche fuori contesto
- [ ] `npm run build` + `npm test` + `npm run test:e2e` verdi (e `node .tools/a11y.mjs`)
- [ ] Se ho aggiunto font/asset: licenza in `NOTICE` + `public/licenses/`, precache in `sw.js`

## 10. Deroghe e adozione da parte di un ente

- **Altezza bottoni/campi 38.8px** (Bootstrap Italia usa ~48px per i bottoni large): deroga
  voluta per un'app densa con molte righe di campi e tabelle. Gli input e i bottoni restano
  sulla stessa altezza (`--control-h`), non cambiarne uno solo.
- **Colore primario**: di default Blu Italia `#0066cc` (token `--primary` e derivati in `:root`).
  Un servizio comunale dovrebbe usare il proprio primario: basta cambiare i sei token
  `--primary*` e `--accent` in `global.css` (contrasto da verificare con `.tools/a11y-manual.mjs`).
- **Se un Comune adotta l'app** vanno aggiunti: nome dell'ente nel brand/footer, dominio
  istituzionale (non `*.github.io`) e la **dichiarazione di accessibilità** (modulo AgID) con
  link nel footer, come prevede la scheda Footer. Oggi il footer linka Privacy e Licenze.
