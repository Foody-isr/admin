import { test, expect, type Page } from '@playwright/test';
import { createFixture } from './fixtures.mjs';

async function install(page: Page, locale = 'en') {
  const fixture = createFixture({ library: true });
  const prepared = {plan:null as unknown,available_until:'2030-10-11',quantity:null as number|null, revision:0, conflict:false, writes:[] as unknown[]};
  await page.addInitScript(
    ({ locale }) => {
      localStorage.setItem('foody_restaurant_portal_session', 'fp1p.e30.fixture.00');
      localStorage.setItem(
        'foody_restaurant_user',
        JSON.stringify({
          id: 1,
          full_name: 'Demo',
          role: 'owner',
          email: 'demo@foody.test',
        }),
      );
      localStorage.setItem('foody_restaurant_ids', '[1]');
      localStorage.setItem('foody-admin-locale', locale);
    },
    { locale },
  );
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    if (new URL(request.url()).pathname.endsWith('/prepared-stock')) {
      if (request.method()==='PUT') {
        prepared.writes.push(request.postDataJSON());
        if (prepared.conflict) return route.fulfill({status:409,json:{error:'sales_stock_conflict'}});
        const input=request.postDataJSON(); expect(input.expected_revision).toBe(prepared.revision); prepared.plan=input.plan??null;prepared.quantity=input.quantity;prepared.available_until=input.available_until; prepared.revision++;
      }
      return route.fulfill({json:{plan_supported:true,plan:prepared.plan,today:"2030-10-10",quantity:prepared.quantity,revision:prepared.revision,available_until:prepared.available_until}});
    }
    const result = fixture.response(
      request.url(),
      request.method(),
      request.postDataJSON() ?? {},
      1,
    );
    await route.fulfill({
      status: result.status ?? 200,
      json: result.json ?? {},
    });
  });
  await page.route('**/*', (route) =>
    ['localhost', '127.0.0.1'].includes(new URL(route.request().url()).hostname)
      ? route.fallback()
      : route.abort(),
  );
  await page.goto('/1/menu/items/1?tab=availability');
  return Object.assign(fixture,{prepared});
}

const preparationDialog = (page: Page) =>
  page.getByRole('dialog', { name: 'Item preparation time', exact: true });

test('preparation modal cancels locally, applies a summary, then persists the calendar only on Save', async ({
  page,
}) => {
  const fixture = await install(page);
  await expect(page.locator('.item-execution-section')).toContainText(
    '1 hour 30 minutes',
  );
  await page
    .locator('.item-execution-section')
    .getByRole('button', { name: 'Edit', exact: true })
    .click();
  let dialog = preparationDialog(page);
  await dialog.getByRole('switch').click();
  await dialog
    .getByRole('combobox', { name: 'Minimum preparation time', exact: true })
    .selectOption('240');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.item-execution-section')).toContainText(
    '1 hour 30 minutes',
  );
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await page
    .locator('.item-execution-section')
    .getByRole('button', { name: 'Edit', exact: true })
    .click();
  dialog = preparationDialog(page);
  await dialog.getByRole('switch').click();
  await dialog
    .getByRole('combobox', { name: 'Minimum preparation time', exact: true })
    .selectOption('240');
  await dialog.getByRole('button', { name: 'Customize by day' }).click();
  for (const name of ['Thursday', 'Friday', 'Saturday', 'Sunday'])
    await dialog.getByRole('button', { name, exact: true }).click();
  await dialog
    .getByRole('combobox', { name: 'Order deadline' })
    .selectOption('0');
  await dialog
    .getByRole('button', { name: 'Add days with different conditions' })
    .click();
  const sunday = dialog.getByRole('group', { name: 'Schedule 2', exact: true });
  for (const name of ['Thursday', 'Friday', 'Saturday'])
    await sunday.getByRole('button', { name, exact: true }).click();
  await sunday
    .getByRole('combobox', { name: 'Order deadline' })
    .selectOption('2');
  await sunday.getByLabel('Before', { exact: true }).fill('18:00');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  expect(fixture.writes).toEqual([]);
  await expect(page.locator('.item-execution-section')).toContainText(
    '4 hours',
  );
  await expect(page.locator('.item-execution-section')).toContainText('18:00');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL('/1/menu/items');
  expect(fixture.items[0]).toMatchObject({
    preparation_lead_time_minutes: 240,
    preparation_schedule: [
      { days: [1, 2, 3], cutoff_days_before: 0, cutoff_time: '12:00' },
      { days: [0], cutoff_days_before: 2, cutoff_time: '18:00' },
    ],
  });
});

