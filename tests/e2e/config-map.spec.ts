import { test, expect } from '@playwright/test';
import { importAndGeocode, trackErrors } from './helpers';

test('fase 3: mappa a destra del form, segnaposto rimessa e scorrimento ai bordi', async ({ page }) => {
  const errs = trackErrors(page);
  await importAndGeocode(page);
  await page.getByRole('button', { name: /Avanti: scuola e mezzi/ }).click();

  // la mappa sta nella colonna di destra, accanto ai moduli (come nella fase 2)
  const mapCard = page.locator('.config-layout .geo-map-card');
  await expect(mapCard).toBeVisible();
  const school = page.locator('.config-col > .card').first();
  const sb = (await school.boundingBox())!;
  const mb = (await mapCard.boundingBox())!;
  expect(mb.x).toBeGreaterThan(sb.x + sb.width - 1);

  // «Rimessa sulla mappa» attiva il segnaposto e la mappa è già a vista (nessuno scroll necessario)
  await page.getByRole('button', { name: 'Rimessa sulla mappa' }).first().click();
  const pick = page.locator('.map-marker-pick');
  await expect(pick).toBeVisible();
  await expect(page.locator('.config-layout .map-card .alert-warning')).toContainText('rimessa');

  const lon = page.locator('#v-depot-lon-0');
  const lat = page.locator('#v-depot-lat-0');
  const lonBefore = Number(await lon.inputValue());
  await expect.poll(async () => Number(await lon.inputValue())).toBe(lonBefore);

  // trascina il segnaposto fino al bordo sinistro e tienilo lì: la mappa deve scorrere da sola
  const mapBox = (await page.locator('.config-layout .map-view').boundingBox())!;
  const pb = (await pick.boundingBox())!;
  const sx = pb.x + pb.width / 2;
  const sy = pb.y + pb.height / 2;
  const ex = mapBox.x + 12;
  const ey = mapBox.y + mapBox.height / 2;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) {
    await page.mouse.move(sx + ((ex - sx) * i) / 8, sy + ((ey - sy) * i) / 8);
    await page.waitForTimeout(30);
  }
  await page.waitForTimeout(700);
  await page.mouse.up();

  // la mappa è scorsa verso ovest → la rimessa ha una longitudine più piccola
  await expect.poll(async () => Number(await lon.inputValue()), { timeout: 5000 }).toBeLessThan(lonBefore - 0.001);
  expect(Number(await lat.inputValue())).toBeGreaterThan(40);
  expect(errs).toEqual([]);
});
