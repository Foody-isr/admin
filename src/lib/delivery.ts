import { apiFetch } from '@/lib/api';
import type { Order } from '@/lib/api';

export type RouteStopStatus = 'pending' | 'arrived' | 'delivered' | 'skipped';
export const deliveryIssueLabels = {
  customer_absent: 'courierIssueCustomerAbsent',
  wrong_address: 'courierIssueWrongAddress',
  other: 'courierIssueOther',
} as const;

export type DeliveryIssueReason = keyof typeof deliveryIssueLabels;
export type DeliveryRouteStatus = 'draft' | 'active' | 'completed' | 'cancelled';

export interface RouteStop {
  id: number;
  order_id: number;
  sequence: number;
  status: RouteStopStatus;
  navigation_started_at?: string;
  destination_locked?: boolean;
  issue_reason?: DeliveryIssueReason;
  issue_review_at?: string;
  customer_name: string;
  customer_phone: string;
  address: string;
  city: string;
  delivery_floor?: string;
  delivery_apt?: string;
  delivery_entry_code?: string;
  delivery_notes?: string;
  lat?: number | null;
  lng?: number | null;
  distance_from_prev_m: number;
  eta_seconds: number;
  total_amount: number;
  payment_method?: string;
  needs_geocode: boolean;
  coordinate_provider?: string;
  navigation_verified?: boolean;
  estimated_position?: boolean;
}

export interface CourierLocationDTO {
  courier_id: number;
  route_id?: number | null;
  lat: number;
  lng: number;
  heading?: number | null;
  updated_at: string;
}

export interface DeliveryRoute {
  timezone?: string;
  id: number;
  restaurant_id: number;
  courier_id: number;
  date: string; // YYYY-MM-DD
  courier_name?: string;
  courier_full_preview?: boolean;
  status: DeliveryRouteStatus;
  start_address?: string;
  start_lat?: number | null;
  start_lng?: number | null;
  end_address?: string;
  end_lat?: number | null;
  end_lng?: number | null;
  planned_departure_at?: string | null;
  started_at?: string | null;
  eta_reference_at?: string | null;
  total_distance_m: number;
  est_duration_s: number;
  est_travel_s?: number;
  est_waiting_s?: number;
  est_service_s?: number;
  needs_recalculation?: boolean;
  calculation_pending?: boolean;
  calculation_revision?: number;
  routing_error?: 'location service quota exceeded' | 'routing service unavailable' | 'some deliveries could not be routed';
  stop_service_minutes?: number;
  customer_window_minutes?: number | null;
  respect_order_windows?: boolean;
  stops: RouteStop[];
  last_location?: CourierLocationDTO | null;
  routing_provider?: 'google' | 'approximate';
  route_geometry?: RoadLeg[];
}

/** Road path coordinates use [latitude, longitude]; order_id zero is the final leg. */
export interface RoadLeg { order_id: number; path: [number, number][] }

export interface RouteSettingsInput {
  respect_order_windows?: boolean;
  customer_window_minutes?: number;
  stop_service_minutes?: number;
  planned_departure_at: string;
  start_address: string;
  end_address: string;
}

function q(restaurantId: number, extra?: Record<string, string>): string {
  const sp = new URLSearchParams({ restaurant_id: String(restaurantId), ...(extra ?? {}) });
  return sp.toString();
}

function courierQuery(restaurantId: number, courierId?: number): string {
  return q(restaurantId, courierId === undefined ? undefined : { courier_id: String(courierId) });
}

/** A compact entry in the restaurant's archive, without stop or customer details. */
export interface DeliveryHistoryEntry {
  id: number;
  date: string;
  courier_id: number;
  stop_count: number;
  status: DeliveryRouteStatus;
}

export interface DeliveryHistoryPage {
  routes: DeliveryHistoryEntry[];
  couriers?: { id: number; name: string }[];
  next_cursor?: string;
}

/** Reads an archive page across service dates, optionally restricted to one courier. */
export function listDeliveryHistory(rid: number, courier: number | null, cursor: string, signal: AbortSignal) {
  const query = q(rid, { ...(courier ? { courier_id: String(courier) } : {}), ...(cursor ? { cursor } : {}) });
  return apiFetch<DeliveryHistoryPage>(`/api/v1/delivery/routes/history?${query}`, rid, { signal });
}

