import { test, expect, type Page } from '@playwright/test';
import { createFixture } from './fixtures.mjs';

const defaultRules = [
  { type: 'check_in', enabled: true, delay_minutes: 5, overdue_minutes: 10 },
  { type: 'offer_dessert', enabled: false, delay_minutes: 20, overdue_minutes: 10 },
];
async function install(page: Page, options: { locale?: string; permissions?: string[]; aiEnabled?: boolean } = {}) {
  const fixtureOptions = { empty: false, permissions: options.permissions };
  const fixture = createFixture(fixtureOptions);
  const settings = {
    require_order_approval: true, vat_rate: 18,
    ai_assistant_enabled: options.aiEnabled ?? true, ai_assistant_upsell: true, ai_assistant_auto_order: false,
    ai_assistant_guidance: 'Cuisine de démonstration — consignes conservées · מטבח לדוגמה',
    ai_assistant_aliases: 'coca / cola = Coca-Cola\nפיתה = Pita maison',
    ai_assistant_pairings: 'Salade → pita et boisson', ai_assistant_faq: 'Retrait ? — Sur place uniquement.',
    ai_assistant_trigger: 'delay', ai_assistant_trigger_delay: 45,
    table_assistance_rate_limit_enabled: true, table_assistance_rate_limit_max_requests: 5, table_assistance_rate_limit_window_minutes: 10,
  };
  const control = { settings, rules: structuredClone(defaultRules), settingsReads: 0, ruleReads: 0, gate: null as Promise<void> | null };
  const faults = { settingsLoad: 0, rulesLoad: 0, settingsSave: 0, rulesSave: 0 };
  const writes: { path: string; body: any; restaurant?: string }[] = [];
  await page.addInitScript(({ locale }) => {
    localStorage.setItem('foody_restaurant_portal_session', 'fp1p.e30.fixture.00');
    localStorage.setItem('foody_restaurant_user', JSON.stringify({ id: 1, full_name: 'Équipe démo', role: 'owner', email: 'demo@foody.test' }));
    localStorage.setItem('foody_restaurant_ids', '[1,2]');
    localStorage.setItem('foody-admin-locale', locale);
    localStorage.setItem('foody_admin_theme', locale === 'he' ? 'dark' : 'light');
  }, { locale: options.locale ?? 'fr' });
  await page.route('**/api/v1/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname, method = request.method(), body = request.postDataJSON() ?? {}, restaurant = request.headers()['x-restaurant-id'];
    const send = (json: unknown, status = 200) => route.fulfill({ json, status });
    const fail = () => send({ error: 'Synthetic assistance failure' }, 503);
    const consume = (key: keyof typeof faults) => { if (faults[key] > 0) { faults[key]--; return true; } return false; };
    if (/\/restaurants\/\d+\/settings$/.test(path)) {
      if (method === 'GET') { control.settingsReads++; return consume('settingsLoad') ? fail() : send({ settings: control.settings }); }
      writes.push({ path, body, restaurant }); if (control.gate) await control.gate;
      if (consume('settingsSave')) return fail();
      Object.assign(control.settings, body); return send({ settings: control.settings });
    }
    if (/\/restaurants\/\d+\/service-guidance$/.test(path)) {
      if (method === 'GET') { control.ruleReads++; return consume('rulesLoad') ? fail() : send({ rules: control.rules }); }
      writes.push({ path, body, restaurant }); if (control.gate) await control.gate;
      if (consume('rulesSave')) return fail();
      control.rules = body.rules; return send({ rules: control.rules });
    }
    const result = fixture.response(request.url(), method, body, Number(restaurant) || 1);
    return send(result.json ?? {}, result.status ?? 200);
  });
  await page.route('**/*', route => ['localhost', '127.0.0.1'].includes(new URL(route.request().url()).hostname) ? route.fallback() : route.abort());
  return { fixture, control, faults, writes };
}
const save = (page: Page) => page.getByRole('button', { name: 'Enregistrer les modifications', exact: true }).last();
const guidance = (page: Page) => page.getByRole('textbox', { name: 'Consignes pour l’assistant', exact: true });
const checkIn = (page: Page) => page.getByRole('region', { name: 'Vérifier que tout va bien', exact: true });
const checkDelay = (page: Page) => checkIn(page).getByRole('textbox', { name: 'Afficher après le service (minutes)', exact: true });
const maxRequests = (page: Page) => page.getByRole('textbox', { name: 'Nombre maximal de demandes', exact: true });
const guarded = (page: Page) => page.evaluate(() => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; });
const notice = (page: Page) => page.locator('main [role=status]:visible').filter({ hasNotText: /^Chargement/ });

