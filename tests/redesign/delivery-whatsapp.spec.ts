import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import { createFixture } from './fixtures.mjs';
import type { DeliveryRoute } from '../../src/lib/delivery';
import type { OrderWhatsAppPreview } from '../../src/lib/api';

const day = '2026-10-23';
const route = (id: number, orders: number[]): DeliveryRoute => ({
  id, restaurant_id: 1, courier_id: id, date: day, status: 'draft', routing_provider: 'google',
  planned_departure_at: `${day}T08:00:00+03:00`, total_distance_m: 1000, est_duration_s: 1800,
  customer_window_minutes: 90,
  stops: orders.map((orderId, index) => ({ id: orderId, order_id: orderId, sequence: index + 1, status: 'pending', customer_name: `Client démo ${orderId}`, customer_phone: '+12025550123', address: '1 Rue de démonstration', city: 'Ville démo', distance_from_prev_m: 500, eta_seconds: 1800, total_amount: 100, needs_geocode: false, lat: 32.1, lng: 34.1 })),
});
const preview = (id: number): OrderWhatsAppPreview => ({ id: `preview-${id}`, kind: 'delivery_reminder', status: 'ready', provider: 'meta', from: '+12025550124', recipient: '+12025550123', language: 'fr', message: `Bonjour Client démo ${id}, livraison demain entre 08H30 et 10H00. Livreur démo : +12025550125.` });

async function install(page: Page, locale = 'fr') {
  const fixture = createFixture();
  const state = { routes: [route(1, [1001, 1002]), route(2, [1003])], previews: {} as Record<number, OrderWhatsAppPreview>, previewWrites: [] as number[], sends: [] as { id: number; body: unknown; rid?: string }[], failPreview: new Set<number>(), failSend: new Set<number>(), changedSend: new Set<number>(), socket: undefined as WebSocketRoute | undefined, beforeSend: undefined as ((id: number) => Promise<void>) | undefined };
  await page.routeWebSocket(/\/ws\?/, socket => { state.socket = socket; });
  await page.clock.install({ time: new Date('2026-10-22T12:00:00+03:00') });
  await page.addInitScript(({ locale }) => {
    localStorage.setItem('foody_restaurant_portal_session', 'fp1p.e30.fixture.00');
    localStorage.setItem('foody_restaurant_user', JSON.stringify({ id: 1, full_name: 'Équipe démo', role: 'owner' }));
    localStorage.setItem('foody_restaurant_ids', '[1]');
    localStorage.setItem('foody-admin-locale', locale);
  }, { locale });
  await page.route('**/api/v1/**', async intercepted => {
    const request = intercepted.request(), url = new URL(request.url()), path = url.pathname;
    const rid = request.headers()['x-restaurant-id'];
    const message = path.match(/\/restaurants\/1\/whatsapp\/orders\/(\d+)\/(preview|send)$/);
    if (message) {
      const id = Number(message[1]);
      if (message[2] === 'preview') {
        state.previewWrites.push(id);
        expect(request.postDataJSON()).toEqual({ kind: 'delivery_reminder' });
        if (state.failPreview.has(id)) return intercepted.fulfill({ status: 422, json: { error: 'whatsapp_preview_unavailable' } });
        return intercepted.fulfill({ json: state.previews[id] ?? preview(id) });
      }
      state.sends.push({ id, body: request.postDataJSON(), rid });
      if (state.beforeSend) await state.beforeSend(id);
      if (state.changedSend.has(id)) return intercepted.fulfill({ status: 409, json: { error: 'whatsapp_preview_changed', details: { status: 'changed' } } });
      if (state.failSend.has(id)) { state.previews[id] = { ...preview(id), status: 'unknown', send_blocked_reason: 'already_attempted', previous_status: 'unknown' }; return intercepted.abort(); }
      state.previews[id] = { ...preview(id), status: 'accepted', send_blocked_reason: 'already_attempted', previous_status: 'accepted' };
      return intercepted.fulfill({ json: { status: 'accepted' } });
    }
    if (path === '/api/v1/delivery/routes') {
      const routes = url.searchParams.get('scope') === 'open' ? state.routes : state.routes.filter(route => route.date === url.searchParams.get('date'));
      return intercepted.fulfill({ json: { routes } });
    }
    if (path === '/api/v1/orders') return intercepted.fulfill({ json: { orders: [], total: 0 } });
    if (/\/restaurants\/\d+\/staff$/.test(path)) return intercepted.fulfill({ json: { staff: [{ id: 1, full_name: 'Livreur démo 1', role: 'courier' }, { id: 2, full_name: 'Livreur démo 2', role: 'courier' }] } });
    if (path === '/api/v1/public/delivery/map-viewport') return intercepted.fulfill({json:{copyright:'Synthetic map data'}});
    if (path === '/api/v1/public/delivery/map-config') return intercepted.fulfill({ json: { provider: 'google', tile_url: '/api/v1/public/delivery/map/google/{z}/{x}/{y}.png' } });
    if (path.includes('/public/delivery/map/')) return intercepted.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"/>' });
    const response = fixture.response(request.url(), request.method(), request.postDataJSON() ?? {}, Number(rid) || 1);
    return intercepted.fulfill({ status: response.status ?? 200, json: response.json ?? {} });
  });
  await page.route('**/*', intercepted => {
    const url = new URL(intercepted.request().url());
    if (['localhost', '127.0.0.1'].includes(url.hostname) || url.pathname.startsWith('/api/v1/')) return intercepted.fallback();
    return intercepted.abort();
  });
  return state;
}
async function open(page: Page) {
  await page.goto('/1/orders/deliveries');
  await page.getByLabel('Date des tournées', { exact: true }).fill(day);
  await page.getByRole('button', { name: 'Rappels WhatsApp', exact: true }).click();
  return page.getByRole('dialog', { name: 'Rappels WhatsApp', exact: true });
}

