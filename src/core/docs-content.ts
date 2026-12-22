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
          '/dati/neviano/ — il dataset dell’area pubblicata',
        ],
      },
    ],
  },
  'formato-file': {
    title: 'Formato del file',
    intro:
      'Sono accettati .xlsx, .xls e .csv (UTF-8, separatore virgola o punto e virgola). La prima riga non vuota contiene le intestazioni; le righe vuote vengono saltate.',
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
        h: 'File di prova',
        p: 'Nella fase Importa ci sono due file scaricabili: mock-bambini.xlsx (Excel «sporco» con 2 fogli: 16 validi, 3 righe da sistemare, un refuso da confermare, un indirizzo inesistente, carrozzina, ritorni diversi, via+civico in una cella) e bambini-40.csv (40 indirizzi unici). Il mock si rigenera con node scripts/make-mock.mjs.',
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
      'L’indice civici (SQLite + FTS5) è scaricato una volta come file statico e interrogato con sql.js/WASM: nessuna richiesta a servizi esterni.',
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
        h: 'Scegliere un punto sulla mappa',
        p: 'Quando scegli un indirizzo, la scuola o la rimessa la mappa va a zoom 13 (si leggono vie e luoghi), mostra il segnaposto trascinabile: clicca sulla mappa oppure trascina il segnaposto; le coordinate aggiornate compaiono sotto la mappa. In alternativa usa la ricerca sopra la mappa: scrivi via e civico (o solo la via) e scegli un risultato: la mappa ci va sopra e, se stai correggendo un indirizzo/scuola/rimessa, usa subito quel punto.',
      },
      {
        h: 'Cache e privacy',
        p: 'Le correzioni stanno in localStorage con chiave «via normalizzata|civico|comune» e valore [lat, lon]: nessun nome. «Svuota cache correzioni» nella fase Indirizzi cancella la cache e ricalcola subito tutti gli indirizzi dall’indice (si torna ai match automatici, pronti da correggere di nuovo).',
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
        p: 'Una pagina per veicolo e direzione: testata con area, scuola, mezzo, posti, partenza/arrivo/km/durata; tabella con numero, orario, tappa, bambini, minuti a bordo e firma; mappa statica in prima pagina; piè di pagina con © OpenStreetMap contributors · Protomaps e data di calcolo. Si ottiene con Stampa → Salva come PDF del browser.',
      },
      {
        h: 'Excel',
        p: 'Un foglio per veicolo/direzione + Riepilogo + Non serviti (se presenti).',
      },
      {
        h: 'Scenario JSON',
        p: 'Contiene area, scuola, veicoli, parametri, tappe con coordinate, bambini e blocchi. Ricaricabile dalla fase Importa: i nomi restano nel file, non in localStorage.',
      },
    ],
  },
  dati: {
    title: 'Dati geografici',
    intro: 'Il dataset dell’area di esempio è il Comune di Neviano degli Arduini (Parma): indice civici SQLite (0,5 MB, gz 0,16 MB) + mappa PMTiles z0–15 (4,9 MB).',
    sections: [
      {
        h: 'Da dove arrivano',
        ul: [
          'mappa: build Protomaps 2026-12-22, estratta con pmtiles extract --bbox=10.225,44.464,10.408,44.610 --maxzoom=15 (z0–15)' ,
          'civici: layer buildings kind=address a z15; via = strada più vicina entro 40 m; comune = places city/town/village; CAP assente nelle tile',
          '4.185 civici, 80,8% con via nota, 17 località/comuni nell’intorno',
        ],
      },
      {
        h: 'Licenza e attribuzione',
        p: 'Dati © OpenStreetMap contributors (ODbL 1.0) · schema e tile © Protomaps. Attribuzione visibile nel piè di pagina della mappa e nei fogli di marcia.',
      },
      {
        h: 'Vedi anche',
        ul: ['/dati/neviano/', '/playground/', 'data-build/README.md nel repository'],
      },
    ],
  },
};