/** Loads the stops of one historic route owned by the restaurant. */
export async function getDeliveryHistoryRoute(rid: number, id: number, signal: AbortSignal) {
  const result = await apiFetch<{ route: DeliveryRoute }>(`/api/v1/delivery/routes/history/${id}?${q(rid)}`, rid, { signal });
  return result.route;
}

/** The current courier's active or next assigned route. */
export async function getMyRoute(restaurantId: number): Promise<DeliveryRoute> {
  const data = await apiFetch<{ route: DeliveryRoute }>(
    `/api/v1/delivery/routes/mine?${q(restaurantId)}`, restaurantId,
  );
  return data.route;
}

/** Paid, ready-for-delivery orders the courier may self-pick. */
export async function listAvailableDeliveries(restaurantId: number): Promise<Order[]> {
  const data = await apiFetch<{ orders: Order[] }>(
    `/api/v1/delivery/available?${q(restaurantId)}`, restaurantId,
  );
  return data.orders ?? [];
}

/** Start the current or owner- or superadmin-selected courier’s assigned route. */
export async function startRoute(restaurantId: number, routeId: number, courierId?: number): Promise<DeliveryRoute> {
  const data = await apiFetch<{ route: DeliveryRoute }>(
    `/api/v1/delivery/routes/${routeId}/start?${courierQuery(restaurantId, courierId)}`, restaurantId,
    { method: 'POST' },
  );
  return data.route;
}

/** Reserve a stop for navigation before leaving Foody. */
export async function beginStopNavigation(restaurantId: number, routeId: number, stopId: number, courierId?: number): Promise<DeliveryRoute> {
  const data = await apiFetch<{ route: DeliveryRoute }>(
    `/api/v1/delivery/routes/${routeId}/stops/${stopId}/navigate?${courierQuery(restaurantId, courierId)}`, restaurantId,
    { method: 'POST' },
  );
  return data.route;
}

/** Record an unsuccessful delivery attempt for manager follow-up. */
export async function reportStopIssue(restaurantId: number, routeId: number, stopId: number, reason: DeliveryIssueReason, courierId?: number): Promise<DeliveryRoute> {
  const data = await apiFetch<{ route: DeliveryRoute }>(
    `/api/v1/delivery/routes/${routeId}/stops/${stopId}/issue?${courierQuery(restaurantId, courierId)}`, restaurantId,
    { method: 'POST', body: JSON.stringify({ reason }) },
  );
  return data.route;
}

/** Ask the assigned courier to resume the route via their registered push devices. */
export function remindRouteCourier(restaurantId: number, routeId: number): Promise<{ accepted: number }> {
  return apiFetch<{ accepted: number }>(
    `/api/v1/delivery/routes/${routeId}/courier-reminder?${q(restaurantId)}`, restaurantId,
    { method: 'POST' },
  );
}

export interface RouteShareLink {
  token: string;
  expires_at: string;
}

/** Reuse the current link or replace it for the assigned courier. */
export function prepareRouteShare(restaurantId: number, routeId: number, replace: boolean) {
  return apiFetch<RouteShareLink>(`/api/v1/delivery/routes/${routeId}/share?${q(restaurantId)}`, restaurantId, {
    method: replace ? 'POST' : 'PUT',
  });
}

/** Invalidate a shared link. */
export function revokeRouteShare(restaurantId: number, routeId: number) {
  return apiFetch<void>(`/api/v1/delivery/routes/${routeId}/share?${q(restaurantId)}`, restaurantId, { method: 'DELETE' });
}

/** Record arrival on the current or owner- or superadmin-selected courier’s route. */
export async function markArrived(restaurantId: number, routeId: number, stopId: number, courierId?: number): Promise<DeliveryRoute> {
  const data = await apiFetch<{ route: DeliveryRoute }>(
    `/api/v1/delivery/routes/${routeId}/stops/${stopId}/arrived?${courierQuery(restaurantId, courierId)}`, restaurantId,
    { method: 'POST' },
  );
  return data.route;
}

