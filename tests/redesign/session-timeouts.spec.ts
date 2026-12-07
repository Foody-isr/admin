import { expect, test, type Page } from '@playwright/test';
import { createFixture } from './fixtures.mjs';

const minute = 60_000;
const day = 24 * 60 * minute;
const start = Date.UTC(2026, 10, 29, 9, 0);

async function openSession(page: Page, age = 0) {
  let time = start + age;
  let lastActivity = time;
  let reads = 0;
  let writes = 0;
  const fixture = createFixture();
  await page.clock.install({ time: new Date(time) });
  await page.clock.pauseAt(new Date(time + 1000));
  const claims = Buffer.from(JSON.stringify({ sub:'user-auth', restaurant_ids:[1,2], admin_sid:'synthetic-clock', auth_time:start/1000, exp:(start+day)/1000 })).toString('base64url');
  await page.addInitScript(token => {
    if (location.pathname !== '/select-restaurant') return;
    localStorage.setItem('foody-admin-locale','en');
    localStorage.setItem('foody_restaurant_portal_session',token);
    localStorage.setItem('foody_restaurant_user',JSON.stringify({id:1,role:'owner'}));
    localStorage.setItem('foody_restaurant_ids','[1,2]');
  }, 'fp1p.' + claims + '.fixture.00');
  await page.route('**/api/v1/**', async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path.endsWith('/portal-session/activity')) {
      if (req.method() === 'GET') reads++;
      const end = Math.min(start + day, lastActivity + 30 * minute);
      if (time >= end) return route.fulfill({status:401,json:{error:'session_expired'}});
      if (req.method() === 'POST') { writes++; lastActivity = time; }
      return route.fulfill({json:{remaining_ms:Math.min(start + day, lastActivity + 30 * minute) - time}});
    }
    if (req.method() === 'DELETE') return route.fulfill({status:204});
    const result = fixture.response(req.url(),req.method(),req.postDataJSON() ?? {});
    return route.fulfill({status:result.status ?? 200,json:result.json ?? {}});
  });
  await page.goto('/select-restaurant');
  await expect.poll(() => reads).toBeGreaterThan(0);
  return { advance: async (ms: number) => { time += ms; await page.clock.fastForward(ms); }, writes: () => writes };
}

test('keeps the page usable in the final minute and signs out after thirty idle minutes', async ({page}) => {
  const session = await openSession(page);
  await session.advance(29 * minute + 100);
  await expect(page).toHaveURL(/\/select-restaurant$/);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect(session.writes()).toBe(0);
  await session.advance(minute + 1000);
  await expect(page).toHaveURL(/\/login$/);
  expect(await page.evaluate(() => localStorage.getItem('foody_restaurant_portal_session'))).toBeNull();
});

test('ordinary interaction in the final minute extends only the idle deadline', async ({page}) => {
  const session = await openSession(page, day - 31 * minute);
  await session.advance(29 * minute + 100);
  await page.keyboard.press('Tab');
  await expect.poll(session.writes).toBe(1);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await session.advance(minute);
  await expect(page).toHaveURL(/\/select-restaurant$/);
  await session.advance(minute);
  await expect(page).toHaveURL(/\/login$/);
});
