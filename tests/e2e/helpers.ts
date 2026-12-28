import { expect, type Page } from '@playwright/test';

/** Raccoglie richieste verso origini esterne (i dataset sono tutti sulla stessa origine). */
export function trackExternal(page: Page): string[] {
  const external: string[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.protocol === 'blob:' || u.protocol === 'data:') return;
    if (u.origin === 'http://localhost:4321') return;
    external.push(r.url());
  });
  return external;
}

export function trackErrors(page: Page): string[] {
  const errs: string[] = [];
  page.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errs.push(`console: ${m.text()}`);
  });
  return errs;
}

/** Flusso: carica il CSV demo, geocodifica tutti gli indirizzi e arriva alla fase Scuola e mezzi. */
export async function importAndGeocode(page: Page, csvPath = 'public/data/bambini-40.csv') {
  await page.goto('/app/', { waitUntil: 'networkidle' });
  await page.setInputFiles('#file-input', csvPath);
  await expect(page.getByText('40 bambini validi')).toBeVisible();
  await page.getByRole('button', { name: /Avanti: indirizzi/ }).click();
  await expect(page.getByText('40/40 indirizzi pronti')).toBeVisible({ timeout: 30_000 });
}

export async function solveFromConfig(page: Page) {
  await page.getByRole('button', { name: 'Calcola percorsi' }).click();
  await expect(page.getByRole('heading', { name: 'Percorsi calcolati' })).toBeVisible();
  await expect(page.getByText(/veicoli usati ·/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('Calcolo in corso')).toHaveCount(0);
}

/** Conferma la modale .italia (dialog nativo) col bottone indicato. */
export async function confirmModal(page: Page, button: string | RegExp = 'Continua') {
  const dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: button }).click();
  await expect(dlg).toHaveCount(0);
}

/** Se aprendo uno scenario compare la modale «Coordinate nello scenario», risponde. */
export async function acceptScenarioCoords(page: Page, save = true) {
  const dlg = page.getByRole('dialog', { name: 'Coordinate nello scenario' });
  await dlg.waitFor({ state: 'visible', timeout: 2000 }).catch(() => {});
  if (await dlg.isVisible()) {
    await dlg.getByRole('button', { name: save ? 'Salva nella cache' : 'No, solo per questo scenario' }).click();
    await expect(dlg).toHaveCount(0);
  }
}