test('library stock Apply saves independently of a preparation draft and Cancel discards stock inputs', async ({page}) => {
 const fixture=await install(page);
 await page.locator('.item-execution-section').getByRole('button',{name:'Edit',exact:true}).click();
 const preparation=preparationDialog(page);
 await preparation.getByRole('switch').click();
 await preparation.getByRole('combobox',{name:'Minimum preparation time',exact:true}).selectOption('240');
 await preparation.getByRole('button',{name:'Apply',exact:true}).click();
 const edit=page.getByRole('button',{name:'Edit stock and availability',exact:true});
 await edit.click();
 const dialog=page.getByRole('dialog',{name:'Availability',exact:true});
 await dialog.getByRole('radio',{name:'Manually defined quantity',exact:true}).check();
 await dialog.getByRole('spinbutton').fill('12');
 await page.keyboard.press('Escape');
 expect(fixture.writes).toEqual([]);
 await edit.click();
 await expect(dialog.getByRole('radio',{name:'Quantity calculated from recipe',exact:true})).toBeChecked();
 await dialog.getByRole('radio',{name:'Manually defined quantity',exact:true}).check();
 await dialog.getByRole('spinbutton').fill('12');
 await dialog.getByRole('button',{name:'Apply',exact:true}).click();
 await expect(dialog).toHaveCount(0);
 expect(fixture.items[0]).toMatchObject({stock_quantity:12,stock_mode:'count'});
 expect(fixture.items[0]).not.toHaveProperty('preparation_lead_time_minutes',240);
 await expect(page.locator('.item-execution-section')).toContainText('4 hours');
 await page.getByRole('button',{name:'Save',exact:true}).click();
 await expect(page).toHaveURL('/1/menu/items');
 expect(fixture.items[0]).toMatchObject({stock_quantity:12,stock_mode:'count',preparation_lead_time_minutes:240});
});

for (const locale of ['fr', 'he'])
  test(`mobile ${locale} settings fit the screen with a reachable apply action`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await install(page, locale);
    await page.locator('.item-execution-section button').click();
    const dialog = page.locator('.item-settings-dialog');
    await dialog.getByRole('switch').click();
    await dialog.locator('.item-settings-stack > .item-settings-link').click();
    await expect(dialog.locator('.item-settings-primary')).toBeInViewport();
    expect(
      await dialog.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    expect(await dialog.getAttribute('dir')).toBe(
      locale === 'he' ? 'rtl' : 'ltr',
    );
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
  });

test('French summary separates weekday conditions and keeps a simple delay on one line', async ({
  page,
}) => {
  await install(page, 'fr');
  const summary = page.locator('.item-preparation-summary');
  await expect(summary.locator('p')).toHaveCount(1);
  await expect(summary.locator('span')).toHaveCount(0);
  await page
    .locator('.item-execution-section')
    .getByRole('button', { name: 'Modifier', exact: true })
    .click();
  const dialog = page.getByRole('dialog', {
    name: 'Temps de préparation de l’article',
    exact: true,
  });
  await dialog.getByRole('switch').click();
  await dialog
    .getByRole('combobox', {
      name: 'Temps de préparation minimum',
      exact: true,
    })
    .selectOption('240');
  await dialog
    .getByRole('button', { name: 'Personnaliser selon les jours' })
    .click();
  for (const name of ['jeudi', 'vendredi', 'samedi', 'dimanche'])
    await dialog.getByRole('button', { name, exact: true }).click();
  await dialog
    .getByRole('combobox', { name: 'Date limite de commande' })
    .selectOption('0');
  await dialog
    .getByRole('button', { name: 'Ajouter des jours avec d’autres conditions' })
    .click();
  const sunday = dialog.getByRole('group', { name: 'Créneau 2', exact: true });
  for (const name of ['jeudi', 'vendredi', 'samedi'])
    await sunday.getByRole('button', { name, exact: true }).click();
  await sunday
    .getByRole('combobox', { name: 'Date limite de commande' })
    .selectOption('2');
  await sunday.getByLabel('Avant', { exact: true }).fill('18:00');
  await dialog.getByRole('button', { name: 'Appliquer', exact: true }).click();
  await expect(summary.locator('p')).toHaveCount(2);
  await expect(summary.locator('strong').nth(0)).toHaveText(
    'Du lundi au mercredi :',
  );
  await expect(summary.locator('span').nth(1)).toHaveText(
    'Commander avant vendredi à 18:00.',
  );
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect(
      await summary.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    const first = await summary.locator('p').nth(0).boundingBox();
    const second = await summary.locator('p').nth(1).boundingBox();
    expect(second!.y).toBeGreaterThan(first!.y + first!.height);
  }
});


