'use client';

import board from './DispatchWorkspace.module.css';
import { DispatchRouteMap } from './DispatchRouteMap';
import { RouteShareDialog } from './RouteShareDialog';
import { CreateCourierProfile } from './CreateCourierProfile';
import { ChangeRouteCourierDialog } from './ChangeRouteCourierDialog';
import { DeliveryUpdateDrawer } from './DeliveryUpdateDrawer';
import { DeliveryHistory, useDeliveryHistory } from './DeliveryHistory';
import { DeliveryWhatsAppDrawer } from '@/components/delivery/DeliveryWhatsAppDrawer';
import { DeliveryDuration } from '@/components/delivery/DeliveryDuration';
import { CourierLocationStatus } from '@/components/delivery/CourierLocationStatus';
import { CustomerWindowField, parseCustomerWindowMinutes } from '@/components/delivery/CustomerWindowField';
import { InsertDeliveryDrawer } from '@/components/delivery/InsertDeliveryDrawer';
import { deliveryCityKey, matchesDeliverySearch } from '@/lib/route-address';
import { RouteAddressField } from '@/components/delivery/RouteAddressField';
import { StopServiceField, validStopServiceMinutes } from '@/components/delivery/StopServiceField';
import { OrderWindowField } from '@/components/delivery/OrderWindowField';
import { CourierPreviewField } from '@/components/delivery/CourierPreviewField';

import { ChoiceRow } from '@/components/ds/Selection';
import ActionMenu, { type ActionMenuEntry } from '@/components/common/ActionMenu';
import { useCallback, useContext, useEffect, useMemo, useRef, useState, useId } from 'react';
import { useSearchParams } from 'next/navigation';
import { RestaurantTimezone } from '@/lib/restaurant-timezone-context';
import Link from 'next/link';
import {
  AlertCircleIcon,
  ArrowRightLeftIcon,
  BellIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  EllipsisIcon,
  GripVerticalIcon,
  SearchIcon,
  MapPinIcon,
  MessageCircleIcon,
  PencilIcon,
  ListPlusIcon,
  RefreshCwIcon,
  RouteIcon,
  Settings2Icon,
  CalendarDaysIcon,
  SparklesIcon,
  Undo2Icon,
  UserIcon,
  UsersIcon,
  XIcon,
} from 'lucide-react';
import { useI18n } from '@/lib/i18n';
import { formatDeliveryAddress } from '@/lib/delivery-address';
import { validZoneCoordinate } from '@/lib/delivery-zone-state';
import {
  buildDeliveryEtaLabel,
  deliveryEtaWindow,
  deliveryMatchesRouteDate,
  deliveryWallTime,
  deliveryDepartureInstant,
  validDispatchDay,
  isOpenDeliveryRoute,
  isPendingDeliveryStop,
  deliveryRouteWarning,
  deliveryLocationWarning,
  formatDeliveryDuration,
} from '@/lib/delivery-planning';
import { useWs } from '@/lib/ws-context';
import {
  cancelDeliveryRoute,
  deliveryIssueLabels,
  remindRouteCourier,
  listDeliveryRoutes,
  listOpenDeliveryRoutes,
  optimizeRoute,
  planDeliveryRoutes,
  reorderStops,
  resetRouteDeparture,
  transferRouteStop,
  unassignRouteStop,
  updateRouteSettings,
  updateCourierPreview,
  type DeliveryRoute,
  type CourierLocationDTO,
  type RouteSettingsInput,
  type RouteStop,
} from '@/lib/delivery';
import { RouteSettingsEditor } from '@/components/delivery/RouteSettingsEditor';
import {
  getOrder,
  listOrders,
  listCouriers,
  updateOrderCustomerDetails,
  type Order,
  type OrderCustomerDetailsInput,
  type StaffMember,
} from '@/lib/api';
import { EditCustomerDialog } from '@/components/orders/EditCustomerDialog';
import { localizeStatus } from '@/lib/orders/status-presentation';
import { orderDetailPath, ordersSeriesPath } from '@/lib/orders/routes';
import { deliveryRoutingError } from '@/lib/delivery-planning';
import type { RouteLayer, CourierMarker } from '@/components/delivery/DeliveryMap';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge, Button, Card, CardBody, Drawer, EmptyState, Input, Select, Tab, Tabs, TabsList } from '@/components/ds';
import { Checkbox } from '@/components/ui/checkbox';

const COURIER_COLORS = ['#525252', '#245B8C', '#7557A0', '#237049', '#865800', '#A04768'];
type Translator = (key: string) => string;
type DistributionMode = 'smart' | 'zone' | 'manual';

function deliveryZone(order: Order, fallback: string): string {
  return order.delivery_city?.trim() || fallback;
}

function colorFor(index: number): string {
  return COURIER_COLORS[index % COURIER_COLORS.length];
}

function routeEndpoint(lat?: number | null, lng?: number | null) {
  if (lat == null || lng == null || (lat === 0 && lng === 0)) return undefined;
  const point = { lat, lng };
  return validZoneCoordinate(point) ? point : undefined;
}

function formatDistance(metres: number): string {
  if (metres <= 0) return '';
  return metres < 1000 ? `${metres} m` : `${(metres / 1000).toFixed(1)} km`;
}

function defaultDepartureValue(timeZone: string, chosenDay?: string): string {
  const now = Date.now();
  const today = deliveryWallTime(new Date(now), timeZone).slice(0, 10);
  const next = deliveryWallTime(new Date(Math.ceil((now + 30 * 60_000) / 900_000) * 900_000), timeZone);
  const time = next.slice(0, 10) === today ? next.slice(11) : '23:59';
  return `${chosenDay ?? today}T${time}`;
}

function routePlanningDate(route: DeliveryRoute): string {
  return route.date.slice(0, 10);
}

function needsAddressReview(route: DeliveryRoute, stop: RouteStop): boolean {
  return isPendingDeliveryStop(stop) && stop.needs_geocode && !route.routing_error && !route.calculation_pending;
}

function routeStatusTone(status: DeliveryRoute['status']): 'neutral' | 'success' | 'info' | 'warning' {
  switch (status) {
    case 'active': return 'info';
    case 'completed': return 'success';
    case 'cancelled': return 'warning';
    default: return 'neutral';
  }
}

function routeStatusLabel(status: DeliveryRoute['status'], t: Translator): string {
  return t(status === 'draft' ? 'courierDeparturePending' : status === 'completed' ? 'routeStatusCompleted' : status === 'cancelled' ? 'cancelled' : 'routeStatusActive');
}

function canResetRouteDeparture(route: DeliveryRoute): boolean {
  const reviewableIssue = (stop: RouteStop) => stop.status === 'skipped' && Boolean(route.started_at && stop.issue_reason && stop.issue_review_at);
  return route.stops.length > 0 && (
    route.status === 'active' && route.stops.every(stop => (stop.status === 'pending' && !stop.issue_reason) || reviewableIssue(stop)) ||
    route.status === 'completed' && route.stops.every(reviewableIssue)
  );
}


function streetWithoutCity(address: string | null | undefined, city: string) {
  return (address ?? '').split(',').filter(part => !city || deliveryCityKey(part) !== deliveryCityKey(city)).join(',').trim();
}

function queueAddress(order: Order, t: Translator) {
  return formatDeliveryAddress({
    address: order.delivery_address, city: order.delivery_city, floor: order.delivery_floor,
    apt: order.delivery_apt, entryCode: order.delivery_entry_code,
  }, t);
}

function QueueTable({ orders, picked, inspectedId, onToggle, onToggleAll, onInspect, onEdit, onInsert, t }: {
  orders: Order[];
  picked: ReadonlySet<number>;
  inspectedId?: number;
  onToggle: (id: number) => void;
  onToggleAll: () => void;
  onInspect: (id: number) => void;
  onEdit?: (id: number) => void;
  onInsert?: (order: Order) => void;
  t: Translator;
}) {
  const selectedCount = orders.filter(order => picked.has(order.id)).length;
  const hasInsert = Boolean(onInsert);
  return <table className={board.queueTable} data-insert={hasInsert}>
    <caption className="sr-only">{t('dispatchQueue')}</caption>
    <thead><tr>
      <th scope="col"><Checkbox aria-label={t('selectAll')} onCheckedChange={onToggleAll}
        checked={selectedCount === orders.length || (selectedCount > 0 && 'indeterminate')} /></th>
      <th scope="col">{t('customer')}</th>
      <th scope="col">{t('address')}</th>
      <th scope="col" className={board.queueStatusCol}>{t('status')}</th>
      <th scope="col"><span className="sr-only">{t('actions')}</span></th>
    </tr></thead>
    <tbody>{orders.map(order => {
      const name = order.customer_name?.trim();
      const city = order.delivery_city?.trim() ?? '';
      const street = streetWithoutCity(order.delivery_address, city);
      const address = street || city || queueAddress(order, t)?.line1 || t('noAddress');
      const status = <span className={board.queueStatus} data-ready={order.status === 'ready_for_delivery'}>{localizeStatus(order.status, t)}</span>;
      const inspected = inspectedId === order.id;
      return <tr key={order.id} data-queue-id={order.id} data-inspected={inspected} onClick={() => onInspect(order.id)}>
        <td onClick={event => event.stopPropagation()}>
          <Checkbox aria-label={`${t('customer')} ${name || '#' + order.id}`} checked={picked.has(order.id)} onCheckedChange={() => onToggle(order.id)} />
        </td>
        <td>
          <button type="button" className={board.queueCustomer} aria-pressed={inspected} title={name}>
            {name && <bdi>{name}</bdi>}
            <span className={board.queueMeta}><bdi dir="ltr">#{order.id}</bdi><span className={board.smallStatus}>{status}</span></span>
          </button>
        </td>
        <td><bdi className={board.queueStreet} title={address}>{address}</bdi>
          {street && city && <bdi className={board.queueCity} title={city}>{city}</bdi>}
        </td>
        <td className={board.queueStatusCol}>{status}</td>
        <td onClick={event => event.stopPropagation()}><div className={board.rowActions}>
          {onInsert && <button type="button" aria-label={t('deliveryInsertTitle')} title={t('deliveryInsertTitle')} onClick={() => onInsert(order)}><ListPlusIcon /></button>}
          <button type="button" aria-label={`${t('correctAddress')} #${order.id}`} title={t('correctAddress')} disabled={!onEdit} onClick={() => onEdit?.(order.id)}><PencilIcon /></button>
        </div></td>
      </tr>;
    })}</tbody>
  </table>;
}

type RouteTableProps = {
  route: DeliveryRoute;
  number: number;
  courier: string;
  locale: string;
  shownStops: RouteStop[];
  selectedStopId: number | null;
  onSelectStop: (stopId: number) => void;
  onReorder?: (next: number[], previous: number[]) => Promise<boolean>;
  reorderBusy?: boolean;
  t: Translator;
};

