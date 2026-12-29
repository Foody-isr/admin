'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import {
  getMenu, listAllItems, createOrder, ApiError, getInternalCheckoutCapabilities,
  getStaffBatchFulfillmentConfig,
  type Menu, type MenuItem, type PaymentStatus,
  type BatchCycleSummary, type BatchFulfillmentConfigResponse,
} from '@/lib/api';
import { itemSizeOptions } from '@/lib/item-options';
import { isItemSoldOut } from '@/lib/orders/itemAvailability';
import {
  loadOrderDraft, saveOrderDraft, clearOrderDraft, type DraftCustomer, type OrderDraft,
} from '@/lib/orders/orderDraft';
import { diagnoseOrderLine, rehydrateDraftLines, toDraftLines, type LineIssue } from '@/lib/orders/draftLines';
import {
  issueLabel, issueTone, issueCanBeAccepted, isSubmissionBlocked,
} from '@/lib/orders/draftIssuePresentation';
import { useI18n, useCurrency } from '@/lib/i18n';
import { useSidebar } from '@/lib/sidebar-context';
import { usePermissions } from '@/lib/permissions-context';
import { Badge, Button } from '@/components/ds';
import { BatchPicker } from '@/components/menu/BatchPicker';
import { useAuth } from '@/lib/auth-context';
import { DraftRestoredBanner } from '@/components/orders/DraftRestoredBanner';
import { cn } from '@/lib/utils';
import { reportCommerceEvent } from '@/lib/sentry';
import {
  NewOrderItemModal, lineUnitPrice, lineTotal, type NewOrderLine,
} from '@/components/orders/NewOrderItemModal';
import {
  NewOrderCheckoutPanel, type CheckoutData, type DrawerDraftState,
} from '@/components/orders/NewOrderCheckoutPanel';
import { eventOrderCopy } from '@/lib/orders/event-order-copy';
import { InternalOrderPayment } from '@/components/orders/InternalOrderPayment';
import { NewOrderComboModal } from '@/components/orders/NewOrderComboModal';
import checkoutStyles from '@/components/orders/order-checkout.module.css';
import {
  ArrowLeftIcon, SearchIcon, PlusIcon, MinusIcon, Trash2Icon,
  CopyIcon, CheckIcon, ShoppingBagIcon, XIcon,
  LayoutGridIcon, PanelLeftCloseIcon, PanelLeftOpenIcon,
} from 'lucide-react';

interface Section { id: number; name: string; items: MenuItem[] }
interface SeriesCatalogue {
  menus: Menu[];
  itemMap: Map<number, MenuItem>;
}

// Look up the handover day in the live staff schedule. A stored series index
// becomes meaningless when the first cycle rolls off the list.
function cycleForDraft(cycles: BatchCycleSummary[], draft: DrawerDraftState | null): number {
  if (!draft || draft.eventConfig || draft.fulfillment.timing !== 'scheduled') return 0;
  const index = cycles.findIndex(cycle => cycle.fulfillment_days?.some(day =>
    day.date === draft.fulfillment.scheduledFor &&
    (draft.orderType === 'delivery' ? day.delivery_window : day.pickup_window),
  ));
  return Math.max(0, index);
}

function uid(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `l-${Date.now()}-${Math.random()}`;
}

// Fallback customer used when saving a draft before the drawer has reported
// any state (e.g. a cart-only draft — checkout never opened).
const EMPTY_CUSTOMER: DraftCustomer = {
  name: '', phone: '', address: '', city: '', floor: '', apt: '', entryCode: '', deliveryNotes: '',
};

// Categorical palette (from design tokens) used to colour-code sections in the
// grid — colour the section header and the chip dot
// so staff can scan the catalog by category the way a real POS does.
const CAT_TOKENS = ['--cat-1', '--cat-2', '--cat-3', '--cat-4', '--cat-5', '--cat-6', '--cat-7', '--cat-8'];
function catColor(index: number): string {
  const i = ((index % CAT_TOKENS.length) + CAT_TOKENS.length) % CAT_TOKENS.length;
  return `var(${CAT_TOKENS[i]})`;
}

// An item opens the config modal only when it actually has choices to make;
// otherwise it adds instantly (POS speed). Sizes come from itemSizeOptions
// (option sets — NOT the dead legacy variant_groups): reading the legacy
// tables here quick-added option-set items without ever asking for a size,
// creating size-less lines the production sheet could not weigh.
function hasOptions(it: MenuItem): boolean {
  const variants = itemSizeOptions(it).length > 0 || it.option_sets?.some(set => set.selection_role === "identity");
  const mods =
    (it.modifiers ?? []).some((m) => m.is_active) ||
    (it.modifier_sets ?? []).some((s) => (s.modifiers ?? []).some((m) => m.is_active));
  return variants || mods;
}

export default function NewOrderPage() {
  const { user } = useAuth();
  const params = useParams();
  const restaurantId = Number(params.restaurantId);
  return user ? <NewStaffOrder key={`${restaurantId}:${user.id}`} restaurantId={restaurantId} staffId={user.id} /> : null;
}

