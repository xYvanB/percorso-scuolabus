import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import * as XLSX from 'xlsx';
import { acceptScenarioCoords, confirmModal, importAndGeocode, solveFromConfig, trackErrors } from './helpers';

function scenarioJson(extra: Record<string, unknown> = {}) {
  const kid = {
    id: 'k1',
    nome: 'Mario Rossi',
    via: 'Via Prova',
    civico: '12/A',
    cap: '',
    comune: 'Borgo Prova',
    usaAndata: true,
    usaRitorno: true,
    viaRitorno: 'Via Prova',
    civicoRitorno: '12/A',
    capRitorno: '',
    comuneRitorno: 'Borgo Prova',
    wc: false,
  };
  return {
    versione: 1,
    creato: '2026-12-26T10:00:00.000Z',
    regionId: 'neviano',
    school: { name: 'Scuola Prova', lat: 44.58, lon: 10.31 },
    vehicles: [
      {
        id: 'v1',
        name: 'Bus 1',
        seats: 20,
        wc: 1,
        acc: false,
        depot: { lat: 44.579, lon: 10.309, label: 'Rimessa' },
        color: '#1d4ed8',
        forward: true,
        return: true,
      },
    ],
    params: {},
    stops: [
      {
        // chiave libera: l'app deve ricalcolarla dall'indirizzo
        key: 'Mario Rossi - testo libero',
        via: 'Via Prova',
        civico: '12/A',
        cap: '',
        comune: 'Borgo Prova',
        lat: 44.582,
        lon: 10.312,
      },
    ],
    kids: [kid],
    locks: { andata: {}, ritorno: {} },
    ...extra,
  };
}

test('prima riga dubbia: l’app chiede se sono titoli e il preset non salva nomi', async ({ page }) => {
  const csv = ['ROSSI MARIO;LOC. CASTELLO;BAZZANO', 'BIANCHI LUCIA;LOC. CASTELLO;BAZZANO'].join('\n');
  const path = test.info().outputPath('dubbia.csv');
  fs.writeFileSync(path, csv);
  await page.goto('/app/', { waitUntil: 'networkidle' });
  await page.setInputFiles('#file-input', path);
  await expect(page.getByText('Contiene i titoli delle colonne?')).toBeVisible();
  // finché non si risponde la prima riga è un dato
  await expect(page.locator('#map-nome option').filter({ hasText: 'Colonna 1' })).toHaveCount(1);
  await page.getByRole('button', { name: 'Sì, sono titoli' }).click();
  await expect(page.getByText('Contiene i titoli delle colonne?')).toHaveCount(0);
  await expect(page.locator('#map-nome option').filter({ hasText: 'ROSSI MARIO' })).toHaveCount(1);
  await page.locator('#map-nome').selectOption({ label: 'A · ROSSI MARIO' });
  await page.fill('#preset-name', 'Bizzarro');
  await page.getByRole('button', { name: 'Salva', exact: true }).click();
  await expect(page.getByText('Preset «Bizzarro» salvato.')).toBeVisible();
  const stored = await page.evaluate(() => localStorage.getItem('scuolabus.mappings') || '');
  expect(stored).toContain('Colonna 1');
  expect(stored).not.toContain('ROSSI');
  expect(stored).not.toContain('CASTELLO');
  expect(stored).not.toContain('BAZZANO');

  // risposta «No»: la prima riga resta tra i bambini
  await page.reload({ waitUntil: 'networkidle' });
  await page.setInputFiles('#file-input', path);
  await page.getByRole('button', { name: 'No, è già un bambino' }).click();
  // aspetta la fine della rilettura del file (la domanda sparisce)
  await expect(page.getByText('Contiene i titoli delle colonne?')).toHaveCount(0);
  await expect(page.getByText('2 righe da sistemare')).toBeVisible();
  await page.locator('#map-nome').selectOption('0');
  await page.locator('#map-via').selectOption('1');
  await page.locator('#map-comune').selectOption('2');
  await expect(page.getByText('2 bambini validi')).toBeVisible();
});