test('previews cover every courier on the selected date without sending and show actual server text', async ({ page }) => {
  const state = await install(page);
  const drawer = await open(page);
  await expect(drawer.getByText('À envoyer : 3 / 3', { exact: true })).toBeVisible();
  await expect(drawer.getByRole('textbox', { name: 'Aperçu du message pour Client démo 1001', exact: true })).toHaveValue(preview(1001).message);
  await expect(drawer.getByRole('textbox').first()).toHaveAttribute('readonly', '');
  await expect(drawer.getByRole('heading', { name: /Tournée 1.*Livreur démo 1/ })).toBeVisible();
  await expect(drawer.getByRole('heading', { name: /Tournée 2.*Livreur démo 2/ })).toBeVisible();
  await expect(drawer.getByRole('link', { name: 'Configurer l’envoi automatique dans Parcours de commande', exact: true })).toHaveAttribute('href', '/1/settings/orders/workflow');
  expect(Array.from(new Set(state.previewWrites)).sort()).toEqual([1001, 1002, 1003]);
  expect(state.sends).toEqual([]);
});

test('one confirmation sends ready clients across routes and excludes previous or unavailable attempts', async ({ page }) => {
  const state = await install(page);
  state.previews[1002] = { ...preview(1002), send_blocked_reason: 'already_attempted', previous_status: 'accepted' };
  state.failPreview.add(1003);
  const drawer = await open(page);
  await expect(drawer.getByText('À envoyer : 1 / 3', { exact: true })).toBeVisible();
  await drawer.getByRole('button', { name: 'Envoyer 1 rappel', exact: true }).click();
  const confirmation = page.getByRole('alertdialog');
  await expect(confirmation).toContainText('Chaque client reçoit uniquement son propre rappel');
  expect(state.sends).toEqual([]);
  await confirmation.getByRole('button', { name: 'Envoyer 1 rappel', exact: true }).click();
  await expect(drawer.getByText('À envoyer : 0 / 3', { exact: true })).toBeVisible();
  expect(state.sends).toEqual([{ id: 1001, body: { preview_id: 'preview-1001' }, rid: '1' }]);
});

