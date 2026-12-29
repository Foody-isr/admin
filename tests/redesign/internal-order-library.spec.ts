import { test, expect, type Page } from '@playwright/test';
import { createFixture } from './fixtures.mjs';

const [currentDay, nextDay, unpublishedDay] = ['2026-11-27', '2026-12-04', '2026-12-11'];
const secondPickup = '2026-12-05';

async function install(page: Page, { locale = 'fr', noMenus = false, restaurantId = 1, rotating = false } = {}) {
  const fixture = createFixture();
  const base = fixture.items[0];
  const oldItem = { ...base, id: 105, name: 'Article ancienne série' };
  const nextItem = { ...base, id: 106, name: 'Article prochaine série' };
  const sharedItem = { ...base, id: 107, name: 'Article suivi par série' };
  const libraryItems = [
    ...fixture.items,
    { ...base, id: 101, name: 'Article hors carte', price: 19, option_sets: [], modifiers: [] },
    { ...base, id: 102, name: 'Article désactivé', is_active: false },
    { ...base, id: 103, name: 'Article épuisé', availability_state: 'sold_out' },
    { ...base, id: 104, name: 'Article personnalisable', option_sets: [{ id: 10, name: 'Format', options: [
      { id: 41, name: 'Petit format', price: 25, is_active: true },
      { id: 42, name: 'Grand format', price: 40, is_active: true },
    ] }], modifiers: [{ id: 51, name: 'Supplément démo', is_active: true, price_delta: 3 }] },
    ...(rotating ? [oldItem, nextItem, sharedItem] : []),
  ];
  const menu = { ...fixture.menus[0], is_weekly_rotating: rotating, publication_enabled: rotating, groups: [
    { id: 1, name: 'Groupe principal', items: rotating ? [base, oldItem, nextItem, sharedItem] : [base] },
    { id: 2, name: 'Autre groupe', items: [base] },
  ] };
  const catalogRequests: { restaurant: string | undefined; query: string | null; date: string | null }[] = [];
  const seriesRequests: { restaurant: string | undefined; date: string | null }[] = [];
  const control = { nextGate: null as Promise<void> | null, nextResponseDate: nextDay, remaining: 2, wrongLibraryDate: false };
  function mealItems(date: string | null) {
    const remaining = date === nextDay ? control.remaining : 0;
    const side = { ...base, id: 111, name: 'Accompagnement démo', stock_mode: 'count', stock_quantity: remaining,
      availability_state: remaining ? 'low' : 'sold_out' };
    const meal = { ...base, id: 110, name: 'Formule démo', item_type: 'combo', availability_state: side.availability_state,
      combo_steps: [{ id: 300, name: 'Accompagnement', source_type: 'explicit', min_picks: 1, max_picks: 1,
        items: [{ menu_item_id: side.id, menu_item: side, price_delta: 0 }] }] };
    return [meal, side];
  }
  const orders: Record<string, unknown>[] = [];
  await page.addInitScript(({ locale, restaurantId }) => {
    localStorage.setItem('foody_restaurant_portal_session', 'fp1p.e30.fixture.00');
    localStorage.setItem('foody_restaurant_user', JSON.stringify({ id: 1, full_name: 'Équipe démo', role: 'owner' }));
    localStorage.setItem('foody_restaurant_ids', JSON.stringify([restaurantId]));
    localStorage.setItem('foody-admin-locale', locale);
  }, { locale, restaurantId });
  await page.route('**/*', route => ['localhost', '127.0.0.1'].includes(new URL(route.request().url()).hostname) ? route.fallback() : route.abort());
  await page.route('**/api/v1/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/\/$/, '');
    if (path === '/api/v1/menu/items') {
      const date = url.searchParams.get('serie_date');
      catalogRequests.push({ restaurant: request.headers()['x-restaurant-id'], query: url.searchParams.get('restaurant_id'), date });
      return route.fulfill({ json: {
        serie_date: control.wrongLibraryDate ? currentDay : date,
        items: rotating ? [...libraryItems, ...mealItems(date)] : libraryItems,
      } });
    }
    if (path === '/api/v1/menu') {
      const date = url.searchParams.get('serie_date');
      if (!rotating || !date) return route.fulfill({ json: { menus: noMenus ? [] : [menu] } });
      seriesRequests.push({ restaurant: request.headers()['x-restaurant-id'], date });
      if (date === nextDay && control.nextGate) await control.nextGate;
      const items = date === currentDay ? [base, { ...sharedItem, availability_state: 'sold_out' }]
        : date === nextDay ? [nextItem, { ...sharedItem, availability_state: 'available' }, mealItems(date)[0]] : [];
      return route.fulfill({ json: {
        serie_date: date === nextDay ? control.nextResponseDate : date,
        menus: [{ ...menu, groups: items.length ? [{ ...menu.groups[0], items }] : [] }],
      } });
    }
    if (path.endsWith('/staff-batch-fulfillment-config')) return route.fulfill({ json: {
      enabled: rotating,
      upcoming_cycles: rotating ? [currentDay, nextDay, unpublishedDay].map((date, index) => ({
        ordering_closed: index === 0,
        series_key: date,
        fulfillment_days: [
          { date, day_name: 'Friday', pickup_window: { start: '10:00', end: '14:00' } },
          ...(date === nextDay ? [{ date: secondPickup, day_name: 'Saturday', pickup_window: { start: '10:00', end: '12:00' } }] : []),
        ],
      })) : [],
    } });
    if (path === '/api/v1/orders' && request.method() === 'POST') {
      orders.push(request.postDataJSON());
      return route.fulfill({ json: { order: { id: 999 } } });
    }
    const result = fixture.response(request.url(), request.method(), request.postDataJSON() ?? {}, restaurantId);
    return route.fulfill({ status: result.status ?? 200, json: result.json ?? {} });
  });
  return { fixture, catalogRequests, orders, seriesRequests, control };
}