function RouteTable({ route, number, courier, locale, shownStops, selectedStopId, onSelectStop, onReorder, reorderBusy, t }: RouteTableProps) {
  const table = useRef<HTMLTableElement>(null);
  const drag = useRef<{ id: number; pointer: number; y: number; moved: boolean; order: number[] } | null>(null);
  const frame = useRef(0);
  const target = useRef<{ id: number; after: boolean } | null>(null);
  const [dropTarget, setDropTarget] = useState<typeof target.current>(null);
  const [pending, setPending] = useState<number[] | null>(null);
  const [saved, setSaved] = useState(false);
  const hint = useId();
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  const busy = reorderBusy || pending !== null;
  const order = route.stops.map(stop => stop.id);
  const display = pending ? pending.flatMap((id, index) => {
    const stop = shownStops.find(stop => stop.id === id);
    return stop ? [{ ...stop, sequence: index + 1 }] : [];
  }) : shownStops;

  const move = async (id: number, to: NonNullable<typeof target.current>, previous: number[]) => {
    if (!onReorder || busy || id === to.id) return;
    const next = previous.filter(stopId => stopId !== id);
    const at = next.indexOf(to.id);
    if (at < 0) return;
    next.splice(at + Number(to.after), 0, id);
    if (next.every((stopId, index) => previous[index] === stopId)) return;
    setSaved(false);
    setPending(next);
    try {
      setSaved(await onReorder(next, previous));
    } finally {
      setPending(null);
    }
  };

  const updateTarget = (x: number, y: number) => {
    const grabbed = drag.current;
    if (!grabbed || !table.current) return;
    if (!grabbed.moved && Math.abs(y - grabbed.y) < 4) return;
    grabbed.moved = true;
    const row = document.elementFromPoint(x, y)?.closest<HTMLTableRowElement>('tr[data-stop-id]');
    const id = Number(row?.dataset.stopId);
    const bounds = row?.getBoundingClientRect();
    const next = row && bounds && id !== grabbed.id && table.current.contains(row)
      ? { id, after: y > (bounds.top + bounds.bottom) / 2 } : null;
    target.current = next;
    setDropTarget(current => current?.id === next?.id && current?.after === next?.after ? current : next);
    const scroller = table.current.closest<HTMLElement>(`.${board.scroller}`);
    const panel = scroller?.getBoundingClientRect();
    if (scroller && panel && x >= panel.left && x <= panel.right && y >= panel.top - 16 && y <= panel.bottom + 16) {
      const speed = y < panel.top + 30 ? -9 : y > panel.bottom - 30 ? 9 : 0;
      const previousTop = scroller.scrollTop;
      if (speed) scroller.scrollTop += speed;
      if (previousTop !== scroller.scrollTop) frame.current = requestAnimationFrame(() => updateTarget(x, y));
    }
  };

  const finishDrag = (commit: boolean) => {
    const grabbed = drag.current;
    const next = target.current;
    cancelAnimationFrame(frame.current);
    drag.current = null;
    target.current = null;
    setDropTarget(null);
    if (commit && grabbed && next) void move(grabbed.id, next, grabbed.order);
  };

  return <>
    {onReorder && <span id={hint} className="sr-only">{t('deliveryReorderHint')}</span>}
    {onReorder && <span role="status" className="sr-only">{pending ? t('deliveryReorderSaving') : saved ? t('deliveryReorderSaved') : ''}</span>}
    <table ref={table} className={board.table} aria-busy={pending !== null}>
    <caption className="sr-only">{t('mapsRoute')} {number} · {courier}</caption>
    <thead><tr>
      <th scope="col">{t('dispatchStop')}</th><th scope="col">{t('customer')}</th>
      <th scope="col">{t('address')}</th><th scope="col">{t('dispatchWindow')}</th>
    </tr></thead>
            <tbody>{display.map((stop, index) => {
              const window = !pending && isPendingDeliveryStop(stop) ? deliveryEtaWindow(route, stop, locale) : null;
              const city = stop.city?.trim() || '';
              const street = streetWithoutCity(stop.address, city);
              const selected = stop.id === selectedStopId;
              return <tr key={stop.id} data-stop-id={stop.id} data-selected={selected}
                data-drop={dropTarget?.id === stop.id ? dropTarget.after ? 'after' : 'before' : undefined}
                onClick={() => onSelectStop(stop.id)}
                className={board.row}>
                <td className={board.sequence}>
                  {onReorder ? <button type="button" className={board.dragHandle} aria-label={t('deliveryReorderStop').replace('{number}', String(stop.sequence))}
                    aria-describedby={hint} aria-disabled={busy} title={t('deliveryReorderHint')} onClick={event => event.stopPropagation()}
                    onPointerDown={event => {
                      if (busy || event.button !== 0 || !event.isPrimary) return;
                      drag.current = { id: stop.id, pointer: event.pointerId, y: event.clientY, moved: false, order };
                      event.currentTarget.setPointerCapture(event.pointerId);
                    }}
                    onPointerMove={event => {
                      if (drag.current?.pointer !== event.pointerId) return;
                      cancelAnimationFrame(frame.current);
                      updateTarget(event.clientX, event.clientY);
                    }}
                    onPointerUp={event => {
                      if (drag.current?.pointer !== event.pointerId) return;
                      cancelAnimationFrame(frame.current);
                      updateTarget(event.clientX, event.clientY);
                      finishDrag(true);
                    }}
                    onLostPointerCapture={event => { if (drag.current?.pointer === event.pointerId) finishDrag(false); }}
                    onKeyDown={event => {
                      if (event.key === 'Escape' && drag.current) { finishDrag(false); return; }
                      if (busy || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
                      event.preventDefault();
                      const down = event.key === 'ArrowDown';
                      const neighbor = shownStops[index + (down ? 1 : -1)];
                      if (neighbor) void move(stop.id, { id: neighbor.id, after: down }, order);
                    }}>
                    <GripVerticalIcon aria-hidden /><bdi>{stop.sequence}</bdi>
                  </button> : <bdi>{stop.sequence}</bdi>}
                </td>
                <td>
                  {stop.customer_name?.trim() && <bdi className="block font-semibold">{stop.customer_name}</bdi>}
                  <span className={board.orderRef}><span className="sr-only">{t('dispatchOrder')} </span><bdi dir="ltr" className="num">#{stop.order_id}</bdi></span>
                </td>
                <td><button type="button" onClick={event => { event.stopPropagation(); onSelectStop(stop.id); }}
                  className={board.address} aria-pressed={selected}>
                  <bdi>{street || city || t('noAddress')}</bdi>
                  {street && city && <bdi className={board.city}>{city}</bdi>}
                </button></td>
                <td>
                  {stop.navigation_started_at && isPendingDeliveryStop(stop) && <Badge tone="warning">{t('courierResultPending')}</Badge>}
                  {!isPendingDeliveryStop(stop) ? <Badge tone={stop.status === 'delivered' ? 'success' : 'neutral'}>{t(stop.issue_reason ? deliveryIssueLabels[stop.issue_reason] : stop.status === 'delivered' ? 'stopStatusDelivered' : 'skipped')}</Badge>
                    : window ? <bdi dir="ltr" className="num font-medium">{window.label}</bdi>
                    : <span className={needsAddressReview(route, stop) ? 'font-semibold text-[var(--warning-500)]' : 'text-[var(--fg-muted)]'}>
                      {route.calculation_pending ? t('deliveryCalculationPending') : stop.needs_geocode ? t(route.routing_error ? 'deliveryLocationPending' : 'dispatchEntrance') : '—'}
                    </span>}
                  {stop.estimated_position && <span className="block text-[var(--fg-muted)]">{t('deliveryEstimatedEntrance')}</span>}
                </td>
              </tr>;
            })}</tbody>
  </table></>;
}

function RouteHeading({ rid, route, number, courier, locale, history, onSelect, onChangeCourier, t }: {
  rid: number;
  route: DeliveryRoute; number: number; courier: string; locale: string; history: boolean;
  onSelect: () => void; onChangeCourier: () => void; t: Translator;
}) {
  const count = route.stops.filter(stop => isPendingDeliveryStop(stop) && deliveryEtaWindow(route, stop, locale) != null).length;
  const status = route.status;
  return <div className={`${board.routeHeading} flex-wrap`}>
    <button type="button" onClick={onSelect} aria-label={`${courier} ${t('mapsRoute')} ${number}`} className={board.driver}>
      <span aria-hidden className={board.avatar}>{Array.from(courier.trim())[0] || <UserIcon size={18}/>}</span>
      <span>
        <span className={board.routeTitle}>{t('dispatchRouteFor').replace('{courier}', courier)}</span>
        <span className={board.routeSummary}>{t('dispatchStopCount').replace('{count}', String(route.stops.length))}
          {!history && <> · {t('dispatchWindowCount').replace('{count}', String(count))}</>}
        </span>
      </span>
    </button>
    <Badge tone={routeStatusTone(status)}>{routeStatusLabel(status, t)}</Badge>
    {!history && isOpenDeliveryRoute(route) && route.stops.some(isPendingDeliveryStop) && (
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onChangeCourier}>
          <ArrowRightLeftIcon />{t('deliveryPlanChangeCourier')}
        </Button>
        <RouteShareDialog key={route.courier_id} rid={rid} routeId={route.id} courier={courier} date={route.date} />
      </div>
    )}
  </div>;
}

function RouteOverview({ routes, courierName, colorForRoute, onSelect, onReviewAddresses, t }: {
  routes: DeliveryRoute[];
  courierName: (route: DeliveryRoute) => string;
  colorForRoute: (id: number) => string | undefined;
  onSelect: (id: number) => void;
  onReviewAddresses: (id: number) => void;
  t: Translator;
}) {
  return <table className={board.routeOverview}>
    <thead><tr>
      <th scope="col">{t('mapsRoute')}</th>
      <th scope="col">{t('deliveries')}</th>
      <th scope="col">{t('dispatchEstimate')}</th>
      <th scope="col">{t('dispatchAddresses')}</th>
    </tr></thead>
    <tbody>
      {routes.map((route, index) => {
        const courier = courierName(route);
        const delivered = route.stops.filter(stop => stop.status === 'delivered').length;
        const unresolved = route.stops.filter(stop => needsAddressReview(route, stop)).length;
        const hasWarning = route.needs_recalculation || route.routing_error || route.calculation_pending || unresolved > 0;
        return <tr key={route.id}>
          <td>
            <button type="button" className={board.overviewRouteButton} onClick={() => onSelect(route.id)}>
              <span className={board.routeSwatch} style={{ backgroundColor: colorForRoute(route.id) }} aria-hidden />
              <span><strong><bdi>{courier}</bdi></strong><small>{t('mapsRoute')} {index + 1}</small></span>
              <ChevronRightIcon aria-hidden className="rtl:rotate-180" />
            </button>
          </td>
          <td>
            <strong>{t('deliveryPlanProgress').replace('{done}', String(delivered)).replace('{total}', String(route.stops.length))}</strong>
            <small>{routeStatusLabel(route.status, t)}</small>
          </td>
          <td>
            <strong>{!route.needs_recalculation && route.est_duration_s > 0 ? formatDeliveryDuration(route.est_duration_s, t) : '—'}</strong>
            <small><bdi>{route.needs_recalculation ? '—' : formatDistance(route.total_distance_m) || '—'}</bdi></small>
            {hasWarning && <small title={deliveryRouteWarning(route, t)}>
              {route.needs_recalculation || route.routing_error || route.calculation_pending ? deliveryRouteWarning(route, t) : t('dispatchPartialEstimate')}
            </small>}
          </td>
          <td>{unresolved > 0 ? <button type="button" className={board.overviewIssues} onClick={() => onReviewAddresses(route.id)}
            aria-label={`${t('dispatchAddresses')} · ${courier} · ${t('mapsRoute')} ${index + 1} · ${unresolved}`}>
            <AlertCircleIcon aria-hidden />{unresolved}
          </button> : <span className={board.noRouteIssues}>0</span>}</td>
        </tr>;
      })}
    </tbody>
  </table>;
}

interface RouteToolsProps {
  route: DeliveryRoute;
  title: string;
  locale: string;
  location?: CourierLocationDTO;
  busy: boolean;
  history: boolean;
  onOptimize: () => void;
  onReoptimize: () => void;
  onPreviewChange: (full: boolean) => void;
  onSaveSettings: (input: RouteSettingsInput) => Promise<void>;
  onCancel: () => void;
  onResetDeparture: () => void;
  onRemind: () => void;
  onNotifyChange: () => void;
  reminder?: { state: 'sending' | 'sent' | 'none' | 'error' };
  t: Translator;
}

function RouteTools({ route, title, locale, location, busy, history, onOptimize, onReoptimize, onPreviewChange, onSaveSettings, onCancel, onResetDeparture, onRemind, onNotifyChange, reminder, t }: RouteToolsProps) {
  const delivered = route.stops.filter((stop) => stop.status === 'delivered').length;
  const pending = route.stops.filter(isPendingDeliveryStop);
  const unresolved = pending.filter(stop => needsAddressReview(route, stop)).length;
  return (
        <section aria-label={t('deliveryDispatchRouteActions')} className={board.routeTools}>
        {!history && route.status === 'active' && <CourierLocationStatus location={location && (location.route_id == null || location.route_id === route.id) ? location : null} />}
        {route.routing_provider === 'approximate' && <p className="px-4 pb-2 text-fs-xs text-[var(--fg-muted)]">{t('deliveryRouteApproximate')}</p>}
        {(route.needs_recalculation || unresolved > 0 || route.routing_error || route.calculation_pending) && <p role="status" className="flex items-center gap-2 border-t border-[var(--line)] px-4 py-2 text-fs-xs text-[var(--fg-muted)]"><AlertCircleIcon className="size-4 shrink-0" />{deliveryRouteWarning(route, t)}</p>}
        <div className="mb-3 flex flex-wrap justify-between gap-2 text-fs-xs text-[var(--fg-muted)]">
          <h3 className="text-fs-sm font-semibold text-[var(--fg)]">{title}</h3>
          <span>{t('deliveryPlanProgress').replace('{done}', String(delivered)).replace('{total}', String(route.stops.length))}</span>
          <span>{t('deliveryPlanDistance')} <bdi dir="ltr">{route.needs_recalculation ? '—' : formatDistance(route.total_distance_m) || '—'}</bdi></span>
          <DeliveryDuration route={route} t={t} />
        </div>
        {canResetRouteDeparture(route) && (!history || route.status === 'completed') && <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={onResetDeparture} className="mb-3">
          <Undo2Icon />{t('deliveryPlanResetDeparture')}
        </Button>}
        <details className="mb-2 rounded-r-md border border-[var(--line)] px-3">
          <summary className="cursor-pointer py-2.5 text-fs-sm font-medium"><Settings2Icon aria-hidden className="me-2 inline size-4" />{t('dispatchRouteSettings')}</summary>
          {!history && isOpenDeliveryRoute(route) && <div className="mb-3">
            <CourierPreviewField full={route.courier_full_preview ?? false} onChange={onPreviewChange} disabled={busy} t={t} />
          </div>}
          <RouteSettingsEditor
            route={route}
            locale={locale}
            disabled={busy || history || route.status !== 'draft'}
            onSave={onSaveSettings}
            t={t}
          />
        </details>

        {!history && (route.status === 'draft' || (route.status === 'active' && route.needs_recalculation)) && (
          <div className="mb-2 flex flex-wrap items-center justify-end gap-1.5 border-b border-[var(--line)] pb-2">
            {(route.status === 'draft' || route.needs_recalculation) && <Button
              type="button"
              variant="secondary"
              disabled={busy || route.stops.length === 0}
              onClick={onOptimize}
              title={t('deliveryPlanRecalculate')}
            >
              <RefreshCwIcon className={busy ? 'animate-spin' : undefined} />
              {t('deliveryPlanRecalculate')}
            </Button>}
            {route.status === 'draft' && <Button type="button" variant="ghost" onClick={onReoptimize} disabled={busy || route.stops.length === 0}>
              <SparklesIcon />{t('deliveryReoptimize')}
            </Button>}
            {route.status === 'draft' && <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={onCancel}
              className="text-[var(--danger-500)] hover:text-[var(--danger-500)]"
              title={t('deliveryPlanUnassignRoute')}
            >
              <Undo2Icon />
              {t('deliveryPlanUnassignRoute')}
            </Button>}
          </div>
        )}

        {!history && pending.length > 0 && (
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" onClick={onRemind} disabled={busy || reminder?.state === 'sending'}>
              <BellIcon />{t('courierSendReminder')}
            </Button>
            <Button variant="secondary" size="sm" onClick={onNotifyChange} disabled={busy}>
              <MessageCircleIcon />{t('deliveryUpdateAction')}
            </Button>
            {reminder && reminder.state !== 'sending' && (
              <span role="status" className="text-fs-xs text-[var(--fg-muted)]">
                {t(reminder.state === 'sent' ? 'courierReminderSent' : reminder.state === 'none' ? 'courierReminderNotAccepted' : 'courierReminderFailed')}
              </span>
            )}
          </div>
        )}
        </section>
  );
}