test('prepared stock is opt-in, saves only its own pool and requires reload after a conflict', async({page})=>{
  const fixture=await install(page);
  const editor=page.getByRole('region',{name:'Products already prepared'});
  await expect(editor.getByRole('checkbox')).not.toBeChecked();
  expect(fixture.prepared.writes).toEqual([]);
  await editor.getByRole('checkbox').check();
  await editor.getByLabel('Remaining prepared units').fill('3');
  await editor.getByRole('button',{name:'Apply',exact:true}).click();
  await expect(editor.getByRole('status')).toHaveText('Prepared stock saved.');
  expect(fixture.prepared.writes).toEqual([{quantity:3,expected_revision:0,available_until:'2030-10-11'}]);
  expect(fixture.writes).toEqual([]);
  fixture.prepared.conflict=true;
  await editor.getByLabel('Remaining prepared units').fill('5');
  await editor.getByRole('button',{name:'Apply',exact:true}).click();
  await expect(editor.getByRole('alert')).toBeVisible();
  await expect(editor.getByLabel('Remaining prepared units')).toHaveValue('5');
  await expect(editor.getByRole('button',{name:'Apply',exact:true})).toBeDisabled();
  fixture.prepared.quantity=2;fixture.prepared.revision++;
  await editor.getByRole('button',{name:'Reload current stock'}).click();
  await expect(editor.getByLabel('Remaining prepared units')).toHaveValue('2');
  await expect(editor.getByRole('alert')).toHaveCount(0);
  expect(fixture.prepared.writes).toHaveLength(2);
});


test('scheduled group shares prepared units and can switch from advance to same day', async({page}) => {
  const fixture = await install(page);
  const section = page.getByRole('region',{name:'Products already prepared'});
  await section.getByLabel('Use an independent shelf counter').check();
  await section.getByLabel('Remaining prepared units').fill('3');
  await section.getByLabel('Show in a scheduled menu group').check();
  const apply = section.getByRole('button',{name:'Apply',exact:true});
  await expect(apply).toBeDisabled();
  await section.getByLabel('Group name').fill('Friday counter');
  await section.getByLabel('Saturday').check();
  await expect(section.getByRole('note')).toContainText('Extend');
  await section.getByLabel('Saturday').uncheck();
  await section.getByLabel('Friday').check();
  await section.getByLabel('When can customers order?').selectOption('advance');
  await section.getByLabel('Orders open at').fill('18:00');
  await section.getByLabel('Closing time').fill('12:00');
  await apply.click();
  await expect(section.getByRole('status')).toHaveText('Prepared stock saved.');
  expect(fixture.prepared.plan).toEqual({group_name:'Friday counter',pickup:true,delivery:true,mode:'advance',days_before:1,weekdays:[5],opens_at:'18:00',closes_at:'12:00'});
  await section.getByLabel('When can customers order?').selectOption('same_day');
  await expect(apply).toBeDisabled();
  await section.getByLabel('Orders open at').fill('09:00');
  await section.getByLabel('Delivery',{exact:true}).uncheck();
  await apply.click();
  await expect(section.getByRole('status')).toHaveText('Prepared stock saved.');
  expect(fixture.prepared.plan).toMatchObject({mode:'same_day',days_before:0,delivery:false});
  await section.getByLabel('Show in a scheduled menu group').uncheck();
  await apply.click();
  await expect(section.getByRole('status')).toHaveText('Prepared stock saved.');
  expect(fixture.prepared.writes[2]).toMatchObject({quantity:3,plan:null,expected_revision:2});
});
