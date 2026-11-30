import assert from 'node:assert/strict';
import test from 'node:test';
import * as Sentry from '@sentry/nextjs';
import { initializeSentry, reportServerFailure } from '../sentry';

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

  const requestId = '0188f641-45b0-4b52-bc09-aecf427a2ba9';
  const userRef = 'u_199ca4c1-c147-4dce-9964-f99a71decbc4';
  const entityRef = 'e_399ca4c1-c147-4dce-9964-f99a71decbc4';
  const marker = 'synthetic-private-marker';

  Sentry.endSession();
  Sentry.captureEvent({ message: 'development fixture', request: { url: 'https://dev-admin.foody-pos.co.il/' } });
  Sentry.logger.warn('Foody request failed', { operation: 'api', outcome: 'http_error' });
  assert.equal(await Sentry.flush(1000), true);
  assert.equal(envelopes.length, 0);
  reportServerFailure('dev-admin.foody-pos.co.il', '/login', 'upstream_api_failed', { requestId, status: 503 }, new Error(marker));
  assert.equal(await Sentry.flush(1000), true);
  assert.equal(envelopes.length, 0);

  reportServerFailure('admin.foody-pos.co.il', '/login?private=' + marker, 'upstream_api_failed',
    { requestId, userRef, entityType: 'order', entityRef, status: 503 }, new Error(marker));
  assert.equal(await Sentry.flush(1000), true);
  const issue = envelopes.find(envelope => envelope.includes('"type":"event"'));
  const log = envelopes.find(envelope => envelope.includes('"type":"log"'));
  for (const envelope of [issue, log]) {
    assert.ok(envelope);
    assert.match(envelope, /upstream_api_failed/);
    assert.ok(envelope.includes(requestId));
    assert.ok(envelope.includes(userRef));
    assert.ok(envelope.includes(entityRef));
    assert.ok(envelope.includes('/login'));
    assert.ok(!envelope.includes(marker));
  }
});
