import assert from 'node:assert/strict';
import test from 'node:test';
import * as Sentry from '@sentry/nextjs';
import { initializeSentry } from '../sentry';

test('the shared server build only sends errors from production hosts', async (t) => {
  process.env.NEXT_PUBLIC_SENTRY_DSN = 'https://00000000000000000000000000000000@fixture.invalid/1';
  process.env.NEXT_PUBLIC_FOODY_RELEASE = 'a'.repeat(40);
  initializeSentry('server');
  t.after(() => Sentry.close(1000));
  const client = Sentry.getClient();
  assert.ok(client);
  assert.equal(client.getOptions().tracesSampleRate, undefined);
  assert.equal(client.getOptions().tracesSampler, undefined);
  const transport = client.getTransport();
  assert.ok(transport);
  const envelopes: string[] = [];
  t.mock.method(transport, 'send', async (envelope: unknown) => {
    envelopes.push(JSON.stringify(envelope));
    return {};
  });

  Sentry.endSession();
  Sentry.captureEvent({ message: 'development fixture', request: { url: 'https://dev-admin.foody-pos.co.il/' } });
  Sentry.logger.warn('Foody request failed', { operation: 'api', outcome: 'http_error' });
  assert.equal(await Sentry.flush(1000), true);
  assert.deepEqual(envelopes, []);

  Sentry.captureEvent({ message: 'production fixture', request: { url: 'https://admin.foody-pos.co.il/' } });
  assert.equal(await Sentry.flush(1000), true);
  assert.equal(envelopes.length, 1);
  assert.match(envelopes[0], /Foody application error/);
  assert.doesNotMatch(envelopes[0], /production fixture/);
});