/** Confirm delivery on the current or owner- or superadmin-selected courier’s route. */
export async function markStopDelivered(restaurantId: number, routeId: number, stopId: number, courierId?: number): Promise<DeliveryRoute> {
  const data = await apiFetch<{ route: DeliveryRoute }>(
    `/api/v1/delivery/routes/${routeId}/stops/${stopId}/delivered?${courierQuery(restaurantId, courierId)}`, restaurantId,
    { method: 'POST' },
  );
  return data.route;
}

/** Insert a delivery at a specific position in an existing draft. */
export async function insertPlannedStop(restaurantId: number, routeId: number, orderId: number, beforeStopId?: number): Promise<DeliveryRoute> {
  const data = await apiFetch<{ route: DeliveryRoute }>(
    `/api/v1/delivery/routes/${routeId}/insert-stop?${q(restaurantId)}`, restaurantId,
    { method: 'POST', body: JSON.stringify({ order_id: orderId, before_stop_id: beforeStopId }) },
  );
  return data.route;
}

/** Manager action: return one pending stop to the unplanned delivery pool. */
export async function unassignRouteStop(restaurantId: number, routeId: number, stopId: number): Promise<DeliveryRoute> {
  const data = await apiFetch<{ route: DeliveryRoute }>(
    `/api/v1/delivery/routes/${routeId}/stops/${stopId}/unassign?${q(restaurantId)}`,
    restaurantId,
    { method: 'DELETE' },
  );
  return data.route;
}

/** Save stop order, from the dispatcher. */
export async function reorderStops(restaurantId: number, routeId: number, stopIds: number[], previousStopIds?: number[]): Promise<DeliveryRoute> {
  const data = await apiFetch<{ route: DeliveryRoute }>(
    `/api/v1/delivery/routes/${routeId}/stops/reorder?${q(restaurantId)}`, restaurantId,
    { method: 'PATCH', body: JSON.stringify({ stop_ids: stopIds, previous_stop_ids: previousStopIds }) },
  );
  return data.route;
}

export async function optimizeRoute(
  restaurantId: number,
  routeId: number,
  from?: { lat: number; lng: number },
  preserveOrder = false,
): Promise<DeliveryRoute> {
  const data = await apiFetch<{ route: DeliveryRoute }>(
    `/api/v1/delivery/routes/${routeId}/optimize?${q(restaurantId)}`, restaurantId,
    { method: 'POST', body: JSON.stringify({ from, preserve_order: preserveOrder }) },
  );
  return data.route;
}

/** Saves the dispatcher's visibility choice for a shared courier route. */
export async function updateCourierPreview(restaurantId: number, routeId: number, full: boolean): Promise<DeliveryRoute> {
  const data = await apiFetch<{ route: DeliveryRoute }>(
    `/api/v1/delivery/routes/${routeId}/courier-preview?${q(restaurantId)}`, restaurantId,
    { method: 'PATCH', body: JSON.stringify({ courier_full_preview: full }) },
  );
  return data.route;
}

/** Update a draft route's time and optional endpoints from the dispatcher. */
export async function updateRouteSettings(
  restaurantId: number,
  routeId: number,
  input: RouteSettingsInput,
): Promise<DeliveryRoute> {
  const data = await apiFetch<{ route: DeliveryRoute }>(
    `/api/v1/delivery/routes/${routeId}/settings?${q(restaurantId)}`,
    restaurantId,
    { method: 'PATCH', body: JSON.stringify(input) },
  );
  return data.route;
}

export async function buildRoute(
  restaurantId: number, courierId: number, orderIds: number[],
): Promise<DeliveryRoute> {
  const data = await apiFetch<{ route: DeliveryRoute }>(
    `/api/v1/delivery/routes?${q(restaurantId)}`, restaurantId,
    { method: 'POST', body: JSON.stringify({ courier_id: courierId, order_ids: orderIds }) },
  );
  return data.route;
}