/** Restaurant-scoped delivery planning and completed-route history. */
export default function DispatcherView({ rid }: { rid: number }) {
  return <DispatchBoard key={rid} rid={rid} />;
}

function DispatchBoard({ rid }: { rid: number }) {
  const { t, locale } = useI18n();
  const { lastEvent } = useWs();
  const prevEvent = useRef(lastEvent);
  const timeZone = useContext(RestaurantTimezone);
  const searchParams = useSearchParams();
  const linkedDay = validDispatchDay(searchParams?.get('date') ?? null);
  const linkedSeries = validDispatchDay(searchParams?.get('series_key') ?? null);
  const loadRequestId = useRef(0);
  const editorRequest = useRef(0);
  const [loadFailures, setLoadFailures] = useState<string[]>([]);
  const [dayRoutes, setRoutes] = useState<DeliveryRoute[]>([]);
  const [messageTarget, setMessageTarget] = useState<{ orderId?: number } | null>(null);
  const [updateTarget, setUpdateTarget] = useState<{ routeId: number; orderId?: number } | null>(null);
  const view = searchParams?.get('view') === 'history' ? 'history' : 'open';
  const archive = useDeliveryHistory(rid, view === 'history');
  const [tableRoute, setTableRoute] = useState<number | null>(null);
  const [routeSettingsId, setRouteSettingsId] = useState<number | null>(null);
  const setView = (next: 'open' | 'history') => {
    const url = new URL(window.location.href);
    if (next === 'history') url.searchParams.set('view', next);
    else url.searchParams.delete('view');
    window.history.replaceState(null, '', url);
  };
  const [showMap, setShowMap] = useState(false);
  useEffect(() => { setShowMap(window.matchMedia('(min-width: 1024px)').matches); }, []);
  const [workFilter, setWorkFilter] = useState<'route' | 'queue' | 'address' | null>(null);
  const [queueQuery, setQueueQuery] = useState('');
  const [inspectedId, setInspectedId] = useState<number | null>(null);
  const queueScroller = useRef<HTMLDivElement>(null);
  const [routeQuery, setRouteQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [openRoutes, setOpenRoutes] = useState<DeliveryRoute[]>([]);
  const [livePositions, setLivePositions] = useState<Map<number, CourierLocationDTO>>(new Map());
  const [ready, setReady] = useState<Order[]>([]);
  const [couriers, setCouriers] = useState<StaffMember[]>([]);
  const courierDirectoryRevision = useRef(0);
  const pickedScope = useRef('');
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [distributionMode, setDistributionMode] = useState<DistributionMode>('smart');
  const [plannerOpen, setPlannerOpen] = useState(false);
  const [plannerCouriers, setPlannerCouriers] = useState<Set<number>>(new Set());
  const [zoneCouriers, setZoneCouriers] = useState<Map<string, number>>(new Map());
  const [manualCouriers, setManualCouriers] = useState<Map<number, number>>(new Map());
  const [customerWindow, setCustomerWindow] = useState('1:30');
  const [respectOrderWindows, setRespectOrderWindows] = useState(false);
  const [courierFullPreview, setCourierFullPreview] = useState(true);
  const [resolvingEndpoints, setResolvingEndpoints] = useState<Set<string>>(new Set());
  const [courierEndpoints, setCourierEndpoints] = useState<Record<number, { start_address: string; end_address: string }>>({});
  const [departure, setDeparture] = useState(() => defaultDepartureValue(timeZone, linkedDay));
  useEffect(() => {
    const day = linkedDay ?? deliveryWallTime(new Date(), timeZone).slice(0, 10);
    setDeparture(current => current.slice(0, 10) === day ? current : defaultDepartureValue(timeZone, day));
  }, [linkedDay, timeZone]);
  const planningDate = departure.slice(0, 10);
  const resetPlannerCouriers = useCallback(() => {
    setDistributionMode('smart');
    setPlannerCouriers(new Set());
    setZoneCouriers(new Map());
    setManualCouriers(new Map());
    setCourierEndpoints({});
    setResolvingEndpoints(new Set());
  }, []);
  useEffect(() => { resetPlannerCouriers(); }, [planningDate, resetPlannerCouriers]);
  const [serviceMinutes, setServiceMinutes] = useState('3');
  const [planning, setPlanning] = useState(false);
  const [creatingCourier, setCreatingCourier] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [selectedRoute, setSelectedRoute] = useState<number | null>(null);
  const [selectedCourier, setSelectedCourier] = useState<number | null>(null);
  const [selectedStopId, setSelectedStopId] = useState<number | null>();
  const [moveTarget, setMoveTarget] = useState<number | null>(null);
  const [moving, setMoving] = useState(false);
  const [routeBusy, setRouteBusy] = useState<number | null>(null);
  const [replacementRoute, setReplacementRoute] = useState<DeliveryRoute | null>(null);
  const [replacementSaved, setReplacementSaved] = useState<{ routeId: number; merged: boolean } | null>(null);
  const [reminders, setReminders] = useState<Record<number, RouteToolsProps['reminder']>>({});
  const remindersInFlight = useRef(new Set<number>());
  const [editingOrder, setEditingOrder] = useState<{ order: Order; routeId?: number } | null>(null);
  const [insertingOrder, setInsertingOrder] = useState<Order | null>(null);
  const [inserted, setInserted] = useState('');
  useEffect(() => { ++editorRequest.current; setAddressEditorLoading(false); setEditingOrder(null); setInsertingOrder(null); setInserted(''); setMessageTarget(null); setUpdateTarget(null); setReplacementRoute(null); setReplacementSaved(null); return () => { ++editorRequest.current; ++loadRequestId.current; }; }, [rid, planningDate]);
  const [addressEditorLoading, setAddressEditorLoading] = useState(false);
  const [undoAction, setUndoAction] = useState<
    | { kind: 'route'; routeId: number; stopCount: number }
    | { kind: 'departure'; routeId: number; stopCount: number; startedAt: DeliveryRoute['started_at']; reports: RouteStop[] }
    | { kind: 'stop'; routeId: number; stopId: number; customerName: string }
    | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const routes = useMemo(() => view === 'open' ? dayRoutes.filter(isOpenDeliveryRoute)
    : archive.detail ? [archive.detail] : [], [dayRoutes, view, archive.detail]);

  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const load = useCallback(async () => {
    const directoryRevision = courierDirectoryRevision.current;
    const requestId = ++loadRequestId.current;
    setLoading(true);
    try {
      setError(null);
      const [dayResult, openResult, candidateResult, courierResult] = await Promise.allSettled([
        listDeliveryRoutes(rid, departure.slice(0, 10)),
        listOpenDeliveryRoutes(rid),
        // Acceptance is the manager's operational gate: once a delivery has
        // entered preparation it must be plannable even when payment will be
        // collected later. The courier self-pick pool remains paid-only.
        listOrders(rid, { type: 'delivery', status: 'accepted,in_kitchen,ready_for_delivery' }),
        listCouriers(rid),
      ]);
      if (requestId !== loadRequestId.current) return;

      const sections = ['mapsRoute', 'deliveryPlanRoutes', 'orders', 'deliveryPlanCouriers'];
      const failures = [dayResult, openResult, candidateResult, courierResult].flatMap((result, i) => result.status === 'rejected' ? [sections[i]] : []);
      setLoadFailures(failures);
      const routeRows = dayResult.status === 'fulfilled' ? dayResult.value : [];
      const openRouteRows = openResult.status === 'fulfilled' ? openResult.value : [];
      const candidateRows = candidateResult.status === 'fulfilled' && dayResult.status === 'fulfilled' && openResult.status === 'fulfilled' ? candidateResult.value : { orders: [] };
      // Empty drafts are courier self-pick placeholders, not dispatcher plans.
      // Keeping them visible can hide a real plan on another date.
      const managerRouteRows = routeRows.filter((route) => route.status !== 'draft' || route.stops.length > 0);
      const managerOpenRouteRows = openRouteRows.filter(isOpenDeliveryRoute);
      const routedOrderIds = new Set([
        ...managerRouteRows.flatMap((route) => route.stops.filter((stop) => !stop.issue_reason).map((stop) => stop.order_id)),
        ...managerOpenRouteRows.flatMap((route) => route.stops.filter((stop) => !stop.issue_reason).map((stop) => stop.order_id)),
      ]);
      const available = candidateRows.orders.filter((order) => !routedOrderIds.has(order.id));
      const visibleRoutes = managerRouteRows;
      setRoutes(visibleRoutes);
      setOpenRoutes(managerOpenRouteRows);
      setReady(candidateRows.orders);
      if (courierResult.status === 'fulfilled' && directoryRevision === courierDirectoryRevision.current) {
        setCouriers(courierResult.value);
      }
      const visibleDate = visibleRoutes[0]?.date ?? departure.slice(0, 10);
      const scope = [rid, visibleDate.slice(0, 10)].join(':');
      const firstLoadForDay = pickedScope.current !== scope;
      if (dayResult.status === 'fulfilled' && openResult.status === 'fulfilled' && candidateResult.status === 'fulfilled') pickedScope.current = scope;
      const availableIds = new Set(available.filter(order => deliveryMatchesRouteDate(order, visibleDate)).map(order => order.id));
      setPicked(current => firstLoadForDay ? availableIds : new Set(Array.from(current).filter(id => availableIds.has(id))));
      const seed = new Map<number, CourierLocationDTO>();
      visibleRoutes.forEach((route) => {
        if (!route.last_location) return;
        seed.set(route.courier_id, route.last_location);
      });
      setLivePositions(current => {
        for (const route of visibleRoutes) {
          const latest = current.get(route.courier_id);
          const saved = seed.get(route.courier_id);
          if (latest && latest.route_id === route.id && (!saved || Date.parse(latest.updated_at) > Date.parse(saved.updated_at))) seed.set(route.courier_id, latest);
        }
        return seed;
      });
    } catch (cause) {
      if (requestId !== loadRequestId.current) return;
      setError((cause as Error)?.message || t('couldNotLoad'));
    } finally {
      if (requestId === loadRequestId.current) setLoading(false);
    }
  }, [departure, rid, t]);

  useEffect(() => {
    if (view === 'open') {
      void load();
      return;
    }
    // Older profiles can predate the restaurant-local staff directory.
    let current = true;
    void listCouriers(rid).then(staff => { if (current) setCouriers(staff); }).catch(() => {
      // Archive entries still carry their restaurant-local name and courier ID.
    });
    return () => { current = false; };
  }, [load, rid, view]);

  useEffect(() => {
    if (view !== 'open' || !lastEvent || lastEvent === prevEvent.current) return;
    prevEvent.current = lastEvent;
    if (lastEvent.type === 'courier.location') {
      const position = lastEvent.payload as unknown as CourierLocationDTO;
      setLivePositions((current) => {
        const next = new Map(current);
        const previous = current.get(position.courier_id);
        if (previous && Date.parse(previous.updated_at) > Date.parse(position.updated_at)) return current;
        next.set(position.courier_id, position);
        return next;
      });
      return;
    }
    if (lastEvent.type === 'route.updated' || lastEvent.type.startsWith('order.')) void load();
  }, [lastEvent, load, view]);

  const courierById = useMemo(() => {
    const map = new Map<number, StaffMember>();
    couriers.forEach((courier) => map.set(courier.id, courier));
    return map;
  }, [couriers]);

  const routeColorMap = useMemo(() => {
    const colors = new Map<number, string>();
    routes.forEach((route, index) => {
      const color = COURIER_COLORS[index] ?? `hsl(${(route.id * 137.508) % 360} 64% 36%)`;
      colors.set(route.id, color);
    });
    return colors;
  }, [routes]);

  const layers = useMemo<RouteLayer[]>(
    () => routes.map((route, index) => ({
      routeId: route.id,
      label: `${courierById.get(route.courier_id)?.full_name ?? t('courier')} · ${t('mapsRoute')} ${index + 1}`,
      geometry: route.route_geometry,
      routingProvider: route.routing_provider,
      courierId: route.courier_id,
      color: routeColorMap.get(route.id) ?? colorFor(0),
      stops: route.stops,
      start: routeEndpoint(route.start_lat, route.start_lng),
      end: routeEndpoint(route.end_lat, route.end_lng),
    })),
    [routes, routeColorMap, courierById, t],
  );

  const courierMarkers = useMemo<CourierMarker[]>(() => {
    const markers: CourierMarker[] = [];
    routes.forEach((route) => {
      const position = livePositions.get(route.courier_id);
      if (route.status !== 'active' || !position || (position.route_id != null && position.route_id !== route.id)) return;
      markers.push({
        courierId: route.courier_id,
        color: routeColorMap.get(route.id) ?? colorFor(0),
        lat: position.lat,
        lng: position.lng,
        stale: nowTick - Date.parse(position.updated_at) > 60_000,
      });
    });
    return markers;
  }, [routes, livePositions, nowTick, routeColorMap]);



  const openRouteByOrderId = useMemo(() => {
    const map = new Map<number, DeliveryRoute>();
    openRoutes.forEach((route) => {
      route.stops.filter(isPendingDeliveryStop).forEach((stop) => map.set(stop.order_id, route));
    });
    return map;
  }, [openRoutes]);

  const unplannedOrders = useMemo(
    () => ready.filter((order) => !openRouteByOrderId.has(order.id) && deliveryMatchesRouteDate(order, departure)),
    [ready, openRouteByOrderId, departure],
  );

  const activeCourierIds = useMemo(
    () => new Set(routes.filter((route) => route.status === 'active').map((route) => route.courier_id)),
    [routes],
  );
  const planningCouriers = useMemo(
    () => couriers.filter((courier) => !activeCourierIds.has(courier.id)),
    [couriers, activeCourierIds],
  );
  const selectedPlanningCouriers = useMemo(
    () => planningCouriers.filter(courier => plannerCouriers.has(courier.id)),
    [planningCouriers, plannerCouriers],
  );
  const reusableCouriers = planningCouriers.filter(courier => !plannerCouriers.has(courier.id));
  const selectedOrders = useMemo(
    () => unplannedOrders.filter((order) => picked.has(order.id)),
    [unplannedOrders, picked],
  );
  const selectedZones = useMemo(
    () => {
      const zones = new Map<string, { key: string; label: string; count: number }>();
      for (const order of selectedOrders) {
        const key = deliveryCityKey(order.delivery_city ?? '');
        const zone = zones.get(key);
        if (zone) zone.count++;
        else zones.set(key, { key, label: deliveryZone(order, t('deliveryPlanUnknownZone')), count: 1 });
      }
      return Array.from(zones.values());
    },
    [selectedOrders, t],
  );

  useEffect(() => {
    setZoneCouriers((current) => {
      const next = new Map<string, number>();
      selectedZones.forEach(({ key: zone }) => {
        const currentCourier = current.get(zone);
        if (currentCourier && selectedPlanningCouriers.some((courier) => courier.id === currentCourier)) {
          next.set(zone, currentCourier);
        }
      });
      return next;
    });
  }, [selectedZones, selectedPlanningCouriers]);

  useEffect(() => {
    setManualCouriers((current) => {
      const next = new Map<number, number>();
      selectedOrders.forEach((order) => {
        const currentCourier = current.get(order.id);
        if (currentCourier && selectedPlanningCouriers.some((courier) => courier.id === currentCourier)) {
          next.set(order.id, currentCourier);
        }
      });
      return next;
    });
  }, [selectedOrders, selectedPlanningCouriers]);

  const selectedEntry = useMemo(() => {
    // Undefined opens a useful initial desktop detail. Null records an explicit dismissal.
    if (selectedStopId === undefined && showMap && view === 'open' && workFilter !== 'queue' && !routeQuery &&
      (routes.length <= 1 || workFilter === 'address') && window.matchMedia('(min-width: 1024px)').matches) {
      const entries = routes.flatMap(route => route.stops.filter(isPendingDeliveryStop).map(stop => ({ route, stop })));
      return entries.find(({ route, stop }) => needsAddressReview(route, stop)) ?? (workFilter === 'address' ? null : entries[0] ?? null);
    }
    for (const route of routes) {
      const stop = route.stops.find((candidate) => candidate.id === selectedStopId);
      if (stop) return { route, stop };
    }
    return null;
  }, [routes, selectedStopId, showMap, view, workFilter, routeQuery]);

  const sendCourierReminder = async (routeId: number) => {
    if (remindersInFlight.current.has(routeId)) return;
    remindersInFlight.current.add(routeId);
    setReminders((current) => ({ ...current, [routeId]: { state: 'sending' } }));
    try {
      const { accepted } = await remindRouteCourier(rid, routeId);
      setReminders((current) => ({ ...current, [routeId]: { state: accepted > 0 ? 'sent' : 'none' } }));
    } catch {
      setReminders((current) => ({ ...current, [routeId]: { state: 'error' } }));
    } finally {
      remindersInFlight.current.delete(routeId);
    }
  };

  const reportedIssues = dayRoutes.flatMap((route) =>
    route.stops.flatMap((stop) => stop.issue_reason ? [{ route, stop, reason: stop.issue_reason }] : []),
  );
  const visibleOrders = unplannedOrders.filter(order => matchesDeliverySearch(queueQuery, order.id, order.customer_name, order.delivery_address, order.delivery_city));
  const allPicked = visibleOrders.length > 0 && visibleOrders.every(order => picked.has(order.id));
  const toggleOrder = (id: number) => setPicked((current) => {
    if (openRouteByOrderId.has(id)) return current;
    const next = new Set(current);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });
  const toggleAll = () => setPicked(current => {
    const next = new Set(current);
    for (const order of visibleOrders) {
      if (allPicked) next.delete(order.id);
      else next.add(order.id);
    }
    return next;
  });
  const addPlannerCourier = (id: number) => setPlannerCouriers(current => new Set(current).add(id));
  const rememberCourier = (member: StaffMember) => {
    ++courierDirectoryRevision.current;
    setCouriers(current => current.some(courier => courier.id === member.id)
      ? current.map(courier => courier.id === member.id ? member : courier)
      : [...current, member]);
  };
  const removePlannerCourier = (id: number) => setPlannerCouriers(current => {
    const next = new Set(current);
    next.delete(id);
    return next;
  });

  const createPlan = async () => {
    if (planning || creatingCourier || !canCreatePlan) return;
    setPlanError(null);
    if (selectedOrders.length !== picked.size) {
      setPlanError(t('deliveryRouteDateMismatch'));
      return;
    }
    let assignments: Array<{ courier_id: number; order_ids: number[] }> | undefined;
    let selectedCourierIds = selectedPlanningCouriers.map(courier => courier.id);

    if (distributionMode === 'zone') {
      if (selectedZones.some(({ key }) => !zoneCouriers.get(key))) {
        setPlanError(t('deliveryPlanMissingAssignments'));
        return;
      }
      const grouped = new Map<number, number[]>();
      selectedOrders.forEach((order) => {
        const courierId = zoneCouriers.get(deliveryCityKey(order.delivery_city ?? ''));
        if (!courierId) return;
        grouped.set(courierId, [...(grouped.get(courierId) ?? []), order.id]);
      });
      assignments = Array.from(grouped, ([courier_id, order_ids]) => ({ courier_id, order_ids }));
      selectedCourierIds = Array.from(grouped.keys());
    }

    if (distributionMode === 'manual') {
      if (selectedOrders.some((order) => !manualCouriers.get(order.id))) {
        setPlanError(t('deliveryPlanMissingAssignments'));
        return;
      }
      const grouped = new Map<number, number[]>();
      selectedOrders.forEach((order) => {
        const courierId = manualCouriers.get(order.id);
        if (!courierId) return;
        grouped.set(courierId, [...(grouped.get(courierId) ?? []), order.id]);
      });
      assignments = Array.from(grouped, ([courier_id, order_ids]) => ({ courier_id, order_ids }));
      selectedCourierIds = Array.from(grouped.keys());
    }

    if (selectedCourierIds.length === 0) {
      setPlanError(t('deliveryPlanMissingAssignments'));
      return;
    }
    const plannedInstant = deliveryDepartureInstant(departure, timeZone);
    if (!plannedInstant) { setPlanError(t('deliveryDepartureTimeInvalid')); return; }
    setPlanning(true);
    try {
      await planDeliveryRoutes(
        rid,
        selectedCourierIds,
        Array.from(picked),
        plannedInstant.toISOString(),
        assignments,
        Number(serviceMinutes),
        parseCustomerWindowMinutes(customerWindow)!,
        selectedCourierIds.filter(id => courierEndpoints[id]).map(courier_id => ({ courier_id, ...courierEndpoints[courier_id] })),
        respectOrderWindows,
        courierFullPreview,
      );
      setPicked(new Set());
      resetPlannerCouriers();
      setRespectOrderWindows(false);
      setCourierFullPreview(true);
      setPlannerOpen(false);
      await load();
    } catch (cause) {
      await load();
      setPlanError(deliveryRoutingError(cause, t) ?? t('deliveryPlanFailed'));
    } finally {
      setPlanning(false);
    }
  };

  const transferSelectedStop = async () => {
    if (!selectedEntry || moveTarget == null) return;
    setMoving(true);
    try {
      await transferRouteStop(rid, selectedEntry.route.id, selectedEntry.stop.id, moveTarget);
      setMoveTarget(null);
      await load();
    } catch (cause) {
      setError(deliveryRoutingError(cause, t) ?? t('deliveryPlanMoveFailed'));
    } finally {
      setMoving(false);
    }
  };

  const recalculateRoute = async (routeId: number, preserveOrder = true) => {
    setRouteBusy(routeId);
    try {
      await optimizeRoute(rid, routeId, undefined, preserveOrder);
      await load();
    } catch (cause) {
      setError(deliveryRoutingError(cause,t) ?? t('deliveryPlanRecalculateFailed'));
    } finally {
      setRouteBusy(null);
    }
  };

  const saveStopOrder = async (routeId: number, next: number[], previous: number[]) => {
    setRouteBusy(routeId);
    setError(null);
    try {
      const updated = await reorderStops(rid, routeId, next, previous);
      setRoutes(current => current.map(route => route.id === routeId ? updated : route));
      setOpenRoutes(current => current.map(route => route.id === routeId ? updated : route));
      return true;
    } catch (cause) {
      await load();
      setError(deliveryRoutingError(cause, t) ?? t('deliveryReorderFailed'));
      return false;
    } finally {
      setRouteBusy(null);
    }
  };

  const saveCourierPreview = async (routeId: number, full: boolean) => {
    setRouteBusy(routeId);
    setError(null);
    try {
      const updated = await updateCourierPreview(rid, routeId, full);
      setRoutes(current => current.map(route => route.id === routeId ? updated : route));
      setOpenRoutes(current => current.map(route => route.id === routeId ? updated : route));
    } catch {
      setError(t('courierPreviewSaveFailed'));
    } finally {
      setRouteBusy(null);
    }
  };

  const saveRouteSettings = async (routeId: number, input: RouteSettingsInput) => {
    setRouteBusy(routeId);
    setError(null);
    try {
      const updated = await updateRouteSettings(rid, routeId, input);
      setRoutes((current) => current.map((route) => route.id === routeId ? updated : route));
      setOpenRoutes((current) => current.map((route) => route.id === routeId ? updated : route));
    } catch (cause) {
      setError(deliveryRoutingError(cause, t) ?? t('routeSettingsSaveFailed'));
      throw cause;
    } finally {
      setRouteBusy(null);
    }
  };

  const openAddressEditor = async (orderId: number, routeId?: number) => {
    const request = ++editorRequest.current;
    setAddressEditorLoading(true);
    try {
      setError(null);
      const order = await getOrder(rid, orderId);
      if (request === editorRequest.current) setEditingOrder({ order, routeId });
    } catch (cause) {
      if (request === editorRequest.current) setError((cause as Error)?.message || t('couldNotLoad'));
    } finally {
      if (request === editorRequest.current) setAddressEditorLoading(false);
    }
  };

  const saveAddressCorrection = async (input: OrderCustomerDetailsInput) => {
    if (!editingOrder) throw new Error(t('couldNotSave'));
    const { order, routeId } = editingOrder;
    const stop = routes.find(route => route.id === routeId)?.stops.find(item => item.order_id === order.id);
    await updateOrderCustomerDetails(rid, order.id, {
      ...input, expected_updated_at: order.updated_at,
      ...(stop?.needs_geocode ? { retry_delivery_position: true } : {}),
    });
    await load();
  };

  const confirmUndo = async () => {
    if (!undoAction) return;
    const routeId = undoAction.routeId;
    setRouteBusy(routeId);
    try {
      if (undoAction.kind === 'route') {
        await cancelDeliveryRoute(rid, routeId);
      } else if (undoAction.kind === 'departure') {
        await resetRouteDeparture(rid, routeId, undoAction.startedAt, undoAction.reports);
        if (view === 'history' && archive.detail) changeDay(archive.detail.date);
        setView('open');
        setInserted(t('deliveryDepartureRestored'));
      } else {
        await unassignRouteStop(rid, routeId, undoAction.stopId);
      }
      setSelectedStopId(null);
      setSelectedCourier(null);
      setMoveTarget(null);
      setUndoAction(null);
      await load();
    } catch (cause) {
      setUndoAction(null);
      await load();
      setError(t(undoAction.kind !== 'departure' ? 'deliveryPlanUndoFailed' : undoAction.reports.length ? 'deliveryDepartureReviewedConflict' : 'deliveryPlanResetDepartureFailed'));
    } finally {
      setRouteBusy(null);
    }
  };

  if (view === 'open' && error && routes.length === 0 && ready.length === 0 && couriers.length === 0) {
    return (
      <Card>
        <CardBody className="flex flex-col items-center gap-3 py-10 text-center">
          <p className="text-fs-sm text-[var(--fg-muted)]">{t('couldNotLoad')}</p>
          <Button variant="secondary" onClick={() => void load()}>{t('retry')}</Button>
        </CardBody>
      </Card>
    );
  }

  const selectedWindow = selectedEntry && view === 'open' && isPendingDeliveryStop(selectedEntry.stop)
    ? deliveryEtaWindow(selectedEntry.route, selectedEntry.stop, locale) : null;
  const selectedAddress = selectedEntry ? formatDeliveryAddress({
    address: selectedEntry.stop.address,
    city: selectedEntry.stop.city,
    floor: selectedEntry.stop.delivery_floor,
    apt: selectedEntry.stop.delivery_apt,
    entryCode: selectedEntry.stop.delivery_entry_code,
  }, t) : null;
  const filter = view === 'history' ? 'route' : workFilter ?? (!routes.length && unplannedOrders.length ? 'queue' : 'route');
  const dayOpenRoutes = dayRoutes.filter(isOpenDeliveryRoute);
  const assignedCount = dayOpenRoutes.reduce((count, route) => count + route.stops.filter(isPendingDeliveryStop).length, 0);
  const addressCount = dayOpenRoutes.reduce((count, route) => count + route.stops.filter(stop => needsAddressReview(route, stop)).length, 0);
  const selectFilter = (next: typeof workFilter) => {
    setInspectedId(null);
    setWorkFilter(next);
    setTableRoute(null);
    setSelectedStopId(undefined);
    setSelectedRoute(null);
    setSelectedCourier(null);
    setMoveTarget(null);
  };
  const matchingRoutes = routes.flatMap((route, index) => {
    const number = index + 1;
    const match = matchesDeliverySearch(routeQuery, courierById.get(route.courier_id)?.full_name, `${t('mapsRoute')} ${number}`);
    const stops = view === 'history' ? route.stops : route.stops.filter(isPendingDeliveryStop);
    const shownStops = stops.filter(stop => (filter !== 'address' || needsAddressReview(route, stop)) &&
      (match || matchesDeliverySearch(routeQuery, stop.order_id, stop.customer_name, stop.address, stop.city)))
      .sort((a, b) => a.sequence - b.sequence);
    return shownStops.length ? [{ route, layer: layers[index], number, shownStops, filtered: shownStops.length !== stops.length }] : [];
  });
  const focusedId = routes.some(route => route.id === tableRoute) ? tableRoute : null;
  const multiRouteLayout = view === 'open' && filter !== 'queue' && routes.length > 1;
  const showRouteOverview = multiRouteLayout && focusedId === null && filter === 'route' && !routeQuery.trim();
  const focusedRoute = multiRouteLayout ? routes.find(route => route.id === focusedId) : undefined;
  const visibleRoutes = focusedId === null ? matchingRoutes : matchingRoutes.filter(item => item.route.id === focusedId);
  const chooseRoute = (id: number | null) => {
    setTableRoute(id);
    setSelectedRoute(id);
    setSelectedCourier(null);
    setSelectedStopId(null);
    setMoveTarget(null);
  };
  const openArchive = (id: number | null) => {
    chooseRoute(null);
    setRouteQuery('');
    archive.open(id);
  };
  const mapLayers = filter === 'queue' ? [] : matchingRoutes.map(({ layer, shownStops, filtered }) => ({
    ...layer, stops: shownStops, ...(filtered ? { pinsOnly: true, geometry: undefined, start: undefined, end: undefined } : {}),
  }));
  const changeDay = (day: string) => {
    if (!day || day === planningDate) return;
    const url = new URL(window.location.href);
    url.searchParams.set('date', day);
    url.searchParams.delete('series_key');
    window.history.replaceState(null, '', url);
    setInspectedId(null);
    ++loadRequestId.current;
    ++editorRequest.current;
    setEditingOrder(null);
    setLoadFailures([]);
    setLoading(true);
    setRoutes([]);
    setReady([]);
    setPlannerOpen(false);
    setRouteSettingsId(null);
    setUndoAction(null);
    setPicked(new Set());
    setSelectedStopId(undefined);
    setSelectedCourier(null);
    setSelectedRoute(null);
    setQueueQuery('');
    setTableRoute(null);
    setWorkFilter(null);
    setRouteQuery('');
    setDeparture(`${day}T${(departure || defaultDepartureValue(timeZone)).slice(11)}`);
  };
  const today = deliveryWallTime(new Date(nowTick), timeZone).slice(0, 10);
  const nextPlannedDay = openRoutes.map(routePlanningDate).filter(day => day > today).sort()[0];
  const stepDay = (offset: number) => {
    const date = new Date((planningDate || defaultDepartureValue(timeZone).slice(0, 10)) + 'T12:00:00Z');
    date.setUTCDate(date.getUTCDate() + offset);
    changeDay(date.toISOString().slice(0, 10));
  };
  const insertRoutes = routes.flatMap((route, index) => route.status === 'draft' && routePlanningDate(route) === planningDate
    ? [{ route, number: index + 1 }] : []);
  const movableRoutes = selectedEntry
    ? routes.filter((route) => route.id !== selectedEntry.route.id && route.status === 'draft' && route.date.slice(0, 10) === selectedEntry.route.date.slice(0, 10))
    : [];
  const savedCourierEndpoints = (id: number) => {
    const existing = dayRoutes.find(route => route.courier_id === id && route.status === 'draft' && route.date.slice(0, 10) === departure.slice(0, 10));
    const courier = couriers.find(member => member.id === id);
    return { start_address: existing?.start_address ?? '', end_address: existing ? existing.end_address ?? '' : courier?.courier_default_end_address ?? (courier?.courier_final_same_as_address ? courier.address : courier?.courier_final_address) ?? '' };
  };
  const setEndpoint = (id: number, field: 'start_address' | 'end_address', value: string) => setCourierEndpoints(current => ({ ...current, [id]: { ...(current[id] ?? savedCourierEndpoints(id)), [field]: value } }));

  const setEndpointResolving = (key: string, resolving: boolean) => setResolvingEndpoints(current => {
    if (current.has(key) === resolving) return current;
    const next = new Set(current);
    if (resolving) next.add(key); else next.delete(key);
    return next;
  });

  const canCreatePlan = resolvingEndpoints.size === 0 && picked.size > 0 && Boolean(departure) && validStopServiceMinutes(serviceMinutes) && parseCustomerWindowMinutes(customerWindow) != null && (
    distributionMode === 'smart'
      ? selectedPlanningCouriers.length > 0
      : distributionMode === 'zone'
        ? selectedZones.length > 0 && selectedZones.every(({ key }) => Boolean(zoneCouriers.get(key)))
        : selectedOrders.length > 0 && selectedOrders.every((order) => Boolean(manualCouriers.get(order.id)))
  );
  const addDelivery = () => {
    setInspectedId(null);
    setWorkFilter('queue');
    setSelectedStopId(null);
    setQueueQuery('');
    if (unplannedOrders.length === 1 && insertRoutes.length) setInsertingOrder(unplannedOrders[0]);
  };
  const queueMap = visibleOrders.flatMap(order => typeof order.delivery_latitude === 'number' && typeof order.delivery_longitude === 'number'
    ? [{ id: order.id, lat: order.delivery_latitude, lng: order.delivery_longitude }] : []);

  const inspectedOrder = filter === 'queue' ? visibleOrders.find(order => order.id === inspectedId) : undefined;
  const inspectedAddress = inspectedOrder ? queueAddress(inspectedOrder, t) : null;
  const inspectFromMap = (id: number) => {
    setInspectedId(id);
    const list = queueScroller.current;
    const row = list?.querySelector<HTMLTableRowElement>(`[data-queue-id="${id}"]`);
    if (!list || !row || !window.matchMedia('(min-width: 1024px)').matches) return;
    const bounds = list.getBoundingClientRect();
    const item = row.getBoundingClientRect();
    const top = bounds.top + (list.querySelector('thead')?.offsetHeight ?? 0);
    if (item.top < top) list.scrollTop += item.top - top;
    else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
  };
  const insertOrder = (order: Order) => {
    setInserted('');
    setInsertingOrder(order);
  };

  const dayFormatter = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const dayLabel = dayFormatter.format(new Date((planningDate || today) + 'T12:00:00Z'));
  const zoneLabel = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: 'longGeneric' }).formatToParts(nowTick).find(part => part.type === 'timeZoneName')?.value ?? timeZone;
  const directoryName = (id: number) => courierById.get(id)?.full_name || `${t('courier')} #${id}`;
  const courierName = (route: DeliveryRoute) => (view === 'history' && archive.page.couriers?.find(item => item.id === route.courier_id)?.name) || directoryName(route.courier_id);
  const changeRouteCourier = (route: DeliveryRoute) => {
    setReplacementSaved(null);
    setReplacementRoute(route);
  };
  const routeHeading = (route: DeliveryRoute, number: number) => <RouteHeading rid={rid} route={route} number={number} locale={locale} history={view === 'history'} courier={courierName(route)} t={t}
    onSelect={() => chooseRoute(selectedRoute === route.id ? null : route.id)}
    onChangeCourier={() => changeRouteCourier(route)} />;
  const cancelRoute = (route: DeliveryRoute) => setUndoAction({ kind: 'route', routeId: route.id, stopCount: route.stops.filter(isPendingDeliveryStop).length });
  const resetDeparture = (route: DeliveryRoute) => setUndoAction({
    kind: 'departure', routeId: route.id, stopCount: route.stops.length, startedAt: route.started_at,
    reports: route.stops.filter(stop => stop.issue_reason && stop.issue_review_at),
  });
  const compactRouteHeading = (route: DeliveryRoute) => {
    const courier = courierName(route);
    const pending = route.stops.filter(isPendingDeliveryStop);
    const windows = pending.filter(stop => deliveryEtaWindow(route, stop, locale) != null).length;
    const busy = loading || routeBusy === route.id;
    const reminder = reminders[route.id]?.state;
    const canShare = isOpenDeliveryRoute(route) && pending.length > 0;
    const actions: ActionMenuEntry[] = [
      { label: t('dispatchRouteSettings'), icon: <Settings2Icon />, onClick: () => setRouteSettingsId(route.id) },
    ];
    if (canShare) {
      actions.push({ label: t('deliveryPlanChangeCourier'), icon: <ArrowRightLeftIcon />, onClick: () => changeRouteCourier(route) });
    }
    if (route.status === 'draft' || (route.status === 'active' && route.needs_recalculation)) {
      actions.push({ label: t('deliveryPlanRecalculate'), icon: <RefreshCwIcon />, disabled: busy || !route.stops.length, onClick: () => void recalculateRoute(route.id) });
    }
    if (pending.length > 0) {
      actions.push(
        { label: t('courierSendReminder'), icon: <BellIcon />, disabled: busy || reminder === 'sending', onClick: () => void sendCourierReminder(route.id) },
        { label: t('deliveryUpdateAction'), icon: <MessageCircleIcon />, disabled: busy, onClick: () => setUpdateTarget({ routeId: route.id }) },
      );
    }
    if (canResetRouteDeparture(route)) {
      actions.push({ label: t('deliveryPlanResetDeparture'), icon: <Undo2Icon />, disabled: busy, onClick: () => resetDeparture(route) });
    }
    if (route.status === 'draft') {
      actions.push({ label: t('deliveryReoptimize'), icon: <SparklesIcon />, disabled: busy || !route.stops.length, onClick: () => void recalculateRoute(route.id, false) });
      actions.push({ label: t('deliveryPlanUnassignRoute'), icon: <Undo2Icon />, disabled: busy, variant: 'danger', onClick: () => cancelRoute(route) });
    }
    return <div className={board.compactRouteHeading}>
      <div>
        <h2><span className={board.routeSwatch} style={{ backgroundColor: routeColorMap.get(route.id) }} aria-hidden />
          <bdi>{courier}</bdi></h2>
        <span className={board.routeSummary}>{t('dispatchStopCount').replace('{count}', String(route.stops.length))} · {t('dispatchWindowCount').replace('{count}', String(windows))}</span>
        {reminder && reminder !== 'sending' && <span role="status" className={board.routeSummary}>
          {t(reminder === 'sent' ? 'courierReminderSent' : reminder === 'none' ? 'courierReminderNotAccepted' : 'courierReminderFailed')}
        </span>}
      </div>
      <div className={board.compactRouteActions}>
        <Badge tone={routeStatusTone(route.status)}>{routeStatusLabel(route.status, t)}</Badge>
        {canShare && <RouteShareDialog key={`${route.id}:${route.courier_id}`} rid={rid} routeId={route.id} courier={courier} date={route.date} />}
        <ActionMenu key={route.id} label={t('deliveryDispatchRouteActions')} actions={actions} iconOnly className="!size-8 !min-h-8 border border-[var(--line-strong)]">
          <EllipsisIcon />
        </ActionMenu>
      </div>
    </div>;
  };
  const settingsRoute = multiRouteLayout ? routes.find(route => route.id === routeSettingsId) : undefined;
  const settingsLocation = settingsRoute ? livePositions.get(settingsRoute.courier_id) : undefined;
  const updateRoute = updateTarget && dayOpenRoutes.find(route => route.id === updateTarget.routeId);
  const currentReplacementRoute = replacementRoute && dayOpenRoutes.find(route => route.id === replacementRoute.id);
  const displayedCount = filter === 'queue' ? visibleOrders.length : visibleRoutes.reduce((n, item) => n + item.shownStops.length, 0);
  const mapTitle = filter === 'queue' ? t('dispatchQueue') : visibleRoutes.length === 1 ? t('dispatchMapFor').replace('{courier}', courierName(visibleRoutes[0].route)) : t('mapsAllRoutes');

  return (
    <div className={board.content} data-queue={filter === 'queue'} data-multi-route={multiRouteLayout} aria-busy={view === 'open' ? loading : archive.id === null ? archive.listState === 'loading' : archive.detailState === 'loading'}>
      {view === 'open' && loadFailures.length > 0 && <div role="alert" className="flex items-center justify-between gap-3 p-3"><span>{t('couldNotLoad')} · {loadFailures.map(key => t(key)).join(', ')}</span><Button variant="secondary" onClick={() => void load()}>{t('retry')}</Button></div>}
      {view === 'open' && replacementSaved && <div className="mb-3 flex flex-wrap items-center gap-2 rounded-r-md bg-[var(--surface-2)] p-3 text-fs-sm">
        <p role="status">{t(replacementSaved.merged ? 'deliveryHandoffMerged' : 'deliveryPlanCourierChanged')}</p>
        <Button size="sm" variant="secondary" onClick={() => setUpdateTarget({ routeId: replacementSaved.routeId })}>{t('deliveryUpdateAction')}</Button>
      </div>}
      {view === 'open' && error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-r-lg px-4 py-3 text-fs-sm"
          style={{
            background: 'color-mix(in oklab, var(--danger-500) 10%, transparent)',
            color: 'var(--danger-500)',
            border: '1px solid color-mix(in oklab, var(--danger-500) 25%, transparent)',
          }}
        >
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="font-semibold hover:opacity-70" aria-label={t('close')}>✕</button>
        </div>
      )}

      <div className={board.pageHead}>
        <div className={board.pageIntro}>
          {view === 'open' && <div className={board.dayControls}>
            <label className={board.date}>
              <span>{dayLabel}</span><CalendarDaysIcon size={15} aria-hidden />
              <input type="date" aria-label={t('deliveryPlanDate')} value={planningDate} onChange={event => changeDay(event.target.value)} />
            </label>
            <button type="button" aria-label={t('previousDay')} onClick={() => stepDay(-1)}><ChevronLeftIcon className="rtl:rotate-180" /></button>
            <button type="button" aria-label={t('nextDay')} onClick={() => stepDay(1)}><ChevronRightIcon className="rtl:rotate-180" /></button>
            {planningDate !== today && <button type="button" onClick={() => changeDay(today)}>{t('today')}</button>}
            {nextPlannedDay && planningDate !== nextPlannedDay && <button type="button" onClick={() => changeDay(nextPlannedDay)}>{t('deliveryNextPlannedDay').replace('{date}', dayFormatter.format(new Date(nextPlannedDay + 'T12:00:00Z')))}</button>}
            {linkedSeries && linkedDay === planningDate && <Link className="text-sm underline" href={ordersSeriesPath(rid, linkedSeries, planningDate)}>{t('allOrders')}</Link>}
          </div>}
          <h1>{t(view === 'open' ? 'dispatchWorkspaceTitle' : 'dispatchArchiveTitle')}</h1>
        </div>
        {view === 'open' && <Button className={board.primary} disabled={loading || loadFailures.includes('orders')} onClick={addDelivery}>{t('dispatchAddDelivery')}</Button>}
      </div>
      {view === 'open' && reportedIssues.length > 0 && (
        <section className="rounded-r-lg border border-[var(--line)] bg-[var(--surface)] p-4" aria-label={t('courierReportedIssues')}>
          <h2 className="mb-2 text-fs-sm font-semibold">{t('courierReportedIssues')}</h2>
          <ul className="space-y-2">
            {reportedIssues.map(({ route, stop, reason }) => (
              <li key={stop.id} className="flex flex-wrap items-center justify-between gap-2 text-fs-sm">
                <span>
                  <bdi>#{stop.order_id}</bdi> · {t(deliveryIssueLabels[reason])} · {courierById.get(route.courier_id)?.full_name ?? t('courier')}
                </span>
                <Button variant="secondary" size="sm" asChild>
                  <Link href={orderDetailPath(rid, stop.order_id)}>{t('courierReviewOrder')}</Link>
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {inserted && <p role="status" className="flex items-center gap-2 text-fs-sm"><CheckIcon className="h-4 w-4" />{inserted}</p>}
      <div className={board.filtersBar}>
        {view === 'open' && <div role="group" aria-label={t('deliveries')} className={board.filters}>
          {([['route', 'mapsRoute', assignedCount], ['queue', 'dispatchQueue', unplannedOrders.length], ['address', 'dispatchAddresses', addressCount]] as const)
            .map(([value, label, count]) => <button key={value} type="button" aria-pressed={filter === value} data-issue={value === 'address' && count > 0} onClick={() => selectFilter(value)}>
              {value === 'address' && count > 0 && <AlertCircleIcon size={17} aria-hidden/>}
              {t(label)} <span className="num">{loading || loadFailures.includes('mapsRoute') || (value === 'queue' && (loadFailures.includes('orders') || loadFailures.includes('deliveryPlanRoutes'))) ? '—' : count}</span>
            </button>)}
        </div>}
        <div className={board.utilities}>
          <Tabs value={view} onValueChange={value => { setView(value as 'open' | 'history'); selectFilter(null); setRouteQuery(''); archive.open(null); }}>
            <TabsList aria-label={t('deliveries')}><Tab value="open">{t('deliveryPlanInProgress')}</Tab><Tab value="history">{t('deliveryPlanHistory')}</Tab></TabsList>
          </Tabs>
          {view === 'open' && dayOpenRoutes.length > 0 && <Button variant="ghost" icon aria-label={t('deliveryWhatsAppTitle')} title={t('deliveryWhatsAppTitle')} disabled={loading} onClick={() => setMessageTarget({})}><MessageCircleIcon /></Button>}
          <Button variant="ghost" icon aria-label={t('refresh')} title={t('refresh')} disabled={view === 'open' ? loading : archive.listState === 'loading'} onClick={() => view === 'open' ? void load() : archive.refresh()}><RefreshCwIcon className={(view === 'open' ? loading : archive.listState === 'loading') ? 'animate-spin' : undefined} /></Button>
        </div>
      </div>
      {view === 'history' && <DeliveryHistory archive={archive} courierName={directoryName} onOpen={openArchive}/>}
      {(view === 'open' || archive.detail) && <>
      {multiRouteLayout && <nav className={board.switcher} aria-label={t('dispatchChooseRoute')}>
        {routes.length <= 4 ? <>
          <button type="button" aria-pressed={focusedId === null} onClick={() => chooseRoute(null)}>{t('mapsAllRoutes')}</button>
          {routes.map((route, index) => <button key={route.id} type="button" aria-pressed={focusedId === route.id}
            onClick={() => chooseRoute(route.id)}><span className={board.routeSwatch} style={{ backgroundColor: routeColorMap.get(route.id) }} aria-hidden />
            <span><bdi>{courierName(route)}</bdi> · {t('mapsRoute')} {index + 1}</span></button>)}
        </> : <label>{t('dispatchChooseRoute')}<Select value={focusedId ?? ''} onChange={event => chooseRoute(Number(event.target.value) || null)}>
          <option value="">{t('mapsAllRoutes')}</option>
          {routes.map((route, index) => <option key={route.id} value={route.id}>{courierName(route)} · {t('mapsRoute')} {index + 1}</option>)}
        </Select></label>}
      </nav>}
      <div className={board.grid} data-map={showMap}>
        <section className={board.panel} data-route-overview={showRouteOverview} aria-label={t(filter === 'queue' ? 'dispatchQueue' : view === 'history' ? 'deliveryPlanHistory' : 'deliveryPlanRoutes')}>
          {filter === 'queue' ? <h2 className="sr-only">{t('deliveryPlanUnplanned').replace('{count}', String(unplannedOrders.length))}</h2>
            : focusedRoute ? compactRouteHeading(focusedRoute)
            : routes.length === 1 ? routeHeading(routes[0], 1)
            : !multiRouteLayout && <h2 className={board.groupHeading}>{t(view === 'history' ? 'deliveryPlanHistory' : 'deliveryPlanRoutes')}</h2>}
          <div className={board.toolbar}>
            <input type="search" aria-label={t(filter === 'queue' ? 'deliveryQueueSearch' : 'deliveryRouteSearch')} placeholder={t('dispatchSearch')}
              value={filter === 'queue' ? queueQuery : routeQuery}
              onChange={event => { (filter === 'queue' ? setQueueQuery : setRouteQuery)(event.target.value); setInspectedId(null); setSelectedStopId(null); setSelectedRoute(null); setSelectedCourier(null); }} />
            <button type="button" aria-pressed={showMap} onClick={() => setShowMap(current => !current)}>{t(showMap ? 'dispatchHideMap' : 'deliveryPlanShowMap')}</button>
          </div>
          {filter === 'queue' && <>
            <div className={board.scroller} ref={queueScroller}>
              {visibleOrders.length ? <QueueTable orders={visibleOrders} picked={picked} inspectedId={inspectedOrder?.id} t={t}
                onToggle={toggleOrder} onToggleAll={toggleAll} onInspect={setInspectedId}
                onInsert={insertRoutes.length && !loading ? insertOrder : undefined}
                onEdit={addressEditorLoading ? undefined : id => void openAddressEditor(id)} />
                : <EmptyState icon={<ListPlusIcon />} title={t(loadFailures.length ? 'couldNotLoad' : queueQuery ? 'noResults' : 'dispatchQueueEmpty')} action={queueQuery ? <Button variant="ghost" onClick={() => setQueueQuery('')}>{t('deliveryFiltersClear')}</Button> : undefined} />}
            </div>
            <footer className={board.queueFooter}>
              <span role="status">{t('deliveryPlanAvailableCount').replace('{selected}', String(picked.size)).replace('{available}', String(unplannedOrders.length))}
                {queueQuery && <small>{t('dispatchDisplayedCount').replace('{count}', String(visibleOrders.length))}</small>}
              </span>
              <Button size="sm" disabled={!picked.size || loading} onClick={() => { setPlanError(null); setPlannerOpen(true); }}><SparklesIcon />{t('deliveryPlanStepTwo')}</Button>
            </footer>
          </>}
          {filter !== 'queue' && <div key={focusedId ?? archive.id ?? 'all'} className={board.scroller}>
            {view === 'open' && loadFailures.includes('mapsRoute') ? <p role="status" className="p-4">{t('couldNotLoad')}</p> : routes.length === 0 ? (
              <EmptyState icon={view === 'history' ? <CheckIcon /> : <RouteIcon />} title={t(loading ? 'loading' : view === 'history' ? 'deliveryPlanNoHistory' : 'deliveryPlanNoActiveRoutes')} desc={loading ? undefined : t(view === 'history' ? 'deliveryPlanHistoryHint' : 'deliveryPlanActiveHint')} />
            ) : showRouteOverview ? (
              <RouteOverview routes={routes} courierName={courierName} colorForRoute={id => routeColorMap.get(id)} onSelect={chooseRoute}
                onReviewAddresses={id => { selectFilter('address'); chooseRoute(id); }} t={t} />
            ) : !visibleRoutes.length ? (
              <EmptyState icon={<SearchIcon />} title={t(!routeQuery && filter === 'address' ? 'dispatchAddressesClear' : 'noResults')} action={routeQuery ? <Button variant="ghost" onClick={() => setRouteQuery('')}>{t('deliveryFiltersClear')}</Button> : undefined} />
            ) : visibleRoutes.map(({ route, number, shownStops }) => <div key={route.id}>
              {routes.length > 1 && !focusedRoute && routeHeading(route, number)}
              <RouteTable route={route} number={number} shownStops={shownStops} courier={courierName(route)} locale={locale} selectedStopId={selectedEntry?.stop.id ?? null} t={t}
                onReorder={view === 'open' && route.status === 'draft' ? (next, previous) => saveStopOrder(route.id, next, previous) : undefined}
                reorderBusy={loading || routeBusy != null}
                onSelectStop={id => { setSelectedStopId(id); setSelectedRoute(route.id); setSelectedCourier(route.courier_id); setMoveTarget(null); }} />
            </div>)}
          </div>}
          {filter !== 'queue' && !showRouteOverview && <footer className={board.footer}><span>{t('dispatchDisplayedCount').replace('{count}', String(displayedCount))}</span><span>{zoneLabel}</span></footer>}
        </section>
        {(showMap || inspectedOrder || (filter !== 'queue' && selectedEntry)) && <aside aria-label={t('dispatchMapDetail')} className={showMap ? board.mapPanel : board.floatingPanel}>
          {showMap && <DispatchRouteMap title={mapTitle} inlineRouteId={focusedRoute?.id ?? null} initialRouteId={focusedId ?? selectedEntry?.route.id ?? selectedRoute}
            initialStopId={selectedStopId} tours={filter === 'queue' ? [] : matchingRoutes.map(item => ({ ...item, courier: courierName(item.route) }))}
            overview={{
              restaurantId: rid, routes: mapLayers, queueOrders: filter === 'queue' ? queueMap : undefined,
              onQueueClick: inspectFromMap, selectedQueueOrderId: inspectedOrder?.id,
              selectedStopId: selectedEntry?.stop.id ?? null,
              couriers: view === 'history' || filter === 'queue' || filter === 'address' ? [] : courierMarkers.filter(marker => matchingRoutes.some(({ route }) => route.courier_id === marker.courierId)),
              highlightCourierId: selectedCourier, highlightRouteId: selectedRoute, onRouteSelect: chooseRoute,
              onStopClick: stop => {
                setSelectedStopId(stop.id);
                const row = document.querySelector<HTMLElement>(`[data-stop-id="${stop.id}"]`);
                if (row && window.matchMedia('(min-width: 1024px)').matches) row.scrollIntoView({ block: 'nearest' });
                const route = routes.find((candidate) => candidate.stops.some((candidateStop) => candidateStop.id === stop.id));
                if (multiRouteLayout || tableRoute !== null) setTableRoute(route?.id ?? null);
                setSelectedRoute(route?.id ?? null);
                setSelectedCourier(route?.courier_id ?? null);
                setMoveTarget(null);
              },
            }} />}

          {inspectedOrder && editingOrder === null && <div role="region" aria-label={`${t('dispatchOrder')} #${inspectedOrder.id}`} className={board.detail}>
            <div className={board.detailHead}>
              <div className="min-w-0">
                <p className={board.context}><bdi dir="ltr">#{inspectedOrder.id}</bdi> · {localizeStatus(inspectedOrder.status, t)}</p>
                <h3><bdi>{inspectedOrder.customer_name?.trim() || t('dispatchOrder')}</bdi></h3>
                <p><bdi>{inspectedAddress?.line1 || t('noAddress')}</bdi></p>
                {inspectedAddress?.line2 && <p className={board.contact}><bdi>{inspectedAddress.line2}</bdi></p>}
                {inspectedOrder.delivery_notes?.trim() && <p className={board.contact}>{t('deliveryNotes')} · <bdi>{inspectedOrder.delivery_notes}</bdi></p>}
              </div>
              <button type="button" onClick={() => setInspectedId(null)} aria-label={t('close')}>✕</button>
            </div>
            <div className={board.detailActions}>
              <Button size="sm" variant="secondary" disabled={addressEditorLoading} onClick={() => void openAddressEditor(inspectedOrder.id)}><PencilIcon />{t('correctAddress')}</Button>
              {insertRoutes.length > 0 && <Button size="sm" disabled={loading} onClick={() => insertOrder(inspectedOrder)}><ListPlusIcon />{t('deliveryInsertTitle')}</Button>}
            </div>
          </div>}
          {filter !== 'queue' && selectedEntry && editingOrder === null && (
            <div role="region" aria-label={t('dispatchStopDetail')} className={board.detail}>
              <div className={board.detailHead}>
                <div className="min-w-0">
                  <p className={board.context}>{t('dispatchStopOf').replace('{stop}', String(selectedEntry.stop.sequence)).replace('{courier}', courierName(selectedEntry.route))} · <bdi>#{selectedEntry.stop.order_id}</bdi></p>
                  <h3><bdi>{selectedAddress?.line1 || t('noAddress')}</bdi></h3>
                  <p className={board.contact}><bdi>{selectedEntry.stop.customer_name}</bdi>{selectedAddress?.line2 && <> · <bdi>{selectedAddress.line2}</bdi></>}</p>
                  {selectedWindow && (
                    <p className="mt-1 text-fs-xs font-medium leading-snug text-[var(--info-500)]">
                      {buildDeliveryEtaLabel(t('deliveryExpectedArrival'), selectedWindow)}
                    </p>
                  )}
                  {selectedEntry.stop.estimated_position && <p className="mt-1 text-fs-xs">{t('deliveryEstimatedEntrance')}</p>}
                  {!selectedWindow && selectedEntry.stop.needs_geocode && (
                    <p className={board.issue}>
                      <AlertCircleIcon className="h-3.5 w-3.5 shrink-0" />
                      {needsAddressReview(selectedEntry.route, selectedEntry.stop) ? t('dispatchSavedAddress') : deliveryLocationWarning(selectedEntry.route, t)}
                    </p>
                  )}
                  {selectedEntry.stop.delivery_notes?.trim() && (
                    <div className="mt-2 rounded-r-md border-s-2 border-[var(--brand-300)] bg-[var(--surface-2)] px-2.5 py-2">
                      <p className="text-fs-xs font-semibold text-[var(--fg-subtle)]">{t('deliveryNotes')}</p>
                      <p className="mt-0.5 whitespace-pre-wrap text-fs-xs text-[var(--fg)]">{selectedEntry.stop.delivery_notes.trim()}</p>
                    </div>
                  )}
                </div>
                <button type="button" onClick={() => setSelectedStopId(null)} className="text-[var(--fg-subtle)] hover:text-[var(--fg)]" aria-label={t('close')}>✕</button>
              </div>

              <div className={board.detailActions}>
                {selectedEntry.stop.navigation_started_at && isPendingDeliveryStop(selectedEntry.stop) && (
                  <Button variant="secondary" asChild>
                    <Link href={orderDetailPath(rid, selectedEntry.stop.order_id)}>{t('courierReviewOrder')}</Link>
                  </Button>
                )}
                {view === 'open' && <Button variant="secondary" disabled={addressEditorLoading} onClick={() => void openAddressEditor(selectedEntry.stop.order_id, selectedEntry.route.id)}>
                  <PencilIcon />
                  {t('correctAddress')}
                </Button>}
                {view === 'open' && selectedEntry.stop.customer_phone && (
                  <Button variant="primary" onClick={() => setMessageTarget({ orderId: selectedEntry.stop.order_id })}><MessageCircleIcon />{t('deliveryPlanWhatsApp')}</Button>
                )}
                {view === 'open' && isPendingDeliveryStop(selectedEntry.stop) && (
                  <Button variant="secondary" onClick={() => setUpdateTarget({ routeId: selectedEntry.route.id, orderId: selectedEntry.stop.order_id })}>{t('deliveryUpdateAction')}</Button>
                )}
                {view === 'open' && movableRoutes.length > 0 && selectedEntry.route.status === 'draft' && selectedEntry.stop.status === 'pending' && (
                  <>
                    <Select className="min-w-[170px] flex-1" value={moveTarget ?? ''} onChange={(event) => setMoveTarget(event.target.value ? Number(event.target.value) : null)}>
                      <option value="">{t('deliveryPlanMoveTo')}</option>
                      {movableRoutes.map((route) => (
                        <option key={route.id} value={route.id}>
                          {courierById.get(route.courier_id)?.full_name ?? `#${route.courier_id}`}
                        </option>
                      ))}
                    </Select>
                    <Button variant="secondary" disabled={moveTarget == null || moving} onClick={() => void transferSelectedStop()}>
                      <ArrowRightLeftIcon />
                      {t('deliveryPlanMove')}
                    </Button>
                  </>
                )}
                {view === 'open' && selectedEntry.route.status === 'draft' && selectedEntry.stop.status === 'pending' && (
                  <Button
                    variant="ghost"
                    disabled={routeBusy === selectedEntry.route.id}
                    onClick={() => setUndoAction({
                      kind: 'stop',
                      routeId: selectedEntry.route.id,
                      stopId: selectedEntry.stop.id,
                      customerName: selectedEntry.stop.customer_name,
                    })}
                    className="text-[var(--danger-500)] hover:text-[var(--danger-500)]"
                  >
                    <Undo2Icon />
                    {t('deliveryPlanReturnToPool')}
                  </Button>
                )}
              </div>
            </div>
          )}
        </aside>}
      </div>

      {filter !== 'queue' && !multiRouteLayout && visibleRoutes.length > 0 && <div className={board.tools}>
        {visibleRoutes.map(({ route }) => <RouteTools key={route.id} route={route} title={t('dispatchRouteFor').replace('{courier}', courierName(route))}
          locale={locale} t={t} location={livePositions.get(route.courier_id)} busy={loading || routeBusy === route.id} history={view === 'history'}
          onOptimize={() => void recalculateRoute(route.id)} onSaveSettings={input => saveRouteSettings(route.id, input)}
          onReoptimize={() => void recalculateRoute(route.id, false)}
          onPreviewChange={full => void saveCourierPreview(route.id, full)}
          onCancel={() => cancelRoute(route)}
          onResetDeparture={() => resetDeparture(route)}
          onRemind={() => void sendCourierReminder(route.id)} onNotifyChange={() => setUpdateTarget({ routeId: route.id })}
          reminder={reminders[route.id]} />)}
      </div>}
      </>}
      {settingsRoute && <Drawer open onOpenChange={open => { if (!open) setRouteSettingsId(null); }}
        width={520} title={t('dispatchRouteSettings')} subtitle={courierName(settingsRoute)} closeDisabled={routeBusy === settingsRoute.id}>
        <div className="space-y-4">
          {settingsRoute.status === 'active' && <CourierLocationStatus location={settingsLocation && (settingsLocation.route_id == null || settingsLocation.route_id === settingsRoute.id) ? settingsLocation : null} />}
          <div className="flex flex-wrap justify-between gap-4 rounded-r-md border border-[var(--line)] p-4">
            <DeliveryDuration route={settingsRoute} t={t} />
            <div>
              <div className="text-fs-sm font-semibold"><bdi>{settingsRoute.needs_recalculation ? '—' : formatDistance(settingsRoute.total_distance_m) || '—'}</bdi></div>
              <div className="text-[11px] text-[var(--fg-subtle)]">{t('deliveryPlanDistance')}</div>
            </div>
          </div>
          {(settingsRoute.needs_recalculation || settingsRoute.routing_error || settingsRoute.calculation_pending ||
            settingsRoute.stops.some(stop => needsAddressReview(settingsRoute, stop))) && <p role="status" className="flex items-center gap-2 text-fs-xs text-[var(--warning-500)]">
              <AlertCircleIcon className="size-4 shrink-0" />{deliveryRouteWarning(settingsRoute, t)}
            </p>}
          {settingsRoute.routing_provider === 'approximate' && <p className="text-fs-xs text-[var(--fg-muted)]">{t('deliveryRouteApproximate')}</p>}
          <RouteSettingsEditor route={settingsRoute} locale={locale} t={t}
            disabled={loading || routeBusy === settingsRoute.id || settingsRoute.status !== 'draft'}
            onSave={input => saveRouteSettings(settingsRoute.id, input)} />
          {isOpenDeliveryRoute(settingsRoute) && <div className="mt-3">
            <CourierPreviewField full={settingsRoute.courier_full_preview ?? false} onChange={full => void saveCourierPreview(settingsRoute.id, full)}
              disabled={loading || routeBusy === settingsRoute.id} t={t} />
          </div>}
        </div>
      </Drawer>}
      <Drawer
        open={plannerOpen}
        onOpenChange={setPlannerOpen}
        closeDisabled={planning || creatingCourier}
        title={t('deliveryPlanStepTwo')}
        subtitle={t('deliveryPlanAvailableCount')
          .replace('{selected}', String(picked.size))
          .replace('{available}', String(unplannedOrders.length))}
        width={760}
        footer={(
          <>
            {planError && <p role="alert" className="mb-2 text-fs-sm text-[var(--danger-500)]">{planError}</p>}
            <Button size="lg" className="w-full" disabled={planning || creatingCourier || !canCreatePlan} onClick={() => void createPlan()}>
              <RouteIcon />
              {planning ? t('deliveryPlanGenerating') : t('deliveryPlanGenerate').replace('{count}', String(picked.size))}
            </Button>
          </>
        )}
      >
        <div className="space-y-5">
          <section className="space-y-3" aria-labelledby="delivery-plan-couriers">
            <h3 id="delivery-plan-couriers" className="text-fs-sm font-semibold">{t('deliveryPlanCouriers')}</h3>
            <div className="grid items-start gap-2 sm:grid-cols-2">
              <CreateCourierProfile rid={rid} disabled={planning} onPendingChange={setCreatingCourier}
                onCreated={member => { rememberCourier(member); addPlannerCourier(member.id); }} />
              {planningCouriers.length > 0 && (
                <Select aria-label={t('deliveryPlanReuseCourier')} value="" disabled={planning || reusableCouriers.length === 0}
                  onChange={event => { if (event.target.value) addPlannerCourier(Number(event.target.value)); }}>
                  <option value="">{t('deliveryPlanReuseCourier')}</option>
                  {reusableCouriers.map(courier => (
                    <option key={courier.id} value={courier.id}>
                      {courier.phone ? `${courier.full_name} · ${courier.phone}` : courier.full_name}
                    </option>
                  ))}
                </Select>
              )}
            </div>
            {selectedPlanningCouriers.length > 0 && <p className="text-fs-xs text-[var(--fg-muted)]">{t('deliveryPlanCourierEndpointsHint')}</p>}
            {selectedPlanningCouriers.map(courier => {
              const endpoints = courierEndpoints[courier.id] ?? savedCourierEndpoints(courier.id);
              return (
                <fieldset key={courier.id} className="min-w-0 rounded-r-md border border-[var(--line)] px-3 pb-3">
                  <legend className="px-1 text-fs-sm font-semibold">{courier.full_name}</legend>
                  <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
                    <div className="grid min-w-0 gap-2 sm:grid-cols-2">
                      <RouteAddressField restaurantId={rid} locale={locale} label={t('routeSettingsStartAddress')} placeholder={t('routeSettingsStartPlaceholder')} value={endpoints.start_address} onChange={value => setEndpoint(courier.id, 'start_address', value)} onResolvingChange={resolving => setEndpointResolving(`${courier.id}:start`, resolving)} disabled={planning} t={t} />
                      <RouteAddressField restaurantId={rid} locale={locale} label={t('routeSettingsEndAddress')} placeholder={t('routeSettingsEndPlaceholder')} value={endpoints.end_address} onChange={value => setEndpoint(courier.id, 'end_address', value)} onResolvingChange={resolving => setEndpointResolving(`${courier.id}:end`, resolving)} disabled={planning} t={t} />
                    </div>
                    <Button type="button" size="sm" variant="ghost" icon disabled={planning} onClick={() => removePlannerCourier(courier.id)}
                      aria-label={t('deliveryPlanRemoveCourier').replace('{courier}', courier.full_name)}>
                      <XIcon />
                    </Button>
                  </div>
                </fieldset>
              );
            })}
          </section>

          <label htmlFor="delivery-departure" className="block sm:max-w-xs">
            <span className="mb-2 block text-fs-xs font-semibold text-[var(--fg-muted)]">{t('deliveryPlanDeparture')}</span>
            <Input id="delivery-departure" type="datetime-local" value={departure} disabled={planning} onChange={event => setDeparture(event.target.value)} />
          </label>

          <div>
            <h3 id="delivery-plan-mode" className="mb-2 text-fs-sm font-semibold">{t('deliveryPlanDistributionMode')}</h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" role="radiogroup" aria-labelledby="delivery-plan-mode">
              {([
                ['smart', SparklesIcon, 'deliveryPlanModeSmart', 'deliveryPlanModeSmartHint'],
                ['zone', MapPinIcon, 'deliveryPlanModeZone', 'deliveryPlanModeZoneHint'],
                ['manual', UsersIcon, 'deliveryPlanModeManual', 'deliveryPlanModeManualHint'],
              ] as const).map(([mode, Icon, labelKey, hintKey]) => {
                const active = distributionMode === mode;
                return (
                  <ChoiceRow type="radio" name="delivery-distribution" key={mode} checked={active}
                    disabled={planning}
                    onChange={() => setDistributionMode(mode)} description={t(hintKey)}
                    label={<span className="flex items-center gap-3"><Icon className="h-5 w-5 shrink-0" aria-hidden /><span>{t(labelKey)}</span></span>} />
                );
              })}
            </div>
          </div>

          {distributionMode === 'zone' && (
            <div className="space-y-2">
              {selectedZones.map(({ key: zone, label, count }) => (
                <label key={zone} className="grid grid-cols-1 items-center gap-3 rounded-r-md border border-[var(--line)] p-3 sm:grid-cols-[minmax(0,1fr)_minmax(180px,0.8fr)]">
                  <span className="min-w-0">
                    <span className="block truncate text-fs-sm font-medium text-[var(--fg)]">{label}</span>
                    <span className="text-fs-xs text-[var(--fg-subtle)]">
                      {t('deliveryPlanZoneCount').replace('{count}', String(count))}
                    </span>
                  </span>
                  <Select value={zoneCouriers.get(zone) || ''} disabled={planning || !selectedPlanningCouriers.length} onChange={(event) => setZoneCouriers((current) => new Map(current).set(zone, Number(event.target.value)))}>
                    <option value="">{t('selectCourier')}</option>
                    {selectedPlanningCouriers.map((courier) => <option key={courier.id} value={courier.id}>{courier.full_name}</option>)}
                  </Select>
                </label>
              ))}
            </div>
          )}

          {distributionMode === 'manual' && (
            <div className="space-y-2">
              {selectedOrders.map((order) => (
                <label key={order.id} className="grid grid-cols-1 items-center gap-3 rounded-r-md border border-[var(--line)] p-3 sm:grid-cols-[minmax(0,1fr)_minmax(180px,0.8fr)]">
                  <span className="min-w-0">
                    <span className="block truncate text-fs-sm font-medium text-[var(--fg)]">{order.customer_name}</span>
                    <span className="text-fs-xs text-[var(--fg-subtle)]">#{order.id} · {deliveryZone(order, t('deliveryPlanUnknownZone'))}</span>
                  </span>
                  <Select value={manualCouriers.get(order.id) || ''} disabled={planning || !selectedPlanningCouriers.length} onChange={(event) => setManualCouriers((current) => new Map(current).set(order.id, Number(event.target.value)))}>
                    <option value="">{t('selectCourier')}</option>
                    {selectedPlanningCouriers.map((courier) => <option key={courier.id} value={courier.id}>{courier.full_name}</option>)}
                  </Select>
                </label>
              ))}
            </div>
          )}
          <div className="space-y-3 border-t border-[var(--line)] pt-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <StopServiceField value={serviceMinutes} onChange={setServiceMinutes} disabled={planning} t={t} />
              <CustomerWindowField value={customerWindow} onChange={setCustomerWindow} disabled={planning} t={t} />
            </div>
            <OrderWindowField checked={respectOrderWindows} onChange={setRespectOrderWindows} disabled={planning} t={t} />
            <CourierPreviewField full={courierFullPreview} onChange={setCourierFullPreview} disabled={planning} planning t={t} />
          </div>
        </div>
      </Drawer>

      {currentReplacementRoute && <ChangeRouteCourierDialog rid={rid} route={currentReplacementRoute} currentCourier={courierName(currentReplacementRoute)} couriers={couriers}
        dayRoutes={dayOpenRoutes} onRefresh={load}
        onClose={() => setReplacementRoute(null)} onCreated={rememberCourier} onSaved={(route, merged) => {
          const updateRoutes = (current: DeliveryRoute[]) => current
            .filter(row => !merged || row.id !== currentReplacementRoute.id)
            .map(row => row.id === route.id ? route : row);
          setRoutes(updateRoutes);
          setOpenRoutes(updateRoutes);
          if (merged) {
            setRouteQuery('');
            setWorkFilter('route');
            chooseRoute(route.id);
          } else if (selectedRoute === route.id) setSelectedCourier(route.courier_id);
          setReplacementRoute(null);
          setReplacementSaved({ routeId: route.id, merged });
          void load();
        }} />}

      {insertingOrder && <InsertDeliveryDrawer restaurantId={rid} order={insertingOrder} routes={insertRoutes} initialRouteId={selectedRoute} couriers={courierById}
        onClose={() => setInsertingOrder(null)} onRefresh={load} onSaved={(route, number) => {
          setInserted(t('deliveryInsertSaved').replace('{order}', String(insertingOrder.id)).replace('{route}', String(number)));
          setInsertingOrder(null);
          setWorkFilter('route');
          setRouteQuery('');
          setSelectedStopId(route.stops.find(stop => stop.order_id === insertingOrder.id)?.id ?? null);
          setSelectedRoute(route.id);
          void load();
        }} />}
      <EditCustomerDialog
        allowMapPin
        restaurantId={rid}
        open={editingOrder !== null}
        onOpenChange={(open) => { if (!open) setEditingOrder(null); }}
        order={editingOrder?.order ?? null}
        onConfirm={saveAddressCorrection}
      />

      <AlertDialog open={undoAction != null} onOpenChange={(open) => { if (!open && routeBusy == null) setUndoAction(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {undoAction?.kind === 'departure' ? t('deliveryPlanResetDeparture') : undoAction?.kind === 'route' ? t('deliveryPlanUnassignConfirmTitle') : t('deliveryPlanReturnConfirmTitle')}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {undoAction?.kind === 'departure'
                ? t(undoAction.reports.length ? 'deliveryDepartureReviewedBody' : 'deliveryPlanResetDepartureConfirmBody').replace('{count}', String(undoAction.stopCount))
                : undoAction?.kind === 'route'
                ? t('deliveryPlanUnassignConfirmBody').replace('{count}', String(undoAction.stopCount))
                : t('deliveryPlanReturnConfirmBody').replace('{customer}', undoAction?.customerName ?? '')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {undoAction?.kind === 'departure' && undoAction.reports.length > 0 && <div>
            <p className="text-fs-sm font-medium">{t('deliveryDepartureReviewIssues')}</p>
            <ul className="mt-2 space-y-1 text-fs-sm">{undoAction.reports.map(stop => <li key={stop.id}>
              <bdi>#{stop.order_id}</bdi> · {t(deliveryIssueLabels[stop.issue_reason!])}
            </li>)}</ul>
          </div>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={routeBusy != null}>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction
              disabled={routeBusy != null}
              onClick={(event) => { event.preventDefault(); void confirmUndo(); }}
              className="bg-[var(--danger-500)] text-white hover:brightness-95"
            >
              {t(undoAction?.kind === 'departure' && undoAction.reports.length ? 'deliveryDepartureCorrectAndReset' : 'confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {messageTarget && <DeliveryWhatsAppDrawer key={`${rid}:${departure.slice(0, 10)}:${messageTarget.orderId ?? 'all'}`} open onOpenChange={open => { if (!open) setMessageTarget(null); }} restaurantId={rid} date={departure.slice(0, 10)} routes={dayRoutes} couriers={courierById} orderId={messageTarget.orderId} />}
      {updateRoute && updateTarget && <DeliveryUpdateDrawer key={`${rid}:${updateRoute.id}:${updateTarget.orderId ?? 'all'}`} rid={rid} route={updateRoute} orderId={updateTarget.orderId} onClose={() => setUpdateTarget(null)} />}
    </div>
  );
}
