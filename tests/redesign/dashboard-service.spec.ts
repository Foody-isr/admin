import { expect, test, type Page } from '@playwright/test';
import { createDashboardFixture } from './dashboard-fixture.mjs';

const referenceDate = new Date('2026-10-08T12:00:00Z');
async function install(page: Page, options: { empty?: boolean; permissions?: string[]; locale?: string; theme?: string } = {}) {
  const fixture = createDashboardFixture({ ...options, referenceDate });
  const requests: URL[] = [];
  await page.clock.install({ time: referenceDate });
  await page.addInitScript(({ locale, theme }) => {
    localStorage.setItem('foody_restaurant_portal_session', 'fp1p.e30.fixture.00');
    localStorage.setItem('foody_restaurant_user', JSON.stringify({ id: 1, full_name: 'Équipe démo', role: 'owner', email: 'demo@foody.test' }));
    localStorage.setItem('foody_restaurant_ids', '[1]');
    localStorage.setItem('foody-admin-locale', locale);
    localStorage.setItem('foody_admin_theme', theme);
  }, { locale: options.locale ?? 'fr', theme: options.theme ?? 'light' });
  await page.route('**/api/v1/**', async route => {
    const request = route.request();
    requests.push(new URL(request.url()));
    const result = fixture.response(request.url(), request.method(), request.postDataJSON() ?? {}, Number(request.headers()['x-restaurant-id']) || 1);
    await route.fulfill({ status: 'status' in result ? result.status ?? 200 : 200, json: result.json ?? {} });
  });
  await page.route('**/*', route => ['localhost', '127.0.0.1'].includes(new URL(route.request().url()).hostname) ? route.fallback() : route.abort());
  return { fixture, requests };
}

async function open(page: Page) {
  await page.goto('/1/dashboard');
  await expect(page.locator('.dashboard-home')).toHaveAttribute('aria-busy', 'false');
}

test('personal Friday dashboard explains the history, capacity and comparison', async ({ page }) => {
  await install(page);
  const definition = {
    name: 'Séries du vendredi', period: 'current', series_day: 'fri', comparison: 'previous', compare: 4, threshold: 80,
    tiles: [{ metric: 'revenue', format: 'kpi' }, { metric: 'capacity', format: 'gauge', wide: true }],
  };
  await page.route('**/demo-stock.svg', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="18" fill="brown"/></svg>',
  }));
  const keys = ['2026-10-02', '2026-09-25', '2026-09-18', '2026-09-11'];
  await page.route('**/api/v1/ai/conversations/dashboards**', async route => {
    const request = route.request();
    if (request.method() === 'GET') {
      return route.fulfill({ json: { dashboards: [{ id: 'fridays', revision: 1, definition }] } });
    }
    const { comparison } = request.postDataJSON();
    const average = comparison === 'average';
    return route.fulfill({ json: {
      currency: 'ILS', series: '2026-10-09',
      tiles: [
        { metric: 'revenue', unit: 'money', points: [{ value: 120, label: '2026-10-09' }],
          delta: average ? 50 : 20, reference: { mode: comparison, value: average ? 80 : 100, keys: average ? keys : keys.slice(0, 1) } },
        { metric: 'capacity', unit: 'percent', points: [
          { label: 'Halotes', image_url: 'http://localhost:3103/demo-stock.svg', value: 86.957, secondary: 20, capacity: 23, stock_state: 'low' },
          { label: 'Haraymé', value: 92.857, secondary: 13, capacity: 14, stock_state: 'sold_out' },
        ] },
      ],
    } });
  });
  await open(page);
  await page.getByRole('combobox', { name: 'Tableaux de bord' }).selectOption('fridays');
  await expect(page.getByText('20 sur 23 réservés')).toBeVisible();
  const photo = page.getByRole('row').filter({ hasText: 'Halotes' }).locator('img');
  await expect(photo).toBeVisible();
  await expect.poll(() => photo.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByRole('row').filter({ hasText: 'Haraymé' }).locator('img')).toHaveCount(0);
  await expect(page.getByText('87 %', { exact: true })).toBeVisible();
  await expect(page.getByText('Stock faible', { exact: true })).toBeVisible();
  await expect(page.getByText('Épuisé', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Personnaliser', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Jour de série' })).toHaveValue('fri');
  await page.getByRole('button', { name: 'En savoir plus · Seuil de capacité' }).click();
  await expect(page.getByRole('dialog')).toContainText('aucune notification');
  await page.keyboard.press('Escape');
  await page.getByRole('combobox', { name: 'Comparer à' }).selectOption('average');
  await expect(page.getByRole('combobox', { name: 'Séries précédentes' })).toHaveValue('4');
  await page.getByRole('button', { name: /Moyenne de 4 séries/ }).click();
  await expect(page.getByRole('dialog')).toContainText('11 sept. 2026');
  await expect(page.getByRole('dialog')).toContainText('2 oct. 2026');
  await expect(page.getByRole('dialog')).toContainText('50 %');
});

