import type { Instrumentation } from 'next';
import { captureException } from '@sentry/nextjs';
import { initializeSentry, isProductionTelemetryHost } from './lib/sentry';

/** Start request error reporting in the Next.js runtime. */
export function register() {
  initializeSentry('server');
}

/** Next supplies the host before request metadata is discarded by the SDK. */
export const onRequestError: Instrumentation.onRequestError = (error, request) => {
  const host = request.headers.host;
  if (typeof host === 'string' && isProductionTelemetryHost(host)) {
    captureException(error, { tags: { foody_production_request: 'yes' } });
  }
};