export async function planDeliveryRoutes(
  restaurantId: number,
  courierIds: number[],
  orderIds: number[],
  plannedDepartureAt: string,
  assignments?: Array<{ courier_id: number; order_ids: number[] }>,
  stopServiceMinutes?: number,
  customerWindowMinutes?: number,
  endpoints?: Array<{ courier_id: number; start_address: string; end_address: string }>,
  respectOrderWindows = false,
  courierFullPreview?: boolean,
): Promise<DeliveryRoute[]> {
  const data = await apiFetch<{ routes: DeliveryRoute[] }>(
    `/api/v1/delivery/routes/plan?${q(restaurantId)}`, restaurantId,
    {
      method: 'POST',
      body: JSON.stringify({
        courier_ids: courierIds,
        order_ids: orderIds,
        planned_departure_at: plannedDepartureAt,
        assignments,
        stop_service_minutes: stopServiceMinutes,
        customer_window_minutes: customerWindowMinutes,
        respect_order_windows: respectOrderWindows,
        courier_full_preview: courierFullPreview,
        endpoints,
      }),
    },
  );
  return data.routes ?? [];
}

export async function transferRouteStop(
  restaurantId: number,
  routeId: number,
  stopId: number,
  targetRouteId: number,
): Promise<DeliveryRoute[]> {
  const data = await apiFetch<{ routes: DeliveryRoute[] }>(
    `/api/v1/delivery/routes/${routeId}/stops/${stopId}/transfer?${q(restaurantId)}`,
    restaurantId,
    { method: 'PATCH', body: JSON.stringify({ target_route_id: targetRouteId }) },
  );
  return data.routes ?? [];
}

export interface RouteCourierInput {
  courier_id: number;
  expected_courier_id: number;
  end_address: string;
  target_route_id?: number;
  optimize_remaining?: boolean;
  resume_address?: string;
  preview_version?: string;
}

export interface CourierHandoffEstimate {
  version: string;
  moved_stops: number;
  previous_duration_s?: number;
  updated_duration_s: number;
  respect_order_windows?: boolean;
}

/** Compare the remaining travel of an existing plan and a proposed handoff. */
export async function estimateCourierHandoff(
  restaurantId: number,
  routeId: number,
  input: RouteCourierInput,
): Promise<CourierHandoffEstimate> {
  const data = await apiFetch<{ estimate: CourierHandoffEstimate }>(
    `/api/v1/delivery/routes/${routeId}/courier/preview?${q(restaurantId)}`,
    restaurantId,
    { method: 'POST', body: JSON.stringify(input) },
  );
  return data.estimate;
}

/** Replace the courier assigned to the route's remaining stops. */
export async function changeRouteCourier(
  restaurantId: number,
  routeId: number,
  input: RouteCourierInput,
): Promise<DeliveryRoute> {
  const data = await apiFetch<{ route: DeliveryRoute }>(
    `/api/v1/delivery/routes/${routeId}/courier?${q(restaurantId)}`,
    restaurantId,
    { method: 'PATCH', body: JSON.stringify(input) },
  );
  return data.route;
}

/** Undo a departure and only the exact mistaken reports reviewed by the manager. */
export async function resetRouteDeparture(restaurantId: number, routeId: number, startedAt: string | null | undefined, stops: RouteStop[]): Promise<DeliveryRoute> {
  const data = await apiFetch<{ route: DeliveryRoute }>(
    `/api/v1/delivery/routes/${routeId}/reset-departure?${q(restaurantId)}`,
    restaurantId,
    { method: 'POST', body: JSON.stringify({
      started_at: startedAt,
      issues: stops.map(stop => ({ stop_id: stop.id, reason: stop.issue_reason, reported_at: stop.issue_review_at })),
    }) },
  );
  return data.route;
}

/** Dissolve a draft route and return all its deliveries to the planning pool. */
export async function cancelDeliveryRoute(restaurantId: number, routeId: number): Promise<DeliveryRoute> {
  const data = await apiFetch<{ route: DeliveryRoute }>(
    `/api/v1/delivery/routes/${routeId}?${q(restaurantId)}`,
    restaurantId,
    { method: 'DELETE' },
  );
  return data.route;
}

export async function listDeliveryRoutes(restaurantId: number, date?: string): Promise<DeliveryRoute[]> {
  const data = await apiFetch<{ routes: DeliveryRoute[] }>(
    `/api/v1/delivery/routes?${q(restaurantId, date ? { date } : undefined)}`, restaurantId,
  );
  return data.routes ?? [];
}

/** Draft and active routes across every planning date. */
export async function listOpenDeliveryRoutes(restaurantId: number): Promise<DeliveryRoute[]> {
  const data = await apiFetch<{ routes: DeliveryRoute[] }>(
    `/api/v1/delivery/routes?${q(restaurantId, { scope: 'open' })}`, restaurantId,
  );
  return data.routes ?? [];
}

