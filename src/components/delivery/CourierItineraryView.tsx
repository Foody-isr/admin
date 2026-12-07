'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState, type PointerEvent } from 'react';
import dynamic from 'next/dynamic';
import { useI18n, useCurrency } from '@/lib/i18n';
import { ApiError } from '@/lib/api';
import { useWs } from '@/lib/ws-context';
import { courierRouteAccess, type CourierRouteAccess } from '@/lib/courier-route-access';
import {
  deliveryIssueLabels,
  type DeliveryIssueReason,
  type DeliveryRoute,
  type CourierLocationDTO,
  type RouteStop,
} from '@/lib/delivery';
import {
  isFutureDeliveryRoute,
  deliveryRoutingError,
  deliveryRouteWarning,
  deliveryLocationWarning,
  buildDeliveryEtaLabel,
  buildDeliveryEtaMessage,
  deliveryEtaWindow,
  isPendingDeliveryStop,
  type DeliveryEtaWindow,
} from '@/lib/delivery-planning';
import { callUrl, navigationUrl, type NavigationApp, whatsappUrl, type NavigationDestination } from '@/lib/delivery-links';
import { NavigationAppMenu } from '@/components/delivery/NavigationAppMenu';
import { DeliveryDuration } from '@/components/delivery/DeliveryDuration';
import { formatDeliveryAddress } from '@/lib/delivery-address';
import { formatRouteAddress } from '@/lib/route-address';
import { useLocationReporter } from '@/lib/useLocationReporter';
import { CourierLocationStatus } from '@/components/delivery/CourierLocationStatus';
import {
  Button,
  ConfirmDialog,
  Drawer,
  Input,
  Select,
} from '@/components/ds';
import {
  PhoneIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  RouteIcon,
  AlertCircleIcon,
  MapPinIcon,
  FlagIcon,
  PackageIcon,
  MessageCircleIcon,
  SearchIcon,
  XIcon,
  StickyNoteIcon,
  HomeIcon,
  LockKeyholeIcon,
} from 'lucide-react';
import styles from './CourierItinerary.module.css';

const DeliveryMap = dynamic(() => import('@/components/delivery/DeliveryMap'), { ssr: false });
type Translator = (key: string) => string;

const sheetPositions = ['map', 'overview', 'stops'] as const;
type SheetPosition = typeof sheetPositions[number];
const sheetLabels: Record<SheetPosition, string> = {
  map: 'courierSheetMap',
  overview: 'courierSheetOverview',
  stops: 'courierSheetStops',
};

function CourierSheetGrip({ position, onChange, controls, t }: {
  position: SheetPosition;
  onChange: (position: SheetPosition) => void;
  controls: string;
  t: Translator;
}) {
  const drag = useRef<{
    pointerId: number;
    startY: number;
    startHeight: number;
    view: HTMLElement;
    heights: number[];
  } | null>(null);
  const index = sheetPositions.indexOf(position);
  const select = (next: number) => onChange(sheetPositions[Math.max(0, Math.min(2, next))]);
  const cycle = () => select((index + 1) % sheetPositions.length);

  const endDrag = (event: PointerEvent<HTMLButtonElement>, cancelled = false) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    const delta = current.startY - event.clientY;
    if (!cancelled) {
      if (Math.abs(delta) <= 8 && current.view.dataset.dragging === undefined) cycle();
      else {
        const target = current.startHeight + delta;
        const nearest = current.heights.reduce((best, height, candidate) =>
          Math.abs(height - target) < Math.abs(current.heights[best] - target) ? candidate : best, index);
        select(nearest === index && Math.abs(delta) >= 52 ? index + Math.sign(delta) : nearest);
      }
    }
    delete current.view.dataset.dragging;
    current.view.style.removeProperty('--sheet-drag-size');
  };

  return <button
    type="button"
    className={styles.grip}
    role="slider"
    aria-label={t('courierResizePanel')}
    aria-controls={controls}
    aria-valuemin={0}
    aria-valuemax={2}
    aria-valuenow={index}
    aria-valuetext={t(sheetLabels[position])}
    aria-orientation="vertical"
    onPointerDown={(event) => {
      if (!event.isPrimary || event.button !== 0) return;
      const sheet = event.currentTarget.parentElement;
      const view = sheet?.closest<HTMLElement>(`.${styles.routeView}`);
      if (!sheet || !view) return;
      const size = window.getComputedStyle(sheet);
      const min = Number.parseFloat(size.minHeight);
      const max = Number.parseFloat(size.maxHeight);
      const ratio = Number.parseFloat(size.getPropertyValue('--sheet-overview-ratio'));
      const minimumOverview = Number.parseFloat(size.getPropertyValue('--sheet-overview-min'));
      const heights = [min, Math.min(max, Math.max(min, view.clientHeight * ratio, minimumOverview)), max];
      if (!heights.every(Number.isFinite)) return;
      drag.current = {
        pointerId: event.pointerId,
        startY: event.clientY,
        startHeight: sheet.getBoundingClientRect().height,
        view,
        heights,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={(event) => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) return;
      const delta = current.startY - event.clientY;
      if (Math.abs(delta) <= 8 && current.view.dataset.dragging === undefined) return;
      current.view.dataset.dragging = '';
      const height = Math.max(current.heights[0], Math.min(current.heights[2], current.startHeight + delta));
      current.view.style.setProperty('--sheet-drag-size', `${height}px`);
    }}
    onPointerUp={endDrag}
    onPointerCancel={(event) => endDrag(event, true)}
    onLostPointerCapture={(event) => endDrag(event, true)}
    onClick={(event) => { if (event.detail === 0) cycle(); }}
    onKeyDown={(event) => {
      const keys: Partial<Record<string, number>> = { Home: 0, End: 2, ArrowDown: index - 1, ArrowUp: index + 1 };
      const next = keys[event.key];
      if (next === undefined) return;
      event.preventDefault();
      select(next);
    }}
  />;
}

