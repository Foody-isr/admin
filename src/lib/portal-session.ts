import { reportRequestFailure, responseTelemetry, type CommerceFailure } from './sentry';

// The API encrypts the JWT signature and binds it to a host-only HttpOnly cookie.
// Public claims remain available for tenant selection and expiry checks.
const referenceFormat = /^fp1[sp]\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{1,32}\.[0-9a-f]+$/;

/** Recognizes the API's encrypted, cookie-bound session reference. */
export function isPortalSession(value: unknown): value is string {
  return typeof value === 'string' && referenceFormat.test(value);
}

// In-memory per tab. A fresh page must restore its visit from the API before
// mounting any merchant screens. This value never grants authority by itself.
let workspaceVisit: { id: string; restaurant_id: number } | null = null;

/** Binds subsequent merchant requests in this tab to a verified support visit. */
export function setWorkspaceVisit(visit: typeof workspaceVisit): void {
  workspaceVisit = visit;
}

/** Returns the active visit for a live connection to this restaurant. */
export function workspaceVisitId(restaurantId: number): string | undefined {
  return workspaceVisit?.restaurant_id === restaurantId ? workspaceVisit.id : undefined;
}

/** Sends the HttpOnly binding exclusively to the selected API with its matching reference. */
export async function portalRequest(api: string, url: string, options?: RequestInit, commerce?: CommerceFailure): Promise<Response> {
  const headers = new Headers(options?.headers);
  const authorization = headers.get('Authorization');
  const protectedSession = authorization?.startsWith('Bearer fp1');
  if (protectedSession && new URL(url).origin !== new URL(api).origin) throw new Error('Unexpected portal API origin');
  const isFoody = url.startsWith(api + '/api/v1/');
  const path = url.split(/[?#]/, 1)[0];
  const isLogin = path.endsWith('/auth/login') || path.includes('/auth/webauthn/login/');
  const operation = path.includes('/api/v1/auth/') ? 'session' : 'api';
  const visit = workspaceVisit;
  const merchantRequest = visit && protectedSession && isFoody && !/\/api\/v1\/(auth|public|platform-support)\//.test(path);
  if (merchantRequest) {
    headers.set('X-Foody-Support-Visit', visit.id);
    if (!headers.has('X-Restaurant-ID')) headers.set('X-Restaurant-ID', String(visit.restaurant_id));
  }
  let response: Response;
  try {
    response = await fetch(url, protectedSession ? { ...options, headers, credentials: 'include', redirect: 'error', cache: 'no-store' } : options);
  } catch (error) {
    if (isFoody && !isLogin && (error as Error | null)?.name !== 'AbortError') {
      reportRequestFailure(operation, 'transport_error', { commerce, route: path.slice(api.length) });
    }
    throw error;
  }
  if (isFoody && !isLogin && (response.status >= 500 || (operation === 'session' && response.status === 401)
    || (commerce && response.status >= 400 && response.status !== 401))) {
    reportRequestFailure(operation, 'http_error', {
      status: response.status,
      ...responseTelemetry(response.headers),
      route: path.slice(api.length),
      commerce,
    });
  }
  if (merchantRequest && (response.status === 403 || response.status === 409)) {
    const body = await response.clone().json().catch(() => null);
    const restrictedWrite = body?.error === 'support_action_restricted' && (options?.method ?? 'GET').toUpperCase() !== 'GET';
    if (workspaceVisit?.id === visit.id && (body?.error === 'support_session_ended' || restrictedWrite)) {
      window.dispatchEvent(new CustomEvent('foody-support-status', { detail: { id: visit.id, code: body.error } }));
    }
  }
  return response;
}

/** Exchanges a completed sign-in for a protected session before writing browser storage. */
export async function bindPortalSession(api: string, token: string, remember: boolean): Promise<string> {
  const response = await portalRequest(api, api + '/api/v1/auth/portal-session', {
    method: 'POST', redirect: 'error', cache: 'no-store', credentials: 'include',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ remember }),
  });
  if (!response.ok) throw new Error('Could not secure the browser session');
  const body = await response.json();
  if (!isPortalSession(body.session)) throw new Error('Invalid protected session');
  const status = await portalRequest(api, api + '/api/v1/auth/security', { headers: { Authorization: 'Bearer ' + body.session } });
  if (!status.ok) throw new Error('Browser session cookie unavailable');
  return body.session;
}

/** Expires the matching API cookie even when local logout triggers navigation. */
export async function endPortalSession(api: string, reference: string): Promise<void> {
  const response = await portalRequest(api, api + '/api/v1/auth/portal-session', {
    method: 'DELETE', headers: { Authorization: 'Bearer ' + reference }, keepalive: true,
  });
  if (!response.ok && response.status !== 401) throw new Error('Could not clear the browser session cookie');
}

/** Refresh an obsolete sign-in form before sending a password or starting WebAuthn. */
export async function refreshOutdatedLogin(): Promise<boolean> {
  const revision = process.env.NEXT_PUBLIC_FOODY_LOGIN_REVISION;
  if (!revision) return false;
  const response = await fetch('/login', {
    method: 'HEAD', cache: 'no-store', credentials: 'omit',
    redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Could not load the sign-in page');
  const published = response.headers.get('X-Foody-Login-Revision');
  if (!published || published === revision) return false;
  window.location.reload();
  return true;
}
