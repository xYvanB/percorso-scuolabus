import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { acceptScenarioCoords, confirmModal, importAndGeocode, solveFromConfig, trackErrors, trackExternal } from './helpers';

test('flusso completo con CSV di 40 bambini: geocode, solve, mappa, correzione, stampa, Excel, scenario', async ({
  page,
}) => {
  const errs = trackErrors(page);
  const external = trackExternal(page);
  page.on('dialog', (d) => void d.accept());
  await page.addInitScript(() => {
    (window as unknown as { __printed: number }).__printed = 0;
    window.print = () => {
      (window as unknown as { __printed: number }).__printed++;
    };
  });

  await importAndGeocode(page);
  await expect(page.locator('.addr-item')).toHaveCount(40);
  // nessun match sotto 0.85 accettato in silenzio
  const badges = await page.locator('.addr-item .badge').allInnerTexts();
  expect(badges.every((b) => /trovato|confermato|segnato|da confermare|non trovato|in coda/.test(b))).toBe(true);

  await page.getByRole('button', { name: /Avanti: scuola e mezzi/ }).click();
  await solveFromConfig(page);

  await expect(page.getByText(/veicoli usati ·/)).toBeVisible();
  await expect(page.getByText('0 bambini non serviti')).toBeVisible();
  // tabella veicoli: 2 scuolabus
  await expect(page.getByRole('heading', { name: /Veicoli — andata/ })).toBeVisible();
  const rowsVeicoli = page.locator('section:has(h3:text("Veicoli —")) tbody tr');
  await expect(rowsVeicoli).toHaveCount(2);
  await expect(rowsVeicoli.first()).toContainText('Scuolabus 1');
  // tappe numerate sulla mappa
  await expect(page.locator('.map-marker-stop').first()).toBeVisible();
  expect(await page.locator('.map-marker-stop').count()).toBeGreaterThanOrEqual(20);
  // crediti della mappa: link veri, non solo testo (OSM + ESA WorldCover)
  await expect(
    page.locator('.maplibregl-ctrl-attrib a[href="https://www.openstreetmap.org/copyright"]').first(),
  ).toBeVisible();
  await expect(
    page.locator('.maplibregl-ctrl-attrib a[href="https://esa-worldcover.org"]').first(),
  ).toHaveCount(1);

  // direzione ritorno
  await page.getByRole('button', { name: 'Ritorno', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Veicoli — ritorno/ })).toBeVisible();

  // correzione manuale: sposta una tappa sull'altro veicolo
  await page.getByRole('button', { name: 'Andata', exact: true }).click();
  const firstStopRow = page.locator('section:has(h3:text("Scuolabus 1")) tbody tr').first();
  const stopLabel = (await firstStopRow.locator('td').nth(2).innerText()).trim();
  const select = firstStopRow.locator('select');
  const curVeh = await select.inputValue();
  const otherVeh = curVeh === 'v1' ? 'v2' : 'v1';
  await select.selectOption(otherVeh);
  // la tappa bloccata è finita nell'altro veicolo, con la casella "bloccata" spuntata
  const otherSection = page.locator(`section:has(h3:text("${otherVeh === 'v1' ? 'Scuolabus 1' : 'Scuolabus 2'}"))`);
  await expect(otherSection).toContainText(stopLabel);
  await expect(otherSection.locator('tbody tr').filter({ hasText: stopLabel }).getByRole('checkbox')).toBeChecked();
  // ricalcola: il blocco resta
  await page.getByRole('button', { name: 'Ricalcola' }).click();
  await expect(page.getByText('Calcolo in corso')).toHaveCount(0);
  await expect(otherSection).toContainText(stopLabel);

  // foglio di marcia: portale con 4 fogli (2 bus × 2 direzioni) + mappa statica
  await page.getByRole('button', { name: 'Stampa foglio di marcia' }).click();
  await confirmModal(page);
  await expect(page.locator('#print-root .print-route')).toHaveCount(4);
  await expect(page.locator('#print-root img')).toHaveCount(1);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __printed: number }).__printed))
    .toBe(1);
  await expect(page.locator('#print-root')).toContainText('© OpenStreetMap contributors');
  // PDF A4: una pagina per foglio
  const pdf = await page.pdf({ format: 'A4', printBackground: true });
  const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  expect(pages).toBeGreaterThanOrEqual(4);
  expect(pdf.byteLength).toBeGreaterThan(50_000);

  // Excel: download .xlsx
  const dlX = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Esporta Excel' }).click();
  await confirmModal(page);
  const dx = await dlX;
  expect(dx.suggestedFilename()).toMatch(/^percorso-scuolabus-\d{4}-\d{2}-\d{2}\.xlsx$/);
  const xlsxPath = await dx.path();
  expect(fs.statSync(xlsxPath).size).toBeGreaterThan(5000);

  // scenario JSON: scarica, ricarica la pagina, riapri
  const dlS = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Salva scenario JSON' }).click();
  const ds = await dlS;
  const scPath = await ds.path();
  const sc = JSON.parse(fs.readFileSync(scPath!, 'utf8'));
  expect(sc.kids).toHaveLength(40);
  expect(Object.values(sc.locks.andata)).toContain(otherVeh);
  const scenarioCopy = test.info().outputPath('scenario.json');
  fs.copyFileSync(scPath!, scenarioCopy);

  await page.reload({ waitUntil: 'networkidle' });
  await page.setInputFiles('#scenario-input', scenarioCopy);
  await acceptScenarioCoords(page);
  await expect(page.getByText('Scenario caricato')).toBeVisible();
  await page.getByRole('button', { name: 'Passo 3 di 4: Scuola e mezzi' }).click();
  await solveFromConfig(page);
  await expect(page.getByText('0 bambini non serviti')).toBeVisible();

  expect(errs).toEqual([]);
  expect(external).toEqual([]);
});