test('preorder home uses service totals and creation-day intake without a daily empty chart', async ({ page }, info) => {
  const { requests } = await install(page);
  await open(page);
  await expect(page.getByText('Services prévus : vendredi 9 octobre')).toBeVisible();
  await expect(page.locator('.dashboard-operation-metrics')).toHaveCount(0);
  await expect(page.locator('.dashboard-metrics > div').first()).toContainText('14');
  await expect(page.locator('.dashboard-revenue strong')).toContainText('9');
  await expect(page.locator('.dashboard-chart-bar')).toHaveCount(3);
  await expect(page.locator('.dashboard-change')).toHaveCount(0);
  await expect(page.locator('.dashboard-volume, .dashboard-prompt, .dashboard-money')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Plan de production', exact: true })).toHaveAttribute('href', '/1/orders/production?date=2026-10-09&series_key=2026-10-09');
  await expect(page.locator('.dashboard-attention').getByRole('link')).toHaveAttribute('href', '/1/orders/all?view=payment_attention&from=2026-10-08&to=2026-10-08&date_field=created&scope=live');
  const orderRequests = requests.filter(url => url.pathname === '/api/v1/orders');
  expect(orderRequests.length).toBeGreaterThanOrEqual(4);
  const recent = orderRequests.filter(url => url.searchParams.get('sort_by') === 'created_at').at(-1)!;
  expect(recent.searchParams.get('series_key')).toBe('2026-10-09');
  expect(recent.searchParams.get('date_field')).toBe('serie');
  expect(recent.searchParams.get('restaurant_id')).toBe('1');
  const payments = orderRequests.filter(url => url.searchParams.has('payment_status')).at(-1)!;
  expect(payments.searchParams.has('from')).toBe(false);
  expect(payments.searchParams.has('series_key')).toBe(false);
  expect(requests.some(url => url.pathname === '/api/v1/analytics/comparison')).toBe(false);
  await page.screenshot({ path: info.outputPath('dashboard-service-fr.png'), fullPage: true });
});

test('switching to order date changes the historical view and saves only by explicit choice', async ({ page }) => {
  const { requests } = await install(page);
  await open(page);
  await page.locator('.dashboard-header').getByRole('button', { name: /Série/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Date de commande', exact: true }).click();
  await page.getByRole('button', { name: "Aujourd'hui", exact: true }).click();
  await expect(page.locator('.dashboard-volume')).toBeVisible();
  await expect(page.locator('.dashboard-metrics > div').first()).toContainText('0');
  await expect(page.locator('.dashboard-revenue strong')).toContainText('0,00');
  await expect(page.locator('.dashboard-attention')).toContainText('1 paiement demande votre attention.');
  const current = requests.filter(url => url.pathname === '/api/v1/orders' && url.searchParams.get('sort_by') === 'created_at').at(-1)!;
  expect(current.searchParams.get('from')).toBe('2026-10-08');
  expect(current.searchParams.has('date_field')).toBe(false);
  await page.reload();
  await expect(page.locator('.dashboard-header p')).toContainText('vendredi 9 octobre');
  await page.locator('.dashboard-header').getByRole('button', { name: /Série/ }).click();
  await page.getByRole('button', { name: 'Personnaliser', exact: true }).click();
  const preferences = page.getByRole('dialog', { name: 'Personnaliser les filtres de date' });
  await preferences.getByRole('combobox', { name: 'Filtre par défaut sur cette page' }).selectOption('created');
  await preferences.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(preferences).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.dashboard-volume')).toBeVisible();
  await expect(page.locator('.dashboard-header p')).toContainText('Commandes passées');
});

test('a previous service is usable while the current one stays the default on reload', async ({ page }) => {
  await install(page); await open(page);
  await page.locator('.dashboard-header').getByRole('button', { name: /Série/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Séries précédentes', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: /Série du 2 oct/ }).click();
  await expect(page.locator('.dashboard-metrics > div').first()).toContainText('16');
  await expect(page.locator('.dashboard-header p')).toContainText('vendredi 2 octobre');
  await expect(page.locator('.dashboard-home')).not.toContainText('N/A');
  await page.reload();
  await expect(page.locator('.dashboard-header p')).toContainText('vendredi 9 octobre');
});

test('failed operational reads show an unavailable notice, and retry restores the action', async ({ page }) => {
  await install(page);
  let fail = true;
  await page.route('**/api/v1/orders?**', route => fail ? route.fulfill({ status: 503, json: { error: 'Synthetic outage' } }) : route.fallback());
  await open(page);
  await expect(page.locator('.dashboard-attention').getByRole('link')).toHaveCount(0);
  await expect(page.getByText('Le statut des commandes en direct est momentanément indisponible.')).toBeVisible();
  fail = false;
  await page.getByRole('button', { name: 'Réessayer', exact: true }).click();
  await expect(page.locator('.dashboard-attention')).toContainText('1 paiement demande votre attention.');
  await expect(page.locator('.dashboard-attention').getByRole('link')).toBeVisible();
});

test('roles without order access never fetch customer orders or show operational shortcuts', async ({ page }) => {
  const { requests } = await install(page, { permissions: ['menu.edit'] }); await open(page);
  await expect(page.locator('.dashboard-operations, .dashboard-recent')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Plan de production', exact: true })).toHaveCount(0);
  expect(requests.some(url => url.pathname === '/api/v1/orders')).toBe(false);
});

test('empty service has zero totals without invented comparisons', async ({ page }) => {
  await install(page, { empty: true }); await open(page);
  await expect(page.locator('.dashboard-metrics > div').first()).toContainText('0');
  await expect(page.locator('.dashboard-change, .dashboard-chart-bar')).toHaveCount(0);
  await expect(page.locator('.dashboard-operations')).toHaveCount(0);
});

test('a populated service only shows the notice while an action is pending', async ({ page }) => {
  const { fixture } = await install(page);
  fixture.orders.forEach(order => { order.payment_status = 'paid'; });
  await open(page);
  await expect(page.locator('.dashboard-metrics > div').first()).toContainText('14');
  await expect(page.locator('.dashboard-operations')).toHaveCount(0);

  const order = fixture.orders.find(order => order.id === 2213)!;
  order.payment_status = 'unpaid';
  await page.getByRole('button', { name: 'Actualiser', exact: true }).click();
  await expect(page.locator('.dashboard-attention')).toContainText('1 paiement demande votre attention.');
  await expect(page.locator('.dashboard-attention').getByRole('link')).toBeVisible();

  order.payment_status = 'paid';
  await page.getByRole('button', { name: 'Actualiser', exact: true }).click();
  await expect(page.locator('.dashboard-home')).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('.dashboard-operations')).toHaveCount(0);
});

test('payment shortcut includes an unpaid preorder before acceptance', async ({ page }) => {
  const { fixture, requests } = await install(page);
  fixture.orders.find(order => order.id === 2213)!.status = 'scheduled';
  await open(page);
  await page.locator('.dashboard-attention').getByRole('link').click();
  await expect(page).toHaveURL(/view=payment_attention.*date_field=created.*scope=live/);
  await expect.poll(() => requests.filter(url => url.pathname === '/api/v1/orders' && url.searchParams.get('payment_status') === 'unpaid,pending,partially_paid').at(-1)?.searchParams.get('status')).toContain('scheduled');
});

for (const variant of [
  { name: 'fr-mobile', locale: 'fr', theme: 'light', width: 375 },
  { name: 'fr-small-tablet', locale: 'fr', theme: 'light', width: 640 },
  { name: 'fr-desktop', locale: 'fr', theme: 'light', width: 1440 },
  { name: 'he-small-tablet', locale: 'he', theme: 'light', width: 640 },
  { name: 'he-dark', locale: 'he', theme: 'dark', width: 1440 },
  { name: 'en-tablet', locale: 'en', theme: 'light', width: 768 },
]) test(`service dashboard fits ${variant.name}`, async ({ page }, info) => {
  await page.setViewportSize({ width: variant.width, height: 1000 });
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await install(page, variant); await open(page);
  await expect(page.locator('.dashboard-chart-bar')).toHaveCount(3);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
  await page.screenshot({ path: info.outputPath(`${variant.name}.png`), fullPage: true });
  const trigger = page.locator('.dashboard-header button[aria-haspopup="dialog"]');
  await trigger.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { pressed: true }).last()).toBeVisible();
  const bounds = await dialog.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(variant.width);
  expect(bounds!.y).toBeGreaterThanOrEqual(0);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(1000);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`${variant.name}-dates.png`), fullPage: true });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
});

