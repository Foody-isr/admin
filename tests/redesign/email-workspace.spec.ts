import { expect, test, type Page } from '@playwright/test';
import { createFixture } from './fixtures.mjs';

async function openMail(page: Page, options: { owner?: boolean; connected?: boolean; sender?: boolean } = {}) {
  const fixture = createFixture({ empty: false });
  const writes: string[] = [];
  await page.addInitScript(() => {
    localStorage.setItem('foody_restaurant_portal_session', 'fp1p.e30.fixture.00');
    localStorage.setItem(
      'foody_restaurant_user',
      JSON.stringify({ id: 1, full_name: 'Demo', role: 'owner', email: 'owner@example.org' }),
    );
    localStorage.setItem('foody_restaurant_ids', '[1,2]');
    localStorage.setItem('foody-admin-locale', 'fr');
    localStorage.setItem('foody.help.intro.mailTemplates', 'collapsed');
  });
  await page.route('**/*', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api/v1/'))
      return ['localhost', '127.0.0.1'].includes(url.hostname) ? route.continue() : route.abort();
    const path = url.pathname;
    if (path.startsWith('/api/v1/restaurants/2/emails')) {
      expect(request.headers()['x-restaurant-id']).toBe('2');
      if (path.endsWith('/preview'))
        return route.fulfill({
          json: { subject: 'Commande 1428', html: '<div data-block="0">Merci</div>', text: 'Merci' },
        });
      if (request.method() !== 'GET') {
        writes.push(path);
        return route.fulfill({ json: { accepted: true } });
      }
      const event = {
        kind: 'order',
        required: 'items',
        manual: false,
        when: 'Commande confirmée',
        fields: [],
        restaurant: true,
      };
      return route.fulfill({
        json: {
          restaurant: 'Bella Italia',
          locale: 'fr',
          designs: [],
          can_connect: options.owner !== false,
          google: true,
          microsoft: false,
          smtp_hosts: ['mail.example.org'],
          system_available: true,
          sender:
            options.connected === false
              ? undefined
              : { provider: 'google', address: 'restaurant@example.org', name: 'Bella Italia' },
          triggers: [event, { ...event, restaurant: false, kind: 'billing', required: 'details' }],
        },
      });
    }
    const result = fixture.response(
      request.url(),
      'GET',
      {},
      Number(request.headers()['x-restaurant-id']) || 2,
    );
    return route.fulfill({ status: result.status ?? 200, json: result.json ?? {} });
  });
  await page.goto('/2/settings/emails' + (options.sender ? '#sender' : ''));
  await expect(page.getByRole('heading', { name: 'E-mails du restaurant' })).toBeVisible();
  return writes;
}

test('OAuth return opens the connected identity, changing or cancelling never removes it', async ({ page }) => {
  const writes = await openMail(page, { sender: true });
  await expect(page.getByText('Gmail', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Nom affiché')).toHaveCount(0);
  await page.getByRole('button', { name: 'Changer de compte' }).click();
  await expect(page.getByRole('button', { name: 'Continuer avec Google' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Microsoft 365' })).toHaveCount(0);
  await page.getByRole('button', { name: 'SMTP', exact: true }).click();
  await expect(page.getByLabel('Mot de passe d’application SMTP')).toBeVisible();
  await page.getByRole('button', { name: 'Annuler', exact: true }).click();
  await expect(page.getByLabel('Mot de passe d’application SMTP')).toHaveCount(0);
  await page.getByRole('button', { name: 'Revenir à Foody' }).click();
  await expect(page.getByRole('dialog')).toContainText('restaurant@example.org');
  await page.keyboard.press('Escape');
  await expect(page.getByText('Connecté', { exact: true })).toBeVisible();
  expect(writes).toEqual([]);
});

test('first connection offers Google before SMTP when enabled', async ({ page }) => {
  await openMail(page, { sender: true, connected: false });
  await expect(page.getByRole('button', { name: 'Continuer avec Google' })).toBeVisible();
  await expect(page.getByLabel('Mot de passe d’application SMTP')).toHaveCount(0);
});

test('a non-owner cannot change a mailbox even when provider flags are set', async ({ page }) => {
  await openMail(page, { owner: false, sender: true });
  await expect(page.getByText('restaurant@example.org')).toBeVisible();
  await expect(page.getByRole('button', { name: /Changer de compte|Revenir à Foody|SMTP/ })).toHaveCount(0);
});

test('mobile editor separates restaurant and platform events and confirms both test addresses', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 810 });
  const writes = await openMail(page);
  await expect(page.getByText('Souscription à un plan Foody')).toHaveCount(0);
  await page.getByRole('button', { name: 'Confirmation de commande', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Publier', exact: true })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await page.getByRole('button', { name: 'M’envoyer un test' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('restaurant@example.org');
  await expect(dialog).toContainText('owner@example.org');
  await expect(dialog).toContainText('[TEST] Commande 1428');
  expect(writes).toEqual([]);
  await dialog.getByRole('button', { name: 'Envoyer le test' }).click();
  await expect(page.getByText('Mail de test accepté', { exact: false })).toBeVisible();
  expect(writes).toEqual(['/api/v1/restaurants/2/emails/test']);
});