test('file con più fogli: la domanda sulla prima riga vale solo per il foglio su cui si risponde', async ({ page }) => {
  const errs = trackErrors(page);
  const wb = XLSX.utils.book_new();
  // «Chiaro» ha più righe: resta il primo foglio dopo il riordino
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([
      ['nome', 'via', 'comune'],
      ['Anna Verdi', 'Via Roma 1', 'Bazzano'],
      ['Luca Neri', 'Via Roma 2', 'Bazzano'],
      ['Sara Blu', 'Via Roma 3', 'Bazzano'],
      ['Eva Rosa', 'Via Roma 4', 'Bazzano'],
      ['Ugo Viola', 'Via Roma 5', 'Bazzano'],
    ]),
    'Chiaro',
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([
      ['ROSSI MARIO', 'LOC. CASTELLO', 'BAZZANO'],
      ['BIANCHI LUCIA', 'LOC. CASTELLO', 'BAZZANO'],
    ]),
    'Dubbio',
  );
  const path = test.info().outputPath('due-fogli.xlsx');
  fs.writeFileSync(path, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer);

  await page.goto('/app/', { waitUntil: 'networkidle' });
  await page.setInputFiles('#file-input', path);
  await expect(page.getByText('5 bambini validi')).toBeVisible();
  // primo foglio: nessuna domanda
  await expect(page.getByText('Contiene i titoli delle colonne?')).toHaveCount(0);
  await expect(page.locator('#sheet-select option')).toHaveCount(2);

  // secondo foglio: la domanda compare
  await page.locator('#sheet-select').selectOption({ label: 'Dubbio (2 righe)' });
  await expect(page.getByText('Contiene i titoli delle colonne?')).toBeVisible();
  await page.getByRole('button', { name: 'Sì, sono titoli' }).click();
  await expect(page.getByText('Contiene i titoli delle colonne?')).toHaveCount(0);

  // si resta sul secondo foglio, con le sue intestazioni
  await expect(page.locator('#sheet-select')).toHaveValue('1');
  await expect(page.locator('#sheet-select option:checked')).toContainText('Dubbio');
  await expect(page.locator('#map-nome option').filter({ hasText: 'ROSSI MARIO' })).toHaveCount(1);
  // la prima riga ora è intestazione: nel foglio resta una sola riga di dati
  await expect(page.locator('#sheet-select option:checked')).toContainText('Dubbio (1 righe)');

  // la risposta non è stata applicata al primo foglio: resta con i suoi titoli e i suoi 5 bambini
  await page.locator('#sheet-select').selectOption({ label: 'Chiaro (5 righe)' });
  await expect(page.locator('#map-via option').filter({ hasText: 'B · via' })).toHaveCount(1);
  await expect(page.getByText('5 bambini validi')).toBeVisible();
  await expect(page.locator('#map-nome option').filter({ hasText: 'ROSSI MARIO' })).toHaveCount(0);

  // tornando sul foglio dubbio la risposta è ricordata (nessuna nuova domanda)
  await page.locator('#sheet-select').selectOption({ label: 'Dubbio (1 righe)' });
  await expect(page.getByText('Contiene i titoli delle colonne?')).toHaveCount(0);
  await expect(page.locator('#map-nome option').filter({ hasText: 'ROSSI MARIO' })).toHaveCount(1);
  expect(errs).toEqual([]);
});