test('individual customer action prepares and sends only that customer', async ({ page }) => {
  const state = await install(page);
  state.routes = [route(1, [1001])];
  await page.goto('/1/orders/deliveries');
  await page.getByLabel('Date des tournées', { exact: true }).fill(day);
  await page.getByRole('button', { name: 'WhatsApp au client', exact: true }).first().click();
  const drawer = page.getByRole('dialog', { name: 'Rappels WhatsApp', exact: true });
  await expect(drawer.getByText('À envoyer : 1 / 1', { exact: true })).toBeVisible();
  await drawer.getByRole('button', { name: 'Envoyer ce rappel', exact: true }).click();
  await expect(drawer.getByText('Demande d’envoi acceptée', { exact: true })).toBeVisible();
  expect(Array.from(new Set(state.previewWrites))).toEqual([1001]);
  expect(state.sends.map(row => row.id)).toEqual([1001]);
});

test('a customer already reminded can receive an updated day-of window and courier in WhatsApp', async ({ page }) => {
  const state = await install(page);
  await page.clock.setFixedTime(new Date(`${day}T08:00:00+03:00`));
  state.routes = [route(2, [1001])];
  state.previews[1001] = { ...preview(1001), send_blocked_reason: 'already_attempted', previous_status: 'accepted' };
  await page.route('**/api/v1/orders/1001?**', request => request.fulfill({ json: {
    order: { id: 1001, order_type: 'delivery', status: 'out_for_delivery', courier_id: 2, courier_name: 'Remplaçante démo',
      courier_phone: '+12025550126', customer_phone: '+12025550123', customer_locale: 'fr' },
    customer_contact: { whatsapp_phone: '+12025550127' },
  } }));
  await page.route('**/api/v1/delivery/orders/1001/customer-window?**', request => request.fulfill({ json: {
    window: { start: `${day}T09:40:00+03:00`, end: `${day}T11:10:00+03:00`, timezone: 'Asia/Jerusalem' },
  } }));

  await page.goto(`/1/orders/deliveries?date=${day}`);
  await page.getByLabel('Carte et détail de l’arrêt').getByRole('button', { name: 'Informer du changement' }).click();
  const drawer = page.getByRole('dialog', { name: 'Informer du changement' });
  const link = drawer.getByRole('link', { name: 'Ouvrir WhatsApp' });
  await expect(link).toBeVisible();
  const url = new URL((await link.getAttribute('href'))!);
  expect(url.searchParams.get('phone')).toBe('12025550127');
  const message = 'Bonjour, voici la mise à jour de votre livraison n°1001.\nCréneau prévu vendredi 23 octobre, 09:40–11:10\nLivreur Remplaçante démo · +12025550126';
  await expect(drawer.getByRole('textbox')).toHaveValue(message);
  expect(url.searchParams.get('text')).toBe(message);
  expect(state.previewWrites).toEqual([]);
  expect(state.sends).toEqual([]);
});

test('future preview stays readable before J1 and offers no sending', async ({ page }) => {
  const state = await install(page);
  state.routes = [route(1, [1001])];
  state.previews[1001] = { ...preview(1001), send_blocked_reason: 'not_due' };
  const drawer = await open(page);
  await expect(drawer.getByText('L’envoi ouvre la veille de la livraison', { exact: false })).toBeVisible();
  await expect(drawer.getByRole('textbox').first()).toHaveValue(preview(1001).message);
  await expect(drawer.getByRole('button', { name: 'Envoyer 0 rappels', exact: true })).toBeDisabled();
  expect(state.sends).toEqual([]);
});

