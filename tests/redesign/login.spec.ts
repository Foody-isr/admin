import { test, expect, type Page } from '@playwright/test';
import { createFixture } from './fixtures.mjs';

async function install(page: Page, { locale = 'en', passkey = true, theme = 'light' } = {}) {
  const fixture = createFixture();
  await page.addInitScript(({ locale, passkey, theme }) => {
    localStorage.setItem('foody-admin-locale', locale);
    localStorage.setItem('foody_admin_theme', theme);
    if (window.PublicKeyCredential) {
      window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = async () => passkey;
    }
  }, { locale, passkey, theme });
  await page.route('**/api/v1/**', async route => {
    const request = route.request();
    const result = fixture.response(request.url(), request.method(), request.postDataJSON() ?? {});
    await route.fulfill({ status: result.status ?? 200, json: result.json ?? {} });
  });
  await page.route('**/*', route => ['localhost', '127.0.0.1'].includes(new URL(route.request().url()).hostname) ? route.fallback() : route.abort());
  return fixture;
}

for (const membershipIds of [[], [1]]) {
  test(`support account can select a restaurant outside its ${membershipIds.length} memberships`, async ({ page }) => {
    await install(page);
    const claims = Buffer.from(JSON.stringify({
      sub: 'user-auth', admin_sid: 'synthetic-support', restaurant_ids: membershipIds,
      exp: Math.floor(Date.now() / 1000) + 86_400,
    })).toString('base64url');
    await page.addInitScript(({ ids, reference }) => {
      localStorage.setItem('foody_restaurant_portal_session', reference);
      localStorage.setItem('foody_restaurant_user', JSON.stringify({ id: 92, full_name: 'Foody Support', role: 'superadmin' }));
      localStorage.setItem('foody_restaurant_ids', JSON.stringify(ids));
    }, { ids: membershipIds, reference: `fp1p.${claims}.fixture.00` });
    await page.route('**/api/v1/auth/portal-session/activity', route => route.fulfill({
      json: { remaining_ms: 30 * 60 * 1000, tracks_activity: true },
    }));
    const restaurant = { id: 2, name: 'Synthetic support restaurant', country_code: 'IL', currency: 'ILS', timezone: 'Asia/Jerusalem', is_active: true, address: 'Test address' };
    let open = false;
    let device = 'Front tablet';
    let writes = 0;
    await page.route('**/api/v1/restaurants/2', async route => {
      expect(route.request().headers()['x-foody-support-visit']).toBe('visit-1');
      expect(route.request().headers()['x-restaurant-id']).toBe('2');
      if (route.request().method() === 'PUT') {
        expect(route.request().postDataJSON()).toEqual({ name: 'Updated support restaurant' });
        restaurant.name = 'Updated support restaurant';
        writes++;
      }
      return route.fulfill({ json: { restaurant } });
    });
    await page.route('**/api/v1/platform-support/**', async route => {
      const path = new URL(route.request().url()).pathname.split('/platform-support/')[1];
      const method = route.request().method();
      if (path === 'restaurants') return route.fulfill({ json: { restaurants: [restaurant] } });
      if (path === 'sessions' && method === 'POST') {
        expect(route.request().postDataJSON()).toEqual({ restaurant_id: 2, ticket: 'SUP-42' });
        open = true;
      }
      if (path === 'sessions/visit-1/devices/tablet-1/name' && method === 'PATCH') {
        device = route.request().postDataJSON().name;
        return route.fulfill({ status: 204 });
      }
      if (path === 'sessions/visit-1' && method === 'DELETE') {
        open = false;
        return route.fulfill({ status: 204 });
      }
      return route.fulfill({ json: open ? {
        session: { id: 'visit-1', restaurant_id: 2, ticket: 'SUP-42', expires_at: new Date(Date.now() + 1_800_000).toISOString() },
        restaurant, terminals: [], devices: [{id:'tablet-1', name:device, last_seen_at:null}], roles: [],
      } : { session: null } });
    });
    await page.goto(membershipIds.length ? '/2/dashboard' : '/login');
    await expect(page).toHaveURL('/select-restaurant');
    await page.getByRole('combobox', {name: 'Choose a restaurant'}).selectOption('2');
    await expect(page.getByRole('button', {name:'Start support session'})).toBeDisabled();
    await page.getByLabel('Support ticket reference').fill('SUP-42');
    await page.getByRole('button', {name:'Start support session'}).click();
    await expect(page).toHaveURL('/2/dashboard');
    await expect(page.locator('[data-workspace-shell]')).toBeVisible();
    await expect(page.getByRole('complementary', {name: 'Foody support'})).toContainText(restaurant.name);
    await page.getByRole('button', {name: 'Staff', exact: true}).click();
    await page.getByRole('link', {name: 'Staff Members', exact: true}).click();
    await expect(page).toHaveURL('/2/staff');
    await page.goto('/2/settings');
    await page.getByLabel('Name', { exact: true }).fill('Updated support restaurant');
    await page.getByRole('button', {name:/save changes/i}).click();
    await expect.poll(() => writes).toBe(1);
    await page.reload();
    await expect(page.getByLabel('Name', { exact:true })).toHaveValue('Updated support restaurant');
    await page.goto('/select-restaurant');
    await expect(page).toHaveURL('/2/dashboard');
    await page.getByRole('link', { name: 'Device diagnostics' }).click();
    await page.getByRole('button', {name:'Rename device'}).click();
    await page.getByLabel('Device name').fill('Bar tablet');
    await page.getByRole('button', {name:'Save', exact:true}).click();
    await expect(page.getByText('Bar tablet', {exact:true})).toBeVisible();
    await page.getByRole('complementary', {name:'Foody support'}).getByRole('button', {name:'End support session'}).click();
    await expect(page.getByRole('combobox', {name: 'Choose a restaurant'})).toBeVisible();
    expect(open).toBe(false);
    await page.goto('/2/menu/items');
    await expect(page).toHaveURL('/select-restaurant');
    expect(writes).toBe(1);
  });
}

