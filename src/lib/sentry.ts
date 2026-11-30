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
const operations = ['api', 'login', 'passkey', 'session', 'checkout', 'render', 'storefront_lookup'] as const;
const serverCodes = ['next_request_failed', 'storefront_lookup_failed', 'upstream_api_failed'] as const;
const knownRoutes: readonly [RegExp, string][] = [
  [/^\/login\/?$/, '/login'],
  [/^\/[^/]+\/orders\/new\/?$/, '/:restaurant/orders/new'],
  [/^\/[^/]+\/orders(?:\/.*)?$/, '/:restaurant/orders'],
  [/^\/[^/]+\/staff(?:\/.*)?$/, '/:restaurant/staff'],
  [/^\/[^/]+\/customers(?:\/.*)?$/, '/:restaurant/customers'],
  [/^\/[^/]+\/website-v3(?:\/.*)?$/, '/:restaurant/website-v3'],
  [/^\/[^/]+\/menu(?:\/.*)?$/, '/:restaurant/menu'],
  [/^\/[^/]+\/settings(?:\/.*)?$/, '/:restaurant/settings'],
  [/^\/api\/v1\/auth\/login$/, '/api/v1/auth/login'],
  [/^\/api\/v1\/auth\/webauthn\/login\/\S+$/, '/api/v1/auth/webauthn/login/:action'],
  [/^\/api\/v1\/auth\/\S+$/, '/api/v1/auth/:action'],
  [/^\/api\/v1\/orders\/[^/]+\/payment\/\S+$/, '/api/v1/orders/:id/payment/:action'],
  [/^\/api\/v1\/orders(?:\/.*)?$/, '/api/v1/orders'],
];
const errorCodes = ['browser_exception', ...serverCodes] as const;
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

type IncidentReferences = {
  requestId?: string;
  userRef?: string;
  entityType?: 'order' | 'payment_link';
  entityRef?: string;
};