/** Report the current courier's GPS and return the position accepted for an active route. */
export async function reportLocation(
  restaurantId: number,
  pos: { lat: number; lng: number; heading?: number; speed?: number; accuracy?: number },
): Promise<CourierLocationDTO | null> {
  const data = await apiFetch<{ location: CourierLocationDTO } | undefined>(
    `/api/v1/delivery/location?${q(restaurantId)}`, restaurantId,
    { method: 'POST', body: JSON.stringify(pos) },
  );
  if (data === undefined) return null; // 204: no active route to broadcast.
  if (!data.location) throw new Error('Location report was not acknowledged');
  return data.location;
}

/** All unfinished routes assigned to the current courier, including future runs. */
export async function getMyRoutes(restaurantId: number, courierId?: number): Promise<DeliveryRoute[]> {
  const data = await apiFetch<{ routes: DeliveryRoute[] }>(
    `/api/v1/delivery/routes/mine/all?${courierQuery(restaurantId, courierId)}`, restaurantId,
  );
  return data.routes ?? [];
}

/** Preflight this courier's addresses against their saved destinations. */
export async function checkMyRouteNavigation(restaurantId: number, routeId: number, signal?: AbortSignal, courierId?: number): Promise<Array<{ stop_id: number; verified: boolean; reason: string }>> {
  const data = await apiFetch<{ checks: Array<{ stop_id: number; verified: boolean; reason: string }> }>(
    `/api/v1/delivery/routes/${routeId}/my-navigation-check?${courierQuery(restaurantId, courierId)}`, restaurantId,
    { method: 'POST', signal },
  );
  return data.checks;
}

/** Server-backed address prediction or completed selection. */
export interface AddressSuggestion {
  token?: string;
  id: string;
  kind?: string;
  address: string;
  city: string;
  street?: string;
  house_number?: string;
  lat?: number;
  lng?: number;
  lookup_token?: string;
}

/** Search addresses without exposing the provider credential. */
export async function autocompleteRouteAddress(restaurantId: number, text: string, lang: string, sessionId: string, signal?: AbortSignal): Promise<AddressSuggestion[]> {
  const data = await apiFetch<{ suggestions: AddressSuggestion[] }>(`/api/v1/delivery/address-autocomplete?${q(restaurantId)}`, restaurantId, {
    method: 'POST', body: JSON.stringify({ text, lang, session_id: sessionId }), signal,
  });
  return data.suggestions;
}

/** Resolve a restaurant-bound prediction before accepting its full address. */
export async function resolveRouteAddress(restaurantId: number, token: string): Promise<AddressSuggestion> {
  const data = await apiFetch<{ suggestion: AddressSuggestion }>(`/api/v1/delivery/address-autocomplete/resolve?${q(restaurantId)}`, restaurantId, {
    method: 'POST', body: JSON.stringify({ lookup_token: token }),
  });
  return data.suggestion;
}

/** Current customer range; null preserves the order's saved slot for unconfigured routes. */
export async function getDeliveryCustomerWindow(restaurantId: number, orderId: number, signal?: AbortSignal): Promise<{ start: string; end: string; timezone?: string } | null> {
  const data = await apiFetch<{ window: { start: string; end: string; timezone?: string } | null }>(`/api/v1/delivery/orders/${orderId}/customer-window?${q(restaurantId)}`, restaurantId, { signal });
  return data.window ?? null;
}

/** Reads the active restaurant’s optional address-observation window. */
export function getAddressObservationPolicy(restaurantId: number, signal: AbortSignal) {
  return apiFetch<{ observation_until?: string }>(`/api/v1/public/address-autocomplete/config?${q(restaurantId)}`, restaurantId, {signal});
}

/** Reports an aggregate field outcome through the authenticated order-management route. */
export function observeOrderAddress(restaurantId: number, event: import('./address-field-observation').AddressFieldEvent) {
  return apiFetch<void>(`/api/v1/delivery/address-autocomplete/observations?${q(restaurantId)}`, restaurantId, {
    method:'POST', body:JSON.stringify({event}), keepalive:true,
  });
}
