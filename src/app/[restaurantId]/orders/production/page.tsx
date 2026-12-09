'use client';

import { useContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import {
  SearchIcon,
  PrinterIcon,
  ShoppingCartIcon,
  ClipboardListIcon,
  Maximize2Icon,
  Minimize2Icon,
  LayoutListIcon,
  UsersIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  ChevronDownIcon,
} from 'lucide-react';
import { eventOrderCopy } from '@/lib/orders/event-order-copy';
import { useI18n } from '@/lib/i18n';
import { useWs } from '@/lib/ws-context';
import { usePermissions } from '@/lib/permissions-context';
import { useIsMobile } from '@/components/ui/use-mobile';
import { Kpi, PageHead } from '@/components/ds';
import ActionsDropdown from '@/components/common/ActionsDropdown';
import {
  fetchProductionSheet,
  fetchProductionDays,
  getBatchFulfillmentConfig,
  getSalesStock,
  listAllItems,
  type MenuItem,
  type SaleStockRow,
  ProductionSheetResponse,
  ProductionSheetOrder,
  ProductionDay,
} from '@/lib/api';
import { itemPortionGrams, fmtPortionGrams, makePortioner } from '@/lib/production';
import { useProductionColumnOrder } from '@/lib/production-column-order';
import { useProductionDone } from '@/lib/production-done';
import { useProductionDisplay, type ProductionDisplayMode } from '@/lib/production-display';
import {
  useProductionPortioning,
  portioningOptionValue,
  portioningFromOption,
} from '@/lib/production-portioning';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { DateStepper } from '@/components/production/DateStepper';
import { ProductionMatrix } from '@/components/production/ProductionMatrix';
import { ProductionMobile, ProductionStatus } from '@/components/production/ProductionMobile';
import { ProductionToPrepare } from '@/components/production/ProductionToPrepare';
import { ProductionShoppingList } from '@/components/production/ProductionShoppingList';
import { ItemAvailabilityPopover } from '@/components/menu/ItemAvailabilityPopover';
import { orderDetailPath } from '@/lib/orders/routes';
import { RestaurantTimezone } from '@/lib/restaurant-timezone-context';
import { isoDate, restaurantCalendarDay } from '@/lib/weeks';
import { validDispatchDay } from '@/lib/delivery-planning';

type ProductionTab = 'clients' | 'items' | 'status';

type ProductionStock = {
  restaurantId: number;
  seriesKey: string;
  rows: Map<number, SaleStockRow> | null;
};

const productionTabs = [
  { id: 'clients', label: 'productionViewClients' },
  { id: 'items', label: 'productionViewItems' },
  { id: 'status', label: 'productionViewStatus' },
] as const;

export default function ProductionPage() {
  const params = useParams<{ restaurantId: string }>();
  const restaurantId = Number(params.restaurantId);
  const query = useSearchParams();
  const requestedDate = validDispatchDay(query.get('date'));
  const requestedSeries = validDispatchDay(query.get('series_key'));
  const timeZone = useContext(RestaurantTimezone);
  const router = useRouter();
  const { t, locale } = useI18n();
  const ec = eventOrderCopy[locale];
  const {lastEvent}=useWs();
  const [refreshKey,setRefreshKey]=useState(0);
  const [loadFailed,setLoadFailed]=useState(false);
  const isMobile = useIsMobile();

  const [days, setDays] = useState<ProductionDay[]>([]);
  const [date, setDate] = useState<string>('');
  const seriesKey = date === requestedDate ? requestedSeries ?? undefined : undefined;
  const [loadedSheet, setLoadedSheet] = useState<{ restaurantId: number; sheet: ProductionSheetResponse }>();
  const sheet = loadedSheet?.restaurantId === restaurantId && loadedSheet.sheet.date === date
    ? loadedSheet.sheet
    : null;
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<'production' | 'courses'>('production');
  const [selectedTab, setSelectedTab] = useState<{ restaurantId: number; tab: ProductionTab }>();
  const productionTab = selectedTab?.restaurantId === restaurantId ? selectedTab.tab : 'clients';
  const tabStorageKey = `foody.production.tab.${restaurantId}`;
  const [fullscreen, setFullscreen] = useState(false);
  const [splitMode, setSplitMode] = useState<'none' | 'category' | 'customer' | 'carte'>('carte');
  const [loadedCatalog, setLoadedCatalog] = useState<{ restaurantId: number; items: MenuItem[] | null }>();
  const catalog = loadedCatalog?.restaurantId === restaurantId ? loadedCatalog : undefined;
  // Portions (grams) vs units (container counts) display for weighed columns:
  // page-wide default + per-article overrides, persisted per restaurant.
  const display = useProductionDisplay(restaurantId);
  const fsRef = useRef<HTMLDivElement>(null);
  // Only managers/owners may rearrange the shared layout (server enforces
  // SettingsEdit); everyone can still tick orders done.
  const { hasPermission } = usePermissions();
  const canEditLayout = hasPermission('settings.edit');
  const canEditAvailability = hasPermission('menu.view') && hasPermission('menu.edit');
  const [loadedStock, setLoadedStock] = useState<ProductionStock>();
  const [stockReload, setStockReload] = useState(0);
  const stockRequest = useRef(0);
  const stockSeriesKey = sheet?.stock_series_key;
  const showStock = canEditAvailability && view === 'production' && productionTab !== 'status' && !!sheet?.items.length && !loadFailed;
  const stock = loadedStock?.restaurantId === restaurantId && loadedStock.seriesKey === stockSeriesKey
    ? loadedStock
    : undefined;
  // Restaurant-wide column layout (category + item order), shared across all
  // staff/devices — seeded from the layout the server returns with the sheet.
  const { applyOrder, setCategoryOrder, setItemOrder, reset: resetColumns, hasCustomOrder } =
    useProductionColumnOrder(restaurantId, sheet?.column_order);
  // Restaurant-wide container rule (ordered pots vs fewest boxes), seeded from
  // the rule the server returns with the sheet. Anyone may try another one for
  // their session; only managers/owners can save it as the default.
  const portioning = useProductionPortioning(restaurantId, sheet?.portioning);

  // Shared "done" set for the active restaurant + day, synced live across
  // tablets — seeded from the sheet's per-order prepared flags.
  const { doneIds, toggle: toggleDone } = useProductionDone(restaurantId, sheet?.orders);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(tabStorageKey);
      const tab = productionTabs.find(option => option.id === saved)?.id ?? 'clients';
      setSelectedTab({ restaurantId, tab });
    } catch {
      // The tab remains usable when browser storage is unavailable.
    }
  }, [restaurantId, tabStorageKey]);

  function selectProductionTab(tab: ProductionTab) {
    setSelectedTab({ restaurantId, tab });
    try {
      window.localStorage.setItem(tabStorageKey, tab);
    } catch {
      // The tab remains usable when browser storage is unavailable.
    }
  }

  // Load available days, default to the next upcoming day (or the last one).
  useEffect(() => {
    let stopped=false;
    fetchProductionDays(restaurantId).then((d) => {
      if(stopped)return;
      setDays(d);
      const today = isoDate(restaurantCalendarDay(timeZone));
      const upcoming = d.find(x => x.date >= today) ?? d[d.length - 1];
      setDate(requestedDate ?? upcoming?.date ?? today);
    }).catch(()=>{if(!stopped)setLoadFailed(true);});
    return()=>{stopped=true;};
  }, [restaurantId, requestedDate, timeZone]);

  // The library supplies current item details and available portion sizes.
  useEffect(() => {
    let stopped = false;
    listAllItems(restaurantId)
      .then((items) => {
        if (!stopped) setLoadedCatalog({ restaurantId, items });
      })
      .catch(() => {
        if (!stopped) setLoadedCatalog({ restaurantId, items: null });
      });
    return () => { stopped = true; };
  }, [restaurantId]);

  // The catalog carries restaurant-wide item data. Use the selected series'
  // stock for every badge, sharing the read across the plan's item surfaces.
  useEffect(() => {
    if (!showStock || stockSeriesKey === undefined) return;
    let stopped = false;
    const request = ++stockRequest.current;
    const scope = { restaurantId, seriesKey: stockSeriesKey };
    Promise.all([getSalesStock(restaurantId, stockSeriesKey), getBatchFulfillmentConfig(restaurantId)])
      .then(([overview, config]) => {
        if (stopped || stockRequest.current !== request) return;
        if ((config.enabled ? overview.series_key : '') !== stockSeriesKey) {
          throw new Error('Stock series differs from the production plan');
        }
        setLoadedStock({ ...scope, rows: new Map(overview.rows.map(row => [row.item.id, row])) });
      })
      .catch(() => {
        if (!stopped && stockRequest.current === request) setLoadedStock({ ...scope, rows: null });
      });
    return () => { stopped = true; };
  }, [restaurantId, showStock, stockSeriesKey, stockReload]);

  const refreshPlan = useCallback(() => {
    setRefreshKey(key => key + 1);
    setStockReload(key => key + 1);
  }, []);

  useEffect(()=>{if(lastEvent&&(lastEvent.type==='production.plan.updated'||lastEvent.type.startsWith('order.')||lastEvent.type==='payment.completed'))setRefreshKey(k=>k+1);},[lastEvent]);
  useEffect(() => {
    window.addEventListener('focus', refreshPlan);
    return () => window.removeEventListener('focus', refreshPlan);
  }, [refreshPlan]);

  // Refresh rows and day counts together without resetting the selected handover day.
  useEffect(() => {
    if (!date) return;
    let stopped=false;
    setLoading(true);setLoadFailed(false);
    Promise.all([fetchProductionSheet(restaurantId, date, seriesKey),fetchProductionDays(restaurantId)])
      .then(([value,available])=>{if(!stopped){setLoadedSheet({ restaurantId, sheet: value });setDays(available);}})
      .catch(()=>{if(!stopped)setLoadFailed(true);})
      .finally(()=>{if(!stopped)setLoading(false);});
    return()=>{stopped=true;};
  },[restaurantId, date, seriesKey, refreshKey]);

  // Keep state in sync when the user leaves native full-screen via Esc.
  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement) setFullscreen(false);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Always show all orders; client search just narrows the visible rows.
  const filteredSheet = useMemo<ProductionSheetResponse | null>(() => {
    if (!sheet) return null;
    let orders = sheet.orders;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      orders = orders.filter((o) => o.customer_name.toLowerCase().includes(q));
    }
    return recomputeTotals(sheet, orders);
  }, [sheet, search]);

  // Apply the saved column order (categories as blocks, items within a category)
  // before render. Split views derive from this, so the layout is consistent
  // everywhere; only the main table lets the user drag to change it.
  const orderedSheet = useMemo<ProductionSheetResponse | null>(
    () => (filteredSheet ? applyOrder(filteredSheet) : null),
    [filteredSheet, applyOrder],
  );

  // Portion sizes offered in each article's box-size dropdown. Union of the
  // article's numeric size variants (from listAllItems) and the portions that
  // actually appear in the day's orders (sheet packaging) — the latter is the
  // robust source, since some articles size by recipe/options rather than named
  // variants, which would otherwise leave the dropdown empty.
  const availablePortions = useMemo<Record<number, number[]>>(() => {
    const map: Record<number, Set<number>> = {};
    const add = (id: number, g: number) => {
      if (!(g > 0)) return;
      (map[id] ??= new Set()).add(g);
    };
    for (const item of catalog?.items ?? []) {
      for (const g of itemPortionGrams(item)) add(item.id, g);
    }
    for (const it of sheet?.items ?? []) {
      if (it.measure !== 'weight') continue;
      for (const p of it.packaging ?? []) add(it.menu_item_id, p.portion_g);
    }
    const out: Record<number, number[]> = {};
    for (const [idStr, set] of Object.entries(map)) {
      out[Number(idStr)] = Array.from(set).sort((a, b) => a - b);
    }
    return out;
  }, [catalog, sheet]);

  // Portion sizes offered in the single, page-wide box-size control: the union
  // of every weighed column's available portions. One choice repacks all columns.
  const allPortions = useMemo<number[]>(() => {
    const set = new Set<number>();
    for (const gs of Object.values(availablePortions)) for (const g of gs) set.add(g);
    return Array.from(set).sort((a, b) => a - b);
  }, [availablePortions]);

  // Portioning only means something for columns measured by weight; a day with
  // none is all plain counts, and the control would offer a choice with nothing
  // to apply it to.
  const hasWeighedItems = useMemo(
    () => (sheet?.items ?? []).some((it) => it.measure === 'weight'),
    [sheet],
  );

  // The active container rule, bound to the article portions it may pack into.
  // One object reaches every production surface, so the matrix header, the
  // cells under it and the phone cook-list cannot portion the day differently.
  const portioner = useMemo(
    () => makePortioner(portioning.value, availablePortions),
    [portioning.value, availablePortions],
  );

  // Day-level production KPIs (reflect the whole day, independent of search).
  const kpi = useMemo(() => {
    const orders = sheet?.orders ?? [];
    const items = sheet?.items ?? [];
    let dishes = 0; // total unit-measured portions to plate
    let weightG = 0; // total grams of weight-measured items to prepare
    for (const it of items) {
      if (it.measure === 'unit') dishes += it.total;
      else weightG += it.total;
    }
    const weight =
      weightG >= 1000
        ? `${(weightG / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })} kg`
        : `${weightG.toLocaleString()} g`;
    return { orders: orders.length, dishes, weight, items: items.length };
  }, [sheet]);

  // One sub-sheet per category (for the split view), keeping only clients who
  // ordered something in that category. Reuses ProductionMatrix per table.
  const categorySheets = useMemo(() => {
    if (!orderedSheet) return [];
    return orderedSheet.categories
      .map((cat) => ({
        cat,
        sheet: {
          date: orderedSheet.date,
          categories: [cat],
          items: orderedSheet.items.filter((it) => cat.item_ids.includes(it.menu_item_id)),
          orders: orderedSheet.orders.filter((o) =>
            cat.item_ids.some((id) => (o.cells[String(id)] ?? 0) > 0),
          ),
        } as ProductionSheetResponse,
      }))
      .filter((c) => c.sheet.orders.length > 0);
  }, [orderedSheet]);

  // One sub-sheet per customer (for the split-by-customer view): a single-row
  // table keeping only the items that customer ordered, with totals scoped to
  // that order. Reuses ProductionMatrix per table.
  const customerSheets = useMemo(() => {
    if (!orderedSheet) return [];
    return orderedSheet.orders
      .map((o) => {
        // recomputeTotals over the single order rescopes item totals to this
        // customer and (since it's a subset of the day) drops the day-level
        // packaging/combo aggregates that wouldn't apply to one order.
        const scoped = recomputeTotals(orderedSheet, [o]);
        const orderedIds = new Set(
          scoped.items.filter((it) => it.total > 0).map((it) => it.menu_item_id),
        );
        const items = scoped.items.filter((it) => orderedIds.has(it.menu_item_id));
        const categories = scoped.categories
          .map((cat) => ({ ...cat, item_ids: cat.item_ids.filter((id) => orderedIds.has(id)) }))
          .filter((cat) => cat.item_ids.length > 0);
        return { order: o, sheet: { ...scoped, items, categories } };
      })
      .filter((c) => c.sheet.items.length > 0);
  }, [orderedSheet]);

  const handleRowClick = fullscreen
    ? () => undefined
    : (id: number) => router.push(orderDetailPath(restaurantId, id));
  const effectiveSplit = splitMode === 'carte' || (!isMobile && productionTab === 'clients')
    ? splitMode
    : 'none';
  const carteSheets = useMemo(() => {
    const visible = new Set(orderedSheet?.orders.map(order => order.order_id));
    return (sheet?.sections ?? []).map(section => {
      const orders = section.sheet.orders.filter(order => visible.has(order.order_id));
      return { ...section, sheet: applyOrder(recomputeTotals(section.sheet, orders)) };
    }).filter(section => section.sheet.orders.length > 0);
  }, [sheet, orderedSheet, applyOrder]);

  // Enter full screen: maximize layout (state) + request native full-screen
  // (falls back to the in-app overlay if the browser blocks the API).
  const enterFullscreen = () => {
    setFullscreen(true);
    const el = fsRef.current;
    if (el?.requestFullscreen) el.requestFullscreen().catch(() => undefined);
  };
  const exitFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => undefined);
    setFullscreen(false);
  };

  // Weighed columns currently displayed as container counts instead of grams
  // (page default + per-article overrides). Drives the matrix cells + header.
  const unitDisplayIds = useMemo<Set<number>>(() => {
    const set = new Set<number>();
    for (const it of orderedSheet?.items ?? []) {
      if (it.measure === 'weight' && display.effectiveMode(it.menu_item_id) === 'units') {
        set.add(it.menu_item_id);
      }
    }
    return set;
  }, [orderedSheet, display]);

  // "Affichage" options popover — groups the page-wide display settings: box
  // size (repacks every weighed column) and portions/units values. Per-article
  // overrides live on the column headers themselves.
  const modeButton = (mode: ProductionDisplayMode, label: string) => (
    <button
      onClick={() => display.setMode(mode)}
      className={`flex-1 h-9 rounded-r-md text-fs-sm font-medium transition-colors border ${
        display.mode === mode
          ? 'border-[var(--brand-500)] bg-[var(--brand-50)] text-[var(--brand-500)]'
          : 'border-[var(--line-strong)] bg-[var(--surface)] text-[var(--fg-muted)] hover:bg-[var(--surface-2)]'
      }`}
    >
      {label}
    </button>
  );
  const displayControl = (
    <Popover>
      <PopoverTrigger asChild>
        <button
          className="inline-flex items-center gap-[var(--s-2)] px-[var(--s-4)] h-11 rounded-r-lg border border-[var(--line-strong)] bg-[var(--surface)] text-fs-sm font-medium hover:bg-[var(--surface-2)] transition-colors whitespace-nowrap"
        >
          <SlidersHorizontalIcon className="w-4 h-4" />
          {t('productionDisplay')}
          <ChevronDownIcon className="w-3.5 h-3.5 text-[var(--fg-muted)]" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 flex flex-col gap-[var(--s-4)] p-[var(--s-4)]">
        <div className="flex flex-col gap-2">
          <span className="text-fs-xs font-medium uppercase tracking-[.06em] text-[var(--fg-muted)]">
            {t('productionDisplayValues')}
          </span>
          <div className="flex gap-2">
            {modeButton('portions', t('productionDisplayPortions'))}
            {modeButton('units', t('productionDisplayUnits'))}
          </div>
          <p className="text-fs-xs text-[var(--fg-subtle)]">{t('productionDisplayHint')}</p>
        </div>
        {hasWeighedItems && (
          <div className="flex flex-col gap-2">
            <span className="text-fs-xs font-medium uppercase tracking-[.06em] text-[var(--fg-muted)]">
              {t('productionPortioning')}
            </span>
            <select
              aria-label={t('productionPortioning')}
              value={portioningOptionValue(portioning.value)}
              onChange={(e) => portioning.set(portioningFromOption(e.target.value))}
              className="h-10 w-full rounded-r-lg border border-[var(--line-strong)] bg-[var(--surface)] text-[var(--fg)] text-fs-sm px-3 focus:outline-none focus:border-[var(--brand-500)] transition-colors"
            >
              <option value="ordered">{t('productionPortioningOrdered')}</option>
              <option value="packed">{t('productionPortioningPacked')}</option>
              {/* Cap the repack at a size the kitchen actually stocks. */}
              {allPortions.map((g) => (
                <option key={g} value={`packed:${g}`}>
                  {`${t('productionPortioningPacked')} · ${t('productionPortioningMax')} ${fmtPortionGrams(g)}`}
                </option>
              ))}
            </select>
            <p className="text-fs-xs text-[var(--fg-subtle)]">{t('productionPortioningHint')}</p>
            {/* Only managers/owners set the restaurant default (server enforces
                SettingsEdit); everyone else keeps the choice for their session. */}
            {canEditLayout && (
              <button
                onClick={portioning.saveAsDefault}
                disabled={portioning.isDefault || portioning.saving}
                className="h-9 rounded-r-md border border-[var(--line-strong)] bg-[var(--surface)] text-fs-sm font-medium text-[var(--fg-muted)] hover:bg-[var(--surface-2)] disabled:opacity-50 disabled:hover:bg-[var(--surface)] transition-colors"
              >
                {portioning.isDefault
                  ? t('productionPortioningIsDefault')
                  : t('productionPortioningSaveDefault')}
              </button>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
  const searchControl = (
    <div className="relative min-w-[240px] flex-1">
      <SearchIcon className="pointer-events-none absolute start-4 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--fg-muted)]" />
      <input
        type="text"
        placeholder={t('productionSearchClient')}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className="h-11 w-full rounded-r-lg border border-[var(--line-strong)] bg-[var(--surface)] ps-11 pe-3 text-fs-sm text-[var(--fg)] placeholder:text-[var(--fg-subtle)] transition-colors focus:border-[var(--brand-500)] focus:outline-none focus:shadow-ring"
      />
    </div>
  );

  function renderAvailability(itemId: number) {
    const row = stock?.rows?.get(itemId);
    if (!showStock || !row?.item.is_active || stockSeriesKey === undefined) return null;
    return (
      <ItemAvailabilityPopover
        key={`${restaurantId}:${stockSeriesKey}:${itemId}`}
        rid={restaurantId}
        item={row.item}
        stockRow={row}
        canEdit={canEditAvailability}
        stockSeriesKey={stockSeriesKey}
        compactTrigger
        portalContainer={fullscreen ? fsRef.current : undefined}
        onChanged={(updated) => {
          // An overview requested before Apply must not replace the refreshed row.
          stockRequest.current++;
          setLoadedStock(current => {
            if (current?.restaurantId !== restaurantId || current.seriesKey !== stockSeriesKey || !current.rows) return current;
            return { ...current, rows: new Map(current.rows).set(itemId, updated) };
          });
        }}
      />
    );
  }

  function renderProductionSheet(part: ProductionSheetResponse, main = false) {
    const orderProps = { sheet: part, onRowClick: handleRowClick, doneIds, onToggleDone: toggleDone };
    if (productionTab === 'items') {
      return (
        <ProductionToPrepare
          sheet={part}
          portioner={portioner}
          unitDisplayIds={unitDisplayIds}
          itemAction={renderAvailability}
        />
      );
    }
    if (productionTab === 'status') return <ProductionStatus {...orderProps} />;
    if (isMobile) return <ProductionMobile {...orderProps} portioner={portioner} unitDisplayIds={unitDisplayIds} itemAction={renderAvailability} />;
    return (
      <ProductionMatrix
        {...orderProps}
        portioner={portioner}
        unitDisplayIds={unitDisplayIds}
        onToggleItemDisplay={display.toggleItem}
        itemAction={renderAvailability}
        sticky={main}
        onReorderCategories={main && canEditLayout ? setCategoryOrder : undefined}
        onReorderItems={main && canEditLayout ? setItemOrder : undefined}
      />
    );
  }

  return (
    <div
      ref={fsRef}
      className={
        fullscreen
          ? 'fixed inset-0 z-[60] flex flex-col gap-[var(--s-3)] overflow-auto bg-[var(--bg)] p-[var(--s-4)] pt-[max(var(--s-4),var(--safe-top))] pb-[max(var(--s-4),var(--safe-bottom))]'
          : 'flex flex-col'
      }
    >
      {loadFailed&&<p role="alert" className="mb-4 text-fs-sm text-[var(--danger-500)]">{t('workspaceLoadError')}</p>}
      {fullscreen ? (
        /* Maximized, table-only header */
        <div className="flex flex-wrap items-center gap-[var(--s-3)]">
          <div className="flex items-center gap-[var(--s-3)]">
            <h1 className="text-fs-xl font-semibold leading-none">{t('productionTitle')}</h1>
            {date && <DateStepper date={date} days={days} onChange={setDate} />}
            {view === 'production' && displayControl}
          </div>
          {view === 'production' && searchControl}
          <button
            onClick={exitFullscreen}
            className="inline-flex h-10 shrink-0 items-center gap-[var(--s-2)] rounded-r-lg border border-[var(--line-strong)] bg-[var(--surface)] px-[var(--s-4)] text-fs-sm font-medium transition-colors hover:bg-[var(--surface-2)]"
          >
            <Minimize2Icon className="w-4 h-4" />
            {t('productionExitFullscreen')}
          </button>
        </div>
      ) : (
        <>
          <PageHead
            title={t('productionTitle')}
            desc={t('productionLiveSub')}
            actions={
              <>
                <button type="button" className="inline-flex h-11 items-center gap-2 rounded-r-lg border border-[var(--line-strong)] px-4 text-fs-sm" onClick={refreshPlan} disabled={loading} aria-label={t('refresh')}><RotateCcwIcon className="size-4"/>{t('refresh')}</button>
                {date && <DateStepper date={date} days={days} onChange={setDate} />}
                <ActionsDropdown
                  actions={[
                    ...(hasPermission('kitchen.view') || hasPermission('kitchen.manage') ? [{ label: t('traceTitle'), onClick: () => router.push(`/${restaurantId}/kitchen/traceability`) }] : []),
                    // Fullscreen + split views are desktop-only — they fight the
                    // phone's single-scroll model, so they're dropped on mobile.
                    ...(!isMobile && (view === 'courses' || productionTab === 'clients')
                      ? [
                          {
                            label: t('productionFullscreen'),
                            onClick: enterFullscreen,
                            icon: <Maximize2Icon className="w-4 h-4" />,
                          },
                          {
                            label:
                              splitMode === 'category'
                                ? t('productionSingleTable')
                                : t('productionSplitByCategory'),
                            onClick: () =>
                              setSplitMode((m) => (m === 'category' ? 'none' : 'category')),
                            icon: <LayoutListIcon className="w-4 h-4" />,
                          },
                          {
                            label:
                              splitMode === 'customer'
                                ? t('productionSingleTable')
                                : t('productionSplitByCustomer'),
                            onClick: () =>
                              setSplitMode((m) => (m === 'customer' ? 'none' : 'customer')),
                            icon: <UsersIcon className="w-4 h-4" />,
                          },
                        ]
                      : []),
                    {
                      label: view === 'production' ? t('productionShoppingList') : t('productionTitle'),
                      onClick: () => setView((v) => (v === 'production' ? 'courses' : 'production')),
                      icon:
                        view === 'production' ? (
                          <ShoppingCartIcon className="w-4 h-4" />
                        ) : (
                          <ClipboardListIcon className="w-4 h-4" />
                        ),
                    },
                    {
                      label: t('productionPrintKitchen'),
                      onClick: () => window.print(),
                      icon: <PrinterIcon className="w-4 h-4" />,
                    },
                    ...(canEditLayout && hasCustomOrder && !isMobile
                      ? [
                          {
                            label: t('productionResetColumns'),
                            onClick: resetColumns,
                            icon: <RotateCcwIcon className="w-4 h-4" />,
                          },
                        ]
                      : []),
                  ]}
                />
              </>
            }
          />

          <header className="mb-[var(--s-4)]">
            <div className="hidden md:grid grid-cols-2 lg:grid-cols-4 gap-[var(--s-4)] mb-6">
              <Kpi label={t('productionKpiOrders')} value={kpi.orders} />
              <Kpi label={t('productionKpiDishes')} value={kpi.dishes} />
              <Kpi label={t('productionKpiWeight')} value={kpi.weight} />
              <Kpi label={t('productionKpiItems')} value={kpi.items} />
            </div>

            {view === 'production' && (
              <div className="flex flex-wrap items-center gap-[var(--s-3)]">
                {searchControl}
                {displayControl}
              </div>
            )}
          </header>
        </>
      )}

      {view === 'production' && !fullscreen && (
        <div role="group" aria-label={t('productionTitle')} className="mb-4 grid grid-cols-3 gap-1 rounded-r-lg border border-[var(--line-strong)] bg-[var(--surface-2)] p-1 sm:w-96 print:hidden">
          {productionTabs.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              aria-pressed={productionTab === id}
              onClick={() => selectProductionTab(id)}
              className="h-9 rounded-r-md text-fs-sm font-medium text-[var(--fg-muted)] transition-colors aria-pressed:bg-[var(--surface)] aria-pressed:text-[var(--brand-500)] aria-pressed:shadow-1"
            >
              {t(label)}
            </button>
          ))}
        </div>
      )}

      {showStock && stock?.rows === null && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-fs-sm print:hidden">
          <p role="alert" className="text-[var(--danger-500)]">{t('saleStockError')}</p>
          <button className="underline" type="button" onClick={refreshPlan}>
            {t('retry')}
          </button>
        </div>
      )}

      {loading && !sheet && <p className="text-fs-sm text-[var(--fg-muted)]">…</p>}

      {!loading && view === 'courses' && date && (
        <ProductionShoppingList restaurantId={restaurantId} date={date} />
      )}

      {view === 'production' && (sheet?.sections?.length ?? 0)>0 && <label className="mb-3 flex items-center gap-2 text-fs-sm print:hidden"><input type="checkbox" checked={splitMode==='carte'} onChange={e=>setSplitMode(e.target.checked?'carte':'none')}/>{ec.byCarte}</label>}
      {view === 'production' && orderedSheet && orderedSheet.orders.length === 0 && (
        <p className="text-fs-sm text-[var(--fg-muted)]">{t('productionNoOrders')}</p>
      )}
      {view === 'production' &&
        orderedSheet &&
        orderedSheet.orders.length > 0 &&
        (effectiveSplit === 'carte' && carteSheets.length > 0 ? (
          <div className="space-y-6">
            <p className="text-fs-xs text-[var(--fg-muted)]">{ec.doneHint}</p>
            <nav aria-label={ec.byCarte} className="sticky top-0 z-10 flex gap-2 overflow-x-auto border-b border-[var(--line)] bg-[var(--surface)] py-3 print:hidden">{carteSheets.map(section=><a key={section.menu_id} className="shrink-0 rounded border border-[var(--line-strong)] px-3 py-2 text-fs-sm" href={`#production-carte-${section.menu_id}`}>{section.name||ec.otherCartes}</a>)}</nav>
            {carteSheets.map(section => (
              <section key={section.menu_id} id={`production-carte-${section.menu_id}`} className="scroll-mt-20 space-y-3">
                <h2 className="text-fs-lg font-semibold">
                  {section.name || ec.otherCartes}
                  {section.is_catering && <span className="ms-3 text-fs-xs font-medium">{ec.badge}</span>}
                </h2>
                {renderProductionSheet(section.sheet)}
              </section>
            ))}
          </div>
        ) : effectiveSplit === 'category' ? (
          <div className="flex flex-col gap-[var(--s-4)]">
            {categorySheets.map(({ cat, sheet: cs }) => (
              <ProductionMatrix
                key={cat.id}
                sheet={cs}
                onRowClick={handleRowClick}
                portioner={portioner}
                unitDisplayIds={unitDisplayIds}
                onToggleItemDisplay={display.toggleItem}
                itemAction={renderAvailability}
                doneIds={doneIds}
                onToggleDone={toggleDone}
              />
            ))}
          </div>
        ) : effectiveSplit === 'customer' ? (
          <div className="flex flex-col gap-[var(--s-5)]">
            {customerSheets.map(({ order, sheet: cs }) => (
              <div key={order.order_id} className="flex flex-col gap-[var(--s-2)]">
                <h2 className="flex items-center gap-[var(--s-2)] text-fs-base font-semibold">
                  {order.customer_name}
                  <span
                    className={`text-fs-micro px-2 py-0.5 rounded-r-sm font-medium ${
                      order.order_type === 'delivery'
                        ? 'bg-[var(--info-50)] text-[var(--info-500)]'
                        : 'bg-[var(--success-50)] text-[var(--success-500)]'
                    }`}
                  >
                    {order.order_type === 'delivery' ? '🚚' : '🛍'} {order.window_start ?? ''}
                  </span>
                </h2>
                <ProductionMatrix
                  sheet={cs}
                  onRowClick={handleRowClick}
                  portioner={portioner}
                  unitDisplayIds={unitDisplayIds}
                  onToggleItemDisplay={display.toggleItem}
                  itemAction={renderAvailability}
                  doneIds={doneIds}
                  onToggleDone={toggleDone}
                  reorderDone={false}
                />
              </div>
            ))}
          </div>
        ) : (
          <div className="flex flex-col gap-[var(--s-2)]">
            {renderProductionSheet(orderedSheet, true)}
          </div>
        ))}

    </div>
  );
}

/** Recompute item totals + packaging from a filtered subset of orders. */
function recomputeTotals(
  sheet: ProductionSheetResponse,
  orders: ProductionSheetOrder[],
): ProductionSheetResponse {
  const sameSet = orders.length === sheet.orders.length;
  const items = sheet.items.map((it) => {
    const total = orders.reduce((s, o) => s + (o.cells[String(it.menu_item_id)] ?? 0), 0);
    const total_units = orders.reduce((s, o) => s + (o.units?.[String(it.menu_item_id)] ?? 0), 0);
    // Packaging + day-total combo breakdown are full-day aggregates that can't be
    // recomputed from cells under a filter; keep them only for the unfiltered view.
    const comboFields = sameSet
      ? {}
      : { combo_breakdown: undefined, standalone_count: undefined };
    if (it.measure !== 'weight') {
      return { ...it, total, total_units, packaging: undefined, ...comboFields };
    }
    return { ...it, total, total_units, packaging: sameSet ? it.packaging : undefined, ...comboFields };
  });
  return { ...sheet, orders, items };
}
