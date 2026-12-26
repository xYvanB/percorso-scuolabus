// Contenuti delle pagine /docs (statici, in italiano).
export interface Section {
  h: string;
  p?: string;
  ul?: string[];
  ol?: string[];
  code?: string;
  table?: { head: string[]; rows: string[][] };
}

export const PAGES: Record<string, { title: string; intro: string; sections: Section[] }> = {
  '': {
    title: 'Guida rapida',
    intro:
      'Percorso Scuolabus prende un foglio con i bambini, geocodifica gli indirizzi con i civici OpenStreetMap della tua area, calcola i giri di andata e ritorno e produce il foglio di marcia. Tutto nel browser.',
    sections: [
      {
        h: 'In 6 passi',
        ol: [
          'Apri l’app e carica il CSV/Excel (oppure riapri uno scenario JSON).',
          'Controlla la mappatura delle colonne e l’anteprima: le righe problematiche sono segnalate in italiano.',
          'Nella fase Indirizzi scegli l’area: il geocoder propone un match con confidenza. Conferma i dubbi o correggi (testo o clic sulla mappa).',
          'Nella fase Scuola e mezzi imposta scuola, scuolabus (posti, wc, accompagnatore, rimessa), orari e limiti.',
          'Premi «Calcola percorsi»: vedi barra di avanzamento e puoi annullare. Escono veicoli minimi e poi km/tempo minimi.',
          'Sistema a mano spostando/bloccando tappe, poi stampa il foglio di marcia, esporta l’Excel o salva lo scenario.',
        ],
      },
      {
        h: 'Percorsi',
        ul: [
          '/app/ — l’applicazione',
          '/playground/ — prova del geocoder con 30 indirizzi campione',
          '/privacy/ — cosa succede ai dati, in 10 righe',
          '/licenze/ — licenza del codice (EUPL-1.2), dei dati (ODbL) e testi delle librerie',
          '/dati/neviano/ — il dataset dell’area pubblicata',
        ],
      },
    ],
  },
  'formato-file': {
    title: 'Formato del file',
    intro:
      'Sono accettati .xlsx, .xls e .csv (UTF-8, separatore virgola o punto e virgola). La prima riga non vuota contiene le intestazioni; se invece è già un bambino (file senza intestazioni) resta tra i dati e le colonne si chiamano «Colonna 1», «Colonna 2», …. Se nessuna cella somiglia a un titolo (es. «Rossi;Mario;Castello;Bazzano») l’app lo chiede: «la prima riga contiene i titoli?». Le righe vuote vengono saltate. Limiti: file fino a 5 MB, primi 5000 righe e 200 colonne di ogni foglio (il resto viene tagliato con un avviso). Un preset salva solo le intestazioni riconosciute: le altre diventano «Colonna N», così un nome non finisce in localStorage.',
    sections: [
      {
        h: 'Colonne riconosciute',
        table: {
          head: ['Campo', 'Obbligatorio', 'Note'],
          rows: [
            ['nome', 'sì', 'nome del bambino'],
            ['via (andata)', 'sì', 'può includere il civico: «Via Prova 12/A»'],
            ['civico (andata)', 'no', 'se manca si prova a estrarlo dalla via'],
            ['cap / comune', 'no', 'il comune aiuta a scegliere tra vie omonime'],
            ['usa andata / usa ritorno', 'no', 'vuoto = sì; se entrambi falsi la riga è segnalata'],
            ['via/civico/comune ritorno', 'no', 'se vuoti valgono quelli dell’andata'],
            ['wc', 'no', 'sì = posto carrozzina'],
          ],
        },
      },
      {
        h: 'File di prova e modello',
        p: 'Nella fase Importa si scaricano tre file: modello-bambini.xlsx (bocca vuota con solo le colonne che servono, due righe di esempio e foglio Note), mock-bambini.xlsx (Excel «sporco» con 2 fogli: 16 validi, 3 righe da sistemare, un refuso da confermare, un indirizzo inesistente, carrozzina, ritorni diversi, via+civico in una cella) e bambini-40.csv (40 indirizzi unici). Mock e modello si rigenerano con node scripts/make-mock.mjs.',
      },
      {
        h: 'Civici nella stessa cella',
        p: 'Vengono divisi automaticamente i formati 12/A, 12 bis, 12-14, 12/14A, 7 A. «Via 25 Aprile» resta una via senza civico.',
      },
      {
        h: 'Errori frequenti',
        ul: [
          '«nome mancante» → colonna nome non mappata o cella vuota',
          '«via mancante» → la via e il civico sono finiti in un’altra colonna: rimappa',
          '«usa_andata e usa_ritorno entrambi falsi» → riga senza servizio da calcolare',
        ],
      },
    ],
  },
  geocoding: {
    title: 'Geocoding e correzioni',
    intro:
      'L’indice civici (SQLite + FTS5) è scaricato una volta come file statico e interrogato con sql.js/WASM: nessuna richiesta a servizi esterni. Alla prima visita il service worker prepara da solo tutti i dataset (indici e mappe) e l’app lo dice in testa con «Dati offline pronti».',
    sections: [
      {
        h: 'Come cerca',
        ol: [
          'normalizza via e civico (minuscolo, accenti, punteggiatura, abbreviazioni v./p.za/c.so/str./fraz./loc.)',
          'prova il match esatto via + civico',
          'interroga FTS5 (bm25) e riordina con similarità di Dice sui bigrammi della via; il civico uguale pesa 0,22',
          'se non basta, fallback fuzzy sulle vie (refusi)',
        ],
      },
      {
        h: 'Soglie',
        table: {
          head: ['Confidenza', 'Esito', 'Cosa fare'],
          rows: [
            ['≥ 0,85', 'trovato', 'accettato (cache: indirizzo → coordinate)'],
            ['0,55 – 0,85', 'da confermare', 'scegli un candidato, modifica il testo o segna sulla mappa'],
            ['< 0,55', 'non trovato', 'correggi il testo o clicca sulla mappa'],
          ],
        },
      },
      {
        h: 'CAP, comune e frazione',
        p: 'Il CAP viene letto dalla colonna CAP (e accettato anche nel testo della ricerca, es. «Via Roma 12, 13900 Biella»). Se sia il file sia l’indice hanno il CAP, un CAP uguale alza la confidenza e uno diverso declassa a «da confermare» (utile per distinguere vie omonime in comuni diversi). Oggi gli indici civici non hanno CAP (le tile Protomaps non lo portano): finché restano vuoti il CAP non cambia l’esito e a puntare l’indirizzo sono comune/frazione (tabella dei luoghi + distanza).',
      },
      {
        h: 'Scegliere un punto sulla mappa',
        p: 'Nella scheda di un indirizzo (Modifica) ci sono due strade: «1 · Correggi il testo e cerca nell’indice» con «Cerca indirizzo» (usa il miglior risultato del geocoder) e «2 · Oppure scegli tu il punto sulla mappa» con «Segna sulla mappa» (attiva il segnaposto: poi clic sulla mappa o trascinalo; Esc o «Annulla» interrompono). Mentre trascini il segnaposto vicino a un bordo, la mappa scorre da sola nel senso del bordo: puoi portare il pin anche fuori dalla vista senza mollarlo. La ricerca sopra la mappa («Cerca sulla mappa») sposta solo la vista: se stai segnando indirizzo/scuola/rimessa/tappa finta, il risultato scelto diventa subito quel punto. Il riquadro «Mappa» dice sempre cosa stai segnando e le coordinate del segnaposto.',
      },
      {
        h: 'Lista indirizzi e mappa sempre a vista',
        p: 'Su schermi larghi le fasi Indirizzi e Scuola e mezzi sono un pannello a vista: nella fase Indirizzi la lista scorre dentro la sua scheda (intestazione, «Aggiungi a mano» e pulsanti «Avanti»/«Svuota cache» restano fissi) e la mappa a destra resta appiccicata in alto, così la vedi anche mentre scorri. Lo stesso vale per «3. Scuola e mezzi»: i moduli (scuola, veicoli, tappe finte, orari) stanno a sinistra e la mappa a destra, quindi «Rimessa sulla mappa», «Scuola sulla mappa» e «Aggiungi tappa finta sulla mappa» hanno il segnaposto subito sotto gli occhi. Su schermi stretti i pulsanti «…sulla mappa» portano in vista la mappa scorrendo la pagina.',
      },
      {
        h: 'Aree multiple e indirizzi a mano',
        p: 'Nella fase Indirizzi puoi spuntare più aree dati: gli indici civici si sommano (MultiGeocoder) e la mappa mostra insieme le mappe delle aree. Con «＋ Aggiungi un indirizzo a mano» inserisci un bambino senza rifare il file (nome facoltativo, andata/ritorno, carrozzina): viene geocodificato come gli altri. Ogni indirizzo ha «Modifica» (candidati, testo, Segna sulla mappa) anche quando è «trovato 1.00», e «Ripristina» riporta al match automatico solo quell’indirizzo.',
      },
      {
        h: 'Cache e privacy',
        p: 'In cache finiscono solo le correzioni scelte o confermate (candidato, ricerca, segnaposto): i match automatici si ricalcolano a ogni apertura. Chiave «via normalizzata|civico|comune», valore [lat, lon]: nessun nome. La cache scade il 1º settembre successivo; la casella «Ricorda le correzioni su questo computer» la spegne del tutto. «Ripristina» toglie la sola correzione di un indirizzo; «Svuota cache correzioni» cancella tutto e ricalcola subito gli indirizzi dall’indice. «Cancella tutti i dati locali» (fase Importa, con conferma) rimuove configurazione, preset e cache indirizzi da questo browser.',
      },
      {
        h: 'Civici senza via',
        p: 'Circa il 19% dei civici OSM dell’area di esempio non ha una strada con nome entro 40 m: restano con via vuota e non vengono proposti. Il placeholder viene considerato da correggere a mano.',
      },
    ],
  },
  calcolo: {
    title: 'Come calcola i percorsi',
    intro:
      'Una sola scuola e un solo orario per direzione: il modello è volutamente semplice e deterministico. Ogni giro parte il più tardi possibile e arriva a scuola esattamente all’orario di ingresso.',
    sections: [
      {
        h: 'Modello',
        ul: [
          'andata: rimessa → tappe → scuola; partenza s = min(sHi, ingresso − D); prima salita ≥ firstPickup',
          'ritorno: scuola (ora uscita fissa) → tappe → rimessa (opzionale)',
          'capacità su due dimensioni (posti e carrozzine); l’accompagnatore toglie 1 posto',
          'tempo a bordo: scalare per giro = D − (rimessa→prima tappa + sosta della prima) / D − ultimo tratto',
          'sosta per tappa = service + servicePerKid × bambini alla tappa',
          'tempi di percorrenza del grafo stradale × coef (default 1,15)',
        ],
      },
      {
        h: 'Algoritmo',
        ol: [
          'grafo stradale in memoria dalle tile z15 (velocità: highway 85, major 60, medium 45, minor 30, service 22 km/h; sensi unici)',
          'Dijkstra da ogni tappa con heap binario → matrice tempi/distanze nel Web Worker',
          'inserimento regret-2; fase 1: svuota il giro più corto se tutte le sue tappe entrano negli altri',
          'fase 2: ricerca locale relocate + swap entro il budget di tempo (default 3 s)',
          'obiettivo: (1) veicoli usati, (2) km oppure tempo cumulato',
        ],
      },
      {
        h: 'Tappe finte',
        p: 'Dalla fase Scuola e mezzi puoi aggiungere tappe finte (punti tecnici senza bambini, cliccati sulla mappa): il solver le visita come le altre tappe in andata e in ritorno, così l’autobus passa da una strada larga invece di una scorciatoia stretta. Il ? accanto a «Orari, vincoli e obiettivo» spiega ogni parametro. Le etichette delle tappe nei percorsi, nel foglio di marcia e nell’Excel usano la via trovata o confermata nel geocoder.',
      },
      {
        h: 'Tappe non servite',
        p: 'La risposta esiste sempre: oltre a capacità, orario e tempo a bordo, la tappa senza strada entro 350 m o con indirizzo non geocodificato viene elencata con motivo «da correggere».',
      },
      {
        h: 'Qualità verificata',
        p: 'Confronto con forza bruta su 6, 7 e 8 tappe (stesso numero di veicoli e costo entro il 2%) e test di determinismo su 16 tappe con maxRide; 200 tappe con 6 veicoli risolte in circa 2 s. Non è un ottimo garantito: è un’euristica con qualità misurata su questi casi. La geometria di ogni gamba è ricostruita sul grafo (Dijkstra con predecessori) e disegnata come polilinea stradale; la mappa mostra etichette di vie e luoghi (glifi Noto Sans locali).',
      },
    ],
  },
  'stampa-export': {
    title: 'Stampa, Excel, scenario',
    intro: 'Tre uscite: foglio di marcia A4, workbook Excel, scenario JSON riapribile.',
    sections: [
      {
        h: 'Foglio di marcia',
        p: 'Una pagina per veicolo e direzione: testata con area, scuola, mezzo, posti, partenza/arrivo/km/durata; tabella con numero, orario, tappa, bambini, minuti a bordo e firma; mappa statica in prima pagina; piè di pagina con © OpenStreetMap contributors · ODbL 1.0 · openstreetmap.org/copyright e data di calcolo. Si ottiene con Stampa → Salva come PDF del browser. Nella fase Percorsi si sceglie «Nomi su foglio di marcia ed Excel»: completi, solo iniziali o solo numero di bambini; la casella ♿ decide se mostrare le carrozzine. Con i nomi completi un avviso ricorda che il foglio contiene dati di minori.',
      },
      {
        h: 'Excel',
        p: 'Un foglio per veicolo/direzione + Riepilogo + Non serviti (se presenti); stesse opzioni di nomi/carrozzine della stampa.',
      },
      {
        h: 'Scenario JSON',
        p: 'Contiene aree (anche multiple), scuola, veicoli, parametri, tappe con coordinate, eventuali tappe finte, bambini e blocchi. Ricaricabile dalla fase Importa: i nomi restano nel file, non in localStorage. In lettura viene validato (tipi, intervalli, coordinate entro l’area, tetti a bambini/tappe/veicoli, file fino a 5 MB) e chiede conferma prima di scrivere in cache le coordinate (nuove o diverse); la chiave della cache si ricalcola sempre dall’indirizzo. Volendo si salva cifrato con password (AES-GCM + PBKDF2 nel browser): senza password non si recupera.',
      },
    ],
  },
  dati: {
    title: 'Dati geografici',
    intro: 'Due aree pubblicate: Neviano degli Arduini (4.185 civici, SQLite 0,70 MB gz 0,23 MB, mappa PMTiles 4,9 MB) e Traversetolo (12.127 civici, SQLite 1,71 MB gz 0,49 MB, mappa 3,9 MB).',
    sections: [
      {
        h: 'Da dove arrivano',
        ul: [
          'mappa: build Protomaps 2026-12-22, estratta con pmtiles extract --bbox=… --maxzoom=15 (z0–15)',
          'civici: layer buildings kind=address a z15; via = strada più vicina entro 40 m; CAP assente nelle tile',
          'comune: confini amministrativi OSM (Overpass admin_level=8, point-in-polygon); località = centro abitato/frazione più vicino dentro lo stesso comune; tabella places (comuni, frazioni, località con coordinate) per risolvere il comune scritto nel file (anche se è una frazione, es. Bazzano) e giudicare i candidati per vicinanza',
          'Neviano: 4.185 civici, 80,8% con via nota; Traversetolo: 12.127 civici, 86,2% con via',
        ],
      },
      {
        h: 'Licenza e attribuzione',
        p: 'Dati © OpenStreetMap contributors (ODbL 1.0): gli indici e le mappe sono opere derivate da OSM, quindi attribuzione + share-alike ODbL, non la EUPL del codice. Schema e tile: Protomaps (BSD-3-Clause). Le mappe contengono anche il layer landcover (z0–7) da ESA WorldCover (CC BY 4.0: © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium) e lo strato earth da Natural Earth (pubblico dominio). Attribuzione visibile nella mappa, nel piè di pagina del sito e nei fogli di marcia (con ODbL e URL, perché su carta il link non si può cliccare). Testi completi e sorgente su GitHub: /licenze/.',
      },
      {
        h: 'Vedi anche',
        ul: ['/dati/neviano/', '/dati/traversetolo/', '/playground/', '/licenze/', 'data-build/README.md nel repository'],
      },
    ],
  },
};