const library = (page: Page) => page.getByRole('button', { name: 'Librairie d’articles', exact: true });
const ticket = (page: Page) => page.getByRole('complementary', { name: 'Articles de la commande', exact: true });

async function orderTwoCombos(page: Page) {
  const state = await install(page, { rotating: true });
  await page.goto('/1/orders/new');
  const selector = page.getByRole('combobox', { name: 'Choisir une série' });
  await selector.selectOption('1');
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: /Formule démo/ }).click();
    const modal = page.getByRole('dialog');
    await modal.getByRole('button', { name: 'Accompagnement démo', exact: true }).click();
    await modal.getByRole('button', { name: /^Ajouter à la commande/ }).click();
  }
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('foody.orders.draft.1:staff:1') ?? '{}').lines?.length)).toBe(2);
  await page.reload();
  await expect(ticket(page).getByText('Formule démo', { exact: true })).toHaveCount(2);
  const proceed = ticket(page).getByRole('button', { name: 'Continuer', exact: true });
  return { state, selector, proceed };
}

test('two internal combos keep the selected limited stock after reload and submit for that series', async ({ page }) => {
  const { state, selector, proceed } = await orderTwoCombos(page);
  await expect(proceed).toBeEnabled();
  await expect(selector).toHaveValue('1');
  expect(state.catalogRequests.at(-1)).toEqual({ restaurant: '1', query: '1', date: nextDay });
  await proceed.click();
  const dialog = page.getByRole('region', { name: 'Finaliser la commande', exact: true });
  await expect(dialog.locator('#checkout-scheduledFor')).toHaveValue(nextDay);
  await dialog.getByRole('combobox', { name: 'Nom du client', exact: true }).fill('Client démo');
  await dialog.getByRole('combobox', { name: 'Numéro de téléphone', exact: true }).fill('0500000000');
  await dialog.getByRole('button', { name: 'Continuer', exact: true }).click();
  await dialog.getByRole('radio', { name: 'Payer plus tard', exact: true }).check();
  await dialog.getByRole('group', { name: 'Ajouter au plan de production', exact: true }).getByRole('radio', { name: 'Non', exact: true }).check();
  await dialog.getByRole('button', { name: /^Créer la commande/ }).click();
  await expect.poll(() => state.orders.length).toBe(1);
  expect(state.orders[0]).toMatchObject({ scheduled_for: nextDay, fulfillment_series_key: nextDay });
  expect(state.orders[0].combos).toEqual(Array(2).fill({
    combo_item_id: 110, source_menu_id: 1, selections: [{ step_id: 300, menu_item_id: 111, quantity: 1 }],
  }));
});

test('the second pickup day keeps its series when returning to items and reloading', async ({ page }) => {
  const { state, selector, proceed } = await orderTwoCombos(page);
  await proceed.click();
  const dialog = page.getByRole('region', { name: 'Finaliser la commande', exact: true });
  await dialog.locator('#checkout-scheduledFor').selectOption(secondPickup);
  await dialog.getByRole('button', { name: 'Retour aux articles', exact: true }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('foody.orders.draft.1:staff:1') ?? '{}').fulfillment?.scheduledFor)).toBe(secondPickup);
  await page.reload();
  await expect(selector).toHaveValue('1');
  await expect(proceed).toBeEnabled();
  expect(state.catalogRequests.at(-1)?.date).toBe(nextDay);
  await proceed.click();
  await expect(dialog.locator('#checkout-scheduledFor')).toHaveValue(secondPickup);
});

