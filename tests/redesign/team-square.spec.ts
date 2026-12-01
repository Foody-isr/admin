import { test, expect, type Page } from '@playwright/test';
import { createFixture } from './fixtures.mjs';

async function install(page: Page, options: { locale?: string; theme?: string; permissions?: string[] } = {}) {
  const fixtureOptions = { empty: false, permissions: options.permissions };
  const fixture = createFixture(fixtureOptions);
  await page.addInitScript(({ locale, theme }) => {
    localStorage.setItem('foody_restaurant_portal_session', 'fp1p.e30.fixture.00');
    localStorage.setItem('foody_restaurant_user', JSON.stringify({ id: 1, full_name: 'Équipe démo', role: 'owner', email: 'demo@foody.test' }));
    localStorage.setItem('foody_restaurant_ids', '[1,2]');
    localStorage.setItem('foody-admin-locale', locale);
    localStorage.setItem('foody_admin_theme', theme);
  }, { locale: options.locale ?? 'fr', theme: options.theme ?? 'light' });
  await page.route('**/*', route => ['localhost', '127.0.0.1', 'square-fonts-production-f.squarecdn.com'].includes(new URL(route.request().url()).hostname) ? route.fallback() : route.abort());
  await page.route('**/api/v1/**', async route => {
    const request = route.request();
    const result = fixture.response(request.url(), request.method(), request.postDataJSON() ?? {}, Number(request.headers()['x-restaurant-id']) || 1);
    await route.fulfill({ status: result.status ?? 200, json: result.json ?? {} });
  });
  return fixture;
}

test('employees follow the measured Square header, search and three-column table', async ({ page }, info) => {
  const fixture = await install(page);
  await page.goto('/1/staff');
  await expect(page.getByRole('heading', { name: 'Employés', exact: true })).toBeVisible();
  await expect(page.locator('table thead th')).toHaveText(['Nom', 'Poste', 'Statut']);
  const search = await page.locator('.team-search input').boundingBox();
  expect(search).toMatchObject({ x: 304, y: 97, width: 280, height: 40 });
  const header = await page.locator('.team-members-table thead').boundingBox();
  expect(header?.height).toBe(64);
  expect(header?.y).toBe(161);
  const add = await page.getByRole('button', { name: 'Ajouter un employé', exact: true }).boundingBox();
  expect(add?.height).toBe(48);
  await expect(page.locator('.team-list-footer')).toContainText('2 employés');
  await page.screenshot({ path: info.outputPath('employees-fr.png'), animations: 'disabled' });
  expect(fixture.writes).toEqual([]);
});

test('employee search, sorting, role filtering and export use the visible team', async ({ page }) => {
  const fixture = await install(page);
  await page.goto('/1/staff');
  await page.getByRole('searchbox', { name: 'Rechercher', exact: true }).fill('coordination');
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await page.getByRole('searchbox', { name: 'Rechercher', exact: true }).fill('');
  await page.getByRole('button', { name: 'Nom', exact: true }).click();
  await expect(page.locator('thead th').first()).toHaveAttribute('aria-sort', 'descending');
  await page.getByRole('button', { name: 'Poste', exact: true }).click();
  await page.getByRole('dialog').getByRole('checkbox', { name: 'Accueil', exact: true }).check();
  await page.getByRole('dialog').getByRole('button', { name: 'Appliquer', exact: true }).click();
  await expect(page.locator('tbody tr')).toHaveCount(1);
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exporter', exact: true }).click();
  expect((await downloading).suggestedFilename()).toBe('foody-team-1.csv');
  expect(fixture.writes).toEqual([]);
});

test('member details keep role, invitation and PIN status; owner cannot be removed', async ({ page }) => {
  const fixture = await install(page);
  await page.goto('/1/staff');
  await page.getByRole('button', { name: 'Équipe démo', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('owner@foody.test');
  await expect(page.getByRole('dialog')).toContainText('Configuré');
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Supprimer', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Équipe démo', exact: true })).toBeFocused();
  await page.getByRole('button', { name: /Responsable démo/ }).click();
  await expect(page.getByRole('dialog')).toContainText('Non configuré');
  await page.getByRole('dialog').getByRole('combobox').selectOption('2');
  await expect.poll(() => fixture.staff[1].role_id).toBe(2);
  await page.getByRole('dialog').getByRole('button', { name: 'Renvoyer l’invitation de configuration', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('status')).toBeVisible();
});

