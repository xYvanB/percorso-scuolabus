import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { importAndGeocode, solveFromConfig, trackErrors, trackExternal } from './helpers';

test('flusso completo con CSV di 40 bambini: geocode, solve, mappa, correzione, stampa, Excel, scenario', async ({
  page,
}) => {
  const errs = trackErrors(page);
  const external = trackExternal(page);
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
  await expect(page.getByText('Scenario caricato')).toBeVisible();
  await page.getByRole('button', { name: /3 · Scuola e mezzi/ }).click();
  await solveFromConfig(page);
  await expect(page.getByText('0 bambini non serviti')).toBeVisible();

  expect(errs).toEqual([]);
  expect(external).toEqual([]);
});

test('nessun dato personale in localStorage: la cache indirizzi non contiene nomi, anche dopo reload', async ({
  page,
}) => {
  await importAndGeocode(page);
  const snapshot = await page.evaluate(() => {
    const out: Record<string, string> = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      if (k.startsWith('scuolabus.')) out[k] = localStorage.getItem(k)!;
    }
    return out;
  });
  expect(Object.keys(snapshot)).toContain('scuolabus.geocache');
  const geocache = JSON.parse(snapshot['scuolabus.geocache']) as Record<string, unknown>;
  expect(Object.keys(geocache).length).toBe(40);
  for (const [k, v] of Object.entries(geocache)) {
    // chiave = via normalizzata|civico|comune (niente nomi), valore = [lat, lon]
    expect(k).toMatch(/^[a-z0-9 ]+\|[a-z0-9]+\|[a-z0-9 ]+$/);
    expect(Array.isArray(v)).toBe(true);
    expect(v as number[]).toHaveLength(2);
    expect(typeof (v as number[])[0]).toBe('number');
  }
  // nessun nome completo di bambino (ne nome e cognome) in nessuna chiave
  const csv = fs.readFileSync('public/data/bambini-40.csv', 'utf8').split('\n').slice(1).filter(Boolean);
  const fullNames = csv.map((l) => l.split(';')[0]);
  for (const name of fullNames) {
    for (const v of Object.values(snapshot)) expect(v).not.toContain(name);
  }

  // ricarica: la cache resta solo coordinate e l'app riparte pulita
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: 'Percorso Scuolabus' })).toBeVisible();
  const again = await page.evaluate(() => localStorage.getItem('scuolabus.geocache') || '');
  for (const name of fullNames) expect(again).not.toContain(name);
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
  await page.waitForTimeout(800);
  const box = await map.boundingBox();
  if (!box) throw new Error('mappa senza dimensioni');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByText('1/2 indirizzi pronti')).toBeVisible();
  await expect(page.locator('.addr-item .badge').filter({ hasText: 'segnato sulla mappa' })).toHaveCount(1);
  // ora si può proseguire: 1 tappa servita, 1 tra i da correggere
  await page.getByRole('button', { name: /Avanti: scuola e mezzi/ }).click();
  await page.getByRole('button', { name: 'Calcola percorsi' }).click();
  await expect(page.getByText('Percorsi calcolati')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/veicoli usati ·/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('heading', { name: /Non serviti/ })).toBeVisible();
  await expect(page.getByText('indirizzo da correggere').first()).toBeVisible();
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
  // conferma del candidato proposto
  await page.getByRole('button', { name: /Usa piazza matteotti 14, Bazzano/ }).click();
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
  await expect(page.locator('.map-suggestion').first()).toContainText('Piazza Matteotti 14, Bazzano');
  await page.locator('.map-suggestion').first().click();
  await expect(page.getByText('18/18 indirizzi pronti')).toBeVisible();
  await expect(page.locator('.addr-item .badge').filter({ hasText: 'segnato sulla mappa' })).toHaveCount(1);

  // svuota cache: ricalcola gli indirizzi e torna possibile correggerli di nuovo
  await page.getByRole('button', { name: 'Svuota cache correzioni' }).click();
  await expect(page.getByText('16/18 indirizzi pronti')).toBeVisible();
  await expect(page.locator('.addr-item .badge').filter({ hasText: 'da confermare 0.84' })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Segna sulla mappa' })).toHaveCount(2);
  await page.getByRole('button', { name: /Usa piazza matteotti 14, Bazzano/ }).click();
  await expect(page.getByText('17/18 indirizzi pronti')).toBeVisible();
});