for (const locale of ['fr', 'he']) test(`assistance settings AI and table service responsive ${locale}`, async ({ page }, info) => {
  const state = await install(page, { locale }); await page.setViewportSize({ width: locale === 'fr' ? 375 : 1440, height: 1000 });
  await page.goto('/1/settings/ai-assistant'); await expect(page.locator('textarea').first()).toBeVisible();
  await page.screenshot({ path: info.outputPath(`assistant-settings-${locale}.png`) });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.getByRole('tabpanel').getByRole('combobox').first().scrollIntoViewIfNeeded(); await page.screenshot({ path: info.outputPath(`assistant-settings-trigger-${locale}.png`) });
  await page.goto('/1/settings/table-assistance'); await expect(page.getByRole('switch').first()).toBeVisible();
  await page.screenshot({ path: info.outputPath(`table-assistance-${locale}.png`) });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  expect(state.fixture.unhandled).toEqual([]);
});

test('assistant settings recover loading and never offer default values as saved data', async ({ page }) => {
  const state = await install(page); state.faults.settingsLoad = 100; await page.goto('/1/settings/ai-assistant');
  await expect(page.locator('main [role=alert]')).toBeVisible(); await expect(page.locator('textarea')).toHaveCount(0); await expect(save(page)).toBeDisabled();
  state.faults.settingsLoad = 0; await page.getByRole('button', { name: 'Réessayer', exact: true }).click();
  await expect(guidance(page)).toHaveValue(state.control.settings.ai_assistant_guidance); expect(state.writes).toHaveLength(0);
});

test('assistant settings preserve other staff edits and only send changed fields', async ({ page }) => {
  const state = await install(page); await page.goto('/2/settings/ai-assistant');
  await guidance(page).fill('Brouillon à conserver');
  await page.getByRole('switch', { name: 'Activer l’assistant IA', exact: true }).click();
  await expect(guidance(page)).toBeEditable();
  await expect(guidance(page)).toHaveValue('Brouillon à conserver');
  await expect(page.getByText('Activé · enregistré', { exact: true })).toBeVisible();
  state.control.settings.ai_assistant_aliases = 'Updated from another staff session';
  await save(page).click(); await expect(notice(page)).toContainText('Enregistré');
  await expect(page.getByText('Désactivé · enregistré', { exact: true })).toBeVisible();
  expect(state.writes).toHaveLength(1); expect(state.writes[0].restaurant).toBe('2');
  expect(state.writes[0].body).toEqual({ ai_assistant_enabled: false, ai_assistant_guidance: 'Brouillon à conserver' });
  expect(state.control.settings.ai_assistant_aliases).toBe('Updated from another staff session');
  expect(await guarded(page)).toBe(false);
});

test('assistant settings serialize saves and preserve the draft on failure', async ({ page }) => {
  const state = await install(page); state.faults.settingsSave = 1; await page.goto('/1/settings/ai-assistant'); await guidance(page).fill('Consignes en attente');
  let release!: () => void; state.control.gate = new Promise<void>(resolve => { release = resolve; });
  await save(page).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); }); await expect(guidance(page)).toHaveJSProperty('readOnly', true);
  await expect(page.getByRole('switch').first()).toBeDisabled(); release(); state.control.gate = null;
  await expect(page.locator('main [role=alert]')).toBeVisible(); await expect(guidance(page)).toHaveValue('Consignes en attente'); expect(await guarded(page)).toBe(true);
  await save(page).click(); await expect(notice(page)).toContainText('Enregistré'); expect(state.writes).toHaveLength(2);
});

