import { test, expect, type Page } from '@playwright/test';
import { createFixture } from './fixtures.mjs';

const challenge = { mfa_required: true, enrollment_required: true, challenge: 'synthetic-one-use-proof', secret: 'JBSWY3DPEHPK3PXP' };
const setupUri = 'otpauth://totp/FoodyPOS:demo%40foody.test?algorithm=SHA1&digits=6&issuer=FoodyPOS&period=30&secret=' + challenge.secret;
const recovery = ['synthetic-recovery-code-one', 'synthetic-recovery-code-two'];
async function install(page: Page, { enrolled = false, includeUri = true, emailFactor = false, passwordReset = false, fiscalEmail = false } = {}) {
  const fixture = createFixture();
  await page.addInitScript(() => localStorage.setItem('foody-admin-locale', 'en'));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (!['localhost','127.0.0.1'].includes(url.hostname)) return route.abort();
    if (!url.pathname.startsWith('/api/v1/')) return route.continue();
    const body = route.request().postDataJSON() ?? {};
    if (url.pathname === '/api/v1/auth/policy' && fiscalEmail) {
      return route.fulfill({ json: { fiscal_mfa_only: true } });
    }
    if (url.pathname === (passwordReset ? '/api/v1/auth/reset-password' : '/api/v1/auth/login')) {
      if (fiscalEmail) {
        expect(body.enable_mfa).not.toBe(true);
        return route.fulfill({ status: 202, json: { mfa_required: true, factor: 'email', challenge: challenge.challenge } });
      }
      if (emailFactor) {
        expect(body.enable_mfa).toBe(true);
        return route.fulfill({ status: 202, json: { ...challenge, otpauth_uri: setupUri, email_available: true } });
      }
      return route.fulfill({ status: 202, json: { ...challenge, enrollment_required: !enrolled, secret: enrolled ? undefined : challenge.secret, otpauth_uri: !enrolled && includeUri ? setupUri : undefined } });
    }
    if (url.pathname === '/api/v1/auth/mfa/verify') {
      expect(body.challenge).toBe(challenge.challenge);
      if (body.code !== '123456') return route.fulfill({status:401,json:{error:'second_factor_failed'}});
      const result = fixture.response('http://localhost/api/v1/auth/login','POST',{email:'demo@foody.test',password:'demo-local'});
      return route.fulfill({json:{...result.json, recovery_codes:enrolled || emailFactor || fiscalEmail ? undefined : recovery}});
    }
    if (url.pathname === '/api/v1/auth/mfa/email/resend') {
      expect(body).toEqual({ challenge: challenge.challenge, locale: 'en' });
      return route.fulfill({ status: 204 });
    }
    const result=fixture.response(route.request().url(),route.request().method(),body);
    return route.fulfill({status:result.status??200,json:result.json??{}});
  });
  if (passwordReset) {
    await page.goto('/reset-password?token=synthetic-reset-link');
    await page.getByLabel('New Password', { exact: true }).fill('synthetic-new-password');
    await page.getByLabel('Confirm Password', { exact: true }).fill('synthetic-new-password');
    await page.getByRole('button', { name: 'Reset Password', exact: true }).click();
  } else {
    await page.goto('/login');
    await page.getByLabel('Email',{exact:true}).fill('demo@foody.test');
    await page.getByRole('button',{name:'Continue',exact:true}).click();
    await page.getByLabel('Password',{exact:true}).fill('synthetic-password');
    if (emailFactor) await page.getByLabel('Enable two-step verification for my account').check();
    await page.getByRole('button',{name:'Sign in',exact:true}).click();
  }
  await expect(page.getByRole('dialog')).toBeVisible();
  if (emailFactor) await page.getByRole('button', { name: 'Use a code by email' }).click();
}
async function storage(page:Page) {
  return page.evaluate(()=>JSON.stringify({local:{...localStorage},session:{...sessionStorage}}));
}
test('a manager can recover a forgotten password from sign-in in fiscal-only mode', async ({ page }) => {
  const fixture = createFixture();
  const address = 'demo@foody.test';
  const password = 'synthetic-new-password';
  let recoveryRequested = false;
  await page.addInitScript(() => localStorage.setItem('foody-admin-locale', 'en'));
  await page.route('**/api/v1/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) return route.abort();
    const body = request.postDataJSON() ?? {};
    if (url.pathname === '/api/v1/auth/policy') {
      return route.fulfill({ json: { fiscal_mfa_only: true } });
    }
    if (url.pathname === '/api/v1/auth/forgot-password') {
      expect(body).toEqual({ email: address });
      recoveryRequested = true;
      return route.fulfill({ status: 202, json: { ok: true } });
    }
    if (url.pathname === '/api/v1/auth/validate-reset-token') {
      expect(recoveryRequested).toBe(true);
      expect(url.searchParams.get('token')).toBe('reset-demo');
      return route.fulfill({ json: { valid: true, user: { email: address } } });
    }
    if (url.pathname === '/api/v1/auth/reset-password') {
      expect(body).toEqual({ token: 'reset-demo', password });
      const reply = fixture.response('http://localhost/api/v1/auth/login', 'POST', { email: address, password: 'demo-local' }).json;
      if (!reply || !('user' in reply)) throw new Error('Missing synthetic login response');
      return route.fulfill({ json: { ...reply, user: { ...reply.user, role: 'manager' } } });
    }
    const response = fixture.response(request.url(), request.method(), body);
    return route.fulfill({ status: response.status ?? 200, json: response.json ?? {} });
  });

  const policy = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/auth/policy');
  await page.goto('/login');
  await policy;
  await page.getByLabel('Email', { exact: true }).fill(address);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByLabel('Enable two-step verification for my account')).toHaveCount(0);
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await page.getByLabel('Email', { exact: true }).fill(address);
  await page.getByRole('button', { name: 'Request a reset link' }).click();
  await expect(page.getByRole('status')).toContainText('If this address belongs to an eligible Foody account');

  await page.goto('/reset-password?token=reset-demo');
  await page.getByLabel('New Password', { exact: true }).fill(password);
  await page.getByLabel('Confirm Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Reset Password', exact: true }).click();
  await expect(page).toHaveURL(/select-restaurant/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('password reset waits for the existing second factor before opening the dashboard', async ({ page }) => {
  await install(page, { enrolled: true, passwordReset: true });
  const dialog = page.getByRole('dialog');
  expect(await storage(page)).not.toContain('foody_restaurant_portal_session');
  await dialog.getByLabel('Authenticator code or recovery code').fill('123456');
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page).toHaveURL(/select-restaurant/);
});
test('a staff account with Shaam access receives an email code immediately after the password', async ({ page }) => {
  await install(page, { fiscalEmail: true });
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Check your account’s inbox');
  await expect(dialog.getByRole('img')).toHaveCount(0);
  expect(await storage(page)).not.toContain('foody_restaurant_portal_session');
  await dialog.getByLabel('6-digit code received by email').fill('123456');
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page).toHaveURL(/select-restaurant/);
});
test('staff can activate email MFA, resend, and bind a browser session after verification', async ({ page }) => {
  await install(page, {emailFactor:true});
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('img')).toHaveCount(0);
  await expect(dialog).toContainText('Check your account’s inbox');
  await dialog.getByRole('button', {name:'Resend the code'}).click();
  await expect(dialog.getByRole('status')).toContainText('A new code was sent');
  const code = dialog.getByLabel('6-digit code received by email');
  await code.fill('000000');
  await dialog.getByRole('button',{name:'Continue',exact:true}).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  expect(await storage(page)).not.toContain('foody_restaurant_portal_session');
  await code.fill('123456');
  await dialog.getByRole('button',{name:'Continue',exact:true}).click();
  await expect(page).toHaveURL(/select-restaurant/, {timeout:30000});
  expect(await storage(page)).not.toContain(challenge.challenge);
});
test('enrollment withholds stored session until recovery codes are acknowledged',async({page})=>{
  await install(page);
  const dialog=page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Set up your authenticator app' })).toBeVisible();
  const qr = dialog.getByRole('img', { name: 'QR code to add FoodyPOS to your authenticator app' });
  await expect(qr).toBeVisible();
  await expect(dialog.getByText('Choose to add an account', { exact: false })).toBeVisible();
  await expect(dialog.locator('code')).toBeHidden();
  await dialog.getByText('Enter the setup key manually').click();
  await expect(dialog.locator('code')).toHaveText(challenge.secret);
  expect(await storage(page)).not.toContain(challenge.secret);
  expect(await storage(page)).not.toContain('foody_restaurant_portal_session');
  await dialog.getByLabel('Enter the 6-digit code shown for FoodyPOS').fill('000000');
  await dialog.getByRole('button',{name:'Continue',exact:true}).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  expect(await storage(page)).not.toContain('foody_restaurant_portal_session');
  await dialog.getByLabel('Enter the 6-digit code shown for FoodyPOS').fill('123456');
  await dialog.getByRole('button',{name:'Continue',exact:true}).click();
  await expect(dialog).toContainText(recovery[0]);
  await expect(qr).toHaveCount(0);
  await expect(dialog).not.toContainText(challenge.secret);
  expect(await storage(page)).not.toContain('foody_restaurant_portal_session');
  expect(await storage(page)).not.toContain(recovery[0]);
  await expect(dialog.getByRole('button',{name:'Continue',exact:true})).toBeDisabled();
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button',{name:'Continue',exact:true}).click();
  await expect(page).toHaveURL(/select-restaurant/, {timeout:30000});
  expect(await storage(page)).toContain('foody_restaurant_portal_session');
  expect(await storage(page)).not.toContain(recovery[0]);
});
test('a key-only enrollment can be completed manually', async ({ page }) => {
  await install(page, { includeUri: false });
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('img')).toHaveCount(0);
  await expect(dialog.locator('code')).toBeVisible();
  await dialog.getByLabel('Enter the 6-digit code shown for FoodyPOS').fill('123456');
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(dialog).toContainText(recovery[0]);
});
test('cancellation clears the challenge without persisting a session',async({page})=>{
  await install(page);
  await page.getByRole('dialog').getByRole('button',{name:'Cancel'}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await storage(page)).not.toContain('foody_restaurant_portal_session');
  expect(await storage(page)).not.toContain(challenge.secret);
});
test('an enrolled account cannot sign in before its factor succeeds',async({page})=>{
  await install(page, { enrolled: true });
  const dialog=page.getByRole('dialog');
  await expect(dialog.getByRole('img')).toHaveCount(0);
  await expect(dialog.getByText('Enter the setup key manually')).toHaveCount(0);
  await expect(dialog.getByRole('heading', { name: 'Verify your identity' })).toBeVisible();
  await expect(dialog).not.toContainText(challenge.secret);
  expect(await storage(page)).not.toContain('foody_restaurant_portal_session');
  await dialog.getByLabel('Authenticator code or recovery code').fill('123456');
  await dialog.getByRole('button',{name:'Continue',exact:true}).click();
  await expect(page).toHaveURL(/select-restaurant/, {timeout:30000});
});
