import { ApiError } from '@/lib/api';
import {
  beginStopNavigation, checkMyRouteNavigation, getMyRoutes, markArrived, markStopDelivered,
  reportLocation, reportStopIssue, startRoute,
  type CourierLocationDTO, type DeliveryIssueReason, type DeliveryRoute,
} from '@/lib/delivery';
import { RUNTIME_API_URL } from '@/lib/runtime-origins';

type NavigationChecks = Awaited<ReturnType<typeof checkMyRouteNavigation>>;
type Position = Parameters<typeof reportLocation>[1];

async function shareRequest<T>(token: string, path = '', init?: RequestInit): Promise<T> {
  const response = await fetch(`${RUNTIME_API_URL}/api/v1/public/delivery/shared-route${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...(init?.body && { 'Content-Type': 'application/json' }) },
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new ApiError(body?.error || 'delivery operation failed', response.status, body?.details);
  }
  return response.status === 204 ? undefined as T : response.json();
}

/** Read the linked route and its timezone without a staff session. */
export function getSharedCourierRoute(token: string, signal?: AbortSignal) {
  return shareRequest<{ restaurant_id: number; timezone: string; route: DeliveryRoute }>(token, '', { signal });
}

/** Bind the courier itinerary to a staff session or to a single shared route. */
export function courierRouteAccess(rid: number, courierId?: number, token?: string) {
  if (!token) {
    return {
      load: () => getMyRoutes(rid, courierId),
      check: (route: number, signal?: AbortSignal) => checkMyRouteNavigation(rid, route, signal, courierId),
      start: (route: number) => startRoute(rid, route, courierId),
      navigate: (route: number, stop: number) => beginStopNavigation(rid, route, stop, courierId),
      arrive: (route: number, stop: number) => markArrived(rid, route, stop, courierId),
      deliver: (route: number, stop: number) => markStopDelivered(rid, route, stop, courierId),
      issue: (route: number, stop: number, reason: DeliveryIssueReason) => reportStopIssue(rid, route, stop, reason, courierId),
      sendLocation: (position: Position) => reportLocation(rid, position),
    };
  }
  const modify = async (path: string, body?: { reason: DeliveryIssueReason }) => {
    const { route } = await shareRequest<{ route: DeliveryRoute }>(token, path, {
      method: 'POST', body: body ? JSON.stringify(body) : undefined,
    });
    return route;
  };
  return {
    load: async () => [(await getSharedCourierRoute(token)).route],
    check: async (_route: number, signal?: AbortSignal) =>
      (await shareRequest<{ checks: NavigationChecks }>(token, '/navigation-check', { method: 'POST', signal })).checks,
    start: () => modify('/start'),
    navigate: (_route: number, stop: number) => modify(`/stops/${stop}/navigate`),
    arrive: (_route: number, stop: number) => modify(`/stops/${stop}/arrived`),
    deliver: (_route: number, stop: number) => modify(`/stops/${stop}/delivered`),
    issue: (_route: number, stop: number, reason: DeliveryIssueReason) => modify(`/stops/${stop}/issue`, { reason }),
    sendLocation: async (position: Position) =>
      (await shareRequest<{ location: CourierLocationDTO } | undefined>(token, '/location', {
        method: 'POST', body: JSON.stringify(position),
      }))?.location ?? null,
  };
}

export type CourierRouteAccess = ReturnType<typeof courierRouteAccess>;