test('assistant settings preserve the draft across an interface-language change', async ({ page }) => {
  const state = await install(page); await page.goto('/1/settings/ai-assistant'); await guidance(page).fill('Unchanged local draft');
  const reads = state.control.settingsReads;
  await page.getByRole('button', { name: 'Atelier Foody', exact: true }).click();
  await page.getByRole('dialog').getByRole('combobox').selectOption('he'); await page.keyboard.press('Escape');
  await expect(page.getByRole('textbox', { name: 'הנחיות לעוזר', exact: true })).toHaveValue('Unchanged local draft');
  expect(state.control.settingsReads).toBe(reads); expect(state.writes).toHaveLength(0);
});

test('assistant settings show the effective public delay and omit it from unrelated saves', async ({ page }) => {
  const state = await install(page); state.control.settings.ai_assistant_trigger_delay = 0;
  await page.goto('/1/settings/ai-assistant');
  const delay = page.getByRole('textbox', { name: 'Délai (secondes)', exact: true });
  await expect(delay).toHaveValue('45');
  const mode = page.getByRole('combobox', { name: 'Quand inviter le client ?', exact: true });
  await mode.selectOption('manual'); await expect(delay).toHaveCount(0); await save(page).click();
  await expect(notice(page)).toContainText('Enregistré');
  expect(state.writes[0].body).toEqual({ ai_assistant_trigger: 'manual' });
  await mode.selectOption('delay'); await expect(delay).toHaveValue('45');
  await delay.fill('12'); await delay.blur(); await save(page).click(); await expect(notice(page)).toContainText('Enregistré');
  expect(state.writes[1].body).toEqual({ ai_assistant_trigger: 'delay', ai_assistant_trigger_delay: 12 });
});

test('new restaurants get a single pairing editor and previous notes remain available where they exist', async ({ page }) => {
  const state = await install(page);
  await page.goto('/1/settings/ai-assistant');
  await page.getByRole('tab', { name: 'Suggestions', exact: true }).click();
  const legacy = page.getByText('Anciennes notes d’accompagnement', { exact: true });
  await legacy.click(); await expect(page.locator('textarea:visible').last()).toHaveValue('Salade → pita et boisson');
  state.control.settings.ai_assistant_pairings = '';
  await page.reload(); await page.getByRole('tab', { name: 'Suggestions', exact: true }).click();
  await expect(legacy).toHaveCount(0); await expect(page.getByRole('button', { name: 'Ajouter un accompagnement' })).toBeVisible();
});

test('assistant settings keep historical long content and delays instead of truncating unrelated changes', async ({ page }) => {
  const state = await install(page); state.control.settings.ai_assistant_guidance = 'A'.repeat(1200); state.control.settings.ai_assistant_trigger_delay = 900;
  await page.goto('/1/settings/ai-assistant'); await expect(guidance(page)).toHaveValue('A'.repeat(1200));
  await expect(page.getByRole('textbox', { name: 'Délai (secondes)', exact: true })).toHaveValue('900');
  await page.getByRole('switch', { name: 'Proposer un accompagnement', exact: true }).click(); await save(page).click(); await expect(notice(page)).toContainText('Enregistré');
  expect(state.writes[0].body).toEqual({ ai_assistant_upsell: false });
  expect(state.control.settings.ai_assistant_trigger_delay).toBe(900);
  expect(state.control.settings.ai_assistant_guidance).toHaveLength(1200);
});

test('assistant settings confirm reset and protect internal navigation', async ({ page }) => {
  const state = await install(page); await page.goto('/1/settings/ai-assistant'); await guidance(page).fill('Draft');
  const reset = page.getByRole('button', { name: 'Réinitialiser', exact: true }); await reset.click(); await page.getByRole('alertdialog').getByRole('button', { name: 'Annuler', exact: true }).click(); await expect(reset).toBeFocused(); await expect(guidance(page)).toHaveValue('Draft');
  await page.getByRole('link', { name: 'Commandes et disponibilité', exact: true }).click(); await expect(page.getByRole('alertdialog')).toBeVisible();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Annuler', exact: true }).click(); await expect(page).toHaveURL(/ai-assistant$/);
  await reset.click(); await page.getByRole('alertdialog').getByRole('button', { name: 'Abandonner les modifications', exact: true }).click();
  await expect(guidance(page)).toHaveValue(state.control.settings.ai_assistant_guidance); expect(await guarded(page)).toBe(false); expect(state.writes).toHaveLength(0);
});