test('the ticket checks the new series on each change and names a sold-out component after reload', async ({ page }) => {
  const { state, selector, proceed } = await orderTwoCombos(page);
  const soldOut = ticket(page).getByText("Accompagnement démo n'est plus disponible", { exact: true });
  await selector.selectOption('0');
  await expect(soldOut).toHaveCount(2);
  await expect(proceed).toBeDisabled();
  await selector.selectOption('1');
  await expect(proceed).toBeEnabled();
  await expect(soldOut).toHaveCount(0);
  await library(page).click();
  await expect(selector).toHaveValue('1');
  await expect(page.getByRole('button', { name: /^Accompagnement démo/ })).toBeEnabled();
  state.control.remaining = 0;
  await page.reload();
  await expect(selector).toHaveValue('1');
  await expect(soldOut).toHaveCount(2);
  await expect(proceed).toBeDisabled();
  expect(state.orders).toHaveLength(0);
});

test('a mismatched library response cannot validate the basket with another series stock', async ({ page }) => {
  const { state, selector, proceed } = await orderTwoCombos(page);
  await selector.selectOption('0');
  await expect(ticket(page).getByText('Vérifiez les lignes signalées')).toBeVisible();
  state.control.wrongLibraryDate = true;
  await selector.selectOption('1');
  const retry = page.getByRole('button', { name: 'Réessayer', exact: true });
  await expect(retry).toBeVisible();
  await expect(proceed).toBeDisabled();
  state.control.wrongLibraryDate = false;
  await retry.click();
  await expect(proceed).toBeEnabled();
});

test('on a tablet a limited item from the library uses the selected series after reload', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  const state = await install(page, { rotating: true });
  await page.goto('/1/orders/new');
  await library(page).click();
  const item = page.getByRole('button', { name: /^Accompagnement démo/ });
  await expect(item).toBeDisabled();
  const selector = page.getByRole('combobox', { name: 'Choisir une série' });
  await selector.selectOption('1');
  await item.click();
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('foody.orders.draft.1:staff:1') ?? '{}').lines?.length)).toBe(1);
  await page.reload();
  await expect(selector).toHaveValue('1');
  const openTicket = page.getByRole('button', { name: 'Articles de la commande · 1', exact: true });
  await openTicket.click();
  const proceed = ticket(page).getByRole('button', { name: 'Continuer', exact: true });
  await expect(proceed).toBeEnabled();
  state.control.remaining = 0;
  await page.reload();
  await openTicket.click();
  await expect(ticket(page).getByText('plus disponible', { exact: true })).toBeVisible();
  await expect(proceed).toBeDisabled();
  expect(state.orders).toHaveLength(0);
});

