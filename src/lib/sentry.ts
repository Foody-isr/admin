import * as Sentry from '@sentry/nextjs';

const app = 'foodyadmin';
const diagnosticMessage = 'Foody request failed';
const commerceMessage = 'Foody commerce event';
const commerceCategories = {
  'cart.item_added': 'cart',
  'cart.add_failed': 'cart',
  'order.created': 'order',
  'order.create_failed': 'order',
  'order.updated': 'order',
  'order.update_failed': 'order',
  'payment_link.ready': 'payment_link',
  'payment_link.create_failed': 'payment_link',
  'payment.failed': 'payment',
  'payment.adjustment_declined': 'payment',
  'payment.adjustment_failed': 'payment',
} as const;
const operations = ['api', 'login', 'passkey', 'session', 'checkout'] as const;
const outcomes = ['http_error', 'transport_error', 'client_error', 'invalid_response'] as const;
const errorTypes = new Set(['Error', 'TypeError', 'ReferenceError', 'RangeError', 'SyntaxError', 'URIError', 'EvalError', 'AggregateError', 'DOMException', 'ChunkLoadError', 'ApiError']);

type Operation = typeof operations[number];
type Outcome = typeof outcomes[number];
type Runtime = 'browser' | 'server';
type SentryOptions = NonNullable<Parameters<typeof Sentry.init>[0]>;
type ErrorEvent = Parameters<NonNullable<SentryOptions['beforeSend']>>[0];
type Log = Parameters<NonNullable<SentryOptions['beforeSendLog']>>[0];

/** Stable names and provider values shared by Foody's commerce logs. */
export type CommerceEvent = keyof typeof commerceCategories;
export type CommerceProvider = 'verifone' | 'sumit';
export type CommerceFailure = {
  event: Extract<CommerceEvent, `${string}failed`>;
  provider?: CommerceProvider;
};

function knownProvider(value: unknown): CommerceProvider | undefined {
  return value === 'verifone' || value === 'sumit' ? value : undefined;
}

/** Identify a supported payment rail without retaining any part of its link. */
export function commerceProvider(value?: unknown, paymentUrl?: unknown): CommerceProvider | undefined {
  const provider = knownProvider(value);
  if (provider || typeof paymentUrl !== 'string') return provider;
  try {
    const target = new URL(paymentUrl, 'https://app.foody-pos.co.il');
    const { protocol, hostname, username, password } = target;
    if (protocol !== 'https:' || username || password) return undefined;
    if (/(^|\.)sumit\.co\.il$/.test(hostname)) return 'sumit';
    if (/(^|\.)(verifone\.cloud|verifone\.com|vfims\.com)$/.test(hostname)) return 'verifone';
    const isStorefront = /(^|\.)app\.foody-pos\.co\.il$/.test(hostname)
      || (typeof window !== 'undefined' && window.location.origin === target.origin);
    // Foody's embedded card checkout serves Verifone on this first-party route.
    if (isStorefront && /^\/order\/payment\/[1-9]\d*$/.test(target.pathname)) return 'verifone';
  } catch {
    // Malformed checkout links give no provider information.
  }
  return undefined;
}

export function isProductionTelemetryHost(host: string | undefined): boolean {
  return host?.toLowerCase().replace(/:\d+$/, '') === 'admin.foody-pos.co.il';
}

export function telemetryRequestId(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value) ? value : undefined;
}