test('employee invitation retains failed input and reports the actual email result', async ({ page }, info) => {
  const fixture = await install(page);
  await page.setViewportSize({ width: 1440, height: 716 });
  await page.goto('/1/staff');
  const capture = async (screen: string) => {
    await page.mouse.move(0, 0);
    await page.screenshot({ path: info.outputPath(`employee-${screen}-fr.png`), animations:'disabled', style: 'nextjs-portal { display: none }' });
  };
  await page.getByRole('button', { name: 'Ajouter un employé', exact: true }).click();
  const editor = page.getByRole('dialog');
  const progress = editor.getByRole('list', { name: 'Ajouter un employé' });
  await expect(progress.getByRole('listitem')).toHaveCount(4);
  await expect(progress.locator('[aria-current="step"]')).toHaveText('Profil');
  expect(await progress.getByRole('listitem').first().boundingBox()).toMatchObject({ x:36, y:24, width:336, height:4 });
  expect(await editor.getByRole('button', { name:'Fermer' }).boundingBox()).toMatchObject({ x:32, y:60, width:48, height:48 });
  await editor.getByLabel('Nom préféré').fill('Camille');
  await editor.getByLabel('Nom', { exact: true }).fill('Démo');
  await editor.getByLabel('Numéro de téléphone', { exact: true }).fill('06 00 00 00 00');
  await editor.getByLabel('Adresse courriel', { exact: true }).fill('new@foody.test');
  expect(await editor.getByLabel('Nom préféré').boundingBox()).toMatchObject({ x:420, y:298, width:292, height:64 });
  await page.evaluate(() => document.fonts.ready);
  await editor.getByRole('heading', { name: 'Profil' }).click();
  await capture('profile');
  await editor.getByRole('button', {name:'Suivant'}).click();
  await expect(progress.locator('[aria-current="step"]')).toHaveText('Tâches');
  await expect(editor.getByText(/type de paie|pourboires|heures supplémentaires/i)).toHaveCount(0);
  expect(await editor.locator('.team-job').boundingBox()).toMatchObject({ x:420, y:286, width:600, height:48 });
  await editor.getByRole('combobox', { name: 'Poste principal' }).click();
  await capture('jobs-picker');
  await page.getByRole('option', { name: 'Accueil' }).click();
  await editor.getByRole('heading', { name: 'Tâches' }).click();
  await capture('jobs');
  await editor.getByRole('button', {name:'Suivant'}).click();
  await expect(progress.locator('[aria-current="step"]')).toHaveText('Accès');
  expect(await editor.getByRole('button', {name:'Ensemble d’autorisations', exact:true}).boundingBox()).toMatchObject({ x:420, y:296, width:600, height:64 });
  await capture('access-empty');
  await editor.getByRole('button', {name:'Ensemble d’autorisations', exact:true}).click();
  await page.getByRole('option', {name:/Équipe événementielle/}).click();
  await expect(editor.getByText(/Facultative pour ce rôle/)).toBeVisible();
  await capture('access');
  await editor.locator('summary').click();
  await expect(editor.locator('details li')).toHaveCount(1);
  await editor.getByRole('button', {name:'Suivant'}).click();
  await expect(editor.getByRole('heading', {name:'Passer en revue'})).toBeVisible();
  await expect(progress.locator('[aria-current="step"]')).toHaveText('Passer en revue');
  expect(await editor.getByRole('button', {name:/^Profil.*Camille/}).boundingBox()).toMatchObject({ x:420, y:220, width:600, height:80 });
  await capture('review');
  expect(fixture.writes).toEqual([]);
  let fail = true;
  let finishRequest!: () => void;
  const pending = new Promise<void>(resolve => { finishRequest = resolve; });
  await page.route('**/api/v1/restaurants/1/staff/invite', async route => {
    if (fail) {
      await pending;
      return route.fulfill({ status: 503, json: { error: 'Invitation indisponible (test)' } });
    }
    const result = fixture.response(route.request().url(), 'POST', route.request().postDataJSON(), 1);
    return route.fulfill({ json: result.json });
  });
  await editor.getByRole('button', { name: /^OK.*Envoyer l’invitation/ }).click();
  try {
    await expect(editor.getByRole('button', { name: /^OK/ })).toBeDisabled();
    await expect(editor.getByRole('button', { name: /^Profil.*Camille/ })).toBeDisabled();
    await capture('review-saving');
  } finally {
    finishRequest();
  }
  await expect(editor.getByRole('alert')).toContainText('Invitation indisponible');
  await expect(editor.getByRole('button', { name: /Profil.*Camille Démo/ })).toBeVisible();
  fail = false;
  await editor.getByRole('button', { name: /^OK.*Envoyer l’invitation/ }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: /new@foody.test/ })).toBeVisible();
  expect(fixture.staff.at(-1)).toMatchObject({full_name:'Camille Démo', job_ids:[1], role_id:2});
});