function NewStaffOrder({ restaurantId, staffId }: { restaurantId: number; staffId: number }) {
  const { money } = useCurrency();
  const { t, direction, locale } = useI18n();
  const { hasAnyPermission } = usePermissions();
  const canManage = hasAnyPermission('orders.manage');
  const { collapsed, toggleCollapsed } = useSidebar();
  const continueRef = useRef<HTMLButtonElement>(null);
  const submittingRef = useRef(false);
  const router = useRouter();

  const [menus, setMenus] = useState<Menu[]>([]);
  const [catalogue, setCatalogue] = useState<SeriesCatalogue | null>(null);
  const [catalogueError, setCatalogueError] = useState(false);
  const [search, setSearch] = useState('');
  const [mobilePane, setMobilePane] = useState<'catalogue' | 'ticket'>('catalogue');
  const [loadAttempt, setLoadAttempt] = useState(0);

  const [lines, setLines] = useState<NewOrderLine[]>([]);
  const [modalItem, setModalItem] = useState<MenuItem | null>(null);
  const [comboItem, setComboItem] = useState<MenuItem | null>(null);
  const [checkoutOpen, setCheckoutOpen] = useState(false);

  // Draft persistence — see src/lib/orders/orderDraft.ts and draftLines.ts.
  // `drawerState` is the drawer's draftable slice, reported via onStateChange.
  const [drawerState, setDrawerState] = useState<DrawerDraftState | null>(null);
  const [invalidQuantities, setInvalidQuantities] = useState<Set<string>>(new Set());
  const [legacyDraftAvailable, setLegacyDraftAvailable] = useState(false);
  const [draftRestored, setDraftRestored] = useState(false);
  const [restoredState, setRestoredState] = useState<DrawerDraftState | null>(null);
  // Prix mémorisés par ligne restaurée. C'est la référence contre laquelle « le
  // prix a changé » se mesure, et elle doit survivre à la réécriture qui suit
  // la reprise : recalculée depuis l'article courant, elle se remplaçait par le
  // nouveau prix et la ligne revenait saine au retour suivant. Une entrée
  // disparaît quand le staff accepte le changement — accepter, c'est justement
  // dire que le prix courant devient la référence.
  const [draftPrices, setDraftPrices] = useState<Map<string, number>>(new Map());
  // Remount key for the checkout drawer. The drawer keeps the customer sheet in
  // its own `useState`, and Radix only portals its *content* — closing it
  // unmounts the dialog, never the component — so nothing the page does to
  // `lines` can reach the customer fields. Bumping this key is the one honest
  // way to drop them: it remounts the subtree, so every field (name, phone,
  // address, `linked`, payment, discount) returns to its initial value with no
  // per-field reset list to keep in sync. Without it, discarding a restored
  // draft kept customer A attached while the staff built customer B's cart, and
  // the next write-back saved B's lines under A's name and address.
  const [drawerResetKey, setDrawerResetKey] = useState(0);

  const [removedLine, setRemovedLine] = useState<{ line: NewOrderLine; index: number; restored: boolean } | null>(null);
  useEffect(() => {
    if (!removedLine) return;
    const timer = setTimeout(() => setRemovedLine(null), 10000);
    return () => clearTimeout(timer);
  }, [removedLine]);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [eventLink,setEventLink] = useState(false);
  const [paymentUrl, setPaymentUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [sumitCheckoutEnabled, setSumitCheckoutEnabled] = useState(false);
  const [sumitHoldEnabled,setSumitHoldEnabled]=useState(false);
  const [cardOrder, setCardOrder] = useState<{ id: number; token: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    setSumitCheckoutEnabled(false);
    setSumitHoldEnabled(false);
    getInternalCheckoutCapabilities(restaurantId).then(result => {
      if (!cancelled) {setSumitCheckoutEnabled(result.enabled === true);setSumitHoldEnabled(result.hold_enabled===true);}
    }).catch(() => { if (!cancelled) setSumitCheckoutEnabled(false); });
    return () => { cancelled = true; };
  }, [restaurantId]);

  // Category filter: 'all' shows every section, otherwise a single group id.
  const [activeSection, setActiveSection] = useState<number | 'all'>('all');
  // The library is independent of menu membership, channels and rotation.
  const [activeMenuId, setActiveMenuId] = useState<number | 'library' | null>(null);
  const [selectedCycleIndex, setSelectedCycleIndex] = useState(0);
  const [seriesLoadAttempt, setSeriesLoadAttempt] = useState(0);
  // Keep the picker and checkout on the staff schedule, including the current
  // series in production after the online ordering cutoff.
  const [fulfillmentBatchConfig, setFulfillmentBatchConfig] = useState<BatchFulfillmentConfigResponse | null>(null);

  const cycles = fulfillmentBatchConfig?.enabled ? fulfillmentBatchConfig.upcoming_cycles ?? [] : [];
  const selectedCycle = cycles[selectedCycleIndex];
  const firstDay = selectedCycle?.fulfillment_days?.[0]?.date;
  const selectedSeriesKey = selectedCycle?.series_key ?? firstDay;
  const selectedDay = selectedCycle?.fulfillment_days?.find(day =>
    drawerState?.orderType === 'delivery' ? day.delivery_window : day.pickup_window,
  )?.date ?? firstDay;
  const catalogueLoading = !catalogueError && !catalogue;
  const itemMap = useMemo(() => catalogue?.itemMap ?? new Map<number, MenuItem>(), [catalogue]);

  useEffect(() => {
    if (!restaurantId) return;
    let cancelled = false;
    getStaffBatchFulfillmentConfig(restaurantId).then(config => {
      if (cancelled) return;
      const draft = loadOrderDraft(restaurantId, staffId);
      setSelectedCycleIndex(config.enabled ? cycleForDraft(config.upcoming_cycles ?? [], draft) : 0);
      setFulfillmentBatchConfig(config);
    }).catch(() => { if (!cancelled) setCatalogueError(true); });
    return () => { cancelled = true; };
  }, [restaurantId, staffId, loadAttempt]);

  useEffect(() => {
    if (!fulfillmentBatchConfig) return;
    let cancelled = false;
    // Never publish half a catalogue. Both the dated carte and the complete
    // library (including off-carte combo components) must match this series.
    Promise.all([
      getMenu(restaurantId, selectedSeriesKey),
      listAllItems(restaurantId, selectedSeriesKey),
    ]).then(([menuList, items]) => {
      if (cancelled) return;
      setCatalogue({ menus: menuList, itemMap: new Map(items.map(it => [it.id, it])) });
      // Keep the source tabs available even for an unpublished series.
      setMenus(previous => previous.length ? previous : menuList);
      const firstCarte = menuList.filter(m => m.pos_enabled !== false)
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.id - b.id)[0];
      setActiveMenuId(previous => previous ?? firstCarte?.id ?? 'library');
    }).catch(() => { if (!cancelled) setCatalogueError(true); });
    return () => { cancelled = true; };
  }, [restaurantId, fulfillmentBatchConfig, selectedSeriesKey, seriesLoadAttempt]);

  function retryCatalogue() {
    setCatalogueError(false);
    if (fulfillmentBatchConfig) setSeriesLoadAttempt(attempt => attempt + 1);
    else setLoadAttempt(attempt => attempt + 1);
  }

  function selectCycle(index: number) {
    if (index === selectedCycleIndex) return;
    setCatalogue(null);
    setCatalogueError(false);
    setSelectedCycleIndex(index);
  }

  // Restore a stored draft once the menu has actually loaded. `itemMap` has to
  // be populated first: rehydrateDraftLines tells "this item is gone" from
  // "the menu hasn't arrived yet" only by looking the id up in it, so restoring
  // any earlier would flag every single line as missing.
  const didRestore = useRef(false);
  // Pending debounced write-back, and "this cart has already been sent to the
  // kitchen" — see the write-back effect below and `forgetDraft`.
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const submittedRef = useRef(false);
  const restoreDraft = useCallback((draft: OrderDraft) => {
    const rehydrated = rehydrateDraftLines(draft.lines, itemMap);
    setLines(rehydrated.map((r) => r.line));
    setInvalidQuantities(new Set(rehydrated.filter(r => r.issue?.kind === 'quantity_invalid').map(r => r.line.uid)));
    setDraftPrices(new Map(rehydrated.map((r) => [r.line.uid, r.unitPriceAtDraft])));
    setRestoredState({
      customer: draft.customer, linked: draft.linked,
      orderType: draft.orderType, fulfillment: draft.fulfillment, eventConfig: draft.eventConfig,
    });
    setDraftRestored(true);
  }, [itemMap]);

  useEffect(() => {
    if (didRestore.current || catalogueLoading || catalogueError) return;
    didRestore.current = true;
    const current = loadOrderDraft(restaurantId, staffId);
    if (current) restoreDraft(current);
    else setLegacyDraftAvailable(!!loadOrderDraft(restaurantId));
  }, [catalogueLoading, catalogueError, restaurantId, staffId, restoreDraft, legacyDraftAvailable]);

  function recoverLegacyDraft() {
    const legacy = loadOrderDraft(restaurantId);
    if (!legacy || lines.length) { setLegacyDraftAvailable(false); return; }
    saveOrderDraft(restaurantId, legacy, staffId);
    if (!loadOrderDraft(restaurantId, staffId)) return;
    clearOrderDraft(restaurantId);
    didRestore.current = false;
    selectCycle(cycleForDraft(cycles, legacy));
    setLegacyDraftAvailable(false);
  }

  // Availability belongs to the active series. Recompute it on a series
  // change or Undo, retaining any price or quantity warning from the draft.
  const issues = useMemo(() => {
    const result = new Map<string, LineIssue>();
    if (!catalogue) return result;
    for (const line of lines) {
      const issue = diagnoseOrderLine(line, catalogue.itemMap, draftPrices.get(line.uid), invalidQuantities.has(line.uid));
      if (issue) result.set(line.uid, issue);
    }
    return result;
  }, [lines, catalogue, draftPrices, invalidQuantities]);

  // Debounced write-back. Gated on `didRestore` so the very first render (empty
  // cart, before the restore attempt above has even run) never overwrites a
  // stored draft with nothing — that would destroy exactly what this feature
  // protects.
  //
  // The pending timer is held in a ref so `forgetDraft` can cancel it, and the
  // callback re-checks `submittedRef` before writing. Both are needed and for
  // different windows: the ref kills a timer that has not fired yet, the flag
  // stops one that is already running. Without them a write armed just before
  // "Create order" fired *after* the draft was cleared and put the order back
  // in storage — and on the payment-link branch the page does not navigate, so
  // that timer was guaranteed to survive. The next visit would then restore a
  // cart that is already in the kitchen, under a banner that says nothing about
  // it having been sent.
  useEffect(() => {
    if (!didRestore.current || submittedRef.current) return;
    const timer = setTimeout(() => {
      saveTimerRef.current = null;
      if (submittedRef.current) return;
      saveOrderDraft(restaurantId, {
        lines: toDraftLines(lines, draftPrices),
        customer: drawerState?.customer ?? EMPTY_CUSTOMER,
        linked: drawerState?.linked ?? null,
        orderType: drawerState?.orderType ?? 'pickup',
        fulfillment: drawerState?.fulfillment ?? { timing: 'immediate' },
        eventConfig: drawerState?.eventConfig,
      }, staffId);
    }, 500);
    saveTimerRef.current = timer;
    return () => {
      clearTimeout(timer);
      if (saveTimerRef.current === timer) saveTimerRef.current = null;
    };
  }, [lines, drawerState, draftPrices, restaurantId, staffId]);

  // POS-orderable cartes (menus), in the same order as the Cartes page
  // (sort_order, set via "Réorganiser"). Drives the carte selector.
  const cartes = useMemo(
    () =>
      menus
        .filter((m) => m.pos_enabled !== false)
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.id - b.id),
    [menus],
  );
  const libraryLabel = t('catering_choice_article_library');
  const catalogSources = [...cartes, { id: 'library' as const, name: libraryLabel }];
  const activeMenu = useMemo(() => menus.find((m) => m.id === activeMenuId) ?? null, [menus, activeMenuId]);

  // Weekly-rotation context for the active carte.
  const isRotating = !!activeMenu?.is_weekly_rotating;
  const displayedMenu = catalogue?.menus.find(menu => menu.id === activeMenuId);

  // Customer-facing, orderable sections for the active carte: visible POS groups
  // with active items, filtered to the selected week when the carte rotates.
  const sections = useMemo<Section[]>(() => {
    const q = search.trim().toLowerCase();
    const out: Section[] = [];
    if (activeMenuId === 'library') {
      const items = Array.from(itemMap.values())
        .filter((it) => it.is_active && (!q || it.name.toLowerCase().includes(q)))
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.id - b.id);
      return items.length > 0 ? [{ id: 0, name: libraryLabel, items }] : [];
    }
    for (const group of displayedMenu?.groups ?? []) {
      if (group.is_hidden || group.pos_enabled === false) continue;
      // A dated carte also carries the selected series' stock and option states.
      const groupItems = group.items ?? [];
      const source = isRotating && selectedSeriesKey ? groupItems : groupItems.map((item) => itemMap.get(item.id) ?? item);
      const items = source
        .filter((it) => it.is_active)
        .filter((it) => !q || it.name.toLowerCase().includes(q));
      if (items.length > 0) out.push({ id: group.id, name: group.name, items });
    }
    return out;
  }, [activeMenuId, displayedMenu, itemMap, search, isRotating, selectedSeriesKey, libraryLabel]);

  // Drop the category filter if the active section disappears (e.g. cleared by
  // a search), so the grid never ends up showing nothing unexpectedly.
  useEffect(() => {
    if (!catalogueLoading && !catalogueError && activeSection !== 'all' && !sections.some((s) => s.id === activeSection)) {
      setActiveSection('all');
    }
  }, [sections, activeSection, catalogueLoading, catalogueError]);

  // Sections actually rendered: a single category when one is picked, else all.
  const displaySections = useMemo(
    () => (activeSection === 'all' ? sections : sections.filter((s) => s.id === activeSection)),
    [sections, activeSection],
  );

  // Stable category colour per visible section (keyed by group id) so a tile's
  // accent colour stays the same whether "all" or a single category is shown.
  const sectionColorById = useMemo(
    () => new Map(sections.map((s, i) => [s.id, catColor(i)] as const)),
    [sections],
  );

  const subtotal = lines.reduce((sum, l) => sum + lineTotal(l), 0);
  const itemCount = lines.reduce((sum, l) => sum + l.quantity, 0);
  // Every flagged line must be dealt with (accepted or removed) before the
  // order can go to checkout — see DraftRestoredBanner.
  const blockedByIssues = isSubmissionBlocked(issues);

  // Per-item quantity in the ticket, for the tile badge.
  const qtyByItem = useMemo(() => {
    const m = new Map<number, number>();
    for (const l of lines) m.set(l.item.id, (m.get(l.item.id) ?? 0) + l.quantity);
    return m;
  }, [lines]);

  function handleTile(full: MenuItem) {
    // Defensive: sold-out tiles are rendered disabled, but never let a stale
    // click add a line the order-time guard would reject.
    if (isItemSoldOut(full)) {
      reportCommerceEvent('cart.add_failed');
      return;
    }
    if (full.item_type === 'combo') {
      setComboItem(full);
      return;
    }
    if (hasOptions(full)) {
      setModalItem(full);
      return;
    }
    // Quick add — merge into an existing plain line for the same item.
    setDraftRestored(false);
    setLines((prev) => {
      const idx = prev.findIndex(
        (l) => l.sourceMenuId === (typeof activeMenuId === "number" ? activeMenuId : undefined) && l.item.id === full.id && !l.selectedVariantId && l.modifiers.length === 0 && !l.notes,
      );
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], quantity: next[idx].quantity + 1 };
        return next;
      }
      return [...prev, { uid: uid(), item: full, sourceMenuId: typeof activeMenuId === 'number' ? activeMenuId : undefined, quantity: 1, notes: '', modifiers: [] }];
    });
    if (lines.length === 0) reportCommerceEvent('cart.item_added');
  }

  function addLine(line: NewOrderLine) {
    setDraftRestored(false);
    setLines((prev) => [...prev, {...line,sourceMenuId:typeof activeMenuId === "number"?activeMenuId:undefined}]);
    if (lines.length === 0) reportCommerceEvent('cart.item_added');
  }

  function changeQty(lineUid: string, delta: number) {
    const line = lines.find(line => line.uid === lineUid);
    if (line && line.quantity + delta <= 0) { removeLine(lineUid); return; }
    setDraftRestored(false);
    setLines(prev => prev.map(line => line.uid === lineUid ? { ...line, quantity: line.quantity + delta } : line));
  }

  function removeLine(lineUid: string) {
    const index = lines.findIndex(line => line.uid === lineUid);
    if (index < 0) return;
    setRemovedLine({ line: lines[index], index, restored: draftRestored });
    if (!issues.has(lineUid)) setDraftRestored(false);
    setLines(prev => prev.filter(line => line.uid !== lineUid));
  }

  function undoRemove() {
    if (!removedLine || lines.some(line => line.uid === removedLine.line.uid)) return;
    const { line, index, restored } = removedLine;
    setLines(prev => [...prev.slice(0, index), line, ...prev.slice(index)]);
    setDraftRestored(restored);
    setRemovedLine(null);
  }

  function backToItems() {
    if (drawerState && !drawerState.eventConfig) selectCycle(cycleForDraft(cycles, drawerState));
    setCheckoutOpen(false);
    requestAnimationFrame(() => continueRef.current?.focus());
  }

  // Lifts the block on a `price_changed` line without touching it: the price
  // shown already comes from `lineUnitPrice` on the current item, and the
  // server recomputes the authoritative total at creation. Not treated as a
  // cart change (unlike add/qty/remove above) — the staff is dealing with the
  // resumed draft itself, not adding new work on top of it, so the banner
  // stays up.
  function acceptIssue(lineUid: string) {
    // Le prix courant devient la référence — c'est la définition d'accepter.
    // Sans cet oubli, la réécriture garderait l'ancien prix et la ligne
    // reviendrait signalée au prochain retour, malgré l'acceptation.
    setDraftPrices((prev) => {
      if (!prev.has(lineUid)) return prev;
      const next = new Map(prev);
      next.delete(lineUid);
      return next;
    });
  }

  /** Erases the stored draft *and* the write that was about to recreate it.
   *  Clearing storage alone is not enough: a debounced write armed moments
   *  earlier fires afterwards and puts the record straight back. */
  function forgetDraft() {
    if (saveTimerRef.current !== null) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    clearOrderDraft(restaurantId, staffId);
  }

  /** Everything a discard has to put back to zero, cart and customer alike.
   *  Emptying the cart without remounting the drawer left the previous
   *  customer attached — name, phone, address and the "Client existant" chip —
   *  so the next order was silently composed under the wrong identity. The two
   *  halves of an order are discarded together or not at all. */
  function resetOrderComposition() {
    setRemovedLine(null);
    setCheckoutOpen(false);
    setLines([]);
    setInvalidQuantities(new Set());
    setDraftPrices(new Map());
    setDraftRestored(false);
    setRestoredState(null);
    setDrawerResetKey((k) => k + 1);
  }

  async function handleConfirm(data: CheckoutData) {
    if (submittingRef.current || !canManage || blockedByIssues || lines.length === 0) return;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      // Payment link → defer to the provider: no method, server sets it pending.
      // Cash / card → carry the method (so an uncollected cash order still shows
      // the cash badge) and mark paid or unpaid per the "déjà encaissé ?" toggle.
      const isLink = data.paymentMethod === 'link';
      const isSumit = isLink || data.paymentMethod === 'sumit_card';
      const paymentMethod = isSumit ? undefined : data.paymentMethod;
      const paymentStatus: PaymentStatus | undefined = isSumit
        ? undefined
        : data.paymentCollected
          ? 'paid'
          : 'unpaid';

      const res = await createOrder(restaurantId, {
        order_type: data.orderType,
        event_config: data.eventConfig,
        customer_name: data.customerName.trim(),
        customer_phone: data.customerPhone.trim(),
        payment_method: paymentMethod,
        payment_status: paymentStatus,
        payment_required: false,
        ...(isSumit ? { internal_checkout: isLink ? 'link' as const : 'card' as const } : {}),
        production_plan: data.addToProduction,
        ...(data.fulfillment.timing === 'scheduled' && data.fulfillment.scheduledFor
          ? {
              is_scheduled: true,
              scheduled_for: data.fulfillment.scheduledFor,
              fulfillment_series_key: data.fulfillment.seriesKey,
              scheduled_pickup_window_start: data.fulfillment.windowStart,
              scheduled_pickup_window_end: data.fulfillment.windowEnd,
            }
          : {}),
        ...(data.orderType === 'delivery'
          ? {
              delivery_address: data.address.trim(),
              delivery_address_token: data.addressToken,
              address_choice_observation: data.addressObservation,
              delivery_city: data.city.trim() || undefined,
              delivery_floor: data.floor.trim() || undefined,
              delivery_apt: data.apt.trim() || undefined,
              delivery_notes: data.deliveryNotes.trim() || undefined,
              delivery_entry_code: data.entryCode.trim() || undefined,
              ...(data.deliveryFee !== undefined ? { delivery_fee: data.deliveryFee, ...(isLink ? { delivery_fee_fixed: true } : {}) } : {}),
            }
          : {}),
        items: lines
          .filter((l) => l.comboItemId == null)
          .map((l) => ({
            source_menu_id: l.sourceMenuId,
            menu_item_id: l.item.id,
            quantity: l.quantity,
            selected_variant_id: l.selectedVariantId,
            option_selections: l.optionSelections,
            notes: l.notes || undefined,
            modifiers: l.modifiers.map((m) => ({ modifier_id: m.id, applied: true })),
          })),
        // A combo line carries no server-side quantity, so N× the same combo is
        // sent as N separate combo entries (each becomes its own combo_group).
        combos: lines
          .filter((l) => l.comboItemId != null)
          .flatMap((l) =>
            Array.from({ length: l.quantity }, () => ({
              combo_item_id: l.comboItemId as number,
              source_menu_id: l.sourceMenuId,
              selections: (l.comboSelections ?? []).map((s) => ({
                step_id: s.stepId,
                menu_item_id: s.menuItemId,
                option_id: s.optionId ?? undefined,
                quantity: s.quantity,
                is_substitution: s.isSubstitution || undefined,
              })),
            })),
          ),
        // Discount: only one of these is ever set (mutually exclusive).
        ...(data.discountCode ? { discount_code: data.discountCode } : {}),
        ...(data.manualDiscount ? { manual_discount: data.manualDiscount } : {}),
      });

      // The order now exists server-side: the draft has done its job. Cleared
      // on the success path only (never in `finally`) — a failed create must
      // leave the draft intact, or a network blip destroys the very work this
      // feature exists to protect. `submittedRef` is set BEFORE clearing so no
      // in-flight debounce can write this cart back after the fact.
      submittedRef.current = true;
      forgetDraft();
      setInvalidQuantities(new Set());
      setDraftRestored(false);
      setRestoredState(null);
      // The cart itself is left alone (the summary screen below replaces the
      // page, and clearing it would flash an empty ticket before the redirect),
      // but the customer sheet is remounted: the next order must not start
      // pre-filled with the customer of the one just sent.
      setCheckoutOpen(false);
      setDrawerResetKey((k) => k + 1);

      if (data.paymentMethod === 'sumit_card' && res.order.receipt_token) {
        setCardOrder({ id: res.order.id, token: res.order.receipt_token });
      } else if (res.checkout_url || res.payment_url) {
        setEventLink(data.eventConfig?.payment_mode === "none");
        setPaymentUrl(res.checkout_url || res.payment_url || null);
      } else {
        router.push(`/${restaurantId}/orders/all`);
      }
    } catch (err) {
      // Prefer the server's specific reason (e.g. "CAVIAR (250g) is sold out…")
      // over the generic top-level message ("could not create order").
      const msg =
        err instanceof ApiError && err.details
          ? err.details
          : err instanceof Error
            ? err.message
            : String(err);
      setSubmitError(msg);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  async function copyPaymentUrl() {
    if (!paymentUrl) return;
    try {
      await navigator.clipboard.writeText(paymentUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard unavailable — link stays visible for manual copy */
    }
  }

  if (cardOrder) {
    return <InternalOrderPayment autoOpen restaurantId={restaurantId} orderId={cardOrder.id} receiptToken={cardOrder.token} onOrders={() => router.push(`/${restaurantId}/orders/all`)} />;
  }

  // ─── Post-create payment-link screen ───────────────────────────────────────
  if (paymentUrl) {
    return (
      <div className="flex items-center justify-center py-[var(--s-12)]">
        <div className="mx-auto flex w-full max-w-md flex-col items-center gap-[var(--s-5)] rounded-xl border border-[var(--line)] bg-[var(--surface)] p-[var(--s-8)] text-center duration-150 animate-in fade-in zoom-in-95">
          <span className="flex size-12 items-center justify-center rounded-full bg-[var(--success-50)] text-[var(--success-500)]">
            <CheckIcon className="size-6" />
          </span>
          <div className="flex flex-col items-center gap-[var(--s-2)]">
            <Badge tone="warning" dot>{eventLink?eventOrderCopy[locale].awaitingDetails:t('orderCheckoutPaymentPending')}</Badge>
            <h1 className="text-fs-xl font-semibold">{eventLink?eventOrderCopy[locale].linkReady:t('paymentLinkReady')}</h1>
            <p className="text-fs-sm text-[var(--fg-muted)]">{eventLink?eventOrderCopy[locale].clientHint:t('sumitCustomerLinkHint')}</p>
          </div>
          <p className="w-full break-all select-all rounded-lg border border-[var(--line)] bg-[var(--surface-2)] p-3 text-start text-fs-xs text-[var(--fg-muted)]">{paymentUrl}</p>
          <Button size="lg" className="w-full" onClick={copyPaymentUrl}>
            {copied ? <CheckIcon /> : <CopyIcon />}{copied ? t('copied') : t('copyLink')}
          </Button>
          <Button variant="secondary" size="lg" className="w-full justify-center" onClick={() => router.push(`/${restaurantId}/orders/all`)}>
            {t('goToOrders')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-[420px] flex-col" style={{ height: 'calc(100dvh - var(--topbar-total-h) - 64px)' }}>
      {legacyDraftAvailable && lines.length === 0 && <Button className="mb-2 self-start" variant="secondary" onClick={recoverLegacyDraft}>{t('recoverLegacyOrderDraft')}</Button>}
      <div className="mb-3 flex shrink-0 gap-2 lg:hidden" role="group" aria-label={t('newOrder')}>
        <Button className="flex-1" variant={mobilePane === 'catalogue' ? 'primary' : 'secondary'} aria-pressed={mobilePane === 'catalogue'} disabled={submitting} onClick={() => { if (checkoutOpen) backToItems(); setMobilePane('catalogue'); }}>{t('items')}</Button>
        <Button className="flex-1" variant={mobilePane === 'ticket' ? 'primary' : 'secondary'} aria-pressed={mobilePane === 'ticket'} onClick={() => setMobilePane('ticket')}>{t('orderItems')} · {itemCount}</Button>
      </div>
      <div className={cn(checkoutStyles.workspace, 'grid min-h-0 flex-1 grid-cols-1 overflow-hidden rounded-r-lg border border-[var(--line)] bg-[var(--bg)]')}>
        {/* ─── Catalog ──────────────────────────────────────────────────── */}
        <fieldset disabled={checkoutOpen || submitting} className={cn(checkoutStyles.catalogue, 'min-h-0 min-w-0 flex-col border-[var(--line)] lg:flex lg:border-e', mobilePane === 'catalogue' ? 'flex' : 'hidden')}>
          {/* Header: back + title + carte tabs + search + category chips */}
          <div className="shrink-0 border-b border-[var(--line)] bg-[var(--surface)] px-[var(--s-4)] pt-[var(--s-3)]">
            <div className="mb-[var(--s-3)] flex items-center gap-[var(--s-3)]">
              <Button variant="ghost" size="sm" icon onClick={() => router.push(`/${restaurantId}/orders/all`)} aria-label={t('backToOrders')}>
                <ArrowLeftIcon className={direction === 'rtl' ? 'rotate-180' : undefined} />
              </Button>
              <div className="min-w-0">
                <h1 className="text-fs-lg font-semibold leading-tight">{t('newOrder')}</h1>

              </div>
              <Button variant="ghost" size="sm" className="ms-auto hidden lg:inline-flex" aria-pressed={collapsed} onClick={toggleCollapsed}>
                {collapsed ? <PanelLeftOpenIcon /> : <PanelLeftCloseIcon />}{t('orderCheckoutSaleMode')}
              </Button>
            </div>
            <div className="no-scrollbar -mx-[var(--s-4)] mb-[var(--s-3)] flex gap-[var(--s-1)] overflow-x-auto border-b border-[var(--line)] px-[var(--s-4)]">
              {catalogSources.map((m) => {
                const active = activeMenuId === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      if (!active) setActiveMenuId(m.id);
                      setActiveSection('all');
                    }}
                    aria-pressed={active}
                    className={cn(
                      'relative shrink-0 whitespace-nowrap px-[var(--s-2)] pb-[var(--s-2)] text-fs-sm font-medium transition-colors',
                      active ? 'text-[var(--brand-ink)]' : 'text-[var(--fg-muted)] hover:text-[var(--fg)]',
                    )}
                  >
                    {m.name}
                    {active && (
                      <span className="absolute inset-x-[var(--s-2)] -bottom-px h-[2px] rounded-full bg-[var(--brand-500)]" />
                    )}
                  </button>
                );
              })}
            </div>
            <div className="mb-[var(--s-3)] flex flex-col gap-[var(--s-2)] sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <SearchIcon className="pointer-events-none absolute start-[var(--s-3)] top-1/2 size-4 -translate-y-1/2 text-[var(--fg-subtle)]" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('searchItems')}
                  aria-label={t('searchItems')}
                  className="h-11 w-full rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] ps-9 pe-9 text-fs-sm outline-none transition-shadow placeholder:text-[var(--fg-subtle)] focus:border-[var(--brand-500)] focus:shadow-ring"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    aria-label={t('clearAll')}
                    className="absolute end-[var(--s-2)] top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-full text-[var(--fg-subtle)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--fg)]"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                )}
              </div>
              {cycles.length > 0 && (
                <BatchPicker cycles={cycles} selectedIndex={selectedCycleIndex} onChange={selectCycle} />
              )}
            </div>
            {!catalogueLoading && !catalogueError && activeMenuId !== 'library' && sections.length > 0 && (
              <div className="no-scrollbar -mx-[var(--s-4)] flex gap-[var(--s-2)] overflow-x-auto px-[var(--s-4)] pb-[var(--s-3)]">
                <button
                  type="button"
                  onClick={() => setActiveSection('all')}
                  aria-pressed={activeSection === 'all'}
                  className={cn(
                    'inline-flex shrink-0 items-center gap-[var(--s-2)] min-h-9 rounded-r-md border px-[var(--s-3)] py-1.5 text-fs-xs font-semibold transition-colors',
                    activeSection === 'all'
                      ? 'border-[var(--brand-ink)] bg-[var(--brand-soft)] text-[var(--brand-ink)]'
                      : 'border-[var(--line-strong)] bg-[var(--surface)] text-[var(--fg-muted)] hover:border-[var(--fg-subtle)] hover:text-[var(--fg)]',
                  )}
                >
                  <LayoutGridIcon className="size-3.5" />
                  {t('all')}
                </button>
                {sections.map((s) => {
                  const active = activeSection === s.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setActiveSection(s.id)}
                      aria-pressed={active}
                      className={cn(
                        'inline-flex shrink-0 items-center gap-[var(--s-2)] min-h-9 rounded-r-md border px-[var(--s-3)] py-1.5 text-fs-xs font-semibold transition-colors',
                        active
                          ? 'border-[var(--brand-ink)] bg-[var(--brand-soft)] text-[var(--brand-ink)]'
                          : 'border-[var(--line-strong)] bg-[var(--surface)] text-[var(--fg-muted)] hover:border-[var(--fg-subtle)] hover:text-[var(--fg)]',
                      )}
                    >
                      <span
                        className="size-2 rounded-full"
                        style={{ backgroundColor: sectionColorById.get(s.id) }}
                      />
                      {s.name}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Scrollable item grid */}
          <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--bg)] p-[var(--s-4)]">
            {catalogueLoading && (
              <div className={checkoutStyles.itemGrid}>
                {Array.from({ length: 8 }).map((_, i) => (
                  <div key={i} className="h-[100px] animate-pulse rounded-lg border border-[var(--line)] bg-[var(--surface-2)]" />
                ))}
              </div>
            )}
            {!catalogueLoading && catalogueError && <div role="alert" className="text-fs-sm text-[var(--danger-500)]"><p>{t('loadFailed')}</p><Button className="mt-3" onClick={retryCatalogue}>{t('retry')}</Button></div>}
            {!catalogueLoading && !catalogueError && sections.length === 0 && (
              <div className="flex flex-col items-center justify-center gap-[var(--s-2)] py-[var(--s-12)] text-center">
                <SearchIcon className="size-7 text-[var(--fg-subtle)]" />
                <p className="text-fs-sm text-[var(--fg-muted)]">{t('noItemsFound')}</p>
              </div>
            )}

            {!catalogueLoading && !catalogueError && (
              <div className="flex flex-col gap-[var(--s-6)]">
                {displaySections.map((section) => {
                  const color = sectionColorById.get(section.id);
                  return (
                    <section key={section.id} className="flex flex-col gap-[var(--s-3)]">
                      <div className="flex items-center gap-[var(--s-2)]">
                        <span className="h-[15px] w-[3px] rounded-full" style={{ backgroundColor: color }} />
                        <h2 className="text-fs-sm font-semibold text-[var(--fg)]">{section.name}</h2>
                        <span className="text-fs-xs font-medium text-[var(--fg-subtle)]">{section.items.length}</span>
                      </div>
                      <div className={checkoutStyles.itemGrid}>
                        {section.items.map((it) => {
                          const qty = qtyByItem.get(it.id) ?? 0;
                          const selected = qty > 0;
                          const soldOut = isItemSoldOut(it);
                          return (
                            <button
                              key={`${section.id}-${it.id}`}
                              type="button"
                              onClick={() => handleTile(it)}
                              disabled={soldOut}
                              aria-disabled={soldOut}
                              className={cn(
                                'group relative flex min-h-[96px] flex-col gap-3 justify-between overflow-hidden rounded-lg border bg-[var(--surface)] p-[var(--s-3)] text-start transition-colors duration-fast ease-out',
                                soldOut
                                  ? 'cursor-not-allowed border-[var(--line)] opacity-55'
                                  : 'active:scale-[0.97] ' +
                                    (selected
                                      ? 'border-[var(--brand-ink)] bg-[var(--brand-soft)]'
                                      : 'border-[var(--line)] hover:border-[var(--line-strong)] hover:bg-[var(--surface-2)]'),
                              )}
                            >
                              {soldOut ? null : selected ? (
                                <span className="absolute end-[var(--s-2)] top-[var(--s-2)] flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--action)] px-1.5 text-fs-xs font-bold text-[var(--action-fg)] duration-200 animate-in zoom-in-50">
                                  {qty}
                                </span>
                              ) : (
                                <span className="absolute end-[var(--s-2)] top-[var(--s-2)] flex size-5 items-center justify-center rounded-full bg-[var(--surface-2)] text-[var(--fg-subtle)] opacity-0 transition-opacity group-hover:opacity-100">
                                  <PlusIcon className="size-3.5" />
                                </span>
                              )}
                              <span className="line-clamp-3 pe-6 text-fs-sm font-semibold leading-tight text-[var(--fg)]">{it.name}</span>
                              <div className="flex flex-wrap items-center gap-x-[var(--s-2)] gap-y-1">
                                <span className="tabular-nums text-fs-sm font-semibold text-[var(--fg)]">
                                  {money(it.price)}
                                </span>
                                {soldOut ? (
                                  <Badge tone="danger" className="min-h-6 px-1.5 text-fs-xs">
                                    {t('outOfStock')}
                                  </Badge>
                                ) : it.item_type === 'combo' ? (
                                  <Badge tone="brand" className="min-h-6 px-1.5 text-fs-xs">
                                    {t('comboLabel')}
                                  </Badge>
                                ) : null}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </section>
                  );
                })}
              </div>
            )}
          </div>
        </fieldset>

        {/* ─── Ticket / receipt ─────────────────────────────────────────── */}
        <aside aria-label={t('orderItems')} className={cn("min-h-0 min-w-0 flex-col bg-[var(--surface)] lg:flex", mobilePane === 'ticket' ? 'flex' : 'hidden')}>
          <div className={cn('min-h-0 flex-1 flex-col', checkoutOpen ? 'hidden' : 'flex')}>
          {/* Header */}
          <div className={cn(checkoutStyles.ticketHeader, 'flex shrink-0 items-center justify-between gap-2 border-b border-[var(--line)]')}>
            <div className="flex items-center gap-[var(--s-2)]">
              <h2 className="text-fs-md font-semibold">{t('orderItems')}</h2>
              {itemCount > 0 && <Badge tone="brand">{itemCount}</Badge>}
            </div>
            {lines.length > 0 && (
              <button
                type="button"
                onClick={() => { forgetDraft(); resetOrderComposition(); }}
                className="inline-flex items-center gap-1 rounded-full px-[var(--s-2)] py-1 text-fs-xs font-medium text-[var(--fg-muted)] transition-colors hover:bg-[var(--danger-50)] hover:text-[var(--danger-500)]"
              >
                <Trash2Icon className="size-3.5" />
                {t('clearAll')}
              </button>
            )}
          </div>

          {/* Lines */}
          <div className="min-h-0 flex-1 overflow-y-auto px-[var(--s-4)]">
            {/* Survives past `draftRestored` going false while any issue is
                still outstanding — otherwise resolving one of several flagged
                lines would drop the "N to check" signal while the others are
                still blocking checkout, right when the staff most needs it.
                Once every flag has been dealt with, an ordinary edit (which
                clears `draftRestored`) collapses it as usual. */}
            {(draftRestored || (restoredState && issues.size > 0)) && lines.length > 0 && (
              <DraftRestoredBanner
                itemCount={lines.length}
                issueCount={issues.size}
                onDiscard={() => { forgetDraft(); resetOrderComposition(); }}
              />
            )}
            {lines.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-[var(--s-3)] py-[var(--s-10)] text-center">
                <span className="flex size-14 items-center justify-center rounded-full bg-[var(--surface-2)] text-[var(--fg-subtle)]">
                  <ShoppingBagIcon className="size-6" />
                </span>
                <p className="max-w-[220px] text-fs-sm text-[var(--fg-subtle)]">{t('emptyCartHint')}</p>
              </div>
            ) : (
              <ul className="flex flex-col divide-y divide-[var(--line)]">
                {lines.map((l) => {
                  const issue = issues.get(l.uid);
                  return (
                  <li key={l.uid} className="flex flex-col gap-[var(--s-2)] py-[var(--s-3)] duration-200 animate-in fade-in slide-in-from-top-1">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="break-words text-fs-sm font-semibold">{l.item.name}</p>
                        {l.optionSelections?.map(option => <p key={`${option.option_set_id}@${option.selection_index}`} className="text-fs-xs text-[var(--fg-muted)]">{option.group_name}: {option.name}</p>)}
                        {l.selectedVariantName && (
                          <p className="text-fs-xs text-[var(--fg-muted)]">{l.selectedVariantName}</p>
                        )}
                        {l.comboSelections && l.comboSelections.length > 0 && (
                          <ul className="mt-0.5 flex flex-col gap-0.5">
                            {l.comboSelections.map((s, i) => (
                              <li key={`${s.stepId}-${s.menuItemId}-${i}`} className="text-fs-xs text-[var(--fg-subtle)]">
                                · {s.quantity > 1 ? `${s.quantity}× ` : ''}{s.menuItemName}
                                {s.priceDelta > 0 ? ` (+${money(s.priceDelta)})` : ''}
                                {s.isSubstitution ? ` · ${t('comboSubstitutionLabel')}` : ''}
                              </li>
                            ))}
                          </ul>
                        )}
                        {l.modifiers.length > 0 && (
                          <p className="text-fs-xs text-[var(--fg-subtle)]">{l.modifiers.map((m) => m.name).join(', ')}</p>
                        )}
                        {l.notes && <p className="text-fs-xs italic text-[var(--fg-subtle)]">“{l.notes}”</p>}
                      </div>
                      <span className="shrink-0 tabular-nums text-fs-sm font-semibold">{money(lineTotal(l))}</span>
                    </div>
                    <div className="flex items-center gap-[var(--s-2)]">
                      <div className="inline-flex items-center overflow-hidden rounded-lg border border-[var(--line)]">
                        <button type="button" onClick={() => changeQty(l.uid, -1)} aria-label={t('decrease')} className="flex size-10 items-center justify-center text-[var(--fg-muted)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--fg)]">
                          <MinusIcon className="size-4" />
                        </button>
                        <span className="w-8 text-center tabular-nums text-fs-sm font-semibold">{l.quantity}</span>
                        <button type="button" onClick={() => changeQty(l.uid, 1)} aria-label={t('increase')} className="flex size-10 items-center justify-center text-[var(--fg-muted)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--fg)]">
                          <PlusIcon className="size-4" />
                        </button>
                      </div>
                      <span className="text-fs-xs text-[var(--fg-subtle)]">{money(lineUnitPrice(l))}</span>
                      <button type="button" onClick={() => removeLine(l.uid)} aria-label={t('remove')} className="ms-auto flex size-10 items-center justify-center rounded-lg text-[var(--fg-subtle)] transition-colors hover:bg-[var(--danger-50)] hover:text-[var(--danger-500)]">
                        <Trash2Icon className="size-4" />
                      </button>
                    </div>
                    {issue && (
                      <div className="flex flex-wrap items-center gap-[var(--s-2)] rounded-r-sm border border-[var(--line)] bg-[var(--surface-2)] px-[var(--s-2)] py-[var(--s-2)]">
                        <Badge tone={issueTone(issue)} dot>{issueLabel(issue, t)}</Badge>
                        <div className="flex-1" />
                        {issueCanBeAccepted(issue) && (
                          <Button variant="secondary" size="sm" onClick={() => acceptIssue(l.uid)}>
                            {t('draftIssueAccept')}
                          </Button>
                        )}
                        <Button variant="ghost" size="sm" onClick={() => removeLine(l.uid)}>
                          {t('draftIssueRemove')}
                        </Button>
                      </div>
                    )}
                  </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Footer: total + checkout (always visible) */}
          <div className={cn(checkoutStyles.footer, 'shrink-0 border-t border-[var(--line)] bg-[var(--surface)]')}>
            {removedLine && <div role="status" className="mb-3 flex items-center justify-between gap-2 text-fs-xs"><span>{t('orderCheckoutLineRemoved').replace('{name}', removedLine.line.item.name)}</span><Button variant="ghost" size="sm" onClick={undoRemove}>{t('orderCheckoutUndo')}</Button></div>}
            <div className="mb-[var(--s-3)] flex items-end justify-between">
              <span className="text-fs-sm font-medium text-[var(--fg-muted)]">{t('total')}</span>
              <span className="tabular-nums text-fs-2xl font-bold">{money(subtotal)}</span>
            </div>
            {canManage && (
              <>
                {blockedByIssues && (
                  <p className="mb-[var(--s-2)] text-center text-fs-xs font-medium text-[var(--danger-500)]">
                    {t('draftBlockedSubmit')}
                  </p>
                )}
                <Button
                  ref={continueRef}
                  variant="primary"
                  size="lg"
                  className="min-h-12 w-full text-fs-sm font-semibold"
                  disabled={lines.length === 0 || blockedByIssues || catalogueLoading || catalogueError}
                  onClick={() => { setSubmitError(null); setCheckoutOpen(true); }}
                >
                  {t('orderCheckoutContinue')}
                </Button>
              </>
            )}
          </div>
          </div>
      <NewOrderCheckoutPanel
        cateringDetected={lines.some(line=>menus.some(menu=>menu.id===line.sourceMenuId&&menu.is_catering))}
        sumitCheckoutEnabled={sumitCheckoutEnabled}
        sumitHoldEnabled={sumitHoldEnabled}
        sumitCardEnabled={sumitCheckoutEnabled && hasAnyPermission('payments.manage')}
        key={drawerResetKey}
        open={checkoutOpen}
        onClose={backToItems}
        itemsSummary={<ul className="space-y-3">{lines.map(line => <li key={line.uid} className="text-fs-xs">
          <div className="flex justify-between gap-3"><span>{line.quantity} × {line.item.name}</span><span className="shrink-0 tabular-nums">{money(lineTotal(line))}</span></div>
          {line.optionSelections?.map(option => <p key={`${option.option_set_id}@${option.selection_index}`} className="text-[var(--fg-muted)]">{option.group_name}: {option.name}</p>)}
          {line.selectedVariantName && <p className="text-[var(--fg-muted)]">{line.selectedVariantName}</p>}
          {line.comboSelections?.map((selection, index) => <p key={index} className="text-[var(--fg-muted)]">{selection.quantity} × {selection.menuItemName}</p>)}
          {line.modifiers.length > 0 && <p className="text-[var(--fg-muted)]">{line.modifiers.map(modifier => modifier.name).join(', ')}</p>}
          {line.notes && <p className="text-[var(--fg-muted)]">{line.notes}</p>}
        </li>)}</ul>}

        total={subtotal}
        itemCount={itemCount}
        submitting={submitting}
        error={submitError}
        onConfirm={handleConfirm}
        batchConfig={fulfillmentBatchConfig}
        defaultDate={selectedDay}
        restaurantId={restaurantId}
        discountItems={lines.map((l) => ({
          item_id: l.item.id,
          category_id: l.item.category_id ?? 0,
          line_total: lineTotal(l),
          quantity: l.quantity,
        }))}
        onStateChange={setDrawerState}
        initialState={restoredState ?? undefined}
      />
        </aside>
      </div>

      <NewOrderItemModal
        item={modalItem}
        open={modalItem !== null}
        onClose={() => setModalItem(null)}
        onAdd={addLine}
      />

      <NewOrderComboModal
        combo={comboItem}
        restaurantId={restaurantId}
        itemMap={itemMap}
        serieDate={selectedSeriesKey}
        open={comboItem !== null}
        onClose={() => setComboItem(null)}
        onAdd={addLine}
      />


    </div>
  );
}
