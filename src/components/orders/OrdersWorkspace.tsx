'use client';

import { useContext, useEffect, useState, useCallback, useRef } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import {
  listOrders, getOrder, acceptOrder, rejectOrder, deleteOrder, updateOrderStatus, overrideOrderStatus,
  updateOrderPaymentStatus, overrideOrderPaymentStatus, correctOrderPaymentMethod,
  updateOrderCustomerDetails, reactivateOrder,
  markOrderServed, markOrderDelivered, markOrderOutForDelivery, markOrderReadyForDelivery,
  setOrderForceProduction,
  getRestaurant, getRestaurantSettings, updateRestaurantSettings, getWebsiteConfig,
  getDisplayPreferences, updateDisplayPreferences,
  Order, OrderStatus, PaymentStatus, ListOrdersParams, type DateBasis,
  type ManualPaymentMethod,
  type OrderCustomerDetailsInput,
  type OrdersTableConfig,
  type CheckoutConfig,
  type AcceptOrderResult,
} from '@/lib/api';
import { clampWeekStartDay, getEffectiveWorkdays, isoDate, restaurantCalendarDay, type WeekStartDay } from '@/lib/weeks';
import { RestaurantTimezone } from '@/lib/restaurant-timezone-context';
import { useWs, WsEvent } from '@/lib/ws-context';
import { useOrderSound } from '@/lib/use-order-sound';
import { useBrowserNotifications } from '@/lib/use-browser-notifications';
import { useI18n, useCurrency } from '@/lib/i18n';
import { EditOrderDrawer } from '@/components/orders/EditOrderDrawer';
import { OrderWhatsAppComposer } from '@/components/orders/OrderWhatsAppComposer';
import { Checkbox } from '@/components/ui/checkbox';
import { OrderDetailModal } from '@/components/orders/detail/OrderDetailModal';
import { lifecycleCollectionAllowed, manualCollectionAmount, localizeOrderType } from '@/lib/orders/status-presentation';
import { orderHandoffKind } from '@/lib/orders/order-actions';
import { buildCustomFieldLabels } from '@/lib/orders/checkout-fields';
import { usePermissions } from '@/lib/permissions-context';
import DateRangePicker, { DateRange } from '@/components/DateRangePicker';
import { rangeForSeries, useOrderSeries } from '@/lib/series';
import {
  PauseIcon, PlayIcon,
  ClipboardListIcon, SearchIcon,
} from 'lucide-react';
import { Button, ConfirmDialog } from '@/components/ds';
import ActionsDropdown from '@/components/common/ActionsDropdown';
import { ListPagination } from '@/components/data-table';
import { ListChoiceFilter } from '@/components/data-table/ListFilters';
import { TakePaymentDialog, PaymentMethod } from '@/components/orders/TakePaymentDialog';
import { ConfirmWeightsModal } from '@/components/orders/ConfirmWeightsModal';
import { CancelOrderDialog } from '@/components/orders/CancelOrderDialog';
import { BulkOrderStatusDialog } from '@/components/orders/BulkOrderStatusDialog';
import { OverrideStatusDialog } from '@/components/orders/OverrideStatusDialog';
import { OverridePaymentDialog } from '@/components/orders/OverridePaymentDialog';
import { CorrectPaymentMethodDialog } from '@/components/orders/CorrectPaymentMethodDialog';
import { paymentReference, settledPaymentMethod } from '@/lib/orders/payment';
import { EditCustomerDialog } from '@/components/orders/EditCustomerDialog';
import { OrderColumnPicker } from '@/components/orders/OrderColumnPicker';
import { useOrdersTableConfig } from '@/lib/orders/useOrdersTableConfig';
import { Skeleton } from '@/components/ui/skeleton';
import {
  OPERATIONS_QUEUES,
  type OperationsQueueKey,
} from '@/lib/orders/operations-board';
import styles from './orders.module.css';
import { initialOrdersTab } from '@/lib/orders/orders-list-preferences';
import { RestaurantRequestGuard } from '@/lib/restaurant-request-state';
import {
  PAYMENT_ATTENTION_FILTER,
  orderDetailPath,
  ordersListPath,
  parseOrderIdParam,
  parseOrdersPaymentAttentionQuery,
  parseOrdersSeriesQuery,
} from '@/lib/orders/routes';
import {
  DataTable,
  DataTableHead,
  DataTableHeadCell,
  DataTableBody,
  DataTableRow,
  DataTableCell,
} from '@/components/data-table';

// ─── Tab config ────────────────────────────────────────────────────────────

interface Tab {
  key: string;
  labelKey: string;
  statuses?: string;
  active?: boolean;
  isScheduled?: boolean;
}

// The "active" tab sends an explicit status set instead of `active=true`
// because the server's `active=true` shortcut still includes `served` for
// backward compatibility with older POS clients — which would otherwise
// inflate the badge count while the table filters them out.
//
// The "scheduled" tab filters on the durable `is_scheduled` flag (not the
// transient `scheduled` status) so a scheduled order stays listed after it is
// promoted to in_kitchen etc. on its fulfillment day. It is scoped to
// still-in-progress statuses so completed/cancelled scheduled orders live in
// the Terminées / Annulées tabs, not here.
const TABS: Tab[] = [
  { key: 'all', labelKey: 'all' },
  { key: 'active', labelKey: 'ordersTabActive', statuses: 'pending_review,accepted,in_kitchen,ready,ready_for_pickup,ready_for_delivery,out_for_delivery', active: true },
  { key: 'review', labelKey: 'ordersQueueReview', statuses: 'pending_review', active: true },
  { key: 'kitchen', labelKey: 'ordersQueueKitchen', statuses: 'accepted,in_kitchen', active: true },
  { key: 'ready', labelKey: 'ordersQueueReady', statuses: 'ready,ready_for_pickup,ready_for_delivery', active: true },
  { key: 'delivery', labelKey: 'ordersQueueDelivery', statuses: 'out_for_delivery', active: true },
  { key: 'scheduled', labelKey: 'ordersTabScheduled', isScheduled: true, statuses: 'scheduled,pending_review,accepted,in_kitchen,ready,ready_for_pickup,ready_for_delivery,out_for_delivery' },
  { key: 'completed', labelKey: 'completed', statuses: 'served,received,picked_up,delivered' },
  { key: 'canceled', labelKey: 'canceled', statuses: 'rejected,cancelled' },
];


const PAGE_SIZE = 25;

// ─── Helpers ───────────────────────────────────────────────────────────────

function defaultDateRange(timeZone: string): DateRange {
  const from = restaurantCalendarDay(timeZone);
  from.setHours(0, 0, 0, 0);
  const to = new Date(from);
  to.setHours(23, 59, 59, 999);
  return { from, to };
}

// ─── Main ──────────────────────────────────────────────────────────────────