test('library adds off-menu items alongside carte items and submits the existing order payload', async ({ page }) => {
  const state = await install(page);
  await page.goto('/1/orders/new');
  await expect(page.getByRole('button', { name: /^Article hors carte/ })).toHaveCount(0);
  await page.getByRole('button', { name: /^Salade méditerranéenne/ }).first().click();
  await page.getByRole('button', { name: 'Groupe principal', exact: true }).click();
  await library(page).click();
  await expect(page.getByRole('button', { name: /Salade méditerranéenne/ })).toHaveCount(1);
  await page.getByRole('button', { name: /^Article hors carte/ }).click();
  await expect(ticket(page)).toContainText('Article hors carte');
  await expect(ticket(page)).toContainText('Salade méditerranéenne');
  await page.getByRole('button', { name: 'Carte du jour', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Autre groupe', exact: true })).toBeVisible();
  await expect(ticket(page)).toContainText('Article hors carte');
  await ticket(page).getByRole('button', { name: 'Continuer', exact: true }).click();
  const dialog = page.getByRole('region', { name: 'Finaliser la commande', exact: true });
  await dialog.getByRole('combobox', { name: 'Nom du client', exact: true }).fill('Client démo');
  await dialog.getByRole('combobox', { name: 'Numéro de téléphone', exact: true }).fill('0500000000');
  await dialog.getByRole('button', { name: 'Continuer', exact: true }).click();
  await dialog.getByRole('radio', { name: 'Payer plus tard', exact: true }).check();
  await dialog.getByRole('group', { name: 'Ajouter au plan de production', exact: true }).getByRole('radio', { name: 'Non', exact: true }).check();
  await dialog.getByRole('button', { name: /^Créer la commande/ }).click();
  await expect.poll(() => state.orders.length).toBe(1);
  expect(state.orders[0].items).toEqual([
    { menu_item_id: 1, quantity: 1, modifiers: [] },
    { menu_item_id: 101, quantity: 1, modifiers: [] },
  ]);
});

test('library searches all active items and keeps sold-out items disabled', async ({ page }) => {
  await install(page);
  await page.goto('/1/orders/new');
  await library(page).click();
  await expect(page.getByRole('button', { name: /^Article désactivé/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Article épuisé/ })).toBeDisabled();
  await page.getByRole('textbox', { name: 'Rechercher des articles...', exact: true }).fill('HORS CARTE');
  await expect(page.getByRole('button', { name: /^Article hors carte/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Salade méditerranéenne/ })).toHaveCount(0);
});

test('library retains absolute variant prices and modifier deltas', async ({ page }) => {
  await install(page);
  await page.goto('/1/orders/new');
  await library(page).click();
  await page.getByRole('button', { name: /^Article personnalisable/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: /Grand format/ }).check();
  await dialog.getByRole('checkbox', { name: /Supplément démo/ }).check();
  await dialog.getByRole('button', { name: /^Ajouter à la commande/ }).click();
  await expect(ticket(page)).toContainText('Grand format');
  await expect(ticket(page)).toContainText('Supplément démo');
  await expect(ticket(page)).toContainText('43.00');
});

for (const [locale, label] of [['fr', 'Librairie d’articles'], ['he', 'ספריית פריטים'], ['en', 'Article library']]) {
  test(`library works without any menu on mobile in ${locale}`, async ({ page }, info) => {
    const state = await install(page, { locale, noMenus: true, restaurantId: 2 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/2/orders/new');
    await expect(page.getByRole('button', { name: label, exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: /^Article hors carte/ }).click();
    expect(state.catalogRequests.length).toBeGreaterThan(0);
    expect(state.catalogRequests.every(request => request.restaurant === '2' && request.query === '2')).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`library-${locale}.png`) });
  });
}

test('the current staff series shows its published items while the library includes off-series items', async ({ page }) => {
  const state = await install(page, { restaurantId: 2, rotating: true });
  await page.goto('/2/orders/new');
  await expect(page.getByRole('combobox', { name: 'Choisir une série' })).toHaveValue('0');
  await expect(page.getByRole('button', { name: /^Salade méditerranéenne/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Article suivi par série/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: /^Article ancienne série/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Article prochaine série/ })).toHaveCount(0);
  expect(state.seriesRequests).toEqual([{ restaurant: '2', date: currentDay }]);

  await library(page).click();
  await expect(page.getByRole('button', { name: /^Article hors carte/ })).toBeVisible();
  await page.getByRole('button', { name: /^Article ancienne série/ }).click();
  await expect(ticket(page)).toContainText('Article ancienne série');
});

test('switching series ignores an earlier response and leaves an unpublished series empty', async ({ page }) => {
  const state = await install(page, { rotating: true });
  let releaseNext = () => {};
  state.control.nextGate = new Promise<void>((resolve) => { releaseNext = resolve; });
  await page.goto('/1/orders/new');
  await expect(page.getByRole('button', { name: /^Salade méditerranéenne/ })).toBeVisible();
  const selector = page.getByRole('combobox', { name: 'Choisir une série' });
  try {
    await selector.selectOption('1');
    await expect.poll(() => state.seriesRequests.at(-1)?.date).toBe(nextDay);
    await expect(page.getByRole('button', { name: /^Salade méditerranéenne/ })).toHaveCount(0);
    await selector.selectOption('2');
    await expect(page.getByText('Aucun article trouvé', { exact: true })).toBeVisible();
    const nextResponse = page.waitForResponse((response) => new URL(response.url()).searchParams.get('serie_date') === nextDay);
    releaseNext();
    await nextResponse;
    await expect(selector).toHaveValue('2');
    await expect(page.getByRole('button', { name: /^Article prochaine série/ })).toHaveCount(0);
    await expect(page.getByText('Aucun article trouvé', { exact: true })).toBeVisible();

    await selector.selectOption('1');
    await expect(page.getByRole('button', { name: /^Article prochaine série/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Article suivi par série/ })).toBeEnabled();
    await page.getByRole('button', { name: /^Article suivi par série/ }).click();
    await expect(ticket(page)).toContainText('Article suivi par série');
  } finally {
    releaseNext();
  }
});

test('a response for the wrong series is rejected and can be retried', async ({ page }) => {
  const state = await install(page, { rotating: true });
  state.control.nextResponseDate = currentDay;
  await page.goto('/1/orders/new');
  await page.getByRole('combobox', { name: 'Choisir une série' }).selectOption('1');
  await expect(page.getByText('Impossible de charger ces données. Réessayez.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Article prochaine série/ })).toHaveCount(0);
  state.control.nextResponseDate = nextDay;
  await page.getByRole('button', { name: 'Réessayer', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Article prochaine série/ })).toBeVisible();
});