test('login reference geometry and empty/filled floating labels', async ({ page }, info) => {
  const fixture = await install(page);
  await page.setViewportSize({ width: 1440, height: 718 });
  await page.goto('/login');
  await expect(page.getByRole('button', { name: 'Sign in with a passkey' })).toBeVisible();
  const email = page.getByLabel('Email', { exact: true });
  const field = await email.boundingBox();
  expect(field).toEqual({ x: 65, y: 296, width: 590, height: 64 });
  const button = await page.getByRole('button', { name: 'Continue', exact: true }).boundingBox();
  expect(button).toEqual({ x: 65, y: 392, width: 590, height: 48 });
  expect(await page.locator('aside').boundingBox()).toMatchObject({ x: 720, width: 720 });
  await page.screenshot({ path: info.outputPath('login-empty-desktop.png'), animations: 'disabled' });
  await email.fill('demo@foody.test');
  await email.blur();
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue('demo@foody.test');
  await expect(page.locator('#login-email + label')).toHaveCSS('font-size', '14px');
  await page.screenshot({ path: info.outputPath('login-filled-desktop.png'), animations: 'disabled' });
  expect(fixture.writes).toEqual([]);
});

test('email step validates locally, focuses password and allows changing identity safely', async ({ page }) => {
  const fixture = await install(page, { passkey: false });
  await page.goto('/login');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.locator('#login-password')).toHaveCount(0);
  await page.getByLabel('Email', { exact: true }).fill('demo@foody.test');
  await page.getByLabel('Email', { exact: true }).press('Enter');
  await expect(page.getByLabel('Password', { exact: true })).toBeFocused();
  expect(fixture.writes).toEqual([]);
  await page.getByLabel('Password', { exact: true }).fill('unsent-local-password');
  await page.getByRole('button', { name: 'Show password · Password' }).click();
  await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByLabel('Email', { exact: true })).toBeFocused();
  await page.getByLabel('Email', { exact: true }).fill('another@foody.test');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('type', 'password');
  expect(fixture.writes).toEqual([]);
});

