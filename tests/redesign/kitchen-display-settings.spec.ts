import { expect, test } from '@playwright/test';
import { createFixture } from './fixtures.mjs';
import type { KitchenStationSettings } from '../../src/lib/api';

const deviceId = '5d3db2c3-b29a-4d8d-94f5-0a231d85bc22';

test('kitchen profile tabs share one draft and save it for the selected station', async ({ page }) => {
  const fixture = createFixture({ library: true });
  const writes: KitchenStationSettings[] = [];
  await page.addInitScript(() => {
    localStorage.setItem('foody_restaurant_portal_session', 'fp1p.e30.fixture.00');
    localStorage.setItem('foody_restaurant_user', JSON.stringify({ id: 1, full_name: 'Demo', role: 'owner' }));
    localStorage.setItem('foody_restaurant_ids', '[1]');
    localStorage.setItem('foody-admin-locale', 'en');
  });
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.includes('/web-devices/')) return route.fulfill({ status: 404, json: {} });
    if (path === '/api/v1/restaurants/1/kds-tablets') return route.fulfill({json: {
      manager: true, enabled: false, tablets: [], stations: [],
      devices: [{id: deviceId, kind: 'display', display_name: 'Grill', system_name: 'Grill'}],
      categories: [{id: 10, name: 'Hot food'}],
    }});
    if (path === `/api/v1/orders/kds/stations/${deviceId}`) {
      expect(request.method()).toBe('PUT');
      expect(request.headers()['x-restaurant-id']).toBe('1');
      const settings = request.postDataJSON() as KitchenStationSettings;
      writes.push(settings);
      return route.fulfill({ json: { station: { device_id: deviceId, restaurant_id: 1, settings } } });
    }
    const result = fixture.response(request.url(), request.method(), request.postDataJSON() ?? {}, 1);
    return route.fulfill({ status: result.status ?? 200, json: result.json ?? {} });
  });

  await page.goto('/1/settings/kitchen-displays');
  await page.getByRole('combobox', { name: 'Device', exact: true }).filter({has: page.getByRole('option', {name: 'Choose a station', exact: true})}).selectOption(deviceId);
  await page.getByLabel('Station type').selectOption('prep');
  await page.getByRole('tab', { name: 'Routing' }).click();
  await page.getByRole('checkbox', { name: 'Hot food' }).uncheck();
  await expect(page.getByLabel('Include future kitchen categories')).toBeChecked();
  await page.getByRole('tab', { name: 'Layout' }).click();
  await page.getByRole('spinbutton', { name: 'Columns' }).fill('4');
  await page.getByRole('tab', { name: 'Timers' }).click();
  await page.getByRole('spinbutton', { name: 'Red alert (minutes)' }).fill('3');

  const save = page.getByRole('button', { name: 'Save Changes', exact: true });
  await page.getByRole('tab', { name: 'Tickets' }).click();
  await save.click();
  await expect(page.getByRole('tab', { name: 'Timers' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('alert').filter({ hasText: 'Red must be later than yellow' })).toBeVisible();
  expect(writes).toEqual([]);
  await page.getByRole('spinbutton', { name: 'Red alert (minutes)' }).fill('12');
  await save.click();
  await expect(save).toBeDisabled();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ role: 'prep', category_ids: [], category_filter: { include_future: true, exceptions: [10] }, columns: 4, red_minutes: 12 });
  await page.getByRole('tab', { name: 'Routing' }).click();
  await expect(page.getByRole('checkbox', { name: 'Hot food' })).not.toBeChecked();
});