test('scenario: conferma per le coordinate nuove e chiave ricalcolata (niente testo libero in cache)', async ({ page }) => {
  const errs = trackErrors(page);
  const path = test.info().outputPath('scenario-chiave.json');
  fs.writeFileSync(path, JSON.stringify(scenarioJson()));
  await page.goto('/app/', { waitUntil: 'networkidle' });
  await page.setInputFiles('#scenario-input', path);
  // la conferma ora è la modale .italia (niente window.confirm)
  const dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg).toContainText(/coordinate/);
  await expect(dlg).toContainText(/nuove/);
  await dlg.getByRole('button', { name: 'Salva nella cache' }).click();
  await expect(page.getByText('Scenario caricato')).toBeVisible();
  const raw = await page.evaluate(() => localStorage.getItem('scuolabus.geocache') || '');
  expect(raw).toContain('via prova|12a|borgo prova');
  expect(raw).not.toContain('testo libero');
  expect(raw).not.toContain('Mario Rossi');

  // rifiutando la conferma la cache non viene toccata ma lo scenario si apre lo stesso
  await page.evaluate(() => localStorage.removeItem('scuolabus.geocache'));
  // svuota l'input: riselezionare lo stesso file non farebbe scattare il change
  await page.setInputFiles('#scenario-input', []);
  await page.setInputFiles('#scenario-input', path);
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: 'No, solo per questo scenario' }).click();
  await expect(page.getByText('Scenario caricato')).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('scuolabus.geocache')))
    .toBeNull();
  await page.getByRole('button', { name: 'Passo 2 di 4: Indirizzi' }).click();
  await expect(page.getByText('1/1 indirizzi pronti')).toBeVisible();
  expect(errs).toEqual([]);
});

test('scenari: salvataggio con password e riapertura; nomi ridotti su stampa ed Excel', async ({ page }) => {
  const errs = trackErrors(page);
  page.on('dialog', (d) => void d.accept());
  await page.addInitScript(() => {
    window.print = () => {};
  });
  await importAndGeocode(page);
  await page.getByRole('button', { name: /Avanti: scuola e mezzi/ }).click();
  await solveFromConfig(page);

  // stampa con solo conteggio e senza ♿
  await page.locator('#name-mode').selectOption('count');
  await page.locator('#show-wc').uncheck();
  await page.getByRole('button', { name: 'Stampa foglio di marcia' }).click();
  await expect(page.locator('#print-root .print-route')).toHaveCount(4);
  const printText = (await page.locator('#print-root').textContent()) || '';
  expect(printText).toMatch(/\d+ bambin/);
  expect(printText).not.toContain('♿');
  expect(printText).not.toContain('Mario');

  // scenario cifrato con password
  const csv = fs.readFileSync('public/data/bambini-40.csv', 'utf8').split('\n').slice(1).filter(Boolean);
  const firstName = csv[0].split(';')[0];
  await page.locator('.scenario-password summary').click();
  // password con spazi in coda: al salvataggio si tolgono, all'apertura devono valere lo stesso
  await page.fill('#scenario-password', '  passera-2026  ');
  const dl = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Salva scenario JSON' }).click();
  const d = await dl;
  const encPath = test.info().outputPath('scenario-cifrato.json');
  fs.copyFileSync((await d.path())!, encPath);
  const encText = fs.readFileSync(encPath, 'utf8');
  const env = JSON.parse(encText);
  expect(env.formato).toBe('scuolabus-cifrato');
  expect(env.versione).toBe(2);
  expect(encText).not.toContain(firstName);

  // riapertura: chiede la password, quella sbagliata non apre
  await page.reload({ waitUntil: 'networkidle' });
  await page.setInputFiles('#scenario-input', encPath);
  await expect(page.getByText('Scenario protetto da password')).toBeVisible();
  await page.fill('#scenario-open-password', 'sbagliata');
  await page.getByRole('button', { name: 'Apri scenario' }).click();
  await expect(page.getByText(/password sbagliata/)).toBeVisible();
  // la stessa password, con uno spazio in testa (o in coda), apre il file
  await page.fill('#scenario-open-password', ' passera-2026 ');
  await page.getByRole('button', { name: 'Apri scenario' }).click();
  await acceptScenarioCoords(page);
  await expect(page.getByText('Scenario caricato')).toBeVisible();
  await page.getByRole('button', { name: 'Passo 2 di 4: Indirizzi' }).click();
  await expect(page.getByText('40/40 indirizzi pronti')).toBeVisible();
  expect(errs).toEqual([]);
});