test('FoodyAdmin reopens a remembered browser after several days without asking for credentials', async ({ page }) => {
  const day = 24 * 60 * 60 * 1000;
  const start = Date.now();
  const sessionReference = (expiry: number) => {
    const claims = Buffer.from(JSON.stringify({
      admin_sid: 'synthetic-browser', admin_persistent: true, auth_time: Math.floor(start / 1000),
      restaurant_ids: [1, 2], exp: Math.floor(expiry / 1000),
    })).toString('base64url');
    return `fp1p.${claims}.fixture.00`;
  };
  const firstReference = sessionReference(start + day);
  await install(page, { passkey: false });
  await page.route('**/api/v1/auth/portal-session', route => {
    expect(route.request().postDataJSON()).toEqual({ remember: true });
    return route.fulfill({ json: { session: firstReference } });
  });
  await page.route('**/api/v1/auth/portal-session/activity', route => route.fulfill({
    json: { remaining_ms: 30 * day, tracks_activity: false },
  }));
  await page.clock.setFixedTime(new Date(start));
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill('demo@foody.test');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByLabel('Password', { exact: true }).fill('demo-local');
  await expect(page.getByLabel('Keep me signed in')).toHaveCount(0);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL('/select-restaurant');

  const reopened = await page.context().newPage();
  await page.close();
  await install(reopened, { passkey: false });
  await reopened.clock.setFixedTime(new Date(start + 10 * day));
  const refreshedReference = sessionReference(start + 11 * day);
  let renewals = 0;
  let freshSignIns = 0;
  await reopened.route('**/api/v1/auth/login', route => {
    freshSignIns++;
    return route.fulfill({ status: 401, json: {} });
  });
  await reopened.route('**/api/v1/auth/refresh', route => {
    expect(route.request().headers().authorization).toBe('Bearer ' + firstReference);
    renewals++;
    return route.fulfill({ json: { token: refreshedReference } });
  });
  await reopened.route('**/api/v1/auth/portal-session/activity', route => {
    expect(route.request().headers().authorization).toBe('Bearer ' + refreshedReference);
    return route.fulfill({ json: { remaining_ms: 20 * day, tracks_activity: false } });
  });
  await reopened.route('**/api/v1/auth/portal-session', route => route.fulfill({ status: 204 }));
  await reopened.goto('/login');
  await expect(reopened).toHaveURL('/select-restaurant');
  expect(renewals).toBe(1);
  expect(freshSignIns).toBe(0);
  await reopened.getByRole('button', { name: 'Sign Out', exact: true }).click();
  await expect(reopened.getByLabel('Email', { exact: true })).toBeVisible();
});

test('passkey failure leaves email and password sign-in available', async ({ page }) => {
  await install(page);
  await page.route('**/api/v1/auth/webauthn/login/begin', route => route.fulfill({ status: 503, json: { error: 'Local fixture unavailable' } }));
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill('demo@foody.test');
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page.locator('#login-error')).toBeVisible();
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue('demo@foody.test');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByLabel('Password', { exact: true })).toBeFocused();
  await expect(page.locator('#login-error')).toHaveCount(0);
});

test('Sentry correlates a refused login and reports form divergence without credentials', async ({ page }) => {
  test.skip(process.env.FOODY_TEST_SENTRY !== '1', 'Requires the local Sentry ingestion fixture');
  const adminOrigin = 'http://admin.foody-pos.co.il:3103';
  const requestId = '0188f641-45b0-4b52-bc09-aecf427a2ba9';
  const envelopes: string[] = [];
  let disconnect = false;
  await page.addInitScript(() => { localStorage.setItem('foody-admin-locale', 'en'); });
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === adminOrigin) {
      const local = new URL(url.pathname + url.search, 'http://127.0.0.1:3103');
      return route.fulfill({ response: await route.fetch({ url: local.toString() }) });
    }
    const cors = {
      'Access-Control-Allow-Origin': adminOrigin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'content-type',
    };
    if (url.hostname === 'api.foody-pos.co.il' && url.pathname === '/api/v1/auth/login') {
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      if (disconnect) return route.abort('failed');
      return route.fulfill({
        status: 401,
        headers: { ...cors, 'Access-Control-Expose-Headers': 'X-Request-ID', 'X-Request-ID': requestId },
        json: { error: 'invalid credentials' },
      });
    }
    if (url.hostname === 'o0.ingest.de.sentry.io') {
      if (request.method() !== 'OPTIONS') envelopes.push(request.postData() ?? '');
      return route.fulfill({ status: request.method() === 'OPTIONS' ? 204 : 200, headers: cors });
    }
    return route.abort();
  });
  await page.goto(adminOrigin + '/login');
  await page.getByLabel('Email', { exact: true }).fill('displayed@foody.test');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  const password = page.getByLabel('Password', { exact: true });
  await password.fill('synthetic-state-password');
  await password.evaluate((element: HTMLInputElement) => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setValue?.call(element, 'synthetic-rendered-password');
  });
  const outgoing = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/auth/login');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  expect((await outgoing).postDataJSON().password === 'synthetic-rendered-password').toBe(true);
  await expect(page.locator('#login-error')).toHaveText('invalid credentials');
  await expect.poll(() => envelopes.join('\n').includes(requestId), { timeout: 20_000 }).toBe(true);
  expect(envelopes.join('\n')).toContain('form_state_mismatch');
  expect(envelopes.join('\n')).toContain('http_error');

  disconnect = true;
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect.poll(() => envelopes.join('\n').includes('transport_error'), { timeout: 20_000 }).toBe(true);

  await page.evaluate(() => {
    setTimeout(() => { throw new Error('synthetic-browser-private-marker'); }, 0);
  });
  await expect.poll(() => envelopes.join('\n').includes('Foody application error'), { timeout: 20_000 }).toBe(true);
  expect(envelopes.join('\n')).not.toMatch(/displayed@foody\.test|synthetic-(?:state|rendered)-password|synthetic-browser-private-marker/);
});