test('nessun dato personale in localStorage: cache solo dopo una correzione, senza nomi', async ({ page }) => {
  await importAndGeocode(page);
  const readAll = () =>
    page.evaluate(() => {
      const out: Record<string, string> = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i)!;
        if (k.startsWith('scuolabus.')) out[k] = localStorage.getItem(k)!;
      }
      return out;
    });
  const snapshot = await readAll();
  expect(Object.keys(snapshot)).not.toContain('scuolabus.bozza');
  // i match automatici non si salvano più: la cache resta vuota finché non c'è una correzione
  expect(snapshot['scuolabus.geocache']).toBeUndefined();

  // una correzione scelta a mano (segnaposto sulla mappa) invece si salva
  const first = page.locator('.addr-item').first();
  await first.getByRole('button', { name: 'Modifica' }).click();
  await first.getByRole('button', { name: 'Segna sulla mappa' }).click();
  const map = page.locator('.geo-map-card .map-view');
  await map.scrollIntoViewIfNeeded();
  await page.waitForTimeout(700);
  const box = (await map.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(first.locator('.badge')).toContainText('segnato sulla mappa');
  await expect
    .poll(async () => Object.keys(await readAll()))
    .toContain('scuolabus.geocache');
  const after = await readAll();
  const stored = JSON.parse(after['scuolabus.geocache']) as { v: number; exp: number; e: Record<string, number[]> };
  expect(stored.v).toBe(2);
  expect(stored.exp).toBeGreaterThan(Date.now());
  expect(Object.keys(stored.e).length).toBe(1);
  for (const [k, v] of Object.entries(stored.e)) {
    expect(k).toMatch(/^[a-z0-9 ]+\|[a-z0-9]+\|[a-z0-9 ]+$/);
    expect(v).toHaveLength(2);
  }
  // nessun nome (né completo né singolo) in nessuna chiave
  const csv = fs.readFileSync('public/data/bambini-40.csv', 'utf8').split('\n').slice(1).filter(Boolean);
  const fullNames = csv.map((l) => l.split(';')[0]);
  for (const name of fullNames) {
    for (const v of Object.values(after)) expect(v).not.toContain(name);
  }

  // ricarica: l'app riparte pulita e in cache non ci sono nomi
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: 'Percorso Scuolabus' })).toBeVisible();
  const again = await readAll();
  for (const name of fullNames) {
    for (const v of Object.values(again)) expect(v).not.toContain(name);
  }
});