function reference(value: unknown, prefix: 'u' | 'e'): string | undefined {
  if (typeof value !== 'string') return undefined;
  const format = /^[ue]_[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  return value.startsWith(prefix + '_') && format.test(value) ? value : undefined;
}

function entityKind(value: unknown): IncidentReferences['entityType'] {
  return value === 'order' || value === 'payment_link' ? value : undefined;
}

/** Read correlation published by the Foody API, without inspecting any response body. */
export function responseTelemetry(headers: Headers): IncidentReferences {
  return {
    requestId: telemetryRequestId(headers.get('X-Request-ID')),
    userRef: reference(headers.get('X-Foody-User-Ref'), 'u'),
    entityType: entityKind(headers.get('X-Foody-Entity-Type')),
    entityRef: reference(headers.get('X-Foody-Entity-Ref'), 'e'),
  };
}

/** Map a path to a fixed route label. Unrecognized paths cannot become telemetry. */
export function telemetryRoute(path: string | undefined): string | undefined {
  if (!path || path.length > 1024) return undefined;
  return knownRoutes.find(([match, label]) => path === label || match.test(path.split(/[?#]/, 1)[0]))?.[1];
}

function safeReferences(values: Record<string, unknown>): Record<string, string> {
  const requestId = telemetryRequestId(values.request_id);
  const userRef = reference(values.user_ref, 'u');
  const entityType = entityKind(values.entity_type);
  const entityRef = reference(values.entity_ref, 'e');
  return {
    ...(requestId ? { request_id: requestId } : {}),
    ...(userRef ? { user_ref: userRef } : {}),
    ...(entityType && entityRef ? { entity_type: entityType, entity_ref: entityRef } : {}),
  };
}

function referenceAttributes(details: IncidentReferences) {
  return safeReferences({
    request_id: details.requestId, user_ref: details.userRef,
    entity_type: details.entityType, entity_ref: details.entityRef,
  });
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
  const supplied = event.tags ?? {};
  const clientPath = runtime === 'browser' && typeof window !== 'undefined' ? window.location.pathname : undefined;
  const route = telemetryRoute(typeof supplied.route === 'string' ? supplied.route : clientPath);
  const code = errorCodes.find(value => value === supplied.error_code)
    ?? (runtime === 'server' ? 'next_request_failed' : 'browser_exception');
  const references = safeReferences(supplied);
  const tags = {
    ...references,
    foody_app: app, runtime, error_code: code, ...(route ? { route } : {}),
    ...(runtime === 'browser' ? deviceTags() : {}),
  };
  const values = (event.exception?.values?.length ? event.exception.values : [{}]).map(exception => {
    const type = exception.type && errorTypes.has(exception.type) ? exception.type : 'Error';
    return {
      type,
      value: [code, route].filter(Boolean).join(' · '),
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
    tags,
    ...(references.user_ref ? { user: { id: references.user_ref } } : {}),
    ...(runtime === 'server' && route ? { transaction: route, fingerprint: ['{{ default }}', 'foody-next', code, route] } : {}),
    exception: { values },
    debug_meta: images?.length ? { images } : undefined,
  };
}

function release(): string | undefined {
  const commit = process.env.NEXT_PUBLIC_FOODY_RELEASE;
  return commit && /^[a-f0-9]{40}$/i.test(commit) ? app + '@' + commit : undefined;
}

/** Drop all logs except the reviewed request and commerce events. */
export function sanitizeSentryLog(log: Log, runtime: Runtime = 'browser'): Log | null {
  const isDiagnostic = log.message === diagnosticMessage;
  if (!isDiagnostic && log.message !== commerceMessage) return null;
  const values = log.attributes ?? {};
  if (runtime === 'server' && values.foody_production_request !== 'yes') return null;
  const route = telemetryRoute(typeof values.route === 'string' ? values.route : undefined);
  const errorCode = serverCodes.find(value => value === values.error_code);
  const version = release();
  const operation = operations.find(key => key === values.operation);
  const outcome = outcomes.find(key => key === values.outcome);
  const candidate = values.event;
  const event = typeof candidate === 'string' && Object.hasOwn(commerceCategories, candidate)
    ? candidate as CommerceEvent : undefined;
  if (isDiagnostic ? !operation || !outcome : !event) return null;
  const provider = event ? knownProvider(values.provider) : undefined;
  const status = values.http_status;
  return {
    message: log.message,
    level: isDiagnostic || (event && isCommerceFailure(event)) ? 'warn' : 'info',
    attributes: {
      foody_app: app,
      'sentry.environment': 'production',
      ...(version ? { 'sentry.release': version } : {}),
      runtime,
      ...(isDiagnostic ? { operation, outcome, ...(operation === 'login' || operation === 'passkey' || operation === 'session' ? { category: 'auth' } : {}) } : {}),
      ...(event ? { event, category: commerceCategories[event] } : {}),
      ...(provider ? { provider } : {}),
      ...(runtime === 'browser' ? deviceTags() : {}),
      ...(route ? { route } : {}),
      ...(errorCode ? { error_code: errorCode } : {}),
      ...safeReferences(values),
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
    beforeSendLog: log => sanitizeSentryLog(log, runtime),
  });
}

type DiagnosticDetails = IncidentReferences & {
  route?: string;
  status?: number;
  formStateMismatch?: boolean;
  commerce?: CommerceFailure;
};

type CommerceDetails = IncidentReferences & { provider?: CommerceProvider };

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
    ...referenceAttributes(details),
    route: telemetryRoute(details.route),
    http_status: details.status,
    form_state_mismatch: details.formStateMismatch,
    event: details.commerce?.event,
    provider: details.commerce?.provider,
  });
}

/** Record a confirmed commerce result using only reviewed attributes. */
export function reportCommerceEvent(event: CommerceEvent, details: CommerceDetails = {}): void {
  if (!canReportBrowserLog()) return;
  const attributes = { event, provider: details.provider, ...referenceAttributes(details) };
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

/** Send a curated Next.js diagnostic only for the production hostname of this request. */
export function reportServerFailure(
  host: string | undefined,
  path: string,
  code: typeof serverCodes[number],
  details: DiagnosticDetails,
  error?: unknown,
): void {
  if (!isProductionTelemetryHost(host) || !Sentry.getClient()) return;
  const route = telemetryRoute(path);
  const requestId = details.requestId ?? globalThis.crypto.randomUUID();
  const tags = { ...referenceAttributes(details), foody_production_request: 'yes', route, error_code: code, request_id: requestId };
  Sentry.logger.warn(diagnosticMessage, {
    ...tags,
    operation: code === 'storefront_lookup_failed' ? 'storefront_lookup' : code === 'upstream_api_failed' ? 'api' : 'render',
    outcome: code === 'next_request_failed' ? 'client_error' : details.status == null ? 'transport_error' : 'http_error',
    http_status: details.status,
  });
  if (error !== undefined) Sentry.captureException(error, { tags });
}