test('assistant settings are readable and copyable without edit permission', async ({ page }) => {
  const state = await install(page, { permissions: ['settings.view'] }); await page.goto('/1/settings/ai-assistant');
  await expect(guidance(page)).toHaveJSProperty('readOnly', true); await expect(guidance(page)).toBeEnabled();
  await expect(page.getByRole('switch').first()).toBeDisabled(); await expect(save(page)).toHaveCount(0); expect(state.writes).toHaveLength(0);
});

for (const reason of ['settings', 'rules', 'incomplete'] as const) test(`table assistance refuses incomplete initial state: ${reason}`, async ({ page }) => {
  const state = await install(page);
  if (reason === 'settings') state.faults.settingsLoad = 100;
  else if (reason === 'rules') state.faults.rulesLoad = 100;
  else state.control.rules.splice(1);
  await page.goto('/1/settings/table-assistance'); await expect(page.locator('main [role=alert]')).toBeVisible();
  await expect(page.getByRole('switch')).toHaveCount(0); await expect(save(page)).toBeDisabled();
  state.faults.settingsLoad = 0; state.faults.rulesLoad = 0; state.control.rules = structuredClone(defaultRules);
  await page.getByRole('button', { name: 'Réessayer', exact: true }).click(); await expect(maxRequests(page)).toHaveValue('5'); expect(state.writes).toHaveLength(0);
});

test('table assistance retries only unconfirmed reminders after a partial save', async ({ page }) => {
  const state = await install(page); state.faults.rulesSave = 1; await page.goto('/2/settings/table-assistance');
  await maxRequests(page).fill('8'); await checkDelay(page).fill('12'); await save(page).click();
  await expect(page.locator('main [role=alert]')).toContainText('limites de demandes sont enregistrées');
  await expect(maxRequests(page)).toHaveValue('8'); await expect(checkDelay(page)).toHaveValue('12'); expect(await guarded(page)).toBe(true);
  await save(page).click(); await expect(notice(page)).toContainText('Enregistré');
  expect(state.writes.map(row => row.path.split('/').at(-1))).toEqual(['settings', 'service-guidance', 'service-guidance']);
  expect(state.writes.every(row => row.restaurant === '2')).toBe(true);
  expect(state.writes[0].body).toEqual({ table_assistance_rate_limit_enabled: true, table_assistance_rate_limit_max_requests: 8, table_assistance_rate_limit_window_minutes: 10 });
  expect(state.writes[2].body.rules).toEqual([{ ...defaultRules[0], delay_minutes: 12 }, defaultRules[1]]); expect(await guarded(page)).toBe(false);
});

test('table assistance does not start the second write if policy saving failed', async ({ page }) => {
  const state = await install(page); state.faults.settingsSave = 1; await page.goto('/1/settings/table-assistance');
  await maxRequests(page).fill('9'); await checkDelay(page).fill('11'); await save(page).click(); await expect(page.locator('main [role=alert]')).toBeVisible();
  expect(state.writes).toHaveLength(1); await expect(checkDelay(page)).toHaveValue('11');
  await save(page).click(); await expect(notice(page)).toContainText('Enregistré');
  expect(state.writes.map(row => row.path.split('/').at(-1))).toEqual(['settings', 'settings', 'service-guidance']);
});

test('table assistance saves only changed APIs and freezes inputs while writing', async ({ page }) => {
  const state = await install(page); await page.goto('/1/settings/table-assistance'); await checkDelay(page).fill('180');
  let release!: () => void; state.control.gate = new Promise<void>(resolve => { release = resolve; });
  await save(page).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect(checkDelay(page)).toHaveJSProperty('readOnly', true); await expect(page.getByRole('switch').first()).toBeDisabled();
  release(); await expect(notice(page)).toContainText('Enregistré'); expect(state.writes).toHaveLength(1); expect(state.writes[0].path).toContain('service-guidance');
});