test('Square-style tooltip shows the dated metric on hover and keyboard focus', async ({ page }, info) => {
  await install(page); await open(page);
  const bar = page.locator('.dashboard-chart-bar').first();
  const tooltip = page.locator('.dashboard-chart-tooltip');
  await expect(page.locator('.dashboard-chart-current').last()).toHaveCSS('background-color', 'rgb(204, 225, 255)');
  await bar.hover();
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveCSS('background-color', 'rgb(26, 26, 26)');
  await expect(tooltip.locator(':scope > .dashboard-tooltip-period')).toHaveCount(1);
  await expect(tooltip).toContainText('5 oct. 2026');
  await expect(tooltip.locator(':scope > .dashboard-tooltip-period strong')).toHaveText('Ventes brutes');
  await expect(tooltip.locator(':scope > .dashboard-tooltip-period span')).toContainText('1');
  await page.screenshot({ path: info.outputPath('dashboard-blue-tooltip.png'), fullPage: true });
  await page.mouse.move(0, 0);
  await bar.focus();
  await expect(tooltip).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tooltip).toHaveCount(0);
});

test('comparison tooltip separates the actual dates and values of both periods', async ({ page }) => {
  await install(page); await open(page);
  await page.locator('.dashboard-header').getByRole('button', { name: /Série/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Date de commande', exact: true }).click();
  await page.getByRole('button', { name: '7 derniers jours', exact: true }).click();
  const bar = page.locator('.dashboard-performance .dashboard-chart-bar').first();
  const tooltip = page.locator('.dashboard-chart-tooltip');
  await expect(page.locator('.dashboard-performance .dashboard-chart-previous').last()).toHaveCSS('background-color', 'rgb(204, 225, 255)');
  await expect(page.locator('.dashboard-performance .dashboard-chart-previous').last()).toHaveCSS('opacity', '0.5');
  await bar.hover();
  await expect(tooltip).toBeVisible();
  const periods = tooltip.locator(':scope > .dashboard-tooltip-period');
  await expect(periods).toHaveCount(2);
  await expect(periods.nth(0)).toContainText('5 oct. 2026');
  await expect(periods.nth(1)).toContainText('28 sept. 2026');
  await expect(periods.nth(0).locator('span')).toHaveText(/1\s*360,00\s*₪/);
  await expect(periods.nth(1).locator('span')).toHaveText(/1\s*280,00\s*₪/);
});

test.describe('touch chart', () => {
  test.use({ hasTouch: true });
  test('tooltip opens on tap, stays inside the viewport and closes on a second tap', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await install(page); await open(page);
    const bar = page.locator('.dashboard-chart-bar').last();
    const tooltip = page.locator('.dashboard-chart-tooltip');
    await bar.tap();
    await expect(tooltip).toBeVisible();
    const bounds = await tooltip.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(375);
    await bar.tap();
    await expect(tooltip).toHaveCount(0);
  });
});