test('indirizzo non trovato: niente match silenzioso, si posiziona sulla mappa', async ({ page }) => {
  const csv = ['nome;via;civico;comune', 'Mario Rossi;Via Zzzqqq Xilofono;999;Comune Inesistente', 'Lucia Bianchi;Largo Qwertyuiop;77;Comune Inesistente'].join(String.fromCharCode(10));
  const path = test.info().outputPath('dubbio.csv');
  fs.writeFileSync(path, csv);
  await page.goto('/app/', { waitUntil: 'networkidle' });
  await page.setInputFiles('#file-input', path);
  await page.getByRole('button', { name: /Avanti: indirizzi/ }).click();
  // località inesistenti nel dataset → non trovato, nessuna coordinata accettata
  await expect(page.getByText('0/2 indirizzi pronti')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.addr-item .badge').filter({ hasText: 'non trovato' })).toHaveCount(2);
  // avanti disabilitato finché non ci sono coordinate
  await expect(page.getByRole('button', { name: /Avanti: scuola e mezzi/ })).toBeDisabled();
  // correzione manuale: clic sulla mappa
  await page.getByRole('button', { name: 'Segna sulla mappa' }).first().click();
  await expect(page.getByText('Clicca sulla mappa per posizionare')).toBeVisible();
  const map = page.locator('.map-card .map-view');
  await expect(map).toBeVisible();
  await map.scrollIntoViewIfNeeded();
  await page.waitForTimeout(800);
  const box = await map.boundingBox();
  if (!box) throw new Error('mappa senza dimensioni');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByText('1/2 indirizzi pronti')).toBeVisible();
  await expect(page.locator('.addr-item .badge').filter({ hasText: 'segnato sulla mappa' })).toHaveCount(1);
  // ora si può proseguire: 1 tappa servita, 1 tra i da correggere
  await page.getByRole('button', { name: /Avanti: scuola e mezzi/ }).click();
  // tappa finta: un clic sulla mappa aggiunge un punto tecnico senza bambini
  await page.getByRole('button', { name: /Aggiungi tappa finta sulla mappa/ }).click();
  const fakeMap = page.locator('.map-card .map-view').last();
  await expect(fakeMap).toBeVisible();
  await page.waitForTimeout(700);
  await fakeMap.click({ position: { x: 200, y: 150 } });
  await expect(page.locator('.fake-list input').first()).toHaveValue('Tappa tecnica 1');
  await page.getByRole('button', { name: 'Calcola percorsi' }).click();
  await expect(page.getByText('Percorsi calcolati')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/veicoli usati ·/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('heading', { name: /Non serviti/ })).toBeVisible();
  await expect(page.getByText('indirizzo da correggere').first()).toBeVisible();
  await expect(page.getByText(/tappa tecnica/).first()).toBeVisible();
});