test('table assistance disabling limits preserves their values and updates the explanation', async ({ page }) => {
  const state = await install(page); await page.goto('/1/settings/table-assistance'); await maxRequests(page).fill('20');
  await page.getByRole('textbox', { name: 'Fenêtre de temps (minutes)', exact: true }).fill('60');
  await page.getByRole('switch', { name: 'Limiter les demandes sans réponse', exact: true }).click();
  await expect(maxRequests(page)).toHaveJSProperty('readOnly', true); await save(page).click(); await expect(notice(page)).toContainText('Enregistré');
  expect(state.writes[0].body).toEqual({ table_assistance_rate_limit_enabled: false, table_assistance_rate_limit_max_requests: 20, table_assistance_rate_limit_window_minutes: 60 });
  expect(state.writes).toHaveLength(1);
});

test('table assistance draft survives language changes and reset returns to the last acknowledged phases', async ({ page }) => {
  const state = await install(page); state.faults.rulesSave = 1; await page.goto('/1/settings/table-assistance');
  await maxRequests(page).fill('8'); await checkDelay(page).fill('12'); await save(page).click(); await expect(page.locator('main [role=alert]')).toBeVisible();
  const reads = state.control.settingsReads;
  await page.getByRole('button', { name: 'Atelier Foody', exact: true }).click(); await page.getByRole('dialog').getByRole('combobox').selectOption('en'); await page.keyboard.press('Escape');
  await expect(page.getByRole('textbox', { name: 'Maximum requests', exact: true })).toHaveValue('8'); expect(state.control.settingsReads).toBe(reads);
  await page.getByRole('button', { name: 'Reset', exact: true }).click(); await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Maximum requests', exact: true })).toHaveValue('8');
  await expect(page.getByRole('region', { name: 'Check that everything is going well', exact: true }).getByRole('textbox', { name: 'Show after serving (minutes)', exact: true })).toHaveValue('5'); expect(await guarded(page)).toBe(false);
});

test('table assistance read-only settings remain named and copyable', async ({ page }) => {
  const state = await install(page, { permissions: ['settings.view'] }); await page.goto('/1/settings/table-assistance');
  await expect(maxRequests(page)).toHaveJSProperty('readOnly', true); await expect(maxRequests(page)).toBeEnabled();
  await expect(page.getByRole('switch').first()).toBeDisabled(); await expect(save(page)).toHaveCount(0); expect(state.writes).toHaveLength(0);
});

test('a failed preview keeps the service and preserves the next question for retry', async ({ page }) => {
  const state = await install(page);
  await page.route('**/api/v1/menu/menus?*', route => route.fulfill({ json: { menus: [{ id: 8, name: 'Carte du soir', web_enabled: true }] } }));
  const requests: Array<{ message: string; order_type: string; menu_id: number }> = [];
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/ai-assistant/preview', async route => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 2) await pending;
    if (requests.length <= 2) return route.fulfill({ status: 503, json: { error: 'assistant unavailable', details: 'ai_error' } });
    return route.fulfill({ json: { message: 'Avec plaisir !', can_add: false } });
  });
  await page.goto('/1/settings/ai-assistant');
  await page.getByRole('tab', { name: 'Tester', exact: true }).click();
  const preview = page.getByRole('region', { name: 'Aperçu sur votre carte' });
  const field = preview.getByRole('textbox', { name: 'Demande à tester' });
  const send = preview.getByRole('button', { name: 'Tester la demande' });
  const error = preview.getByRole('alert');
  await preview.getByRole('combobox', { name: 'Mode de commande' }).selectOption('dine_in');
  await field.fill('Un dessert à partager ?');
  await send.click();
  await expect(error).toHaveText('L’assistant n’a pas pu répondre. Vous pouvez modifier la question ou la renvoyer.');
  await expect(field).toHaveValue('Un dessert à partager ?');
  await send.click();
  await expect.poll(() => requests.length).toBe(2);
  try {
    await field.fill('Et une boisson pour la table ?');
  } finally {
    release();
  }
  await expect(error).toBeVisible();
  await expect(field).toHaveValue('Et une boisson pour la table ?');
  await send.click();
  await expect(preview.getByText('Avec plaisir !', { exact: true })).toBeVisible();
  await expect(error).toHaveCount(0);
  expect(requests.map(body => body.message)).toEqual(['Un dessert à partager ?', 'Un dessert à partager ?', 'Et une boisson pour la table ?']);
  expect(requests.every(body => body.order_type === 'dine_in' && body.menu_id === 8)).toBe(true);
  expect(state.writes).toHaveLength(0);
});