function sourceFile(filename: string | undefined): string | undefined {
  // Keep static code paths for grouping and source maps. Drop hosts, request
  // paths, query strings, local directories and arbitrary evaluated filenames.
  const path = filename?.split(/[?#]/, 1)[0].match(/(?:^|\/)((?:_next\/static|\.next\/server)\/[\w./\[\]-]+\.js)$/)?.[1];
  return path && path.length < 220 && !path.split('/').includes('..') ? 'app:///' + path : undefined;
}

function deviceTags(): Record<string, string> {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return {};
  const agent = navigator.userAgent;
  const browser = /Edg(?:iOS|A)?\//.test(agent) ? 'edge' : /CriOS\/|Chrome\//.test(agent) ? 'chrome' :
    /FxiOS\/|Firefox\//.test(agent) ? 'firefox' : /Safari\//.test(agent) ? 'safari' : 'other';
  const device = /iPhone|iPad|iPod/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1)
    ? 'ios' : /Android/.test(agent) ? 'android' : 'other';
  return { browser_family: browser, device_family: device };
}

function errorHost(event: ErrorEvent): string | undefined {
  try { return new URL(event.request?.url ?? '').hostname; } catch { return undefined; }
}

/** Allow only static exception frames, coarse device labels and deployment metadata. */
export function sanitizeSentryError(event: ErrorEvent, runtime: Runtime): ErrorEvent | null {
  if (runtime === 'server' && event.tags?.foody_production_request !== 'yes' && !isProductionTelemetryHost(errorHost(event))) return null;
  const values = (event.exception?.values?.length ? event.exception.values : [{}]).map(exception => {
    const type = exception.type && errorTypes.has(exception.type) ? exception.type : 'Error';
    return {
      type,
      value: 'Foody application error',
      mechanism: exception.mechanism && { type: 'generic', handled: exception.mechanism.handled },
      stacktrace: exception.stacktrace && {
        frames: exception.stacktrace.frames?.flatMap(frame => {
          const filename = sourceFile(frame.filename);
          return filename ? [{ filename, abs_path: filename, lineno: frame.lineno, colno: frame.colno, in_app: frame.in_app }] : [];
        }),
      },
    };
  });
  const images = event.debug_meta?.images?.flatMap(image => {
    if (image.type !== 'sourcemap') return [];
    const file = sourceFile(image.code_file);
    return file && telemetryRequestId(image.debug_id) ? [{ type: image.type, code_file: file, debug_id: image.debug_id }] : [];
  });
  return {
    type: undefined,
    event_id: event.event_id,
    timestamp: event.timestamp,
    platform: 'javascript',
    level: event.level,
    environment: 'production',
    release: release(),
    tags: { foody_app: app, runtime, ...(runtime === 'browser' ? deviceTags() : {}) },
    exception: { values },
    debug_meta: images?.length ? { images } : undefined,
  };
}

function release(): string | undefined {
  const commit = process.env.NEXT_PUBLIC_FOODY_RELEASE;
  return commit && /^[a-f0-9]{40}$/i.test(commit) ? app + '@' + commit : undefined;
}

/** Drop all logs except the reviewed request and commerce events. */
export function sanitizeSentryLog(log: Log): Log | null {
  const isDiagnostic = log.message === diagnosticMessage;
  if (!isDiagnostic && log.message !== commerceMessage) return null;
  const values = log.attributes ?? {};
  const operation = operations.find(key => key === values.operation);
  const outcome = outcomes.find(key => key === values.outcome);
  const candidate = values.event;
  const event = typeof candidate === 'string' && Object.hasOwn(commerceCategories, candidate)
    ? candidate as CommerceEvent : undefined;
  if (isDiagnostic ? !operation || !outcome : !event) return null;
  const provider = event ? knownProvider(values.provider) : undefined;
  const requestId = telemetryRequestId(values.request_id);
  const status = values.http_status;
  return {
    message: log.message,
    level: isDiagnostic || (event && isCommerceFailure(event)) ? 'warn' : 'info',
    attributes: {
      foody_app: app,
      'sentry.environment': 'production',
      ...(isDiagnostic ? { operation, outcome } : {}),
      ...(event ? { event, category: commerceCategories[event] } : {}),
      ...(provider ? { provider } : {}),
      ...deviceTags(),
      ...(requestId ? { request_id: requestId } : {}),
      ...(typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599 ? { http_status: status } : {}),
      ...(values.form_state_mismatch === true ? { form_state_mismatch: true } : {}),
    },
  };
}

/** Shared deployments enable the browser SDK only on hosts that serve production. */
export function initializeSentry(runtime: Runtime): void {
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
  if (!dsn || (runtime === 'browser' && (typeof window === 'undefined' || !isProductionTelemetryHost(window.location.hostname)))) return;
  Sentry.init({
    dsn,
    environment: 'production',
    release: release(),
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      frameContextLines: 0,
    },
    // Omit sampling options so the SDK also ignores inherited sampling.
    tracePropagationTargets: [],
    // Automatic sessions bypass beforeSend on the shared server deployment.
    integrations: defaults => defaults.filter(({ name }) => name !== 'ProcessSession' && name !== 'BrowserSession'),
    ...(runtime === 'browser' ? { transportOptions: { fetchOptions: { referrerPolicy: 'no-referrer' } } } : {}),
    sendClientReports: false,
    beforeBreadcrumb: () => null,
    beforeSend: event => sanitizeSentryError(event, runtime),
    beforeSendLog: runtime === 'browser' ? sanitizeSentryLog : () => null,
  });
}

type DiagnosticDetails = {
  requestId?: string;
  status?: number;
  formStateMismatch?: boolean;
  commerce?: CommerceFailure;
};

type CommerceDetails = { requestId?: string; provider?: CommerceProvider };

function isCommerceFailure(event: CommerceEvent): boolean {
  return event.endsWith('failed') || event.endsWith('declined');
}

function canReportBrowserLog(): boolean {
  return typeof window !== 'undefined' && !!Sentry.getClient() && isProductionTelemetryHost(window.location.hostname);
}

/** Record a failure without passing the exception text or request bodies to the SDK. */
export function reportRequestFailure(operation: Operation, outcome: Outcome, details: DiagnosticDetails = {}): void {
  if (!canReportBrowserLog()) return;
  Sentry.logger.warn(diagnosticMessage, {
    operation,
    outcome,
    request_id: details.requestId,
    http_status: details.status,
    form_state_mismatch: details.formStateMismatch,
    event: details.commerce?.event,
    provider: details.commerce?.provider,
  });
}

/** Record a confirmed commerce result using only reviewed attributes. */
export function reportCommerceEvent(event: CommerceEvent, details: CommerceDetails = {}): void {
  if (!canReportBrowserLog()) return;
  const attributes = { event, provider: details.provider, request_id: details.requestId };
  if (isCommerceFailure(event)) Sentry.logger.warn(commerceMessage, attributes);
  else Sentry.logger.info(commerceMessage, attributes);
}

/** Record the result of a link request without sending the link itself. */
export function reportCommercePaymentLink(url: unknown, details: CommerceDetails, expected = false): void {
  if (typeof url === 'string' && url.trim().length > 0) {
    const provider = commerceProvider(undefined, url) ?? details.provider;
    reportCommerceEvent('payment_link.ready', { ...details, provider });
  } else if (expected) {
    reportCommerceEvent('payment_link.create_failed', details);
  }
}