test('dismissing a passkey prompt does not display a failure or lose the email', async ({ page }) => {
  await install(page);
  await page.addInitScript(() => { navigator.credentials.get = async () => { throw new DOMException('Dismissed in test', 'NotAllowedError'); }; });
  await page.route('**/api/v1/auth/webauthn/login/begin', route => route.fulfill({ json: { session_id: 'local-only', options: { publicKey: { challenge: 'bG9jYWwtdGVzdA', rpId: 'localhost', userVerification: 'required' } } } }));
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill('demo@foody.test');
  const key = page.getByRole('button', { name: 'Sign in with a passkey' });
  await key.click();
  await expect(key).toBeEnabled();
  await expect(page.locator('#login-error')).toHaveCount(0);
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue('demo@foody.test');
});

for (const variant of [
  { locale: 'fr', width: 1440, height: 718 },
  { locale: 'he', width: 1440, height: 718, theme: 'dark' },
  { locale: 'fr', width: 375, height: 812 },
  { locale: 'he', width: 375, height: 812, theme: 'dark' },
  { locale: 'en', width: 768, height: 1024 },
  { locale: 'en', width: 1024, height: 768 },
]) test(`login responsive ${variant.locale} ${variant.width}`, async ({ page }, info) => {
  const fixture = await install(page, variant);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize(variant);
  await page.goto('/login');
  await expect(page.locator('main h1')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await expect(page.locator('main')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await page.screenshot({ path: info.outputPath('login.png'), animations: 'disabled', fullPage: true });
  await page.locator('#login-email').fill('demo@foody.test');
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('#login-password')).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await page.screenshot({ path: info.outputPath('password.png'), animations: 'disabled', fullPage: true });
  expect(errors).toEqual([]);
  expect(fixture.writes).toEqual([]);
});

test('passkey signs in without email through the existing server challenge and finish endpoints', async ({ page }) => {
  const fixture = await install(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } });
  let finish: Record<string, any> | undefined;
  await page.route('**/api/v1/auth/webauthn/login/begin', route => route.fulfill({ json: {
    session_id: 'local-only', options: { publicKey: {
      challenge: 'c3ludGhldGljLWNoYWxsZW5nZS1mb29keQ', rpId: 'localhost', userVerification: 'required', timeout: 10000,
    } },
  } }));
  await page.route('**/api/v1/auth/webauthn/login/finish?session_id=local-only', route => {
    finish = route.request().postDataJSON();
    const result = fixture.response('http://localhost/api/v1/auth/login', 'POST', { email: 'demo@foody.test', password: 'demo-local' });
    return route.fulfill({ json: result.json });
  });
  await page.goto('/login');
  // Create a test-only resident credential on Chromium's virtual authenticator.
  await page.evaluate(async () => {
    await navigator.credentials.create({ publicKey: {
      challenge: new TextEncoder().encode('isolated-login-test'), rp: { name: 'Local fixture', id: 'localhost' },
      user: { id: new TextEncoder().encode('local-user'), name: 'demo@foody.test', displayName: 'Local fixture' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' }, timeout: 10000,
    } });
  });
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page).toHaveURL('/select-restaurant');
  expect(finish?.type).toBe('public-key');
  expect(finish?.response.signature).toBeTruthy();
  expect(await page.evaluate(() => localStorage.getItem('foody.passkey.device'))).toBe('1');
});