test('configure and preview a pairing through the real settings API', async ({ page, request }) => {
  const base = process.env.FOODY_ASSISTANT_TEST_API;
  test.skip(!base, 'requires the disposable ordering assistant API');
  await install(page);
  const fixture = await (await request.get(`${base}/fixture`)).json();
  await page.route(/\/api\/v1\/(restaurants\/1\/(settings|ai-assistant\/preview)|menu\/(items|menus))(\?|$)/, async route => {
    const url = new URL(route.request().url());
    const response = await route.fetch({ url: `${base}${url.pathname}${url.search}` });
    await route.fulfill({ response, headers: { ...response.headers(), 'access-control-allow-origin': 'http://localhost:3103', 'access-control-allow-credentials': 'true' } });
  });
  await page.goto('/1/settings/ai-assistant');
  await page.getByRole('tab', { name: 'Suggestions' }).click();
  await page.getByRole('button', { name: 'Ajouter un accompagnement', exact: true }).click();
  const rules = page.getByRole('region', { name: 'À déguster avec', exact: true });
  await rules.getByRole("combobox", { name: 'Produit de départ', exact: true }).selectOption(String(fixture.dish_id));
  await rules.getByRole("combobox", { name: 'Produit à proposer', exact: true }).selectOption(`item-${fixture.lemon_id}`);
  await rules.getByRole('textbox', { name: 'Raison du conseil', exact: true }).fill('Le citron apporte de la fraîcheur à la pâte dorée.');
  await rules.getByText('Options de l’accord', { exact: true }).click();
  await rules.getByRole('switch', { name: 'Accord sans alcool', exact: true }).check();

  const media = page.getByRole('region', { name: 'Photos et vidéos du conseil', exact: true });
  await media.getByRole("combobox", { name: 'Produit de départ', exact: true }).selectOption(String(fixture.dish_id));
  await media.getByRole("combobox", { name: 'Montrez ce qui le rend spécial', exact: true }).selectOption('/assistant-fixture/reveal.png');
  await media.getByRole("combobox", { name: 'Emballage à emporter ou en livraison', exact: true }).selectOption('/assistant-fixture/portion.png');
  await media.getByRole("combobox", { name: 'Assiette servie à table', exact: true }).selectOption('/assistant-fixture/portion.png');

  await page.getByRole('tab', { name: 'Tester', exact: true }).click();
  await page.getByRole('button', { name: 'Tester la demande', exact: true }).click();
  const preview = page.getByRole('region', { name: 'Aperçu sur votre carte', exact: true });
  const card = preview.getByRole('article').filter({ hasText: 'Feuilleté épinards & feta' });
  const composition = card.getByTestId('assistant-composition');
  const dishPhoto = composition.getByRole('img', { name: 'Feuilleté épinards & feta', exact: true });
  const drinkPhoto = composition.getByRole('img', { name: 'Citronnade', exact: true });
  await expect(card.getByRole('heading', { name: 'À déguster avec', exact: true })).toBeVisible();
  await expect(drinkPhoto).toHaveCount(0);
  const soloPhoto = (await dishPhoto.boundingBox())!;
  await card.getByRole('button', { name: /Ajouter à l’aperçu/ }).click();
  await expect(card.getByText(/44\s*₪/)).toBeVisible();
  await expect(drinkPhoto).toBeVisible();
  const drink = (await drinkPhoto.boundingBox())!;
  const main = (await dishPhoto.boundingBox())!;
  expect(drink.x).toBeGreaterThan(main.x + main.width / 2);
  expect(drink.height).toBeCloseTo(soloPhoto.height);
  expect(drink.width).toBeGreaterThan(soloPhoto.width * 0.3);
  await card.getByRole('button', { name: /^Retirer/ }).click();
  await expect(drinkPhoto).toHaveCount(0);
  expect((await dishPhoto.boundingBox())!.width).toBeCloseTo(soloPhoto.width);

  await preview.getByRole('textbox', { name: 'Répondre à l’assistant' }).fill('Et pour deux personnes ?');
  const next = page.waitForRequest(req => req.url().includes('/ai-assistant/preview') && req.method() === 'POST');
  await preview.getByRole('button', { name: 'Tester la demande' }).click();
  expect((await next).postDataJSON().history[0]).toEqual({ role: 'user', content: 'Que me conseilles-tu ?' });
  await expect(preview.getByRole('article')).toHaveCount(2);
  await preview.getByRole('button', { name: 'Nouvelle conversation' }).click();
  await preview.getByRole('button', { name: 'Famille et budget' }).click();
  await expect(preview.getByText(/4 adultes et 2 enfants/)).toBeVisible();

  await page.getByRole('tab', { name: 'Service', exact: true }).click();
  await page.getByRole('switch', { name: 'Ajouter des plats depuis le chat', exact: true }).uncheck();
  await page.getByRole('tab', { name: 'Tester', exact: true }).click();
  await preview.getByRole('button', { name: 'Tester la demande', exact: true }).click();
  await expect(card.getByRole('heading', { name: 'À déguster avec' })).toBeVisible();
  await expect(card.getByRole('button', { name: /Ajouter à l’aperçu/ })).toHaveCount(0);
  await expect(card.getByText('Voir la carte')).toBeVisible();
  await card.getByRole('button', { name: 'Découvrir le plat' }).click();
  await expect(dishPhoto).toHaveAttribute('src', '/assistant-fixture/reveal.png');
  await card.getByRole('button', { name: 'Voir l’emballage' }).click();
  await expect(dishPhoto).toHaveAttribute('src', '/assistant-fixture/portion.png');
  await page.getByRole('tab', { name: 'Service', exact: true }).click();
  await page.getByRole('switch', { name: 'Proposer un accompagnement', exact: true }).uncheck();
  await page.getByRole('tab', { name: 'Tester', exact: true }).click();
  await preview.getByRole('button', { name: 'Tester la demande', exact: true }).click();
  await expect(dishPhoto).toBeVisible(); await expect(card.getByRole('heading', { name: 'À déguster avec' })).toHaveCount(0);
  const before = await (await request.get(`${base}/api/v1/restaurants/1/settings`)).json();
  expect(before.settings.ai_assistant_catalog?.pairings ?? []).toHaveLength(0);
  await save(page).click();
  await expect(notice(page)).toContainText('Enregistré');
  const after = await (await request.get(`${base}/api/v1/restaurants/1/settings`)).json();
  expect(after.settings.ai_assistant_catalog.pairings[0]).toMatchObject({
    source_item_id: fixture.dish_id, item_id: fixture.lemon_id, alcohol_free: true,
  });
});

