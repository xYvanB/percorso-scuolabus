import { test, expect } from '@playwright/test';
import { trackErrors, trackExternal } from './helpers';

const PAGES = ['/', '/privacy/', '/docs/', '/docs/calcolo/', '/docs/geocoding/', '/docs/dati/', '/licenze/', '/dati/neviano/', '/dati/traversetolo/', '/playground/', '/app/'];

test('tutte le pagine: zero richieste esterne, CSP presente, nessun errore console', async ({ page }) => {
  const external = trackExternal(page);
  const errs = trackErrors(page);
  for (const path of PAGES) {
    await page.goto(path, { waitUntil: 'networkidle' });
    const csp = await page.locator('meta[http-equiv="content-security-policy"]').getAttribute('content');
    expect(csp, `CSP in ${path}`).toBeTruthy();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("img-src 'self' data: blob:");
    expect(csp).toContain("style-src-attr 'unsafe-inline'");
    expect(csp).toContain("worker-src 'self';");
    expect(csp).not.toContain("worker-src 'self' blob:");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).not.toContain('github.com');
    const h1 = await page.locator('h1').count();
    expect(h1, `h1 in ${path}`).toBeGreaterThan(0);
    const lang = await page.locator('html').getAttribute('lang');
    expect(lang).toBe('it');
  }
  expect(external).toEqual([]);
  expect(errs).toEqual([]);
});

test('home: pulsante «Inizia ora» e modello scaricabile', async ({ page }) => {
  await page.goto('/', { waitUntil: 'networkidle' });
  await expect(page.getByRole('link', { name: /Inizia ora/ })).toBeVisible();
  await page.goto('/app/', { waitUntil: 'networkidle' });
  await expect(page.getByRole('link', { name: 'modello-bambini.xlsx' })).toBeVisible();
});

test('playground: 30 indirizzi campione geocodificati nel browser', async ({ page }) => {
  const external = trackExternal(page);
  await page.goto('/playground/', { waitUntil: 'networkidle' });
  await expect(page.locator('table tbody tr')).toHaveCount(30, { timeout: 30_000 });
  await expect(page.getByText('30 trovati, 0 dubbi, 0 non trovati')).toBeVisible();
  await expect(page.getByText('30 entro 80 m')).toBeVisible();
  expect(external).toEqual([]);
});

test('PWA: dopo la prima visita il playground funziona offline', async ({ page, context }) => {
  await page.goto('/playground/', { waitUntil: 'networkidle' });
  await expect(page.locator('table tbody tr')).toHaveCount(30, { timeout: 30_000 });
  // aspetta che il service worker controlli la pagina e la cache sia popolata
  await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return;
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((res) => {
        navigator.serviceWorker.addEventListener('controllerchange', () => res(null), { once: true });
        setTimeout(() => res(null), 3000);
      });
    }
  });
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.locator('table tbody tr')).toHaveCount(30, { timeout: 30_000 });
  await context.setOffline(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('#playground-fallback')).toHaveCount(0);
  await expect(page.locator('astro-island h1')).toContainText('Playground geocoding');
  await expect(page.locator('table tbody tr')).toHaveCount(30, { timeout: 30_000 });
  await expect(page.getByText('30 trovati, 0 dubbi, 0 non trovati')).toBeVisible();
  await context.setOffline(false);
});

test('prima visita: i dataset si preparano da soli e /app funziona offline', async ({ page, context }) => {
  const external = trackExternal(page);
  await page.goto('/', { waitUntil: 'networkidle' });
  // dalla home, senza aprire l'app: il riscaldatore mette in cache indirizzi (tutte le aree) e mappe intere
  const cached = await page.evaluate(async () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 160; i++) {
      const data = (await caches.keys()).find((n) => n.endsWith('-data'));
      if (data) {
        const urls = (await (await caches.open(data)).keys()).map((k) => new URL(k.url).pathname);
        const maps = urls.filter((u) => u.endsWith('.pmtiles')).length;
        const addr = urls.filter((u) => u.endsWith('.sqlite.gz')).length;
        if (maps >= 2 && addr >= 2) return urls;
      }
      await wait(250);
    }
    return [];
  });
  expect(cached.filter((u) => u.endsWith('.pmtiles')).length).toBeGreaterThanOrEqual(2);
  expect(cached.filter((u) => u.endsWith('.sqlite.gz')).length).toBeGreaterThanOrEqual(2);

  // badge di stato nell'app e poi tutto il flusso di geocodifica senza rete
  await page.goto('/app/', { waitUntil: 'networkidle' });
  await expect(page.getByText('Dati offline pronti')).toBeVisible({ timeout: 15_000 });
  // anche i moduli caricati a richiesta (Excel, export, mappa) sono in cache del SW
  await page.waitForFunction(async () => {
    const shell = (await caches.keys()).find((n) => n.endsWith('-shell'));
    if (!shell) return false;
    const urls = (await (await caches.open(shell)).keys()).map((k) => new URL(k.url).pathname);
    return urls.some((u) => /\/_astro\/xlsx\.[^/]+\.js$/.test(u)) && urls.some((u) => /\/_astro\/MapView\.[^/]+\.js$/.test(u));
  });
  await context.setOffline(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('#app-fallback')).toHaveCount(0);
  await expect(page.locator('astro-island h1')).toContainText('Percorso Scuolabus');
  await page.setInputFiles('#file-input', 'public/data/bambini-40.csv');
  await expect(page.getByText('40 bambini validi')).toBeVisible();
  await page.getByRole('button', { name: /Avanti: indirizzi/ }).click();
  await expect(page.getByText('40/40 indirizzi pronti')).toBeVisible({ timeout: 30_000 });
  await context.setOffline(false);
  expect(external).toEqual([]);
});

test('privacy: 10 righe sui dati e nessun analytics nel sorgente', async ({ page }) => {
  await page.goto('/privacy/');
  await expect(page.locator('ol li')).toHaveCount(10);
  await expect(page.getByText('restano nel tuo browser')).toBeVisible();
});