test('a lost send response is not retried while the other clients are processed', async ({ page }) => {
  const state = await install(page);
  state.failSend.add(1001);
  const drawer = await open(page);
  await expect(drawer.getByText('À envoyer : 3 / 3', { exact: true })).toBeVisible();
  await drawer.getByRole('button', { name: 'Envoyer 3 rappels', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Envoyer 3 rappels', exact: true }).click();
  await expect(drawer.getByText('À envoyer : 0 / 3', { exact: true })).toBeVisible();
  await expect(drawer.getByText('Statut à vérifier', { exact: true })).toBeVisible();
  expect(state.sends.map(row => row.id)).toEqual([1001, 1002, 1003]);
  await drawer.getByRole('button', { name: 'Actualiser les aperçus', exact: true }).click();
  await expect(drawer.getByText('À envoyer : 0 / 3', { exact: true })).toBeVisible();
  expect(state.sends.map(row => row.id)).toEqual([1001, 1002, 1003]);
});

test('a server-rejected stale preview stops the remaining batch until refreshed', async ({ page }) => {
  const state = await install(page);
  state.changedSend.add(1001);
  const drawer = await open(page);
  await expect(drawer.getByText('À envoyer : 3 / 3', { exact: true })).toBeVisible();
  await drawer.getByRole('button', { name: 'Envoyer 3 rappels', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Envoyer 3 rappels', exact: true }).click();
  await expect(drawer.getByRole('alert').filter({ hasText: 'La tournée a changé' })).toBeVisible();
  expect(state.sends.map(row => row.id)).toEqual([1001]);
  await expect(drawer.getByRole('button', { name: 'Envoyer 3 rappels', exact: true })).toBeDisabled();
});

test('Hebrew mobile previews keep text direction and avoid horizontal overflow', async ({ page }, info) => {
  const state = await install(page, 'he');
  state.routes = [route(1, [1001])];
  state.previews[1001] = { ...preview(1001), language: 'he', message: 'שלום לקוח לדוגמה, המשלוח מחר בין 08:30 ל־10:00. השליח לדוגמה.' };
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/1/orders/deliveries');
  await page.locator('input[type=date]').fill(day);
  await page.getByRole('button', { name: 'תזכורות WhatsApp', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: 'תזכורות WhatsApp', exact: true });
  await expect(drawer.getByRole('textbox').first()).toHaveAttribute('dir', 'rtl');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('delivery-whatsapp-he-mobile.png'), animations: 'disabled' });
  expect(state.sends).toEqual([]);
});


test('live route recalculation invalidates previews before another send', async ({ page }) => {
 const state=await install(page);
 const drawer=await open(page);
 await expect(drawer.getByText('À envoyer : 3 / 3',{exact:true})).toBeVisible();
 state.routes[0].stops[0].eta_seconds+=900;
 state.previews[1001]={...preview(1001),message:'Nouveau créneau de démonstration : 09H00 et 10H30.'};
 expect(state.socket).toBeDefined();
 state.socket!.send(JSON.stringify({type:'route.updated',payload:{id:1}}));
 await expect(drawer.getByRole('alert').filter({hasText:'La tournée a changé'})).toBeVisible();
 await expect(drawer.getByRole('button',{name:'Envoyer 3 rappels',exact:true})).toBeDisabled();
 await drawer.getByRole('button',{name:'Actualiser les aperçus',exact:true}).click();
 await expect(drawer.getByRole('textbox').first()).toHaveValue(state.previews[1001].message);
 expect(state.sends).toEqual([]);
});

test('replacing a courier refreshes WhatsApp reminders for the remaining customers', async ({ page }) => {
  const state = await install(page);
  state.routes[0].status = 'active';
  state.routes[0].stops[0].status = 'delivered';
  const replacementPhone = '+12025550126';
  const replacementDestination = '15 Rue Démo, Ramat Gan';
  await page.route('**/api/v1/restaurants/1/staff', intercepted => intercepted.fulfill({ json: { staff: [
    { id: 1, role: 'courier', full_name: 'Livreur démo 1' },
    { id: 2, role: 'courier', full_name: 'Livreur démo 2' },
    { id: 3, role: 'courier', full_name: 'Remplaçante démo', phone: replacementPhone, courier_default_end_address: replacementDestination },
  ] } }));
  await page.route('**/api/v1/delivery/routes/1/courier?**', intercepted => {
    expect(intercepted.request().method()).toBe('PATCH');
    expect(intercepted.request().postDataJSON()).toEqual({
      courier_id: 3,
      expected_courier_id: 1,
      end_address: replacementDestination,
    });
    state.routes[0] = { ...state.routes[0], courier_id: 3, end_address: replacementDestination };
    state.routes[0].stops[1].eta_seconds = 3600;
    state.previews[1002] = {
      ...preview(1002),
      message: `Bonjour, arrivée entre 09H00 et 10H30. Remplaçante démo : ${replacementPhone}.`,
      send_blocked_reason: 'already_attempted',
      previous_status: 'accepted',
    };
    return intercepted.fulfill({ json: { route: state.routes[0] } });
  });
  await page.goto(`/1/orders/deliveries?date=${day}`);
  await page.getByRole('button', { name: 'Changer de livreur', exact: true }).first().click();
  const change = page.getByRole('dialog', { name: 'Changer de livreur', exact: true });
  await expect(change.getByRole('option', { name: 'Livreur démo 2' })).toHaveCount(1);
  await change.getByRole('combobox', { name: 'Réutiliser un livreur' }).selectOption('3');
  await expect(change.getByRole('combobox', { name: 'Destination finale', exact: true })).toHaveValue(replacementDestination);
  await change.getByRole('button', { name: 'Affecter le remplaçant', exact: true }).click();
  await expect(change).toHaveCount(0);
  await expect(page.getByText(/Livreur remplacé/)).toBeVisible();
  await page.getByRole('button', { name: 'Rappels WhatsApp', exact: true }).click();
  const messages = page.getByRole('dialog', { name: 'Rappels WhatsApp' });
  await expect(messages.getByRole('heading', { name: /Remplaçante démo/ })).toBeVisible();
  await expect(messages.getByRole('textbox', { name: 'Aperçu du message pour Client démo 1002' })).toHaveValue(state.previews[1002].message);
  await expect(messages.getByText(/Un rappel a déjà été soumis/)).toBeVisible();
  expect(state.previewWrites).not.toContain(1001);
  expect(state.sends).toEqual([]);
});

test('a courier with an existing route can take remaining stops after the dispatcher reviews the impact', async ({ page }) => {
  const state = await install(page);
  const source = state.routes[0];
  const target = state.routes[1];
  source.status = 'active';
  source.stops[0].status = 'delivered';
  target.end_address = '12 Rue de démonstration, Ville démo';
  const request = { courier_id: 2, expected_courier_id: 1, end_address: target.end_address, target_route_id: 2 };
  let applied = false;
  await page.route('**/api/v1/delivery/routes/1/courier/preview?**', intercepted => {
    expect(intercepted.request().postDataJSON()).toEqual(request);
    return intercepted.fulfill({ json: { estimate: {
      version: 'synthetic-preview', moved_stops: 1, previous_duration_s: 1800, updated_duration_s: 3900,
    } } });
  });
  await page.route('**/api/v1/delivery/routes/1/courier?**', intercepted => {
    expect(intercepted.request().postDataJSON()).toEqual({ ...request, preview_version: 'synthetic-preview' });
    applied = true;
    target.stops = [...target.stops, { ...source.stops[1], sequence: 2 }];
    state.routes = [target];
    return intercepted.fulfill({ json: { route: target } });
  });
  await page.goto(`/1/orders/deliveries?date=${day}`);
  await page.getByRole('button', { name: 'Changer de livreur', exact: true }).first().click();
  const change = page.getByRole('dialog', { name: 'Changer de livreur' });
  await change.getByRole('combobox', { name: 'Réutiliser un livreur' }).selectOption('2');
  await expect(change.getByRole('combobox', { name: 'Tournée de reprise' })).toHaveValue('2');
  await expect(change.getByRole('combobox', { name: 'Destination finale' })).toHaveValue(target.end_address);
  await change.getByRole('button', { name: 'Estimer la reprise', exact: true }).click();
  await expect(change.getByText('Arrêts à reprendre · 1', { exact: true })).toBeVisible();
  await expect(change.getByText('30 min', { exact: true })).toBeVisible();
  await expect(change.getByText('1h 5min', { exact: true })).toBeVisible();
  expect(applied).toBe(false);
  await change.getByRole('button', { name: 'Transférer les arrêts restants', exact: true }).click();
  await expect(change).toHaveCount(0);
  await expect(page.getByText('Les arrêts ont été transférés. Le lien de la tournée de reprise est toujours actif.')).toBeVisible();
  await expect(page.getByLabel('Tournées des livreurs').getByText('Client démo 1002', { exact: true })).toBeVisible();
  expect(applied).toBe(true);
});

test('a free replacement can choose the pickup point and optimize on a running route', async ({ page }) => {
  const state = await install(page);
  const source = state.routes[0];
  source.status = 'active';
  await page.route('**/api/v1/restaurants/1/staff', intercepted => intercepted.fulfill({ json: { staff: [
    { id: 1, role: 'courier', full_name: 'Livreur démo 1' },
    { id: 2, role: 'courier', full_name: 'Livreur démo 2' },
    { id: 3, role: 'courier', full_name: 'Remplaçante démo', courier_default_end_address: 'Destination de démonstration' },
  ] } }));
  let request: unknown;
  await page.route('**/api/v1/delivery/routes/1/courier/preview?**', intercepted => {
    request = intercepted.request().postDataJSON();
    return intercepted.fulfill({ json: { estimate: { version: 'synthetic-optimized', moved_stops: 2, updated_duration_s: 2100 } } });
  });
  await page.goto(`/1/orders/deliveries?date=${day}`);
  await page.getByRole('button', { name: 'Changer de livreur', exact: true }).first().click();
  const change = page.getByRole('dialog', { name: 'Changer de livreur' });
  await change.getByRole('combobox', { name: 'Réutiliser un livreur' }).selectOption('3');
  const optimize = change.getByRole('checkbox', { name: 'Optimiser les arrêts restants' });
  await expect(optimize).not.toBeChecked();
  await optimize.check();
  const estimate = change.getByRole('button', { name: 'Estimer la reprise' });
  await expect(estimate).toBeDisabled();
  await change.getByRole('combobox', { name: 'Adresse de reprise' }).fill('Départ de démonstration');
  await estimate.click();
  await expect(change.getByText('Arrêts à reprendre · 2')).toBeVisible();
  expect(request).toEqual({ courier_id: 3, expected_courier_id: 1, end_address: 'Destination de démonstration',
    optimize_remaining: true, resume_address: 'Départ de démonstration' });
});

test('a route change during submission stops the queued clients after the in-flight result', async ({ page }) => {
 const state=await install(page);
 let finish=()=>{};
 const held=new Promise<void>(resolve=>{finish=resolve});
 state.beforeSend=async id=>{if(id===1001)await held};
 const drawer=await open(page);
 await expect(drawer.getByText('À envoyer : 3 / 3',{exact:true})).toBeVisible();
 await drawer.getByRole('button',{name:'Envoyer 3 rappels',exact:true}).click();
 await page.getByRole('alertdialog').getByRole('button',{name:'Envoyer 3 rappels',exact:true}).click();
 await expect.poll(()=>state.sends.length).toBe(1);
 state.routes[0].stops[0].eta_seconds+=900;
 state.socket!.send(JSON.stringify({type:'route.updated',payload:{id:1}}));
 await expect(drawer.getByRole('alert').filter({hasText:'La tournée a changé'})).toBeVisible();
 finish();
 await expect(drawer.getByRole('button',{name:'Actualiser les aperçus',exact:true})).toBeEnabled();
 expect(state.sends.map(row=>row.id)).toEqual([1001]);
});

test('switching days waits for the new routes before preparing any reminders', async ({ page }) => {
  const state = await install(page);
  state.routes.push({ ...route(5, [1010]), date: '2026-10-22' });
  await page.goto('/1/orders/deliveries');
  const reminders = page.getByRole('button', { name: 'Rappels WhatsApp', exact: true, disabled: false });
  await expect(reminders).toBeVisible();
  let release!: () => void, requested!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { requested = resolve; });
  await page.route('**/api/v1/delivery/routes?**', async request => {
    if (new URL(request.request().url()).searchParams.get('date') === day) {
      requested();
      await pending;
    }
    return request.fallback();
  });
  try {
    await page.getByLabel('Date des tournées', { exact: true }).fill(day);
    await started;
    await expect(reminders).toHaveCount(0);
    expect(state.previewWrites).toEqual([]);
  } finally {
    release();
  }
  await reminders.click();
  await expect(page.getByRole('dialog')).toContainText('À envoyer : 3 / 3');
  expect(state.previewWrites.sort()).toEqual([1001, 1002, 1003]);
  expect(state.sends).toEqual([]);
});