test('owner switches from a Foody demo to restaurant text and media keys', async ({ page }) => {
  await install(page);
  let paidByRestaurant = false;
  const writes: unknown[] = [];
  await page.route('**/api/v1/restaurants/1/ai-provider', async route => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON();
      writes.push(body);
      paidByRestaurant = body.provider === 'anthropic';
    }
    await route.fulfill({ json: { provider: paidByRestaurant ? 'anthropic' : '', openai_configured: false,
      anthropic_configured: paidByRestaurant, demo_enabled: true, source: paidByRestaurant ? 'restaurant' : 'foody',
      effective_provider: paidByRestaurant ? 'anthropic' : 'openai' } });
  });
  await page.goto('/1/settings/ai-assistant');
  await page.locator('main').getByRole('link', {name: 'Compte IA et facturation', exact: true}).last().click();
  await expect(page.getByText('Démo prise en charge par Foody · OpenAI')).toBeVisible();
  await page.getByLabel('Fournisseur du restaurant').selectOption('anthropic');
  const secret = page.getByLabel('Clé API · Anthropic');
  await expect(secret).toHaveAttribute('type', 'password');
  await secret.fill('sk-ant-synthetic-restaurant');
  const media = page.getByLabel('Clé OpenAI pour les photos et l’audio (facultatif)');
  await expect(media).toHaveAttribute('type', 'password');
  await media.fill('sk-synthetic-media');
  await page.getByRole('button', { name: 'Enregistrer le compte IA' }).click();
  await expect(page.getByText('Facturation au restaurant · Claude (Anthropic)')).toBeVisible();
  await expect(secret).toHaveValue('');
  await expect(media).toHaveValue('');
  expect(writes).toEqual([{ provider: 'anthropic', anthropic_key: 'sk-ant-synthetic-restaurant', openai_key: 'sk-synthetic-media' }]);
  await page.getByLabel('Fournisseur du restaurant').selectOption('');
  await page.getByRole('button', { name: 'Enregistrer le compte IA' }).click();
  await expect(page.getByText('Démo prise en charge par Foody · OpenAI')).toBeVisible();
});