/** Restaurant orders list and route-driven detail drawer, sharing one list lifetime. */
export default function OrdersWorkspace() {
  const { money, code: currencyCode } = useCurrency();
  const { t, locale, direction } = useI18n();
  const timeZone = useContext(RestaurantTimezone);
  const { hasAnyPermission, isOwner, roleName } = usePermissions();
  const canManage = hasAnyPermission('orders.manage');
  // Manual status correction is a management action — owner or manager only,
  // matching the server route (RequireRestaurantRoles owner, manager).
  const canOverride = isOwner || roleName === 'Manager';
  const params = useParams<{ restaurantId: string; orderId?: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const rid = Number(params.restaurantId);
  const detailId = parseOrderIdParam(params.orderId);
  const searchQuery = searchParams.toString();
  // Capture the entry preset for this page lifetime. Manual filter changes can
  // then remove or replace the URL query without the preference-loading effect
  // unexpectedly restoring the dashboard preset.
  const paymentAttentionScope = useRef(
    parseOrdersPaymentAttentionQuery(new URLSearchParams(searchQuery)),
  ).current;
  const linkedSeries = useRef(parseOrdersSeriesQuery(new URLSearchParams(searchQuery))).current;
  const [dateLinkActive, setDateLinkActive] = useState(Boolean(paymentAttentionScope || linkedSeries));
  const { status: wsStatus, lastEvent, addProcessingGuard, removeProcessingGuard, isProcessing } = useWs();

  const { play: playSound, isEnabled: isSoundEnabled, toggle: toggleSound } = useOrderSound();
  const { notify } = useBrowserNotifications();
  const [soundOn, setSoundOn] = useState(true);

  const [rawOrders, setRawOrders] = useState<Order[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const ordersRequest = useRef(new RestaurantRequestGuard());
  ordersRequest.current.enterRestaurant(rid);
  const [actionLoading, setActionLoading] = useState<number | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const prevEvent = useRef<WsEvent | null>(null);

  // Filters
  const [activeTab, setActiveTab] = useState<string>(() => initialOrdersTab(Boolean(paymentAttentionScope)));
  const [search, setSearch] = useState(() => searchParams.get('q') ?? '');
  const [searchSubmitted, setSearchSubmitted] = useState(() => searchParams.get('q')?.trim() ?? '');
  const [typeFilter, setTypeFilter] = useState('');
  const [paymentFilter, setPaymentFilter] = useState(
    paymentAttentionScope ? PAYMENT_ATTENTION_FILTER : '',
  );
  const [dateRange, setDateRange] = useState<DateRange>(() => paymentAttentionScope
    ? {
      from: new Date(`${paymentAttentionScope.from}T00:00:00`),
      to: new Date(`${paymentAttentionScope.to}T23:59:59.999`),
      seriesKey: paymentAttentionScope.seriesKey, serviceDay: paymentAttentionScope.serviceDay,
    }
    : defaultDateRange(timeZone));
  // The shared picker owns both calendar ranges and série ranges. `dateField`
  // only tells the API which order date the selected window applies to.
  const [dateField, setDateField] = useState<DateBasis>(paymentAttentionScope?.dateField ?? (linkedSeries ? 'serie' : 'created'));
  const [defaultDateField, setDefaultDateField] = useState<DateBasis>('created');
  const [filtersReady, setFiltersReady] = useState(false);
  const [preferenceSaveFailed, setPreferenceSaveFailed] = useState(false);
  const { series: serieList, status: seriesStatus, reload: reloadSeries } = useOrderSeries(rid);
  const [page, setPage] = useState(0);

  const editButton = useRef<HTMLButtonElement>(null);
  const markButton = useRef<HTMLButtonElement>(null);
  const [editingScope, setEditingScope] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [whatsappOrders, setWhatsappOrders] = useState<Order[] | null>(null);
  const [statusOrders, setStatusOrders] = useState<Order[] | null>(null);
  const selectionScope = JSON.stringify([rid, activeTab, searchSubmitted, typeFilter, paymentFilter, dateRange, dateField, page, canManage]);
  const editing = canManage && editingScope === selectionScope;
  const resetSelection = useCallback(() => {
    setEditingScope(null);
    setSelectedIds(new Set());
    setWhatsappOrders(null);
    setStatusOrders(null);
  }, []);
  useEffect(resetSelection, [selectionScope, resetSelection]);
  const orders = rawOrders;
  const pageOrders = orders.filter(order => order.restaurant_id === rid);
  const selectedOrders = editing ? pageOrders.filter(order => selectedIds.has(order.id)) : [];
  const selectedCount = selectedOrders.length;
  const pageCheckbox = (
    <Checkbox aria-label={t('wcSelectPage')} className={styles.orderCheckbox}
      checked={selectedCount === 0 ? false : selectedCount === pageOrders.length ? true : 'indeterminate'}
      onCheckedChange={checked => setSelectedIds(new Set(checked === true ? pageOrders.map(order => order.id) : []))} />
  );
  const toggleSelection = (id: number, checked: boolean) => setSelectedIds(old => {
    const next = new Set(old);
    if (checked) next.add(id); else next.delete(id);
    return next;
  });
  const setOrders = setRawOrders;

  // Irreversible actions ask first. Native confirm() was unstyleable, took
  // its direction from the OS rather than the app (wrong in Hebrew), and gave
  // the destructive and the harmless button identical weight.
  const [pendingDelete, setPendingDelete] = useState<number | null>(null);
  const [pendingClose, setPendingClose] = useState<{ id: number; type: Order['order_type'] } | null>(null);

  // The URL is the source of truth for the open order. A direct link may point
  // outside today's filtered page, so load that order independently from the
  // table and keep the full API representation for the detail surface.
  const [directOrder, setDirectOrder] = useState<Order | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailLoadFailed, setDetailLoadFailed] = useState(false);
  const [detailRefreshKey, setDetailRefreshKey] = useState(0);
  const [correctionRefreshKey, setCorrectionRefreshKey] = useState(0);
  const [overrideOrderId, setOverrideOrderId] = useState<number | null>(null);
  const correctionOrder = directOrder?.id === detailId && directOrder.restaurant_id === rid ? directOrder : null;
  useEffect(() => { setOverrideOrderId(null); }, [rid, detailId]);
  const detailOrder = directOrder?.id === detailId
    ? directOrder
    : orders.find((o) => o.id === detailId) ?? null;

  const closeOrderDetail = useCallback(() => {
    const listPath = ordersListPath(rid);
    router.replace(searchQuery ? `${listPath}?${searchQuery}` : listPath, { scroll: false });
  }, [rid, router, searchQuery]);

  const openOrder = useCallback((orderId: number) => {
    const detailPath = orderDetailPath(rid, orderId);
    router.push(searchQuery ? `${detailPath}?${searchQuery}` : detailPath, { scroll: false });
  }, [rid, router, searchQuery]);

  useEffect(() => {
    if (!rid || detailId == null) {
      setDirectOrder(null);
      setDetailLoading(false);
      setDetailLoadFailed(false);
      return;
    }

    let active = true;
    setDetailLoading(true);
    setDetailLoadFailed(false);
    getOrder(rid, detailId)
      .then((order) => {
        if (active) setDirectOrder(previous => previous?.id === order.id && previous.restaurant_id === order.restaurant_id ? { ...order, ...(previous.lifecycle !== undefined && order.lifecycle === undefined ? { lifecycle: null } : {}), ...(previous.lifecycle_v2 !== undefined && order.lifecycle_v2 === undefined ? { lifecycle_v2: null } : {}) } : order);
      })
      .catch(() => {
        if (!active) return;
        setDirectOrder(previous => previous ? { ...previous, ...(previous.lifecycle !== undefined ? { lifecycle: null } : {}), ...(previous.lifecycle_v2 !== undefined ? { lifecycle_v2: null } : {}) } : null);
        setDetailLoadFailed(true);
      })
      .finally(() => {
        if (active) setDetailLoading(false);
      });

    return () => { active = false; };
  // List refreshes follow mutations and WS invalidations. Refresh the detail
  // too: mutation/WS payloads do not carry the read-only lifecycle projection.
  }, [rid, detailId, detailRefreshKey, lastUpdated, correctionRefreshKey]);

  // First day of the week + workdays for the date picker. Loaded with the
  // restaurant; both default to "everything on" until then so the picker
  // never renders muted cells based on a stale guess.
  const [weekStartDay, setWeekStartDay] = useState<WeekStartDay>(1);
  const [workdays, setWorkdays] = useState<number[]>([0, 1, 2, 3, 4, 5, 6]);
  // Restaurant identity used in customer-facing messages.
  const [restaurantName, setRestaurantName] = useState('');
  // The restaurant's own language — fallback for the customer-facing WhatsApp
  // recap when an order carries no customer_locale.
  const [restaurantLocale, setRestaurantLocale] = useState<string>('');
  // The restaurant-wide orders-table column layout rides along on the record
  // this page already loads, so choosing columns costs no extra request.
  const [tableConfig, setTableConfig] = useState<OrdersTableConfig | null>(null);
  useEffect(() => {
    if (!rid) return;
    getRestaurant(rid)
      .then((r) => {
        setWeekStartDay(clampWeekStartDay(r.week_start_day));
        setWorkdays(getEffectiveWorkdays(r));
        setRestaurantName(r.name);
        setRestaurantLocale(r.default_locale || '');
        setTableConfig(r.orders_table_config ?? null);
      })
      .catch(() => {});
  }, [rid]);

  // Resolve the user's personal basis over the restaurant default before the
  // first list request, avoiding a misleading flash of creation-date orders.
  useEffect(() => {
    if (!rid) return;
    let active = true;
    setFiltersReady(false);
    getDisplayPreferences(rid)
      .then((preferences) => {
        if (!active) return;
        setDefaultDateField(preferences.orders_date_basis);
        if (paymentAttentionScope) {
          setDateField(paymentAttentionScope.dateField);
          setDateRange({
            from: new Date(`${paymentAttentionScope.from}T00:00:00`),
            to: new Date(`${paymentAttentionScope.to}T23:59:59.999`),
            seriesKey: paymentAttentionScope.seriesKey, serviceDay: paymentAttentionScope.serviceDay,
          });
          setPaymentFilter(PAYMENT_ATTENTION_FILTER);
          setActiveTab('active');
        } else {
          setDateField(linkedSeries ? 'serie' : preferences.orders_date_basis);
          setActiveTab(initialOrdersTab(false));
          setDateRange(defaultDateRange(timeZone));
        }
        setPage(0);
        setPreferenceSaveFailed(false);
      })
      .catch(() => {
        if (!active) return;
        setDefaultDateField('created');
        if (paymentAttentionScope) {
          setDateField(paymentAttentionScope.dateField);
          setDateRange({
            from: new Date(`${paymentAttentionScope.from}T00:00:00`),
            to: new Date(`${paymentAttentionScope.to}T23:59:59.999`),
            seriesKey: paymentAttentionScope.seriesKey, serviceDay: paymentAttentionScope.serviceDay,
          });
          setPaymentFilter(PAYMENT_ATTENTION_FILTER);
          setActiveTab('active');
        } else {
          setDateField(linkedSeries ? 'serie' : 'created');
          setActiveTab(initialOrdersTab(false));
          setDateRange(defaultDateRange(timeZone));
        }
        setPage(0);
        setPreferenceSaveFailed(true);
      })
      .finally(() => {
        if (active) setFiltersReady(true);
      });
    return () => { active = false; };
  }, [rid, paymentAttentionScope, linkedSeries, timeZone]);

  useEffect(() => {
    if (!filtersReady || !dateLinkActive || !linkedSeries || paymentAttentionScope) return;
    const lot = serieList.find(item => item.key === linkedSeries.key);
    if (lot) {
      const day = linkedSeries.day;
      setDateRange(rangeForSeries(lot, lot.days.some(entry => entry.date === day) || lot.committed_days?.includes(day ?? '') ? day : undefined));
    } else if (seriesStatus === 'ready') {
      setDateRange({ ...defaultDateRange(timeZone), seriesKey: linkedSeries.key });
    }
  }, [filtersReady, dateLinkActive, linkedSeries, paymentAttentionScope, serieList, seriesStatus, timeZone]);

  // Which columns the table shows, and in what order. Shared by every staff
  // account of this restaurant; editing it is a settings change.
  const columns = useOrdersTableConfig(rid, tableConfig, hasAnyPermission('settings.edit'));

  // Maps custom checkout-field ids → their human label so order custom_fields
  // (e.g. { code_immeuble: "A12" }) render as "Code Immeuble", not the raw id.
  const [customFieldLabels, setCustomFieldLabels] = useState<Record<string, string>>({});
  const [checkoutConfig, setCheckoutConfig] = useState<CheckoutConfig | null>(null);
  useEffect(() => {
    if (!rid) return;
    getWebsiteConfig(rid)
      .then((cfg) => {
        setCustomFieldLabels(buildCustomFieldLabels(cfg.checkout_config));
        setCheckoutConfig(cfg.checkout_config ?? null);
      })
      .catch(() => {});
  }, [rid]);

  // Online-ordering pause — same kill switch as Settings → Commandes &
  // disponibilité, surfaced here so staff can pause mid-service without leaving
  // the order board.
  const [paused, setPaused] = useState(false);
  // Cash is not offered at all on an online-payment-only restaurant, in the
  // staff dialogs as much as on the guest checkout.
  const [allowCash, setAllowCash] = useState(true);
  const [pauseSaving, setPauseSaving] = useState(false);
  const [pauseConfirmationOpen, setPauseConfirmationOpen] = useState(false);
  useEffect(() => {
    if (!rid) return;
    getRestaurantSettings(rid)
      .then((s) => {
        setPaused(s.orders_paused ?? false);
        setAllowCash(!(s.online_payment_only ?? false));
      })
      .catch(() => {});
  }, [rid]);

  const togglePause = async (next: boolean) => {
    setPauseSaving(true);
    setPaused(next); // optimistic
    try {
      await updateRestaurantSettings(rid, {
        orders_paused: next,
        orders_paused_until: '',
        rush_mode: false,
      });
    } catch {
      setPaused(!next); // revert on failure
    } finally {
      setPauseSaving(false);
    }
  };

  useEffect(() => { setSoundOn(isSoundEnabled()); }, [isSoundEnabled]);

  // Search as staff type, with enough delay to avoid sending a request per
  // keystroke. Enter still submits immediately below.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = search.trim();
      if (searchSubmitted !== next) {
        setPage(0);
        setSearchSubmitted(next);
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [search, searchSubmitted]);

  // ─── Fetch ────────────────────────────────────────────────────────

  const fetchOrders = useCallback(async (showLoading = true) => {
    if (!filtersReady || (dateField === 'serie' && !dateRange.seriesKey && !(dateLinkActive && paymentAttentionScope))) return;
    const request = ordersRequest.current.begin(rid);
    if (showLoading) setLoading(true);
    setLoadFailed(false);
    const tab = TABS.find((t) => t.key === activeTab)!;
    const params: ListOrdersParams = {
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
      sort_by: 'created_at',
      sort_dir: paymentFilter === PAYMENT_ATTENTION_FILTER ? 'asc' : 'desc',
    };
    const livePaymentLink = dateLinkActive && paymentAttentionScope?.live;
    if (!livePaymentLink && (dateField !== 'serie' || !dateRange.seriesKey || dateRange.serviceDay)) {
      params.from = isoDate(dateRange.from);
      params.to = isoDate(dateRange.to);
    }
    if (!livePaymentLink && dateField !== 'created') params.date_field = dateField;
    if (dateField === 'serie') params.series_key = dateRange.seriesKey;
    if (tab.statuses) params.status = tab.statuses;
    else if (tab.active) params.active = true;
    // Dashboard payment attention also includes preorders before acceptance.
    if (activeTab === 'active' && paymentFilter === PAYMENT_ATTENTION_FILTER) {
      params.status = `scheduled,${tab.statuses}`;
    }
    if (tab.isScheduled) params.is_scheduled = true;
    if (searchSubmitted) params.q = searchSubmitted;
    if (typeFilter) params.type = typeFilter;
    if (paymentFilter) params.payment_status = paymentFilter;

    try {
      const result = await listOrders(rid, params);
      if (!ordersRequest.current.isCurrent(request)) return;
      setOrders(result.orders);
      setTotal(result.total);
      setLastUpdated(new Date());
    } catch {
      if (!ordersRequest.current.isCurrent(request)) return;
      setOrders([]);
      setTotal(0);
      setLoadFailed(true);
      setDirectOrder(previous => previous ? { ...previous, ...(previous.lifecycle !== undefined ? { lifecycle: null } : {}), ...(previous.lifecycle_v2 !== undefined ? { lifecycle_v2: null } : {}) } : previous);
    } finally {
      if (ordersRequest.current.isCurrent(request)) setLoading(false);
    }
  }, [rid, activeTab, searchSubmitted, typeFilter, paymentFilter, dateRange, dateField, page, setOrders, filtersReady, paymentAttentionScope, dateLinkActive]);

  useEffect(() => {
    const guard = ordersRequest.current;
    void fetchOrders();
    return () => guard.invalidate();
  }, [fetchOrders, correctionRefreshKey]);

  // ─── WebSocket ────────────────────────────────────────────────────

  useEffect(() => {
    if (!lastEvent || lastEvent === prevEvent.current) return;
    prevEvent.current = lastEvent;

    const { type, payload } = lastEvent;
    if(type==='production.plan.updated'){void fetchOrders();setDetailRefreshKey(k=>k+1);return;}
    if (!type.startsWith('order.') && type !== 'payment.completed') return;

    const wsOrder = payload as unknown as Order;
    if (!wsOrder?.id || wsOrder.restaurant_id != null && wsOrder.restaurant_id !== rid) return;
    if (isProcessing(wsOrder.id)) return;

    // balance_due is computed and omitted by the server once it returns to
    // zero. Materialize the missing field so a successful supplement clears a
    // stale "Partially paid" badge instead of preserving it through the merge.
    const liveOrder: Order = { ...wsOrder, balance_due: wsOrder.balance_due };

    if (detailId === wsOrder.id) {
      setDirectOrder((current) => current ? {
        ...current, ...liveOrder,
        // Legacy WS has no projection. Invalidate until the scoped HTTP read.
        lifecycle: current.lifecycle !== undefined ? null : undefined,
        lifecycle_v2: current.lifecycle_v2 !== undefined ? null : undefined,
      } : liveOrder);
      setDetailRefreshKey(key => key + 1);
    }

    // Owner deleted an order elsewhere — drop it from the list and close the
    // detail if it was open. Handled before the upsert below so it isn't re-added.
    if (type === 'order.deleted') {
      setOrders((prev) => prev.filter((o) => o.id !== wsOrder.id));
      if (detailId === wsOrder.id) closeOrderDetail();
      return;
    }

    if (type === 'order.created') {
      playSound();
      notify(t('newOrder'), {
        body: `${t('orderNumber').replace('{id}', String(wsOrder.id))} · ${localizeOrderType(wsOrder.order_type, t)}`,
        tag: `order-${wsOrder.id}`,
      });
    }

    // The API applies search, dates, statuses and pagination together. A live
    // order must pass the same filters before it can enter the visible list.
    void fetchOrders(false);
  }, [lastEvent, isProcessing, playSound, notify, t, fetchOrders, setOrders, detailId, closeOrderDetail, rid]);

  // ─── Actions ──────────────────────────────────────────────────────

  const runAction = async (orderId: number, action: () => Promise<void | Order>, optimisticStatus?: OrderStatus) => {
    setActionLoading(orderId);
    addProcessingGuard(orderId);
    if (optimisticStatus) {
      setOrders((prev) => prev.map((o) => o.id === orderId ? { ...o, status: optimisticStatus } : o));
      setDirectOrder((prev) => prev?.id === orderId ? { ...prev, status: optimisticStatus } : prev);
    }
    try {
      await action();
    } catch {
      // The authoritative refresh below restores the row after a failed
      // optimistic transition.
    } finally {
      removeProcessingGuard(orderId);
      await fetchOrders(false);
      if (detailId === orderId) setDetailRefreshKey(key => key + 1);
      setActionLoading(null);
    }
  };

  const handleAccept = async (orderId: number): Promise<AcceptOrderResult | undefined> => {
    setActionLoading(orderId);
    addProcessingGuard(orderId);
    setOrders((prev) => prev.map((o) => (o.id === orderId ? { ...o, status: 'accepted' } : o)));
    setDirectOrder((prev) => prev?.id === orderId ? { ...prev, status: 'accepted' } : prev);
    try {
      const result = await acceptOrder(rid, orderId);
      // The configured one-click flow may have skipped straight to in_kitchen
      // and pinned production. Apply the authoritative response immediately;
      // the WebSocket broadcast remains the cross-screen sync mechanism.
      setOrders((prev) => prev.map((o) => (o.id === orderId ? { ...o, ...result.order } : o)));
      setDirectOrder((prev) => prev?.id === orderId ? { ...prev, ...result.order } : prev);
      return result;
    } catch {
      return undefined;
    } finally {
      removeProcessingGuard(orderId);
      await fetchOrders(false);
      setActionLoading(null);
    }
  };
  // Cancellation now requires a reason, collected in CancelOrderDialog.
  const handleReject = (orderId: number) => setCancelOrderId(orderId);
  const handleCancelConfirm = (reasonCode: string, note: string) => {
    if (cancelOrderId == null) return;
    return runAction(cancelOrderId, () => rejectOrder(rid, cancelOrderId, reasonCode, note));
  };
  // Manual status correction (owner/manager) — target status chosen in
  // OverrideStatusDialog. Silent for the customer; server audit-logs it.
  const handleOverrideConfirm = async (order: Order, status: OrderStatus, note: string) => {
    addProcessingGuard(order.id);
    try {
      await overrideOrderStatus(order.restaurant_id, order.id, status, note);
    } finally {
      removeProcessingGuard(order.id);
      setCorrectionRefreshKey(key => key + 1);
    }
  };
  // Manual payment correction (owner/manager, cash/manual orders only) — target
  // payment status chosen in OverridePaymentDialog. Silent for the customer;
  // server audit-logs it and rejects provider-settled orders. Applies the
  // returned order directly (runAction's optimistic path only tracks `status`).
  const handleCorrectPayment = (orderId: number) => setPaymentOverrideId(orderId);
  const handleCorrectPaymentConfirm = async (paymentStatus: PaymentStatus, note: string) => {
    if (paymentOverrideId == null) return;
    const id = paymentOverrideId;
    setActionLoading(id);
    addProcessingGuard(id);
    setOrders((prev) => prev.map((o) => (o.id === id ? { ...o, payment_status: paymentStatus } : o)));
    try {
      const updated = await overrideOrderPaymentStatus(rid, id, paymentStatus, note);
      setOrders((prev) => prev.map((o) => (o.id === id ? { ...o, ...updated } : o)));
      setDirectOrder((prev) => prev?.id === id ? { ...prev, ...updated } : prev);
    } catch {
      await fetchOrders();
    } finally {
      setActionLoading(null);
      removeProcessingGuard(id);
    }
  };
  // Correct HOW a settled order was paid (owner/manager, manual settlements
  // only). Distinct from the status correction above: nothing about whether the
  // order is paid changes, only the record of the method, plus an optional
  // reference for a card charged outside Foody. Server audit-logs it.
  const handleCorrectPaymentMethod = (orderId: number) => setPaymentMethodOrderId(orderId);
  const handleCorrectPaymentMethodConfirm = async (
    method: ManualPaymentMethod,
    reference: string,
    note: string,
  ) => {
    if (paymentMethodOrderId == null) return;
    const id = paymentMethodOrderId;
    setActionLoading(id);
    addProcessingGuard(id);
    try {
      const updated = await correctOrderPaymentMethod(rid, id, method, reference, note);
      setOrders((prev) => prev.map((o) => (o.id === id ? { ...o, ...updated } : o)));
      setDirectOrder((prev) => prev?.id === id ? { ...prev, ...updated } : prev);
    } catch {
      await fetchOrders();
    } finally {
      setActionLoading(null);
      removeProcessingGuard(id);
    }
  };
  // "Ajouter au plan de production" toggle from the order overflow menu. Pins
  // (force=true) or unpins the order onto the production sheet, overriding the
  // scheduled/paid gates. Optimistic; refetches on failure to resync.
  // Pinning a CANCELLED order restores it server-side, so the optimistic patch
  // (force_production only) is not the whole change: merge the order the server
  // sends back, which carries the new status and the cleared cancellation
  // reason. Without it the drawer keeps showing "Annulée" until a refetch.
  const handleToggleForceProduction = async (orderId: number, force: boolean) => {
    setOrders((prev) => prev.map((o) => (o.id === orderId ? { ...o, force_production: force } : o)));
    try {
      const updated = await setOrderForceProduction(rid, orderId, force);
      if (updated) {
        setOrders((prev) => prev.map((o) => (o.id === orderId ? { ...o, ...updated } : o)));
        setDirectOrder((prev) => prev?.id === orderId ? { ...prev, ...updated } : prev);
      }
    } catch {
      await fetchOrders();
    }
  };
  const handleReactivate = async (orderId: number) => {
    setActionLoading(orderId);
    addProcessingGuard(orderId);
    try {
      const result = await reactivateOrder(rid, orderId);
      setOrders((prev) => prev.map((o) => (o.id === orderId ? { ...o, ...result.order } : o)));
      setDirectOrder((prev) => prev?.id === orderId ? { ...prev, ...result.order } : prev);
      if (result.payment_url) {
        try {
          await navigator.clipboard.writeText(result.payment_url);
          alert(t('orderReactivatedSumitLinkCopied'));
        } catch {
          window.prompt(t('newPaymentLink'), result.payment_url);
        }
      } else if (result.payment_link_error) {
        alert(t('orderReactivatedLinkError'));
      }
    } catch {
      alert(t('orderReactivationFailed'));
      await fetchOrders();
    } finally {
      removeProcessingGuard(orderId);
      setActionLoading(null);
    }
  };
  // Correct a misspelled customer name / delivery address from the order screen.
  // The name is canonical (keyed by phone), so refetch afterwards to pick up the
  // correction on the customer's other orders in the list too, not just this one.
  const handleEditCustomerConfirm = async (input: OrderCustomerDetailsInput) => {
    if (editCustomerId == null) return;
    const id = editCustomerId;
    const updated = await updateOrderCustomerDetails(rid, id, input);
    setOrders((prev) => prev.map((o) => (o.id === id ? { ...o, ...updated } : o)));
    setDirectOrder((prev) => prev?.id === id ? { ...prev, ...updated } : prev);
    await fetchOrders();
  };
  // Hard delete — permanently removes the order. Owner/admin only (also enforced
  // server-side). Guarded by an explicit, irreversible-action warning.
  const handleDelete = async (orderId: number) => {
    setActionLoading(orderId);
    addProcessingGuard(orderId);
    try {
      await deleteOrder(rid, orderId);
      setOrders((prev) => prev.filter((o) => o.id !== orderId));
      if (detailId === orderId) closeOrderDetail();
    } catch {
      alert(t('deleteOrderFailed'));
      await fetchOrders();
    } finally {
      setActionLoading(null);
      removeProcessingGuard(orderId);
    }
  };
  const handleSendToKitchen = (orderId: number) =>
    runAction(orderId, () => updateOrderStatus(rid, orderId, 'in_kitchen').then(() => {}), 'in_kitchen');
  // Delivery orders must land in `ready_for_delivery` so they enter the
  // dispatch pipeline (the Deliveries page filters on that status). Dine-in and
  // pickup use the generic `ready`.
  const handleMarkReady = (orderId: number) => {
    const selected = orders.find((o) => o.id === orderId)
      ?? (directOrder?.id === orderId ? directOrder : null);
    const isDelivery = selected?.order_type === 'delivery';
    return isDelivery
      ? runAction(orderId, () => markOrderReadyForDelivery(rid, orderId).then(() => {}), 'ready_for_delivery')
      : runAction(orderId, () => updateOrderStatus(rid, orderId, 'ready').then(() => {}), 'ready');
  };
  const handleMarkServed = (orderId: number) =>
    runAction(orderId, () => updateOrderStatus(rid, orderId, 'served').then(() => {}), 'served');
  const handleOutForDelivery = (orderId: number) =>
    runAction(orderId, () => markOrderOutForDelivery(rid, orderId).then(() => {}), 'out_for_delivery');
  const handleMarkDelivered = (orderId: number) =>
    runAction(orderId, () => markOrderDelivered(rid, orderId).then(() => {}), 'delivered');

  // ─── Payment / Close ─────────────────────────────────────────────
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [weightsOpen, setWeightsOpen] = useState(false);
  const [cancelOrderId, setCancelOrderId] = useState<number | null>(null);
  const [paymentOverrideId, setPaymentOverrideId] = useState<number | null>(null);
  const [paymentMethodOrderId, setPaymentMethodOrderId] = useState<number | null>(null);
  const [editCustomerId, setEditCustomerId] = useState<number | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [editingOrder,setEditingOrder]=useState<Order|null>(null);
  useEffect(()=>{setEditingOrder(null);setEditOpen(false);},[rid]);

  const handleTakePayment = (method: PaymentMethod, reference?: string, amount?: number) => {
    if (!detailOrder) return Promise.resolve();
    const orderId = detailOrder.id;
    const due = manualCollectionAmount(detailOrder, currencyCode);
    if (due === undefined || due <= 0 || !lifecycleCollectionAllowed(detailOrder)) return Promise.resolve();
    const nextPaymentStatus: PaymentStatus = amount != null && amount < due - 0.01
      ? 'partially_paid'
      : 'paid';
    setActionLoading(orderId);
    addProcessingGuard(orderId);
    // Optimistic
    setOrders((prev) => prev.map((o) =>
      o.id === orderId ? { ...o, payment_status: nextPaymentStatus } : o,
    ));
    setDirectOrder((prev) => prev?.id === orderId
      ? { ...prev, payment_status: nextPaymentStatus }
      : prev);
    return updateOrderPaymentStatus(rid, orderId, 'paid', method, reference, amount)
      .then((updated) => {
        setOrders((prev) => prev.map((o) =>
          o.id === orderId ? { ...o, ...updated } : o,
        ));
        setDirectOrder((prev) => prev?.id === orderId ? { ...prev, ...updated } : prev);
      })
      .catch(async () => { await fetchOrders(); })
      .finally(async () => {
        removeProcessingGuard(orderId);
        await fetchOrders(false);
        setActionLoading(null);
      });
  };

  const handleCloseOrder = (orderId: number, orderType: string) => {
    runAction(orderId, async () => {
      if (orderType === 'delivery') {
        await markOrderDelivered(rid, orderId);
      } else {
        // mark-served works from in_kitchen and ready (server validation).
        // mark-received only works from ready, so prefer mark-served here.
        await markOrderServed(rid, orderId);
      }
    });
    closeOrderDetail();
  };
  const pendingHandoffKind = pendingClose ? orderHandoffKind(pendingClose.type) : 'service';
  const handoffLabel = pendingHandoffKind === 'delivery' ? t('confirmOrderDelivery')
    : pendingHandoffKind === 'pickup' ? t('confirmOrderPickup') : t('confirmOrderService');
  const handoffDescription = pendingHandoffKind === 'delivery' ? t('confirmOrderDeliveryDesc')
    : pendingHandoffKind === 'pickup' ? t('confirmOrderPickupDesc') : t('confirmOrderServiceDesc');

  // ─── Tab / search ─────────────────────────────────────────────────

  const switchTab = (key: string) => {
    setActiveTab(key);
    setPage(0);
    closeOrderDetail();
  };

  const totalPages = Math.ceil(total / PAGE_SIZE);
  const today = isoDate(restaurantCalendarDay(timeZone));
  const hasDateFilter =
    dateField !== defaultDateField || isoDate(dateRange.from) !== today || isoDate(dateRange.to) !== today;
  const activeFilterCount = [!!typeFilter, !!paymentFilter, hasDateFilter].filter(Boolean).length;
  const activeQueueKey = OPERATIONS_QUEUES.some((queue) => queue.key === activeTab)
    ? activeTab as OperationsQueueKey
    : null;

  const resetFilters = () => {
    setSearch('');
    setSearchSubmitted('');
    setTypeFilter('');
    setPaymentFilter('');
    setDateLinkActive(false);
    setDateRange(defaultDateRange(timeZone));
    setDateField(defaultDateField);
    setPage(0);
    router.replace(ordersListPath(rid), { scroll: false });
  };

  const changeDateField = useCallback((nextBasis: DateBasis) => {
    setDateField(nextBasis);
    setDateLinkActive(false);
    setPage(0);
    closeOrderDetail();
  }, [closeOrderDetail]);

  const saveDateBasis = async (nextBasis: DateBasis | null) => {
    const preferences = await updateDisplayPreferences(rid, nextBasis
      ? { orders_date_basis: nextBasis }
      : { reset_orders_date_basis: true });
    setDefaultDateField(preferences.orders_date_basis);
    if (preferences.orders_date_basis !== dateField) setDateRange(defaultDateRange(timeZone));
    changeDateField(preferences.orders_date_basis);
    setPreferenceSaveFailed(false);
  };

  const typeOptions = [{ value: '', label: t('all') }, { value: 'dine_in', label: t('dineIn') }, { value: 'pickup', label: t('pickup') }, { value: 'delivery', label: t('delivery') }];
  const paymentOptions = [{ value: PAYMENT_ATTENTION_FILTER, label: t('ordersPaymentsToProcess') }, { value: 'paid', label: t('paid') }, { value: 'partially_paid', label: t('partiallyPaid') }, { value: 'pending', label: t('pending') }, { value: 'unpaid', label: t('unpaid') }, { value: 'refunded', label: t('refunded') }];
  // ─── Render ───────────────────────────────────────────────────────

  return (
    <div className={`${styles.workspace} min-h-[calc(100dvh-var(--topbar-total-h)-64px)]`}>
      <div className="min-w-0">
        <header className={styles.header}>
          <h1>{t('allOrders')}</h1>
          <div className={styles.commands}>
            <ActionsDropdown actions={[
              { label: t('refresh'), onClick: () => void fetchOrders() },
              { label: t(soundOn ? 'muteSound' : 'unmuteSound'), onClick: () => setSoundOn(toggleSound()) },
              ...(canManage ? [{ label: t(paused ? 'resumeOrders' : 'pauseOrders'), disabled: pauseSaving, onClick: () => { if (paused) void togglePause(false); else setPauseConfirmationOpen(true); } }] : []),
              { label: t('ordersResetFilters'), onClick: resetFilters },
            ]} />
            {canManage && <Button asChild><Link href={`/${rid}/orders/new`}>{t('newOrder')}</Link></Button>}
          </div>
        </header>
        <div className={styles.tabs} role="tablist" aria-label={t('listState')}>
          {TABS.filter(tab => ['all', 'active', 'scheduled', 'completed', 'canceled'].includes(tab.key)).map(tab => (
            <button key={tab.key} type="button" role="tab" id={`orders-tab-${tab.key}`}
              aria-controls="orders-results"
              aria-selected={activeTab === tab.key || (tab.key === 'active' && ['review', 'kitchen', 'ready', 'delivery'].includes(activeTab))}
              tabIndex={activeTab === tab.key || (tab.key === 'active' && ['review', 'kitchen', 'ready', 'delivery'].includes(activeTab)) ? 0 : -1}
              onClick={() => switchTab(tab.key)}
              onKeyDown={event => {
                const tabs = Array.from(event.currentTarget.parentElement!.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
                const index = tabs.indexOf(event.currentTarget);
                const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
                  : event.key === 'ArrowRight' ? (index + (direction === 'rtl' ? -1 : 1) + tabs.length) % tabs.length
                  : event.key === 'ArrowLeft' ? (index + (direction === 'rtl' ? 1 : -1) + tabs.length) % tabs.length : null;
                if (next !== null) { event.preventDefault(); tabs[next].focus(); tabs[next].click(); }
              }}>
              {t(tab.labelKey)}
            </button>
          ))}
        </div>
        <section data-list-toolbar aria-label={t('listTools')} className={styles.filters}>
          <form className={styles.search} onSubmit={event => { event.preventDefault(); setSearchSubmitted(search.trim()); setPage(0); }}>
            <div className="list-search">
              <SearchIcon aria-hidden className="pointer-events-none absolute start-5 top-1/2 size-5 -translate-y-1/2" />
              <input type="search" dir="auto" className="list-search-input" aria-label={t('search')} placeholder={t('search')} value={search} onChange={event => setSearch(event.target.value)} />
            </div>
            <Button type="submit" variant="ghost" className={styles.searchButton}>{t('search')}</Button>
          </form>
          <DateRangePicker value={dateRange} onChange={range => { setDateLinkActive(false); setDateRange(range); setPage(0); }}
            triggerContent={dateLinkActive && paymentAttentionScope?.live ? t('ordersPaymentsToProcess') : undefined}
            triggerClassName={`list-filter-button ${styles.dateFilter}`}
            weekStartDay={weekStartDay} workdays={workdays}
            restaurantId={rid} basis={dateField} onBasisChange={changeDateField} onSaveDefaultBasis={saveDateBasis} series={serieList}
            seriesStatus={seriesStatus} onSeriesUpdated={hasAnyPermission('settings.edit') ? reloadSeries : undefined} defaultToCurrentSerie={filtersReady && !dateLinkActive} />
          <ListChoiceFilter label={t('type')} options={typeOptions} value={typeFilter} onChange={value => { setTypeFilter(value); setPage(0); }} />
          <div className={styles.secondaryFilters}>
            <ListChoiceFilter label={t('paymentStatus')} options={[{ value: '', label: t('all') }, ...paymentOptions]} value={paymentFilter} onChange={value => { setPaymentFilter(value); setPage(0); }} />
            <button type="button" className={styles.clearFilters} onClick={resetFilters}>{t('clearAll')}</button>
          </div>
        </section>
        {wsStatus !== 'connected' && <p role="status" className="text-sm text-[var(--fg-muted)]">{t(wsStatus === 'connecting' ? 'connecting' : 'offline')}</p>}
        {dateField === 'serie' && (seriesStatus === 'error' || (linkedSeries && dateLinkActive && seriesStatus === 'ready' && !dateRange.seriesKey)) && <p role="alert" className="text-sm text-[var(--danger-600)]">{t('couldNotLoad')}</p>}
        {preferenceSaveFailed && <p role="status" className="text-sm text-[var(--warning-600)]">{t('displayPreferenceSaveFailed')}</p>}

        {paused && (
          <div
            className="flex items-center justify-between gap-[var(--s-3)] px-[var(--s-4)] py-[var(--s-3)] rounded-r-md"
            style={{
              background: 'color-mix(in oklab, var(--danger-500) 10%, transparent)',
              border: '1px solid color-mix(in oklab, var(--danger-500) 35%, var(--line))',
            }}
          >
            <div className="flex items-center gap-[var(--s-2)] min-w-0">
              <PauseIcon className="w-4 h-4 shrink-0" style={{ color: 'var(--danger-500)' }} />
              <span className="text-fs-sm font-medium" style={{ color: 'var(--danger-500)' }}>
                {t('ordersPausedBadge') || 'Commandes en pause'}
              </span>
              <span className="text-fs-xs text-[var(--fg-muted)] truncate">
                {t('ordersPausedBannerDesc') ||
                  'Les clients ne peuvent pas commander en ligne. Reprenez quand vous êtes prêt.'}
              </span>
            </div>
            {canManage && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => togglePause(false)}
                disabled={pauseSaving}
                className="shrink-0"
              >
                <PlayIcon /> {t('resumeOrders') || 'Reprendre'}
              </Button>
            )}
          </div>
        )}

        <div className={styles.listMeta} data-editing={editing || undefined}>
          <div className={styles.selectionSummary}>
            {editing ? <>
              {pageOrders.length > 0 && <span className={styles.mobileSelectPage}>{pageCheckbox}</span>}
              <span aria-live="polite" aria-atomic="true">
                {selectedCount > 0
                  ? t(selectedCount === 1 ? 'bulkSelectedOne' : 'wcOrderCount').replace('{count}', String(selectedCount))
                  : t(total === 1 ? 'bulkOrderOne' : 'bulkOrderCount').replace('{count}', String(total))}
              </span>
              {selectedCount > 0 && !loadFailed && !loading && (
                <div className={styles.selectionActions}>
                  {canOverride && <button ref={markButton} type="button" className={styles.toolbarLink} onClick={() => setStatusOrders(selectedOrders)}>{t('bulkMarkAs')}</button>}
                  <button type="button" className={styles.toolbarLink} onClick={() => setWhatsappOrders(selectedOrders)}>{t('wcSendMessage')}</button>
                </div>
              )}
            </> : <span>{lastUpdated && t('ordersUpdatedAt').replace('{time}', lastUpdated.toLocaleString(locale, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }))}</span>}
          </div>
          {canManage && (editing || pageOrders.length > 0 && !loadFailed && !loading) ? (
            <button ref={editButton} type="button" className={styles.editOrders} aria-pressed={editing} aria-controls="orders-results"
              onClick={() => { if (editing) resetSelection(); else setEditingScope(selectionScope); }}>
              {t(editing ? 'bulkFinishEditing' : 'bulkEditOrders')}
            </button>
          ) : <span>{t('total')}: {total}</span>}
        </div>
        <section id="orders-results" role="tabpanel" aria-labelledby={`orders-tab-${['review', 'kitchen', 'ready', 'delivery'].includes(activeTab) ? 'active' : activeTab}`}>
        {/* Table */}
        {loading ? (
          <OrdersTableSkeleton
            columns={columns.visible.length + (editing ? 2 : 1)}
            label={t('loading')}
          />
        ) : loadFailed ? (
          <div role="alert" className="rounded-r-lg border border-[var(--line)] p-6 text-center">
            <p>{t('loadFailed')}</p>
            <Button variant="secondary" className="mt-4" onClick={() => void fetchOrders()}>{t('retry')}</Button>
          </div>
        ) : orders.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-r-lg border border-dashed border-[var(--line-strong)] bg-[var(--surface)] px-6 py-16 text-center">
            <span className="mb-4 flex size-12 items-center justify-center rounded-full bg-[var(--surface-2)] text-[var(--fg-muted)]">
              <ClipboardListIcon className="size-5" />
            </span>
            <h2 className="text-fs-lg font-semibold text-fg-primary">
              {activeQueueKey && !searchSubmitted && activeFilterCount === 0
                ? t('ordersNoActiveTitle')
                : t('noMatchFound')}
            </h2>
            <p className="mt-1 max-w-md text-fs-sm text-fg-secondary">
              {activeQueueKey && !searchSubmitted && activeFilterCount === 0
                ? t('ordersNoActiveDesc')
                : t('ordersNoResultsDesc')}
            </p>
            {(searchSubmitted || activeFilterCount > 0) && (
              <Button variant="secondary" size="md" className="mt-5" onClick={resetFilters}>
                {t('ordersResetFilters')}
              </Button>
            )}
          </div>
        ) : (
          <>
            <DataTable
              className={`list-table operational-table orders-operational-table ${styles.table}`}
              data-density="compact"
            >
              <DataTableHead className="sticky top-0 z-[2]">
                {editing && <DataTableHeadCell className={styles.selectionCell}>{pageCheckbox}</DataTableHeadCell>}
                {columns.visible.map((col) => (
                  <DataTableHeadCell
                    key={col.key}
                    data-column={col.key}
                    align={col.align}
                    className="bg-[var(--surface)] px-3 py-3 normal-case tracking-normal"
                  >
                    <span className={col.key === 'payment' ? styles.paymentHeading : undefined}>{t(col.labelKey)}</span>
                  </DataTableHeadCell>
                ))}
                <DataTableHeadCell align="right" className="w-12 px-2 !py-1.5">{hasAnyPermission('settings.edit') && <OrderColumnPicker columns={columns} />}</DataTableHeadCell>
              </DataTableHead>
              <DataTableBody>
                {orders.map((order, index) => {
                  return (
                    <DataTableRow
                      key={order.id}
                      index={index}
                      striped={false}
                      tabIndex={editing ? -1 : 0}
                      aria-label={t(editing ? 'wcSelectOrder' : 'ordersOpenOrder').replace('{id}', String(order.id))}
                      onClick={() => {
                        if (!editing) openOrder(order.id);
                        else if (order.restaurant_id === rid) toggleSelection(order.id, !selectedIds.has(order.id));
                      }}
                      onKeyDown={(event) => {
                        if (editing || event.target !== event.currentTarget) return;
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          openOrder(order.id);
                        }
                      }}
                      className="group cursor-pointer outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--brand-500)]"
                    >
                      {editing && <DataTableCell data-mobile-select="" onClick={event => event.stopPropagation()} className={styles.selectionCell}>
                        <Checkbox className={styles.orderCheckbox} disabled={order.restaurant_id !== rid} aria-label={t('wcSelectOrder').replace('{id}', String(order.id))} checked={selectedIds.has(order.id)} onCheckedChange={checked => toggleSelection(order.id, checked === true)} />
                      </DataTableCell>}
                      {columns.visible.map((col) => (
                        <DataTableCell
                          key={col.key}
                          align={col.align}
                          className={`${col.cellClassName ?? ''} px-2 py-3`}
                          mobilePrimary={col.isMobilePrimary}
                          mobileLabel={col.isMobilePrimary ? undefined : t(col.labelKey)}
                          data-mobile-role={col.isMobilePrimary ? 'primary' : 'detail'}
                          data-mobile-column={col.key}
                        >
                          {col.render(order, t, money, locale)}
                        </DataTableCell>
                      ))}
                      <DataTableCell />
                    </DataTableRow>
                  );
                })}
              </DataTableBody>
            </DataTable>

            <ListPagination page={page + 1} totalPages={Math.max(1, totalPages)} pageSize={PAGE_SIZE} onPageChange={value => setPage(value - 1)} />
          </>
        )}
        </section>
      </div>
      {editing && canOverride && statusOrders && <BulkOrderStatusDialog
        restaurantId={rid} orders={statusOrders} onClose={() => {
          setStatusOrders(null);
          requestAnimationFrame(() => (markButton.current ?? editButton.current)?.focus({ preventScroll: true }));
        }}
        onApplied={() => void fetchOrders(false)}
      />}
      {editing && whatsappOrders && <OrderWhatsAppComposer key={rid} open onOpenChange={open => { if (!open) setWhatsappOrders(null); }} restaurantId={rid} orders={whatsappOrders} restaurantName={restaurantName} restaurantDefaultLocale={restaurantLocale} checkoutConfig={checkoutConfig} />}
      {/* Clicking a row opens the complete order directly. */}
      {detailId != null && detailLoadFailed && !detailOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[3px]" role="dialog" aria-modal="true">
          <div className="w-full max-w-md rounded-r-xl border border-[var(--line)] bg-[var(--surface)] p-6 text-center shadow-3">
            <h2 className="text-fs-lg font-semibold text-[var(--fg)]">
              {t('orderNumber').replace('{id}', String(detailId))}
            </h2>
            <p className="mt-2 text-fs-sm text-[var(--fg-muted)]">{t('noMatchFound')}</p>
            <Button variant="primary" size="md" className="mt-5" onClick={closeOrderDetail}>
              {t('backToOrders')}
            </Button>
          </div>
        </div>
      )}
      <OrderDetailModal
        order={detailOrder}
        canManage={canManage}
        canDelete={isOwner}
        canOverride={canOverride}
        isLoading={detailLoading || (detailOrder != null && actionLoading === detailOrder.id)}
        onClose={closeOrderDetail}
        onAccept={() => {
          if (!detailOrder) return;
          return handleAccept(detailOrder.id);
        }}
        onReject={() => detailOrder && handleReject(detailOrder.id)}
        onDelete={() => detailOrder && setPendingDelete(detailOrder.id)}
        onOverride={correctionOrder && !detailLoadFailed ? () => setOverrideOrderId(correctionOrder.id) : undefined}
        onCorrectPayment={() => detailOrder && handleCorrectPayment(detailOrder.id)}
        onCorrectPaymentMethod={() => detailOrder && handleCorrectPaymentMethod(detailOrder.id)}
        onReactivate={() => detailOrder && handleReactivate(detailOrder.id)}
        onSendToKitchen={() => detailOrder && handleSendToKitchen(detailOrder.id)}
        onMarkReady={() => detailOrder && handleMarkReady(detailOrder.id)}
        onMarkServed={() => detailOrder && handleMarkServed(detailOrder.id)}
        onOutForDelivery={() => detailOrder && handleOutForDelivery(detailOrder.id)}
        onMarkDelivered={() => detailOrder && handleMarkDelivered(detailOrder.id)}
        onRetry={() => setDetailRefreshKey(key => key + 1)}
        onTakePayment={() => setPaymentOpen(true)}
        onCloseOrder={() =>
          detailOrder && setPendingClose({ id: detailOrder.id, type: detailOrder.order_type })
        }
        onEdit={() => {setEditingOrder(detailOrder);setEditOpen(true);}}
        onConfirmWeights={() => setWeightsOpen(true)}
        onEditCustomer={() => detailOrder && setEditCustomerId(detailOrder.id)}
        onToggleForceProduction={() => detailOrder && handleToggleForceProduction(detailOrder.id, !detailOrder.force_production)}
        restaurantName={restaurantName}
        restaurantDefaultLocale={restaurantLocale}
        customFieldLabels={customFieldLabels}
        checkoutConfig={checkoutConfig}
      />

      {/* Edit order items */}
      <EditOrderDrawer
        open={editOpen}
        order={editingOrder}
        restaurantId={rid}
        onClose={() => setEditOpen(false)}
        onSaved={()=>{void fetchOrders();setDetailRefreshKey(k=>k+1);}}
      />

      {/* Take Payment dialog */}
      <TakePaymentDialog
        allowCash={allowCash}
        open={paymentOpen && !!detailOrder && manualCollectionAmount(detailOrder, currencyCode) !== undefined}
        onOpenChange={setPaymentOpen}
        totalAmount={detailOrder ? manualCollectionAmount(detailOrder, currencyCode) ?? 0 : 0}
        onConfirm={handleTakePayment}
        discountAmount={detailOrder?.discount_amount}
        discountLabel={detailOrder?.discount?.code}
      />

      {/* Confirm weights — by-weight orders on a card hold */}
      <ConfirmWeightsModal
        open={weightsOpen}
        onOpenChange={setWeightsOpen}
        order={detailOrder}
        onConfirmed={() => {
          setDetailRefreshKey((key) => key + 1);
          void fetchOrders();
        }}
      />

      <ConfirmDialog
        open={pauseConfirmationOpen}
        onOpenChange={setPauseConfirmationOpen}
        title={t('pauseOrders')}
        description={t('pauseOnlineOrdersDesc')}
        confirmLabel={t('pauseOrders')}
        cancelLabel={t('cancel')}
        danger
        onConfirm={() => {
          setPauseConfirmationOpen(false);
          void togglePause(true);
        }}
      />

      {/* Cancel order — reason required */}
      <ConfirmDialog
        open={pendingDelete != null}
        onOpenChange={(v) => { if (!v) setPendingDelete(null); }}
        title={t('deleteOrder')}
        description={t('deleteOrderWarning')}
        confirmLabel={t('deleteOrder')}
        cancelLabel={t('cancel')}
        danger
        onConfirm={() => {
          const id = pendingDelete;
          setPendingDelete(null);
          if (id != null) void handleDelete(id);
        }}
      />

      <ConfirmDialog
        open={pendingClose != null}
        onOpenChange={(v) => { if (!v) setPendingClose(null); }}
        title={handoffLabel}
        description={handoffDescription}
        confirmLabel={handoffLabel}
        cancelLabel={t('cancel')}
        onConfirm={() => {
          const p = pendingClose;
          setPendingClose(null);
          if (p) handleCloseOrder(p.id, p.type);
        }}
      />

      <CancelOrderDialog
        open={cancelOrderId !== null}
        onOpenChange={(v) => { if (!v) setCancelOrderId(null); }}
        onConfirm={handleCancelConfirm}
      />

      {/* Correct order status — owner/manager, silent for the customer */}
      {correctionOrder && overrideOrderId === correctionOrder.id && <OverrideStatusDialog
        key={`${rid}:${correctionOrder.id}`}
        order={correctionOrder}
        refreshing={detailLoading}
        refreshFailed={detailLoadFailed}
        onRefresh={() => setDetailRefreshKey(key => key + 1)}
        onClose={() => setOverrideOrderId(current => current === correctionOrder.id ? null : current)}
        onConfirm={(status, note) => handleOverrideConfirm(correctionOrder, status, note)}
      />}

      {/* Correct payment status — owner/manager, cash/manual orders, silent */}
      <OverridePaymentDialog
        open={paymentOverrideId !== null}
        currentPaymentStatus={orders.find((o) => o.id === paymentOverrideId)?.payment_status}
        onOpenChange={(v) => { if (!v) setPaymentOverrideId(null); }}
        onConfirm={handleCorrectPaymentConfirm}
      />

      {/* Correct HOW a settled order was paid — owner/manager, manual
          settlements, status untouched */}
      {(() => {
        const target = orders.find((o) => o.id === paymentMethodOrderId);
        return (
          <CorrectPaymentMethodDialog
            allowCash={allowCash}
            open={paymentMethodOrderId !== null}
            currentMethod={target ? settledPaymentMethod(target) : undefined}
            currentReference={target ? paymentReference(target) : undefined}
            onOpenChange={(v) => { if (!v) setPaymentMethodOrderId(null); }}
            onConfirm={handleCorrectPaymentMethodConfirm}
          />
        );
      })()}

      {/* Fix a misspelled customer name / delivery address */}
      <EditCustomerDialog
        restaurantId={rid}
        open={editCustomerId !== null}
        order={detailOrder?.id === editCustomerId ? detailOrder : orders.find((o) => o.id === editCustomerId) ?? null}
        onOpenChange={(v) => { if (!v) setEditCustomerId(null); }}
        onConfirm={handleEditCustomerConfirm}
      />
    </div>
  );
}

function OrdersTableSkeleton({
  columns,
  label,
}: {
  columns: number;
  label: string;
}) {
  return (
    <DataTable className={`list-table operational-table orders-operational-table ${styles.table}`} aria-busy="true" aria-label={label} data-density="compact">
      <DataTableHead>
        {Array.from({ length: columns }).map((_, index) => (
          <DataTableHeadCell key={index} className="px-3 py-2">
            <Skeleton className="h-3 w-16" />
          </DataTableHeadCell>
        ))}
      </DataTableHead>
      <DataTableBody>
        {Array.from({ length: 7 }).map((_, row) => (
          <DataTableRow key={row} striped={false}>
            {Array.from({ length: columns }).map((__, column) => (
              <DataTableCell key={column} className="px-3 py-2">
                <Skeleton className={`h-4 ${column === 1 ? 'w-32' : column === columns - 1 ? 'w-24' : 'w-16'}`} />
              </DataTableCell>
            ))}
          </DataTableRow>
        ))}
      </DataTableBody>
    </DataTable>
  );
}