test('più aree e indirizzo aggiunto a mano dalla fase Indirizzi', async ({ page }) => {
  const errs = trackErrors(page);
  await page.goto('/app/', { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Passo 2 di 4: Indirizzi' }).click();
  // multi-area: Neviano già attivo, si aggiunge Traversetolo
  await page.getByRole('checkbox', { name: /Traversetolo/ }).check();
  // indirizzo reale del dataset di Traversetolo, inserito a mano
  await page.locator('.manual-add summary').click();
  await page.getByLabel('Nome bambino (facoltativo)').fill('Bimbo Manuale');
  await page.getByLabel(/^Via/).fill('Largo Cesare Battisti');
  await page.getByLabel(/^Civico/).fill('38a');
  await page.getByLabel(/^Comune/).fill('Traversetolo');
  await page.getByRole('button', { name: 'Aggiungi indirizzo' }).click();
  await expect(page.getByText('1/1 indirizzi pronti')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.addr-item .badge').filter({ hasText: 'trovato 1.00' })).toHaveCount(1);
  await expect(page.getByText(/Bimbo Manuale/)).toBeVisible();
  await page.getByRole('button', { name: 'Rimuovi' }).click();
  await expect(page.locator('.addr-item')).toHaveCount(0);
  expect(errs).toEqual([]);
});

test('più aree: il foglio di marcia in testa le riporta tutte', async ({ page }) => {
  const errs = trackErrors(page);
  page.on('dialog', (d) => void d.accept());
  await page.addInitScript(() => {
    window.print = () => {};
  });
  await page.goto('/app/', { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Passo 2 di 4: Indirizzi' }).click();
  await page.getByRole('checkbox', { name: /Traversetolo/ }).check();
  await page.locator('.manual-add summary').click();
  await page.getByLabel('Nome bambino (facoltativo)').fill('Bimbo Manuale');
  await page.getByLabel(/^Via/).fill('Largo Cesare Battisti');
  await page.getByLabel(/^Civico/).fill('38a');
  await page.getByLabel(/^Comune/).fill('Traversetolo');
  await page.getByRole('button', { name: 'Aggiungi indirizzo' }).click();
  await expect(page.getByText('1/1 indirizzi pronti')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: /Avanti: scuola e mezzi/ }).click();
  await solveFromConfig(page);
  await page.getByRole('button', { name: 'Stampa foglio di marcia' }).click();
  await confirmModal(page);
  await expect(page.locator('#print-root .print-route').first()).toHaveCount(1);
  await expect(page.locator('#print-root')).toContainText('Neviano degli Arduini + Traversetolo');
  expect(errs).toEqual([]);
});

test('file mock Excel: mappatura automatica, righe da sistemare, dubbio e non trovato', async ({ page }) => {
  await page.goto('/app/', { waitUntil: 'networkidle' });
  await expect(page.getByRole('link', { name: 'mock-bambini.xlsx' })).toBeVisible();
  await page.setInputFiles('#file-input', 'public/data/mock-bambini.xlsx');
  await expect(page.getByText('16 bambini validi')).toBeVisible();
  await expect(page.getByText('3 righe da sistemare')).toBeVisible();
  await expect(page.locator('#sheet-select option')).toHaveCount(2);
  // mappatura riconosciuta da sola dalle intestazioni
  await expect(page.locator('#map-nome')).toHaveValue('0');
  await expect(page.locator('#map-via')).toHaveValue('1');
  await expect(page.locator('#map-wc')).toHaveValue('9');

  await page.getByRole('button', { name: /Avanti: indirizzi/ }).click();
  await expect(page.getByText('16/18 indirizzi pronti')).toBeVisible({ timeout: 30_000 });
  // il refuso resta "da confermare" (mai accettato in silenzio), l'indirizzo inventato è "non trovato"
  await expect(page.locator('.addr-item .badge').filter({ hasText: 'da confermare 0.84' })).toHaveCount(1);
  await expect(page.locator('.addr-item .badge').filter({ hasText: 'non trovato' })).toHaveCount(1);
  await expect(page.locator('.addr-item .badge').filter({ hasText: 'trovato 1.00' })).toHaveCount(16);
  // anche un indirizzo «trovato 1.00» si può riaprire e correggere
  const foundItem = page.locator('.addr-item').filter({ hasText: 'trovato 1.00' }).first();
  await foundItem.getByRole('button', { name: 'Modifica' }).click();
  await expect(foundItem.getByRole('button', { name: 'Cerca' })).toBeVisible();
  await expect(foundItem.getByRole('button', { name: 'Ripristina' })).toBeVisible();
  await foundItem.getByRole('button', { name: 'Chiudi' }).click();
  // conferma del candidato proposto
  await page.getByRole('button', { name: /Usa piazza matteotti 14, Ciano d'Enza/ }).click();
  await expect(page.getByText('17/18 indirizzi pronti')).toBeVisible();

  // ricerca sulla mappa: via senza civico → risultati «via», clic centra a zoom 15
  await page.fill('#map-search-input', 'Strada Cedogno');
  await page.click('#map-search-btn');
  await expect(page.locator('.map-suggestion').first()).toContainText('Strada Cedogno, Cedogno');
  await page.locator('.map-suggestion').first().click();
  await expect(page.locator('.map-marker-focus')).toHaveCount(1);
  await expect
    .poll(async () => Number(await page.locator('.map-card .map-view').last().getAttribute('data-zoom')))
    .toBeGreaterThan(14.5);

  // correzione con la ricerca: segna il non trovato e usa un indirizzo suggerito
  const notFound = page.locator('.addr-item').filter({ hasText: 'non trovato' });
  await notFound.getByRole('button', { name: 'Segna sulla mappa' }).click();
  await page.fill('#map-search-input', 'Piazza Matteotti 14');
  await page.click('#map-search-btn');
  await expect(page.locator('.map-suggestion').first()).toContainText(/Piazza Matteotti 14, Ciano/);
  await page.locator('.map-suggestion').first().click();
  await expect(page.getByText('18/18 indirizzi pronti')).toBeVisible();
  await expect(page.locator('.addr-item .badge').filter({ hasText: 'segnato sulla mappa' })).toHaveCount(1);

  // svuota cache: ricalcola gli indirizzi e torna possibile correggerli di nuovo
  await page.getByRole('button', { name: 'Svuota cache correzioni' }).click();
  await expect(page.getByText('16/18 indirizzi pronti')).toBeVisible();
  await expect(page.locator('.addr-item .badge').filter({ hasText: 'da confermare 0.84' })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Segna sulla mappa' })).toHaveCount(2);
  await page.getByRole('button', { name: /Usa piazza matteotti 14, Ciano d'Enza/ }).click();
  await expect(page.getByText('17/18 indirizzi pronti')).toBeVisible();
});

test('file senza intestazioni: prima riga = dati, preset senza nomi, cancella dati locali', async ({ page }) => {
  page.on('dialog', (d) => void d.accept());
  const csv = [
    'Mario Rossi;Via Prova 12/A;Borgo Prova;sì;sì;no',
    'Lucia Bianchi;Via Roma 3;Borgo Prova;sì;sì;no',
  ].join('\n');
  const path = test.info().outputPath('senza-intestazioni.csv');
  fs.writeFileSync(path, csv);
  await page.goto('/app/', { waitUntil: 'networkidle' });
  await page.setInputFiles('#file-input', path);
  // la prima riga non è diventata intestazione: colonne sintetiche, bambino tra i dati
  await expect(page.locator('#map-nome option').filter({ hasText: 'Colonna 1' })).toHaveCount(1);
  await expect(page.locator('#sheet-select')).toHaveCount(0);
  await page.locator('#map-nome').selectOption('0');
  await page.locator('#map-via').selectOption('1');
  await page.locator('#map-comune').selectOption('2');
  await page.locator('#map-usa_andata').selectOption('3');
  await page.locator('#map-usa_ritorno').selectOption('4');
  await page.locator('#map-wc').selectOption('5');
  await expect(page.getByText('2 bambini validi')).toBeVisible();
  await page.fill('#preset-name', 'Senza intestazioni');
  await page.getByRole('button', { name: 'Salva', exact: true }).click();
  await expect(page.getByText('Preset «Senza intestazioni» salvato.')).toBeVisible();

  const stored = await page.evaluate(() => {
    const out: Record<string, string> = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      if (k.startsWith('scuolabus.')) out[k] = localStorage.getItem(k)!;
    }
    return out;
  });
  expect(stored['scuolabus.mappings']).toContain('Colonna 1');
  expect(Object.keys(stored)).not.toContain('scuolabus.bozza');
  for (const v of Object.values(stored)) {
    expect(v).not.toContain('Mario Rossi');
    expect(v).not.toContain('Via Prova');
  }

  await page.getByRole('button', { name: 'Cancella tutti i dati locali' }).click();
  await confirmModal(page, 'Cancella i dati');
  await expect(page.getByText('Tutti i dati locali sono stati cancellati.')).toBeVisible();
  const keysAfterClear = await page.evaluate(() => {
    const out: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      if (k.startsWith('scuolabus.')) out.push(k);
    }
    return out;
  });
  expect(keysAfterClear).toEqual([]);
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: 'Percorso Scuolabus' })).toBeVisible();
  const keysAfterReload = await page.evaluate(() => {
    const out: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      if (k.startsWith('scuolabus.')) out.push(k);
    }
    return out;
  });
  expect(keysAfterReload).toEqual([]);
});
