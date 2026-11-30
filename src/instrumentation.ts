import type { Instrumentation } from 'next';
import { initializeSentry, reportServerFailure, telemetryRoute } from './lib/sentry';

/** Start request error reporting in the Next.js runtime. */
export function register() {
  initializeSentry('server');
}

/** Record the static Next.js route and error before dropping request metadata. */
export const onRequestError: Instrumentation.onRequestError = (error, request, context) => {
  const host = request.headers.host;
  const path = telemetryRoute(context.routePath) ?? request.path;
  reportServerFailure(typeof host === 'string' ? host : undefined, path, 'next_request_failed', {}, error);
};