for (const [locale, title, feature] of [
  ['fr', 'Consommation IA', 'Lecture de bons de livraison'],
  ['en', 'AI usage', 'Delivery note import'],
  ['he', 'שימוש ב־AI', 'קריאת תעודות משלוח'],
]) {
  test('owner reviews monthly AI usage without billing · ' + locale, async ({ page }) => {
    await install(page, { locale });
    if (locale !== 'fr') await page.setViewportSize({ width: 390, height: 844 });
    const requests: string[] = [];
    let mode = 'active';
    await page.route('**/api/v1/restaurants/1/ai-provider', route => route.fulfill({ json: { provider: '', source: 'none' } }));
    await page.route('**/api/v1/restaurants/1/ai-usage?*', route => {
      const request = route.request();
      const month = new URL(request.url()).searchParams.get('month');
      requests.push(request.method() + '/' + request.headers()['x-restaurant-id']);
      const row = { month, restaurant_id: mode === 'wrong' ? 2 : 1, feature: 'stock_delivery', provider: 'openai',
        model: 'gpt-4.1-mini', payer: 'foody', calls: 12, input_tokens: 120, output_tokens: 240, foody_tokens: 0.0256,
        unpriced_calls: 1, cost_nano_usd: 123456000, rate_version: '2026-12-21' };
      const simulation = { restaurant_id: 1, revision: 3, included: 750, used: 850.0256, remaining: 0, overage_tokens: 100.0256, extra_token_minor: 6, overage_minor: 600,
        unpriced_calls: 1, lines: { assistant: { credits: 850, calls: 425, unpriced_calls: 0, cost_nano_usd: 2125425000, free: false },
          stock_delivery: { credits: 0.0256, calls: 12, unpriced_calls: 1, cost_nano_usd: 64000, free: false } } };
      return route.fulfill({ json: { month, currency: 'USD', simulation: month === '2025-01' ? undefined : simulation, rows: month === '2025-01' ? [] : [row] } });
    });
    await page.goto('/1/settings/ai-account');
    const usage = page.getByRole('region', { name: title });
    await expect(usage.getByText(feature, { exact: true })).toBeVisible();
    await expect(usage.getByText('360', { exact: true })).toBeVisible();
    await expect(usage.getByText('750', { exact: true })).toBeVisible();
    await expect(usage.getByRole('progressbar')).toHaveAttribute('value', '750');
    await expect(usage.getByText(/100[,.]0256 × .*0[,.]06.* = .*6[,.]00/)).toBeVisible();
    await expect(usage.getByText(/^0[,.]0256$/).first()).toBeVisible();
    await usage.locator('summary').click();
    await expect(usage.locator('details').getByText(/^0[,.]0256$/)).toBeVisible();
    await expect(usage.getByText('120', { exact: true })).toBeVisible();
    await expect(usage.getByText('240', { exact: true })).toBeVisible();
    expect(await usage.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
    mode = 'wrong';
    await usage.getByRole('button').click();
    await expect(usage.getByRole('alert')).toBeVisible();
    await expect(usage.locator('summary')).toHaveCount(0);
    mode = 'active';
    await usage.getByRole('button').click();
    await expect(usage.locator('summary')).toHaveCount(1);
    await usage.locator('input[type=month]').fill('2025-01');
    await expect(usage.locator('summary')).toHaveCount(0);
    await expect(usage.getByRole('status')).toBeVisible();
    await expect(usage.getByRole('progressbar')).toHaveCount(0);
    expect(new Set(requests)).toEqual(new Set(['GET/1']));
  });
}