test('editing a selected permission set returns to the same employee invitation', async ({ page }, info) => {
  const fixture = await install(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/1/staff');
  await page.getByRole('button', { name: 'Ajouter un employé', exact: true }).click();
  let invitation = page.getByRole('dialog', { name: 'Profil', exact: true });
  await invitation.getByLabel('Nom préféré').fill('Camille');
  await invitation.getByLabel('Adresse courriel', { exact: true }).fill('camille@foody.test');
  await invitation.getByRole('button', { name: 'Suivant' }).click();
  invitation = page.getByRole('dialog', { name: 'Tâches', exact: true });
  await invitation.getByRole('combobox', { name: 'Poste principal' }).click();
  await page.getByRole('option', { name: 'Accueil' }).click();
  await invitation.getByRole('button', { name: 'Suivant' }).click();

  const access = page.getByRole('dialog', { name: 'Accès', exact: true });
  await access.getByRole('button', { name: 'Ensemble d’autorisations', exact: true }).click();
  const filter = page.getByRole('combobox', { name: 'Filtrer les ensembles d’autorisations' });
  await expect(filter).toBeFocused();
  const option = page.getByRole('option', { name: /Équipe événementielle/ });
  const row = await option.boundingBox();
  const metadata = await option.getByText('Droits accordés · 1', { exact: true }).boundingBox();
  expect(row && metadata && metadata.y + metadata.height <= row.y + row.height).toBe(true);
  await page.screenshot({ path: info.outputPath('invite-permission-picker-mobile.png'), animations: 'disabled' });
  await filter.fill('événementielle');
  await expect(page.getByRole('option')).toHaveCount(1);
  await filter.press('Enter');
  const edit = access.getByRole('button', { name: 'Modifier Équipe événementielle — coordination', exact: true });
  await edit.click();
  const roleEditor = page.getByRole('dialog', { name: 'Équipe événementielle — coordination', exact: true });
  await expect(roleEditor.getByRole('textbox', { name: 'Nom', exact: true })).toHaveValue('Équipe événementielle — coordination');
  await roleEditor.getByRole('button', { name: 'Fermer', exact: true }).click();
  await expect(edit).toBeFocused();
  expect(fixture.writes).toEqual([]);

  await edit.click();
  await roleEditor.getByRole('textbox', { name: 'Nom', exact: true }).fill('Équipe salle');
  await roleEditor.getByRole('navigation').getByRole('button', { name: /Personnel/ }).click();
  await roleEditor.getByRole('checkbox', { name: 'Voir le personnel', exact: true }).check();
  await roleEditor.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(access.getByRole('button', { name: 'Modifier Équipe salle', exact: true })).toBeVisible();
  expect(fixture.writes).toEqual(['/api/v1/restaurants/1/roles/2']);
  expect(fixture.roles[1].permissions.map(p => p.permission)).toContain('staff.view');
  await page.screenshot({ path: info.outputPath('invite-access-mobile.png'), animations: 'disabled' });
  await access.getByRole('button', { name: 'Suivant' }).click();
  const review = page.getByRole('dialog', { name: 'Passer en revue' });
  await expect(review.getByRole('button', { name: /Profil.*Camille.*camille@foody.test/ })).toBeVisible();
  await expect(review.getByRole('button', { name: /Tâches.*Accueil/ })).toBeVisible();
  await expect(review.getByRole('button', { name: /Accès.*Équipe salle/ })).toBeVisible();
  await review.getByRole('button', { name: 'Envoyer l’invitation' }).click();
  await expect(review).toHaveCount(0);
  expect(fixture.staff.at(-1)).toMatchObject({ full_name: 'Camille', job_ids: [1], role_id: 2 });
});

test('permissions use the Square banner and searchable table; PIN manager only reads setup', async ({ page }, info) => {
  const fixture = await install(page);
  await page.goto('/1/roles');
  await expect(page.getByRole('heading', { name: 'Autorisations', exact: true })).toBeVisible();
  await expect(page.locator('table thead th')).toHaveText(['Nom', 'Accès', 'Double authentification', 'Membres de l’équipe']);
  expect(await page.locator('.team-passcodes').boundingBox()).toMatchObject({ x: 312, y: 98, height: 104 });
  expect(await page.locator('.team-search input').boundingBox()).toMatchObject({ x: 312, y: 226, width: 280, height: 48 });
  expect((await page.locator('.team-roles-table').boundingBox())?.y).toBe(292);
  await page.screenshot({ path: info.outputPath('permissions-fr.png'), animations: 'disabled' });
  await page.getByRole('searchbox').fill('événementielle');
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await page.getByRole('searchbox').fill('aucun résultat');
  await expect(page.locator('tbody tr')).toHaveCount(0);
  await page.getByRole('button', { name: 'Gérer les codes confidentiels', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('Non configuré');
  await page.getByRole('dialog').getByRole('link', { name: /Responsable démo/ }).click();
  await expect(page).toHaveURL('/1/staff?member=2');
  await expect(page.getByRole('dialog')).toContainText('coordination@foody.test');
  expect(fixture.writes).toEqual([]);
});

test('permission changes save exactly the chosen keys and preserve system role identity', async ({ page }, info) => {
  const fixture = await install(page);
  await page.goto('/1/roles');
  await page.getByRole('button', { name: 'Gérant', exact: true }).click();
  const editor = page.getByRole('dialog');
  await expect(editor.getByLabel('Nom', { exact: true })).toBeDisabled();
  await editor.getByRole('navigation').getByRole('button', { name:/Personnel/ }).click();
  await editor.getByRole('checkbox', {name:'Gérer le personnel',exact:true}).check();
  await page.screenshot({ path: info.outputPath('permissions-editor-fr.png'), animations: 'disabled' });
  await editor.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(editor).toHaveCount(0);
  expect(fixture.roles[0].name).toBe('Manager');
  expect(fixture.roles[0].permissions.map(value => value.permission)).toContain('staff.manage');
});

test('restaurant role MFA persists and protected roles keep their mandatory rule', async ({ page }) => {
  await install(page);
  await page.goto('/1/roles');
  await page.getByRole('button', { name: 'Gérant', exact: true }).click();
  const editor = page.getByRole('dialog');
  const option = editor.getByRole('checkbox', { name: 'Exiger la double authentification pour ce rôle' });
  await expect(editor.getByText('Obligatoire', { exact: true })).toBeVisible();
  await expect(option).toHaveCount(0);
  await editor.getByRole('button', { name: 'Fermer', exact: true }).click();
  await page.getByRole('button', { name: /Équipe événementielle/ }).click();
  await option.check();
  await editor.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Équipe événementielle' })).toContainText('Imposée par le restaurant');
  await page.goto('/1/staff');
  await page.getByRole('button', { name: 'Ajouter un employé', exact: true }).click();
  await editor.getByLabel('Nom préféré').fill('Exemple');
  await editor.getByLabel('Adresse courriel', {exact:true}).fill('invite@example.test');
  await editor.getByRole('button', {name:'Suivant'}).click();
  await editor.getByRole('button', {name:'Suivant'}).click();
  await editor.getByRole('button', {name:'Ensemble d’autorisations', exact:true}).click();
  await page.getByRole('option', {name:/Équipe événementielle/}).click();
  await expect(editor.getByText(/Imposée par le restaurant/)).toBeVisible();
});

test('closing a changed permission set requires discarding', async ({ page }) => {
  const fixture = await install(page);
  await page.goto('/1/roles');
  await page.getByRole('button', { name: 'Créer un ensemble d’autorisations', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Nom', { exact: true }).fill('Brouillon');
  await page.getByRole('dialog').getByRole('button', { name: 'Fermer', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Annuler', exact: true }).click();
  await expect(page.getByRole('dialog').getByLabel('Nom', { exact: true })).toHaveValue('Brouillon');
  expect(fixture.writes).toEqual([]);
});

for (const variant of [
  { locale: 'fr', theme: 'light', width: 375, height: 812 },
  { locale: 'he', theme: 'dark', width: 1440, height: 900 },
]) test(`team workspaces and editors fit ${variant.locale} ${variant.width}`, async ({ page }, info) => {
  await install(page, variant);
  await page.setViewportSize(variant);
  for (const path of ['staff', 'roles']) {
    await page.goto(`/1/${path}`);
    await expect(page.locator('.team-page-header')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`${path}-${variant.locale}.png`), animations: 'disabled' });
    await page.locator('.team-page-actions > button').last().click();
    await expect(page.getByRole('dialog')).toBeVisible();
    expect(await page.getByRole('dialog').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`${path}-editor-${variant.locale}.png`), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
});

test('staff readers see details but no staff or permission mutation controls', async ({ page }) => {
  const fixture = await install(page, { permissions: ['staff.view'] });
  await page.goto('/1/staff');
  await expect(page.getByRole('heading', { name: 'Employés', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ajouter un employé', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: /Responsable démo/ }).click();
  await expect(page.getByRole('dialog').getByRole('combobox')).toHaveCount(0);
  await expect(page.getByRole('dialog').getByRole('button', { name: /invitation/i })).toHaveCount(0);
  await page.keyboard.press('Escape');
  expect(fixture.writes).toEqual([]);
});

test('staff managers can inspect permission sets without editing permissions', async ({ page }) => {
  const fixture = await install(page, { permissions: ['staff.manage'] });
  await page.goto('/1/roles');
  await expect(page.getByRole('heading', { name: 'Autorisations', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Créer un ensemble d’autorisations', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Gérant', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Enregistrer', exact: true })).toHaveCount(0);
  for (const checkbox of await page.getByRole('dialog').getByRole('checkbox').all()) await expect(checkbox).toBeDisabled();
  await page.goto('/1/staff');
  await page.getByRole('button', { name: 'Ajouter un employé' }).click();
  const invitation = page.getByRole('dialog');
  await invitation.getByLabel('Nom préféré').fill('Alex');
  await invitation.getByLabel('Adresse courriel', { exact: true }).fill('alex@foody.test');
  await invitation.getByRole('button', { name: 'Suivant' }).click();
  await invitation.getByRole('button', { name: 'Suivant' }).click();
  await invitation.getByRole('button', { name: 'Ensemble d’autorisations', exact: true }).click();
  await expect(page.getByRole('option', { name: 'Créer un ensemble d’autorisations', exact: true })).toHaveCount(0);
  await page.getByRole('option', { name: /Gérant/ }).click();
  await expect(invitation.getByRole('button', { name: 'Modifier Gérant', exact: true })).toHaveCount(0);
  expect(fixture.writes).toEqual([]);
});


test('new permission sets keep their draft after a failed save and persist only on explicit save', async ({ page }) => {
  const fixture = await install(page);
  await page.goto('/1/roles');
  await page.getByRole('button', { name: 'Créer un ensemble d’autorisations', exact: true }).click();
  const editor = page.getByRole('dialog');
  await editor.getByLabel('Nom', { exact: true }).fill('Équipe de démonstration');
  await editor.getByRole('radio', {name:/Avancé/}).check();
  await editor.getByRole('button', {name:'Personnaliser', exact:true}).click();
  await editor.getByRole('searchbox').fill('Gérer le personnel');
  await editor.getByRole('checkbox', {name:'Gérer le personnel', exact:true}).check();
  await editor.getByRole('button', {name:'Suivant', exact:true}).click();
  expect(fixture.writes).toEqual([]);
  let fail = true;
  await page.route('**/api/v1/restaurants/1/roles', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    if (fail) return route.fulfill({ status: 503, json: { error: 'Enregistrement indisponible (test)' } });
    const result = fixture.response(route.request().url(), 'POST', route.request().postDataJSON(), 1);
    return route.fulfill({ json: result.json });
  });
  await editor.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(editor.getByRole('alert')).toContainText('Enregistrement indisponible');
  await expect(editor.getByLabel('Nom', { exact: true })).toHaveValue('Équipe de démonstration');
  await expect(editor.getByText('Droits accordés · 3')).toBeVisible();
  fail = false;
  await editor.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(editor).toHaveCount(0);
  expect(fixture.roles.at(-1)?.permissions.map(value => value.permission)).toEqual(['orders.view','orders.manage','staff.manage']);
});

test('an invitation can create a second job and a permission set, then edit its review without sending twice', async ({page}) => {
  const fixture = await install(page);
  await page.goto('/1/staff');
  await page.getByRole('button', {name:'Ajouter un employé'}).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('Nom préféré').fill('Alex');
  await dialog.getByLabel('Adresse courriel', {exact:true}).fill('alex@example.test');
  await dialog.getByRole('button', {name:'Suivant'}).click();
  const primary = dialog.getByRole('combobox', {name:'Poste principal'});
  await primary.click();
  await primary.press('Escape');
  await expect(primary).toHaveAttribute('aria-expanded', 'false');
  await primary.fill('acc');
  await primary.press('ArrowDown');
  await primary.press('Enter');
  await expect(primary).toHaveValue('Accueil');
  await dialog.getByRole('button', {name:'Ajouter une autre tâche'}).click();
  await dialog.getByRole('combobox', {name:'Poste supplémentaire'}).fill('Terrasse');
  await page.getByRole('option', {name:'Créer un nouveau poste', exact:true}).click();
  const job = page.getByRole('dialog', {name:'Créer un poste'});
  await expect(job.getByLabel('Intitulé du poste')).toHaveValue('Terrasse');
  await job.getByRole('button', {name:'Enregistrer'}).click();
  await expect(dialog.getByRole('combobox', {name:'Poste supplémentaire'})).toHaveValue('Terrasse');
  await dialog.getByRole('button', {name:'Suivant'}).click();
  await dialog.getByRole('button', {name:'Ensemble d’autorisations', exact:true}).click();
  await page.getByRole('option', {name:'Créer un ensemble d’autorisations'}).click();
  dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name:'Nom', exact:true }).fill('Service terrasse');
  await dialog.getByRole('button', {name:'Enregistrer'}).click();
  await expect(dialog.getByRole('button',{name:/Ensemble d’autorisations.*Service terrasse/})).toBeVisible();
  await dialog.getByRole('button',{name:'Suivant'}).click();
  await dialog.getByRole('button',{name:/Profil.*Alex/}).click();
  await expect(dialog.getByLabel('Adresse courriel',{exact:true})).toHaveValue('alex@example.test');
  await dialog.getByRole('button',{name:'Suivant'}).click();
  await expect(dialog.getByRole('button',{name:/Tâches.*Accueil.*Terrasse/})).toBeVisible();
  expect(fixture.writes.filter(p => p.endsWith('/invite'))).toEqual([]);
  await dialog.getByRole('button',{name:'Envoyer l’invitation'}).click();
  await expect(dialog).toHaveCount(0);
  expect(fixture.writes.filter(p => p.endsWith('/invite'))).toHaveLength(1);
  expect(fixture.staff.at(-1)).toMatchObject({full_name:'Alex',job_ids:[1,2],role_id:3});
});