function formatEta(seconds: number, t: Translator): string {
  if (seconds <= 0) return '—';
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m} ${t('unitMin')}`;
  const h = Math.floor(m / 60),
    rem = m % 60;
  return rem > 0 ? `${h}${t('unitHour')} ${rem}${t('unitMin')}` : `${h}${t('unitHour')}`;
}

function stopWhatsappMessage(
  stop: RouteStop,
  etaWindow: DeliveryEtaWindow | null,
  t: Translator
): string {
  return buildDeliveryEtaMessage(
    t(etaWindow ? 'deliveryEtaWhatsappTemplate' : 'deliveryEtaWhatsappTemplateNoTime'),
    stop,
    etaWindow
  );
}

function NoStopsCard({ t }: { t: Translator }) {
  return (
    <div className={styles.empty}>
      <PackageIcon className="mx-auto mb-3 h-8 w-8 text-[var(--fg-subtle)]" />
      <p>{t('noStopsYet')}</p>
    </div>
  );
}

function RouteEndpointRow({
  kind,
  address,
  time,
  finalDestination,
  t,
}: {
  kind: 'start' | 'end';
  address: string;
  time?: string;
  finalDestination?: NavigationDestination;
  t: Translator;
}) {
  return (
    <div className={styles.endpoint} data-endpoint={kind}>
      <div className={styles.rail}>
        {kind === 'start' ? <HomeIcon /> : <FlagIcon />}
      </div>
      <div className={styles.stopBody}>
        <p className={styles.address}>{address}</p>
        <p className={styles.stopMeta}>
          {t(kind === 'start' ? 'courierPlannedDeparture' : 'routeTimelineTerminus')}
          {time && <> <bdi>{time}</bdi></>}
        </p>
        {finalDestination && (
          <NavigationAppMenu destination={finalDestination} label={t('navigate')} t={t}
            onNavigate={(app) => window.location.assign(navigationUrl(app, finalDestination))} />
        )}
      </div>
    </div>
  );
}

function OpenStopCard({
  stop,
  route,
  busy,
  onArrived,
}: {
  stop: RouteStop;
  route: DeliveryRoute;
  busy: boolean;
  onArrived: () => void;
}) {
  const { t, locale } = useI18n();
  const { money } = useCurrency();
  const eta = deliveryEtaWindow(route, stop, locale);
  const details = formatDeliveryAddress(
    {
      address: stop.address,
      city: stop.city,
      floor: stop.delivery_floor,
      apt: stop.delivery_apt,
      entryCode: stop.delivery_entry_code,
    },
    t
  );
  return (
    <div data-stop-id={stop.id} aria-current="step" className={styles.openStop}>
      <div className={styles.openStopMeta}>
        <span>{t('courierCurrentDelivery')} {String(stop.sequence).padStart(2, '0')}</span>
        <span className={styles.order} dir="ltr">#{stop.order_id}</span>
      </div>
      <h3 className={styles.address}>{stop.address || stop.customer_name}</h3>
      {stop.city && <p className={styles.stopMeta}>{stop.city}</p>}
      <div className={`${styles.stopMeta} ${styles.notes}`}>
        <StickyNoteIcon aria-hidden="true" />
        <div>
          <p>{stop.customer_name}</p>
          {stop.customer_phone && (
            <a href={callUrl(stop.customer_phone)} dir="ltr" aria-label={t('callCustomer')}>
              {stop.customer_phone}
            </a>
          )}
          {details?.line2 && <p>{details.line2}</p>}
          {stop.delivery_notes?.trim() && <p>{stop.delivery_notes.trim()}</p>}
        </div>
      </div>
      {eta && (
        <p className={`${styles.stopMeta} text-[var(--info-500)]`}>
          {buildDeliveryEtaLabel(t('deliveryExpectedArrival'), eta)}
        </p>
      )}
      {stop.payment_method === 'cash' && stop.total_amount > 0 && (
        <p className={styles.stopMeta}>{money(stop.total_amount, { decimals: 0 })}</p>
      )}
      {stop.estimated_position && <p className={styles.stopMeta}>{t('deliveryEstimatedEntrance')}</p>}
      {stop.needs_geocode && (
        <p className="mt-2 text-fs-xs text-[var(--warning-500)]">
          {deliveryLocationWarning(route, t)}
        </p>
      )}
      {(stop.customer_phone || stop.status !== 'arrived') && (
        <div className={styles.stopActions}>
          {stop.customer_phone && (
            <Button asChild variant="ghost" size="md" icon>
              <a
                href={whatsappUrl(stop.customer_phone, stopWhatsappMessage(stop, eta, t))}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={t('deliveryPlanWhatsApp')}
              >
                <MessageCircleIcon />
              </a>
            </Button>
          )}
          {stop.status !== 'arrived' && (
            <Button variant="ghost" size="md" disabled={busy} onClick={onArrived}>
              <MapPinIcon />
              {t('markArrived')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function CourierRouteView({
  rid,
  access,
  assignedRoute,
  onReload,
  canStart,
  reportLocation,
  onCompleted,
  visible,
  shared,
}: {
  rid: number;
  access: CourierRouteAccess;
  assignedRoute: DeliveryRoute;
  onReload: () => Promise<void>;
  canStart: boolean;
  reportLocation: boolean;
  visible: boolean;
  shared: boolean;
  onCompleted: (route: DeliveryRoute) => void;
}) {
  const { t, locale } = useI18n();
  const [route, setRoute] = useState<DeliveryRoute>(assignedRoute);
  const courierName = route.courier_name?.trim() || assignedRoute.courier_name?.trim();
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [sheetPosition, setSheetPosition] = useState<SheetPosition>('overview');
  const sheetContentId = useId();
  const [selectionRequest, setSelectionRequest] = useState(0);
  const [selectedStopId, setSelectedStopId] = useState<number | null>(null);
  const [focusedStopId, setFocusedStopId] = useState<number>();
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const plannedRef = useRef<HTMLDetailsElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [startConfirmOpen, setStartConfirmOpen] = useState(false);
  const [startNavigationStop, setStartNavigationStop] = useState<RouteStop | null>(null);
  const [issueStopId, setIssueStopId] = useState<number | null>(null);
  const [issueReason, setIssueReason] = useState<DeliveryIssueReason | ''>('');
  const reporter = useLocationReporter(access.sendLocation, reportLocation && route.status === 'active');
  const { lastEvent } = useWs();
  const [location, setLocation] = useState<CourierLocationDTO | null>(() => {
    const saved = assignedRoute.last_location;
    return saved && saved.courier_id === assignedRoute.courier_id && (saved.route_id == null || saved.route_id === assignedRoute.id) ? saved : null;
  });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    const eventPosition = lastEvent?.type === 'courier.location'
      ? lastEvent.payload as unknown as CourierLocationDTO : null;
    for (const position of [assignedRoute.last_location, reporter.location, eventPosition]) {
      if (!position || position.courier_id !== route.courier_id || (position.route_id != null && position.route_id !== route.id)) continue;
      setLocation(current => !current || Date.parse(position.updated_at) >= Date.parse(current.updated_at) ? position : current);
    }
  }, [assignedRoute.last_location, reporter.location, lastEvent, route.courier_id, route.id]);

  const load = onReload;
  useEffect(() => {
    setRoute(assignedRoute);
  }, [assignedRoute]);

  // Keep the preflight when opening or completing a stop changes which details are visible.
  const navigationKey = JSON.stringify(
    [
      route.needs_recalculation,
      route.calculation_revision,
      route.routing_provider,
      [...route.stops].sort((a, b) => a.id - b.id).map((stop) => [stop.id, stop.needs_geocode]),
    ]
  );
  const [navigationChecks, setNavigationChecks] = useState<{
    key: string;
    values: Map<number, boolean>;
  } | null>(null);
  const [navigationLoading, setNavigationLoading] = useState(true);
  const [navigationUnavailable, setNavigationUnavailable] = useState(false);
  const [navigationRetry, setNavigationRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setNavigationLoading(true);
    access.check(route.id, controller.signal)
      .then((checks) => {
        if (!controller.signal.aborted) {
          setNavigationChecks({
            key: navigationKey,
            values: new Map(checks.map((check) => [check.stop_id, check.verified])),
          });
          setNavigationUnavailable(checks.some((check) => check.reason === 'unavailable'));
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setNavigationChecks({ key: navigationKey, values: new Map() });
          setNavigationUnavailable(true);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setNavigationLoading(false);
      });
    return () => controller.abort();
  }, [access, route.id, navigationKey, navigationRetry]);
  const stops = useMemo(
    () =>
      route.stops
        .map((stop) => ({
          ...stop,
          navigation_verified:
            navigationChecks?.key === navigationKey &&
            navigationChecks.values.get(stop.id) === true,
        }))
        .sort((a, b) => a.sequence - b.sequence),
    [route.stops, navigationChecks, navigationKey]
  );
  const navigationUnverified = stops.filter(
    (stop) => stop.status !== 'delivered' && stop.status !== 'skipped' && !stop.navigation_verified
  );

  const awaitingResult = route.status === 'active'
    ? stops.find((stop) => isPendingDeliveryStop(stop) && stop.navigation_started_at)
    : undefined;
  const openStop = awaitingResult && !awaitingResult.destination_locked ? awaitingResult : undefined;
  const fullPreview = route.courier_full_preview === true;
  const mapStops = useMemo(() => fullPreview ? stops : openStop ? [openStop] : [], [fullPreview, openStop, stops]);
  const reportingStop = openStop && openStop.id === issueStopId ? openStop : null;
  const currentStop = awaitingResult ?? stops.find(isPendingDeliveryStop) ?? null;
  const delivered = stops.filter((s) => s.status === 'delivered').length;
  const unresolvedStops = stops.filter(
    (s) => s.needs_geocode && s.status !== 'delivered' && s.status !== 'skipped'
  );

  async function withBusy<T>(
    fn: () => Promise<T>,
    failureKey = 'deliveryPlanFailed'
  ): Promise<T | undefined> {
    if (busyRef.current) return undefined;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      await load();
      setSheetPosition(position => position === 'map' ? 'overview' : position);
      setError(e instanceof ApiError && e.message === 'another stop is awaiting a delivery result'
        ? t('courierAwaitingResult')
        : deliveryRoutingError(e, t) ?? t(failureKey));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const futureRoute = isFutureDeliveryRoute(route, new Date(now));
  const serviceDay = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
    .format(new Date(route.date.slice(0, 10) + 'T12:00:00Z'));
  const needsAddressReview = unresolvedStops.length > 0 || navigationUnverified.length > 0;

  const startNow = (stop: RouteStop | null) =>
    withBusy(async () => {
      setRoute(await access.start(route.id));
      if (stop) {
        await navigateToStop(stop, 'waze');
        return;
      }
      await onReload();
    }, stop ? 'courierNavigationFailed' : 'deliveryPlanFailed');

  const onStart = (stop: RouteStop | null = null) => {
    if (futureRoute || !canStart) return;
    setStartNavigationStop(stop);
    setStartConfirmOpen(true);
  };

  const onOpenStop = (stop: RouteStop) =>
    withBusy(async () => {
      setRoute(await access.navigate(route.id, stop.id));
      setSearchOpen(false);
      setQuery('');
      if (plannedRef.current) plannedRef.current.open = false;
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
    }, 'courierNavigationFailed');

  async function navigateToStop(previous: RouteStop, app: NavigationApp) {
    const current = await access.navigate(route.id, previous.id);
    setRoute(current);
    const stop = current.stops.find(item => item.id === previous.id);
    if (!stop || current.status !== 'active' || stop.destination_locked || stop.status === 'delivered' || stop.status === 'skipped') {
      throw new Error(t('courierNavigationFailed'));
    }
    const sameDestination = stop.address === previous.address && stop.city === previous.city &&
      stop.lat === previous.lat && stop.lng === previous.lng && stop.needs_geocode === previous.needs_geocode;
    // A draft hides the address until the courier opens this stop for the first time.
    // Verify the revealed point when it has no saved confirmation of its own.
    let verified = stop.navigation_verified;
    if (verified === undefined && previous.destination_locked) {
      const checks = await access.check(current.id);
      verified = checks.some(check => check.stop_id === stop.id && check.verified);
    }
    verified ??= sameDestination && current.calculation_revision === route.calculation_revision && previous.navigation_verified === true;
    if ((!sameDestination || current.calculation_revision !== route.calculation_revision) && !verified) {
      // Re-render the new destination and its uncertainty before opening an external app.
      setError(t('deliveryNavigationChanged'));
      return;
    }
    window.location.assign(navigationUrl(app, { ...stop, navigation_verified: verified }));
  }

  const onArrived = (stop: RouteStop) =>
    withBusy(async () => {
      if (!route) return;
      setRoute(await access.arrive(route.id, stop.id));
    });

  const onDelivered = (stop: RouteStop) =>
    withBusy(async () => {
      if (!route) return;
      const updated = await access.deliver(route.id, stop.id);
      setRoute(updated);
      setSelectedStopId(null);
      setFocusedStopId(undefined);
      if (updated.status === 'completed') onCompleted(updated);
      await onReload();
    }, 'courierDeliveryFailed');

  const onReportIssue = () => {
    if (!reportingStop || !issueReason) return;
    void withBusy(async () => {
      const updated = await access.issue(route.id, reportingStop.id, issueReason);
      setIssueStopId(null);
      setRoute(updated);
      setSelectedStopId(null);
      setFocusedStopId(undefined);
      if (updated.status === 'completed') onCompleted(updated);
      await onReload();
    }, 'courierIssueFailed');
  };

  const selectedId = stops.some((stop) => stop.id === selectedStopId)
    ? selectedStopId
    : currentStop?.id;
  const actionStop = awaitingResult ?? stops.find((stop) => stop.id === selectedId) ?? null;
  const actionStopFinished = actionStop?.status === 'delivered' || actionStop?.status === 'skipped';
  const orderQuery = query.trim().replace(/^#/, '');
  const plannedStops = stops.filter((stop) => stop.id !== openStop?.id);
  const filteredStops = plannedStops.filter((stop) =>
    String(stop.order_id).includes(orderQuery) || (fullPreview &&
      [stop.customer_name, stop.address, stop.city].some(value => value?.toLocaleLowerCase(locale).includes(orderQuery.toLocaleLowerCase(locale))))
  );
  const reference = route.eta_reference_at || route.started_at || route.planned_departure_at;
  const finishAt = reference
    ? new Date(new Date(reference).getTime() + route.est_duration_s * 1000)
    : null;
  const finish =
    !route.needs_recalculation &&
    route.est_duration_s > 0 &&
    finishAt &&
    !Number.isNaN(finishAt.getTime())
      ? new Intl.DateTimeFormat(locale, {
          hour: '2-digit',
          minute: '2-digit',
          timeZone: route.timezone,
        }).format(finishAt)
      : null;
  const departure = route.planned_departure_at ? new Date(route.planned_departure_at) : null;
  const departureTime =
    departure && !Number.isNaN(departure.getTime())
      ? new Intl.DateTimeFormat(locale, {
          hour: '2-digit',
          minute: '2-digit',
          timeZone: route.timezone,
        }).format(departure)
      : undefined;
  const changeSheetPosition = (position: SheetPosition) => {
    setSheetPosition(position);
    if (plannedRef.current && (position === 'stops' || (position === 'overview' && route.status === 'draft'))) {
      plannedRef.current.open = true;
    }
    if (position === 'map') {
      setSearchOpen(false);
      setQuery('');
    }
  };
  const closeSearch = () => {
    setSearchOpen(false);
    setQuery('');
  };
  const selectStop = (stop: RouteStop, fromMap = false) => {
    setSelectedStopId(stop.id);
    const mobilePreview = route.status === 'draft' && window.matchMedia('(max-width: 899px)').matches;
    setFocusedStopId(mobilePreview ? undefined : stop.id);
    setSelectionRequest((value) => value + 1);
    if (fromMap) {
      closeSearch();
      if (plannedRef.current) plannedRef.current.open = true;
      setSheetPosition(position => position === 'map' ? 'overview' : position);
    }
  };
  useEffect(() => {
    if (!visible || selectionRequest === 0) return;
    const scroll = scrollRef.current;
    const row = scroll?.querySelector<HTMLElement>(`[data-stop-id="${selectedId}"]`);
    if (!scroll || !row) return;
    const bounds = scroll.getBoundingClientRect();
    const selected = row.getBoundingClientRect();
    if (selected.top < bounds.top) scroll.scrollTop += selected.top - bounds.top;
    else if (selected.bottom > bounds.bottom) scroll.scrollTop += selected.bottom - bounds.bottom;
  }, [selectedId, visible, selectionRequest]);
  useEffect(() => {
    if (searchOpen) searchRef.current?.focus();
  }, [searchOpen]);
  return (
    <div
      data-preview={route.status === 'draft'}
      data-shared={shared}
      data-sheet={sheetPosition}
      className={styles.routeView}
    >
      <div className={styles.map} aria-label={t('courierRouteMap')}>
        {visible && (
          <DeliveryMap
            restaurantId={rid}
            routingProvider={route.routing_provider}
            geometry={fullPreview ? route.route_geometry : undefined}
            stops={mapStops}
            couriers={route.status === 'active' && location ? [{
              courierId: route.courier_id, color: '#245b8c', lat: location.lat, lng: location.lng,
              stale: now - Date.parse(location.updated_at) > 60000,
            }] : []}
            start={
              route.start_lat != null && route.start_lng != null
                ? { lat: route.start_lat, lng: route.start_lng }
                : undefined
            }
            end={
              route.end_lat != null && route.end_lng != null
                ? { lat: route.end_lat, lng: route.end_lng }
                : undefined
            }
            variant="courier"
            selectedStopId={fullPreview ? selectedId : openStop?.id}
            focusedPoint={fullPreview ? focusedStopId : undefined}
            onStopClick={(stop) => selectStop(stop, true)}
            onFitRoute={() => setFocusedStopId(undefined)}
            className="h-full w-full"
          />
        )}
      </div>
      <div className={styles.sheet}>
        <CourierSheetGrip position={sheetPosition} onChange={changeSheetPosition} controls={sheetContentId} t={t} />
        <div className={styles.summary}>
          {route.status === 'draft' && !shared && <div className={styles.previewBar}>
            <RouteIcon aria-hidden />{t('courierRoutePreview')}
          </div>}
          <div className={styles.summaryLine}>
            <div className={styles.summaryText}>
              <p>
                <strong>
                  {shared ? (courierName ? t('dispatchRouteFor').replace('{courier}', courierName) : t('courierRoutePreview'))
                  : route.status === 'draft' ? serviceDay : finish
                    ? `${t('courierEstimatedFinish')} ${finish}`
                    : t('routeStatusActive')}
                </strong>
              </p>
              {shared && <p className={styles.summaryDate}>{serviceDay}</p>}
              <p className={styles.summarySchedule}>
                {route.status === 'draft' && departureTime && (
                  <span className={route.start_address ? styles.departureMetric : undefined}>
                    {t('courierPlannedDeparture')} <bdi>{departureTime}</bdi> ·{' '}
                  </span>
                )}
                {stops.length} {t('deliveryPlanStops')}
                {route.status === 'draft' && finish && <> · {t('courierEstimatedFinish')} {finish}</>}
                {!route.needs_recalculation && route.total_distance_m > 0 && (
                  <span className={styles.extraMetric}>
                    {' '}
                    ·{' '}
                    {new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(
                      route.total_distance_m / 1000
                    )}{' '}
                    km
                  </span>
                )}
                {!route.needs_recalculation && route.est_duration_s > 0 && (
                  <span className={`${styles.extraMetric} ${styles.durationMetric}`}> · {formatEta(route.est_duration_s, t)}</span>
                )}
              </p>
            </div>
            <button
              type="button"
              className={`${styles.iconButton} ${styles.searchButton}`}
              aria-label={t('courierSearchStops')}
              aria-expanded={searchOpen}
              onClick={() => {
                if (searchOpen) closeSearch();
                else {
                  changeSheetPosition('stops');
                  setSearchOpen(true);
                }
              }}
            >
              <SearchIcon aria-hidden="true" />
              <span>{t('courierSearchStops')}</span>
            </button>
            {searchOpen && (
              <div className={styles.search}>
                <Input
                  ref={searchRef}
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t('courierSearchPlaceholder')}
                  aria-label={t('courierSearchStops')}
                />
                <button type="button" className={styles.iconButton} aria-label={t('close')} onClick={closeSearch}>
                  <XIcon aria-hidden="true" />
                </button>
              </div>
            )}
          </div>
          <details className={styles.duration}>
            <summary className="cursor-pointer py-2">{t('deliveryPlanTotalDuration')}</summary>
            <DeliveryDuration route={route} t={t} />
          </details>
          {error && (
            <div role="alert" className={`${styles.notice} ${styles.error}`}>
              <p>{error}</p>
              <Button variant="ghost" size="sm" onClick={() => setError(null)}>
                {t('close')}
              </Button>
            </div>
          )}
          {route.status === 'active' && (
            <div className={styles.progress}>
              <div
                className={styles.progressTrack}
                role="progressbar"
                aria-label={t('courierDeliveryProgress')}
                aria-valuenow={delivered}
                aria-valuemin={0}
                aria-valuemax={stops.length}
              >
                <div
                  className={styles.progressFill}
                  style={{ width: `${stops.length ? (delivered / stops.length) * 100 : 0}%` }}
                />
              </div>
              <span>
                {delivered}/{stops.length}
              </span>
            </div>
          )}
        </div>
        <div className={styles.scroll} id={sheetContentId} ref={scrollRef}>
          <div className={styles.notices}>
            {route.status === 'active' && <CourierLocationStatus location={location} />}
            {reporter.status === 'locating' && <p role="status">{t('courierLocationLocating')}</p>}
            {['denied', 'unavailable', 'send-error'].includes(reporter.status) && (
              <div className={styles.notice} role="alert">
                <p>{t(reporter.status === 'denied' ? 'locationOffNotice' : reporter.status === 'unavailable' ? 'courierLocationUnavailable' : 'courierLocationSendError')}</p>
                <Button variant="ghost" size="sm" onClick={reporter.retry}>{t('retry')}</Button>
              </div>
            )}
            {(route.needs_recalculation || unresolvedStops.length > 0) && (
              <div className={styles.notice}>
                <p>{deliveryRouteWarning(route, t)}</p>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => void onReload()}
                >
                  {t('retry')}
                </Button>
              </div>
            )}
            {!navigationLoading && navigationUnavailable && (
              <div role="alert" className={styles.notice}>
                <p>{t('navigationCheckUnavailable')}</p>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setNavigationRetry((value) => value + 1)}
                >
                  {t('retry')}
                </Button>
              </div>
            )}
            {navigationLoading ? (
              <p role="status">{t('navigationCheckLoading')}</p>
            ) : (
              navigationUnverified.length > 0 && (
                <p role="alert" className="text-[var(--warning-500)]">
                  <AlertCircleIcon className="me-1 inline h-3.5 w-3.5" />
                  {t('navigationReviewCount').replace(
                    '{count}',
                    String(navigationUnverified.length)
                  )}
                </p>
              )
            )}
          </div>
          {route.status === 'draft' && route.start_address && (
            <RouteEndpointRow kind="start" address={route.start_address} time={departureTime} t={t} />
          )}
          {openStop && (
            <OpenStopCard
              stop={openStop}
              route={route}
              busy={busy}
              onArrived={() => void onArrived(openStop)}
            />
          )}
          {plannedStops.length > 0 && (
            <details className={styles.plannedStops} open={route.status === 'draft'} ref={plannedRef} data-testid="courier-planned-stops">
              <summary>
                {fullPreview ? <RouteIcon aria-hidden="true" /> : <LockKeyholeIcon aria-hidden="true" />}
                <span>{t('courierViewPlannedStops')}</span>
                <span className={styles.plannedCount}>{plannedStops.length}</span>
                <ChevronDownIcon className={styles.plannedChevron} aria-hidden="true" />
              </summary>
              <ul className={styles.plannedList} aria-label={t('courierViewPlannedStops')}>
                {filteredStops.map((stop) => {
                  const eta = deliveryEtaWindow(route, stop, locale);
                  const order = t('orderNumber').replace('{id}', String(stop.order_id));
                  const customer = fullPreview ? stop.customer_name : '';
                  const address = fullPreview ? formatRouteAddress(stop) : '';
                  const status = stop.issue_reason
                    ? t(deliveryIssueLabels[stop.issue_reason])
                    : stop.status === 'delivered' ? t('stopStatusDelivered')
                    : stop.status === 'skipped' ? t('courierSkipped')
                    : null;
                  return (
                    <li key={stop.id} data-stop-id={stop.id} aria-current={stop.id === currentStop?.id ? 'step' : undefined}>
                      <button
                        type="button"
                        className={styles.plannedRow}
                        aria-pressed={stop.id === selectedId}
                        aria-label={[`${t('courierSelectStop')} ${stop.sequence}`, address, customer, order].filter(Boolean).join(' · ')}
                        onClick={() => selectStop(stop)}
                      >
                        <span className={styles.sequence}>{String(stop.sequence).padStart(2, '0')}</span>
                        <span className={styles.plannedOrder}>
                          {customer ? <bdi className={styles.plannedCustomer}>{customer}</bdi> : order}
                          {address && <span className={styles.plannedAddress}><bdi>{address}</bdi></span>}
                          {customer && <span className={styles.plannedOrderReference}>{order}</span>}
                          {status && <span>{status}</span>}
                        </span>
                        {eta && <time dir="ltr">{fullPreview ? eta.label : eta.start}</time>}
                      </button>
                    </li>
                  );
                })}
              </ul>
              {filteredStops.length === 0 && (
                <p role="status" className={styles.plannedHint}>{t('courierNoSearchResults')}</p>
              )}
            </details>
          )}
          {route.status === 'draft' && !fullPreview && plannedStops.length > 0 && (
            <p className={styles.plannedHint}>{t('courierPlannedStopsHint')}</p>
          )}
          {stops.length === 0 && <NoStopsCard t={t} />}
        </div>
        <div className={styles.dock} data-future={route.status === 'draft' && futureRoute} data-testid="courier-action-dock">
          {route.status === 'draft' && futureRoute && <p role="status" className={styles.futureStart}>
            <LockKeyholeIcon aria-hidden />
            <span className={styles.futureMessage}>{t('courierFutureDeparture').replace('{day}', serviceDay)}</span>
            <span className={styles.futureShort}>{t('courierDepartureOn').replace('{day}', serviceDay)}</span>
          </p>}
          {actionStop && route.status === 'active' && (
            <div className={styles.dockTop}>
              <p>{t(awaitingResult ? 'courierCurrentDelivery' : 'courierSelectedStop')} {String(actionStop.sequence).padStart(2, '0')}</p>
              <span className={styles.order} dir="ltr">#{actionStop.order_id}</span>
            </div>
          )}
          <div className={`${styles.dockActions} ${route.status === 'active' ? styles.activeDockActions : ''}`}>
            {route.status === 'draft' ? (
              <>
                <Button variant="primary" size="lg"
                  disabled={busy || !canStart || futureRoute || navigationLoading || !currentStop}
                  onClick={() => onStart()} aria-label={t('startRoute')}>
                  {t('courierStartAction')}
                </Button>
                <Button variant="secondary" size="lg"
                  disabled={busy || !canStart || futureRoute || navigationLoading || !currentStop}
                  onClick={() => onStart(currentStop)}>
                  <RouteIcon />
                  {t('courierStartAndNavigate')}
                </Button>
              </>
            ) : actionStop && route.status === 'active' ? (
              !openStop && !actionStopFinished ? (
                <Button variant="primary" size="lg" className={styles.navigationAction} disabled={busy} onClick={() => void onOpenStop(actionStop)}>
                  <MapPinIcon />
                  {t('courierOpenStop')}
                </Button>
              ) : (
                <>
                  <Button
                    variant="primary"
                    size="lg"
                    disabled={busy || !openStop}
                    onClick={() => void onDelivered(actionStop)}
                  >
                    <CheckCircle2Icon />
                    {t('markDelivered')}
                  </Button>
                  <Button variant="secondary" size="lg" disabled={busy || !openStop} onClick={() => {
                    setError(null);
                    setIssueReason('');
                    setIssueStopId(actionStop.id);
                  }}>
                    {t('courierReportIssue')}
                  </Button>
                  {openStop && <NavigationAppMenu
                    destination={openStop}
                    label={t(awaitingResult ? 'courierResumeNavigation' : 'navigate')}
                    className={styles.navigationAction}
                    size="lg"
                    t={t}
                    disabled={busy || navigationLoading || actionStopFinished}
                    onNavigate={(app) => void withBusy(() => navigateToStop(openStop, app), 'courierNavigationFailed')}
                  />}
                </>
              )
            ) : null}
          </div>
          {awaitingResult && <p role="status" className="mt-2 text-fs-xs text-[var(--fg-subtle)]">{t('courierAwaitingResult')}</p>}
          {route.status === 'draft' && !futureRoute && !canStart && (
            <p className="mt-2 text-fs-xs text-[var(--fg-subtle)]">
              {t('courierFinishCurrentRoute')}
            </p>
          )}
        </div>
      </div>
      <Drawer open={reportingStop !== null} onOpenChange={(open) => { if (!open) setIssueStopId(null); }}
        title={t('courierReportIssue')} closeDisabled={busy}>
        <div className="space-y-4 p-4">
          <p className="font-medium">{reportingStop?.address || reportingStop?.customer_name}</p>
          <p>{t('courierIssueExplanation')}</p>
          <label className="block space-y-1">
            <span>{t('courierIssueReason')}</span>
            <Select value={issueReason} disabled={busy} onChange={(event) => setIssueReason(event.target.value as DeliveryIssueReason | '')}>
              <option value="">{t('courierChooseIssue')}</option>
              {Object.entries(deliveryIssueLabels).map(([reason, label]) => (
                <option key={reason} value={reason}>{t(label)}</option>
              ))}
            </Select>
          </label>
          {error && <p role="alert">{error}</p>}
          <Button disabled={busy || !issueReason} onClick={onReportIssue}>{t('courierSaveIssue')}</Button>
        </div>
      </Drawer>
      <ConfirmDialog
        open={startConfirmOpen}
        onOpenChange={setStartConfirmOpen}
        title={t('courierConfirmDeparture')}
        description={<>{t('courierConfirmDepartureBody').replace('{day}', serviceDay)}
          {needsAddressReview && <span className="mt-2 block">{t('navigationReviewBeforeStart').replace('{count}', String(navigationUnverified.length))}</span>}</>}
        confirmLabel={t(needsAddressReview ? 'startAnyway' : 'courierConfirmDeparture')}
        cancelLabel={t('back')}
        onConfirm={() => {
          setStartConfirmOpen(false);
          void startNow(startNavigationStop);
        }}
      />
    </div>
  );
}

/** Map and timeline for every assigned route, retaining the active location reporter across selections. */
export default function CourierItineraryView({ rid, courierId, shareToken }: { rid: number; courierId?: number; shareToken?: string }) {
  const access = useMemo(() => courierRouteAccess(rid, courierId, shareToken), [rid, courierId, shareToken]);
  const { t, locale } = useI18n();
  const { lastEvent } = useWs();
  const [routes, setRoutes] = useState<DeliveryRoute[] | null>(null);
  const [completedDestination, setCompletedDestination] = useState<DeliveryRoute | null>(null);
  const completed = useRef(false);
  const [error, setError] = useState(false);
  const [expired, setExpired] = useState(false);
  const requestId = useRef(0);
  const load = useCallback(async () => {
    const id = ++requestId.current;
    try {
      const next = await access.load();
      if (id === requestId.current) {
        setRoutes(next);
        setError(false);
      }
    } catch (e) {
      if (id !== requestId.current) return;
      if (shareToken && e instanceof ApiError && e.status === 410) {
        setRoutes([]);
        setExpired(!completed.current);
        setError(false);
      } else {
        setError(true);
      }
    }
  }, [access, shareToken]);
  useEffect(() => {
    const requests = requestId;
    setRoutes(null);
    setError(false);
    setExpired(false);
    completed.current = false;
    setSelectedRouteId(null);
    setCompletedDestination(null);
    void load();
    return () => {
      requests.current++;
    };
  }, [load]);
  useEffect(() => {
    if (lastEvent?.type === 'route.updated' || lastEvent?.type.startsWith('order.')) void load();
  }, [lastEvent, load]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onVisible);
    const timer = shareToken && !expired ? window.setInterval(onVisible, 15000) : undefined;
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onVisible);
      window.clearInterval(timer);
    };
  }, [load, shareToken, expired]);
  const [selectedRouteId, setSelectedRouteId] = useState<number | null>(null);
  const selectedRoute =
    routes?.find((route) => route.id === selectedRouteId) ??
    routes?.find((route) => route.status === 'active') ??
    routes?.[0];
  return (
    <div className={styles.workspace}>
      {!shareToken && routes && routes.length > 0 && (
        <div className={styles.routePicker}>
          <label className="sr-only" htmlFor={`courier-routes-${rid}`}>
            {t('courierSelectRoute')}
          </label>
          <select
            id={`courier-routes-${rid}`}
            value={selectedRoute?.id}
            onChange={(event) => setSelectedRouteId(Number(event.target.value))}
          >
            {routes.map((route, index) => (
              <option value={route.id} key={route.id}>
                {t('courierRouteNumber').replace('{number}', String(index + 1))} ·{' '}
                {new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(
                  new Date(`${route.date.slice(0, 10)}T12:00:00`)
                )}{' '}
                · {t(route.status === 'active' ? 'routeStatusActive' : 'routeStatusDraft')}
              </option>
            ))}
          </select>
        </div>
      )}
      {error && (
        <div className="absolute inset-x-4 top-20 z-40 rounded-lg bg-[var(--danger-50)] p-4">
          <p role="alert">{t('couldNotLoad')}</p>
          <Button variant="secondary" onClick={() => void load()}>
            {t('retry')}
          </Button>
        </div>
      )}
      {routes === null && !error && (
        <p role="status" className={styles.empty}>
          {t('loading')}
        </p>
      )}
      {completedDestination?.end_address && (
        <div className="absolute inset-x-3 top-20 z-40 rounded-xl border border-[var(--line)] bg-[var(--surface)] shadow-2">
          <section aria-label={t('routeTimelineTerminus')}>
            <RouteEndpointRow
              kind="end"
              address={completedDestination.end_address}
              finalDestination={{
                address: completedDestination.end_address,
                lat: completedDestination.end_lat,
                lng: completedDestination.end_lng,
              }}
              t={t}
            />
            <div className="flex justify-end p-2">
              <Button variant="ghost" size="sm" onClick={() => setCompletedDestination(null)}>
                {t('close')}
              </Button>
            </div>
          </section>
        </div>
      )}
      {routes?.length === 0 && (expired
        ? <p role="alert" className={styles.empty}>{t('deliveryShareExpired')}</p>
        : <NoStopsCard t={t} />)}
      {routes?.map((route) => (
        <section
          className={styles.route}
          hidden={route.id !== selectedRoute?.id}
          data-route-id={route.id}
          key={`${rid}:${courierId ?? 'self'}:${route.id}`}
          aria-label={`${t('assignedToMe')} · ${route.date.slice(0, 10)}`}
        >
          <CourierRouteView
            rid={rid}
            access={access}
            assignedRoute={route}
            shared={Boolean(shareToken)}
            onReload={load}
            visible={route.id === selectedRoute?.id}
            canStart={!routes.some((other) => other.status === 'active' && other.id !== route.id)}
            reportLocation={courierId === undefined && route.id === routes.find((other) => other.status === 'active')?.id}
            onCompleted={(finished) => {
              completed.current = true;
              if (finished.end_address) setCompletedDestination(finished);
            }}
          />
        </section>
      ))}
    </div>
  );
}
