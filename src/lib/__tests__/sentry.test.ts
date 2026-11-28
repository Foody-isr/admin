import assert from 'node:assert/strict';
import test from 'node:test';
import * as Sentry from '@sentry/nextjs';
import { isProductionTelemetryHost, sanitizeSentryError, sanitizeSentryLog } from '../sentry';

const requestId = '0188f641-45b0-4b52-bc09-aecf427a2ba9';

test('the same build keeps preview and development telemetry disabled', () => {
  assert.equal(isProductionTelemetryHost('admin.foody-pos.co.il'), true);
  assert.equal(isProductionTelemetryHost('dev-admin.foody-pos.co.il'), false);
  assert.equal(isProductionTelemetryHost('localhost:3000'), false);
  assert.equal(isProductionTelemetryHost('a-preview.vercel.app'), false);
  assert.equal(sanitizeSentryError({
    type: undefined,
    request: { url: 'https://dev-admin.foody-pos.co.il/' },
  }, 'server'), null);
});

test('errors keep source positions and discard private values', () => {
  const privateValue = 'synthetic-private-marker';
  const event = sanitizeSentryError({
    type: undefined,
    request: {
      url: 'https://admin.foody-pos.co.il/login?' + privateValue,
      headers: { authorization: privateValue },
      data: { password: privateValue },
    },
    user: { email: privateValue },
    tags: { arbitrary: privateValue },
    exception: {
      values: [{
        type: 'TypeError',
        value: privateValue,
        stacktrace: { frames: [
          { filename: 'https://admin.foody-pos.co.il/_next/static/chunks/test.js?' + privateValue, lineno: 12, colno: 7 },
          { filename: 'https://vendor.invalid/path/' + privateValue, lineno: 5 },
        ] },
      }],
    },
  }, 'server');
  const output = JSON.stringify(event);
  assert.ok(!output.includes(privateValue));
  assert.ok(!output.includes('admin.foody-pos.co.il'));
  assert.deepEqual(event?.exception?.values?.[0].stacktrace?.frames, [{
    filename: 'app:///_next/static/chunks/test.js',
    abs_path: 'app:///_next/static/chunks/test.js',
    lineno: 12, colno: 7, in_app: undefined,
  }]);
});

test('only the reviewed request diagnostics keep a request ID', () => {
  const log = sanitizeSentryLog({
    message: 'Foody request failed',
    level: 'warn',
    attributes: {
      operation: 'login',
      outcome: 'http_error',
      http_status: 401,
      request_id: requestId,
      form_state_mismatch: true,
      email: 'synthetic@foody.test',
      password: 'synthetic-private-marker',
    },
  });
  assert.equal(log?.attributes?.request_id, requestId);
  assert.equal(log?.attributes?.form_state_mismatch, true);
  assert.ok(!JSON.stringify(log).includes('synthetic'));
  assert.equal(sanitizeSentryLog({ message: 'an arbitrary log', level: 'error' }), null);
});

test('staff commerce requests record payment links and provider failures', async (t) => {
  const marker = 'synthetic-private-staff-marker';
  const logs: Array<Record<string, unknown>> = [];
  Sentry.init({
    dsn: 'https://00000000000000000000000000000000@fixture.invalid/1',
    defaultIntegrations: false,
    tracesSampleRate: 0,
    transport: () => ({ send: async () => ({}), flush: async () => true }),
    beforeSendLog: (log) => {
      const safe = sanitizeSentryLog(log);
      if (safe?.attributes) logs.push(safe.attributes);
      return null;
    },
  });
  t.after(() => Sentry.close(1000));
  const location = new URL('https://admin.foody-pos.co.il');
  const storage = { getItem: () => null, removeItem: () => {} };
  for (const [name, value] of Object.entries({
    window: { location, localStorage: storage, sessionStorage: storage }, localStorage: storage, sessionStorage: storage,
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  const { createOrder, initOrderPaymentLink, createOrderPaymentAdjustment, reconcileEventHold } = await import('../api');
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const path = new URL(url).pathname;
    const response = (body: object, status = 200) => Response.json(body, { status, headers: { 'X-Request-ID': requestId } });
    if (path.endsWith('/orders')) return response({ order: { id: 41, customer_name: marker }, checkout_url: '/order/checkout?t=' + marker }, 201);
    if (path.endsWith('/payment/init')) return response({ payment_url: 'https://emea.gsc.verifone.cloud/' + marker });
    if (path.endsWith('/payment/adjustments')) return response({ state: 'declined', reason: marker });
    if (path.endsWith('/event-hold/reconcile')) return response({ error: marker }, 409);
    throw new Error('Unexpected fixture request');
  });

  assert.equal((await createOrder(9, {
    order_type: 'pickup', customer_name: marker, customer_phone: marker, items: [], internal_checkout: 'link',
  })).order.id, 41);
  assert.ok((await initOrderPaymentLink(9, 41)).payment_url);
  assert.equal((await createOrderPaymentAdjustment(9, 41, {
    request_id: requestId, kind: 'refund', amount_minor: 100, reason: marker,
  })).state, 'declined');
  await assert.rejects(reconcileEventHold(9, 41), { status: 409 });

  assert.deepEqual(logs.map(({ event, provider, request_id }) => [event, provider, request_id]), [
    ['order.created', undefined, requestId],
    ['payment_link.ready', 'sumit', requestId],
    ['payment_link.ready', 'verifone', requestId],
    ['payment.adjustment_declined', 'verifone', requestId],
    ['payment.failed', 'sumit', requestId],
  ]);
  assert.ok(!JSON.stringify(logs).includes(marker));
});
