import { test, expect } from '@playwright/test';
import { createFixture } from './fixtures.mjs';

test('regenerate the kitchen day report before and after recording a supplier lot', async ({
  page,
}) => {
  const fixture = createFixture({ library: true });
  const recordedAt = '2026-12-08T08:00:00Z';
  const lot = {
    id: 7,
    kind: 'receipt',
    product_id: 4,
    name: 'Lait',
    unit: 'l',
    quantity: 5,
    remaining: 5,
    code: 'R-20261208-7',
    supplier: 'Laiterie Démo',
    supplier_lot: '0004-A',
    occurred_at: recordedAt,
    expires_at: '2026-12-12T22:00:00Z',
    label_expiry: '2026-12-12',
    recorded_at: recordedAt,
    recorded_by: 1,
    operator: 'Équipe démo',
    timezone: 'Asia/Jerusalem',
    disposition: 'accepted',
  };
  let saved = false;
  let dailyReads = 0;
  await page.addInitScript(() => {
    localStorage.setItem(
      'foody_restaurant_portal_session',
      'fp1p.e30.fixture.00',
    );
    localStorage.setItem(
      'foody_restaurant_user',
      JSON.stringify({
        id: 1,
        full_name: 'Équipe démo',
        role: 'owner',
        email: 'demo@example.test',
      }),
    );
    localStorage.setItem('foody_restaurant_ids', '[1]');
    localStorage.setItem('foody-admin-locale', 'fr');
  });
  await page.routeWebSocket('**/*', (socket) => socket.close());
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/api/v1/kitchen/traceability/daily') {
      expect(new URL(req.url()).searchParams.get('date')).toBe('2026-12-08');
      dailyReads++;
      return route.fulfill({
        json: {
          day: '2026-12-08',
          root_id: 0,
          site: 'Site démo',
          timezone: lot.timezone,
          generated_at: new Date().toISOString(),
          lots: saved ? [lot] : [],
          uses: [],
        },
      });
    }
    if (path === '/api/v1/stock/items')
      return route.fulfill({
        json: { items: [{ id: 4, name: 'Lait', unit: 'l' }] },
      });
    if (path === '/api/v1/kitchen/traceability/lots' && req.method() === 'POST') {
      expect(req.headers()['x-restaurant-id']).toBe('1');
      expect(req.postDataJSON()).toMatchObject({
        kind: 'receipt',
        product_id: 4,
        supplier: 'Laiterie Démo',
        supplier_lot: '0004-A',
        expires_at: '2026-12-12',
        quantity: 5,
        disposition: 'accepted',
      });
      saved = true;
      return route.fulfill({ json: lot });
    }
    if (path === '/api/v1/kitchen/traceability/lots')
      return route.fulfill({ json: saved ? [lot] : [] });
    if (path === '/api/v1/kitchen/traceability/lots/7/report')
      return route.fulfill({
        json: {
          root_id: 7,
          site: 'Site démo',
          timezone: lot.timezone,
          generated_at: recordedAt,
          lots: [lot],
          uses: [],
        },
      });
    const answer = fixture.response(
      req.url(),
      req.method(),
      req.postDataJSON() ?? {},
      1,
    );
    return route.fulfill({
      status: answer.status ?? 200,
      json: answer.json ?? {},
    });
  });
  await page.goto('/1/kitchen/daily-operations');
  await page.locator('input[type=date]').first().fill('2026-12-08');
  const dailyLink = page.getByRole('link', {
    name: 'Rapport de traçabilité',
    exact: true,
  });
  await expect(dailyLink).toHaveAttribute(
    'href',
    '/1/kitchen/traceability?day=2026-12-08',
  );
  await dailyLink.click();
  const daySheet = page.locator('main .trace-sheet');
  await expect(
    daySheet.getByRole('heading', { name: /Rapport journalier/ }),
  ).toBeVisible();
  await expect(daySheet).not.toContainText('0004-A');
  const readsBeforeReceipt = dailyReads;
  await page
    .getByRole('button', { name: 'Enregistrer une réception', exact: true })
    .click();
  const form = page.locator('form').filter({ has: page.locator('fieldset') });
  await form.getByLabel('Matière première', { exact: true }).selectOption('4');
  await form
    .getByLabel('Date et heure', { exact: true })
    .fill('2026-12-08T10:00');
  await form.getByLabel(/^Quantité/).fill('5');
  await form.getByLabel('Fournisseur', { exact: true }).fill('Laiterie Démo');
  await form
    .getByLabel('Lot imprimé par le fournisseur', { exact: true })
    .fill('0004-A');
  await form
    .getByLabel('Date limite sur l’étiquette', { exact: true })
    .fill('2026-12-12');
  await form
    .getByLabel('Décision à réception', { exact: true })
    .selectOption('accepted');
  await form.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  const sheet = page.locator('main .trace-sheet');
  await expect(sheet).toContainText('R-20261208-7');
  await expect(sheet).toContainText('0004-A');
  await expect(sheet).toContainText('Non renseigné');
  await page
    .getByRole('button', { name: 'Rapport journalier', exact: true })
    .click();
  await expect(
    daySheet.getByRole('heading', { name: /Rapport journalier/ }),
  ).toBeVisible();
  await expect(daySheet).toContainText('0004-A');
  expect(dailyReads).toBeGreaterThan(readsBeforeReceipt);
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('body > .trace-print')).toBeVisible();
});
