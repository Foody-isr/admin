import { assistantEventMediaType, readOrderAssistantStream } from "./order-assistant-stream";
import { bindPortalSession, endPortalSession, isPortalSession, portalRequest } from './portal-session';
import { checkedLoyaltyProgramState, checkedProgramAck, type PendingLoyaltyProgram } from './loyalty-program';
import { isMFAChallenge, requireCompleteAuth, type MFAReply, type MFAPrompt, type MFAResponse } from './mfa';
// Foody Admin API client — restaurant owner/manager portal
// Calls foodyserver at /api/v1/* using JWT auth.

import { parseLoyaltyCheckoutDetail, parseLoyaltyCheckoutPage, parseLoyaltyCloseResult } from './loyalty-checkout';
import type { WalletStampIcon } from './wallet-stamp-icons';

import type {
  Draft,
  DraftPayload,
  ChatPatch as LabChatPatch,
  DraftStatus,
  CommitResult,
  RecipeBrief,
  RecipeVersion,
  DraftImageResult,
  ManualRecipeImportResult,
} from '@/app/[restaurantId]/kitchen/lab/types';
import type { OrderLifecycle } from './orders/lifecycle';
import type { OrderLifecycleV2 } from './orders/lifecycle-v2';
import type { PosDisplayLayout } from './posDisplay';
import {
  startRegistration,
  startAuthentication,
  browserSupportsWebAuthn,
  platformAuthenticatorIsAvailable,
} from '@simplewebauthn/browser';
import { normalizeRichExtraction } from './menu-import/normalize-extraction';
import { decodeTransactionHistory, type TransactionHistory } from './transactions';
import { decodeAshraitCardReceipt, type AshraitCardReceipt } from './ashrait-card-receipt';

import { RUNTIME_API_URL, RUNTIME_WEB_URL } from './runtime-origins';
import {
  commerceProvider, reportCommerceEvent, reportCommercePaymentLink,
  reportRequestFailure, responseTelemetry, telemetryRequestId, type CommerceFailure, type CommerceProvider,
} from './sentry';
import { boundedSupportHistory } from './help/context';

/** A documentation source verified by the public support service. */
export interface SupportSource { id: string; title: string; url: string; lang: 'en' | 'fr' | 'he'; updatedAt: string }
/** A completed documentation-only conversation turn. */
export interface SupportTurn { role: 'user' | 'assistant'; content: string }
/** The public support response carries no restaurant or account data. */
export interface SupportAnswer { answer: string; sources: SupportSource[] }

/** Asks the public assistant without forwarding JWTs, cookies, restaurant IDs or referrers. */
export async function askSupportAssistant(message: string, lang: string, history: SupportTurn[], topic: string, signal: AbortSignal): Promise<SupportAnswer> {
  const response = await fetch(`${RUNTIME_API_URL}/api/v1/public/support/chat`, {
    method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, lang, history: boundedSupportHistory(history), topic }),
  });
  if (!response.ok) throw new Error(response.status === 429 ? 'supportLimit' : 'supportUnavailable');
  const result = await response.json() as SupportAnswer;
  if (typeof result.answer !== 'string' || !result.answer.trim() || !Array.isArray(result.sources)
    || result.sources.some(source => !source || typeof source.title !== 'string' || typeof source.id !== 'string'
      || !/^\/(en|fr|he)\/help\/[a-z0-9-]+\/[a-z0-9-]+$/.test(source.url))) throw new Error('supportUnavailable');
  return result;
}

export const API_URL = RUNTIME_API_URL;

/** Reads the restaurant-wide Foody ledger without contacting a terminal or provider. */
export async function listTransactions(restaurantId: number, options: {
  from?: string; to?: string; q?: string; method?: string; source?: string; limit?: number; offset?: number;
} = {}): Promise<TransactionHistory> {
  const query = new URLSearchParams({ restaurant_id: String(restaurantId) });
  for (const [key, value] of Object.entries(options)) if (value !== undefined && value !== '') query.set(key, String(value));
  return decodeTransactionHistory(await apiFetch<TransactionHistory>(`/api/v1/transactions?${query}`, restaurantId));
}

/** Reads only the masked card copies linked to the selected transaction. */
export async function getTransactionAshraitReceipt(restaurantId: number, key: string, reference: string, signal: AbortSignal): Promise<AshraitCardReceipt> {
  const query = new URLSearchParams({ restaurant_id: String(restaurantId), key });
  const result = await apiFetch<{ receipt: unknown }>(
    `/api/v1/transactions/ashrait-receipt?${query}`, restaurantId, { cache: 'no-store', signal },
  );
  return decodeAshraitCardReceipt(result.receipt, reference);
}

/** Detects this browser's IP on the guest host without forwarding staff credentials. */
export async function getOrderingTestCurrentIP(): Promise<string> {
  const response = await fetch(`${RUNTIME_WEB_URL}/api/ordering-test-ip`, {
    cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error('orderingTestAccessCurrentIPError');
  const data: unknown = await response.json();
  const ip = data && typeof data === 'object' && 'ip' in data ? data.ip : undefined;
  if (typeof ip !== 'string' || ip.length > 45 || !/^[\da-f:.]+$/i.test(ip)) throw new Error('orderingTestAccessCurrentIPError');
  return ip;
}

/** Credential-free basemap configuration for the active restaurant. */
export async function getDeliveryMapConfig(restaurantId: number): Promise<{ provider: 'google'; tile_url: string }> {
  const config = await apiFetch<{ provider: 'google'; tile_url: string }>(`/api/v1/public/delivery/map-config?restaurant_id=${restaurantId}`, restaurantId);
  if (config.provider !== 'google' || !config.tile_url?.startsWith('/api/v1/public/delivery/map/google/')) throw new Error('Map configuration unavailable');
  return config;
}
const SESSION_KEY = 'foody_restaurant_portal_session';
const LEGACY_TOKEN_KEY = 'foody_restaurant_token';
const USER_KEY = 'foody_restaurant_user';
const RIDS_KEY = 'foody_restaurant_ids';
const REMEMBER_KEY = 'foody_remember';

// ─── Types ────────────────────────────────────────────────────────────────────

export type Role = 'superadmin' | 'owner' | 'manager' | 'cashier' | 'waiter' | 'chef' | 'courier';
export type PlanTier = 'starter' | 'premium' | 'enterprise';
export type SubscriptionStatus = 'trial' | 'active' | 'past_due' | 'deactivated' | 'cancelled';
export type OrderStatus =
  | 'pending_review' | 'accepted' | 'in_kitchen' | 'ready'
  | 'served' | 'received' | 'picked_up' | 'delivered' | 'rejected' | 'scheduled'
  | 'ready_for_pickup' | 'ready_for_delivery' | 'out_for_delivery' | 'cancelled' | 'refunded';
export type PaymentStatus = 'unpaid' | 'pending' | 'authorized' | 'partially_paid' | 'paid' | 'refunded';

/** Payment methods staff can record by hand. Mirrors the server's
 *  `manualPaymentMethods` allow-list, which rejects anything else — provider
 *  names ("payplus", "sumit") are written by the provider callbacks alone, so
 *  no manual edit can claim a settlement that never happened. */
export type ManualPaymentMethod = 'cash' | 'credit_card' | 'bank_transfer';

export interface User {
  id: number;
  full_name: string;
  email: string;
  phone: string;
  role: Role;
  created_at: string;
}

/**
 * Restaurant-wide layout of the admin orders table.
 *
 * Both fields are PARTIAL by design: they hold only the columns someone
 * explicitly moved or toggled. A column absent from `visible` falls back to its
 * built-in default, and a column absent from `order` keeps its natural
 * position — so a column shipped in a later release still shows up correctly
 * for restaurants that had already saved a layout.
 */
export interface OrdersTableConfig {
  /** Column keys in the arrangement the admin dragged them into. */
  order: string[];
  /** Explicit show/hide decisions, keyed by column key. */
  visible: Record<string, boolean>;
}

export interface Restaurant {
  module_access?: FoodyModuleAccess;
  id: number;
  owner_id: number;
  name: string;
  slug: string;
  address: string;
  timezone: string;
  /** ISO 3166-1 alpha-2 country used for address lookup. Legacy restaurants use IL. */
  country_code?: string;
  logo_url: string;
  cover_url: string;
  background_color: string;
  cover_display_mode: string;
  cover_focal_x?: number; // 0-100 percent from left, default 50 (center)
  cover_focal_y?: number; // 0-100 percent from top,  default 50 (center)
  description: string;
  /** Source language the owner types in. en | he | fr. Falls back to 'en' if unset. */
  default_locale?: string;
  /**
   * ISO 4217 code prices are denominated in, e.g. "ILS" or "EUR". Unset on
   * restaurants created before Foody left Israel — `DEFAULT_CURRENCY` covers
   * them. This is the display currency only; amounts are stored as plain
   * numbers and are never converted between currencies.
   */
  currency?: string;
  /**
   * First day of the week for weekly editors. 0=Sunday … 6=Saturday
   * (matches JS Date.getDay / Go time.Weekday). Default 1 (Monday);
   * Israeli restaurants typically use 0 (Sunday).
   */
  week_start_day?: number;
  /**
   * Explicit list of weekday numbers (0=Sun … 6=Sat) the restaurant
   * operates. Empty / unset = derive from opening_hours_config (the
   * default). Use `getEffectiveWorkdays(restaurant)` from
   * `@/lib/weeks` to read the resolved value.
   */
  workdays?: number[];
  phone: string;
  delivery_enabled: boolean;
  /** Google Places API key (client-restricted) for address/city autocomplete. Optional. */
  google_places_api_key?: string;
  pickup_enabled: boolean;
  /** Whether guests may choose a future fulfillment slot. */
  scheduling_enabled?: boolean;
  /** Whether fulfillment follows the restaurant's batch calendar. */
  batch_fulfillment_enabled?: boolean;
  dine_in_enabled: boolean;
  /** No classic menu: customers land on the catering shop and Menu is hidden. */
  catering_only?: boolean;
  is_active: boolean;
  opening_hours_config?: OpeningHoursConfig;
  /**
   * Restaurant-wide column layout of the admin orders table, shared by every
   * staff account. Absent until someone customises it, which is how the default
   * layout stays the default for every other restaurant on the platform.
   * See `@/lib/orders/table-config`.
   */
  orders_table_config?: OrdersTableConfig;
  /** Restaurant defaults; each staff user may override these per restaurant. */
  orders_default_date_basis?: DateBasis;
  dashboard_default_date_basis?: DateBasis;
  /** Restaurant-wide population used by the operational dashboard KPIs. */
  dashboard_revenue_mode?: DashboardRevenueMode;
  created_at: string;
}

export interface DisplayPreferences {
  orders_date_basis: DateBasis;
  dashboard_date_basis: DateBasis;
  date_preset_keys: string[];
  orders_date_basis_override?: DateBasis | null;
  dashboard_date_basis_override?: DateBasis | null;
  orders_restaurant_default: DateBasis;
  dashboard_restaurant_default: DateBasis;
}

export interface DisplayPreferencePatch {
  orders_date_basis?: DateBasis;
  dashboard_date_basis?: DateBasis;
  date_preset_keys?: string[];
  reset_orders_date_basis?: boolean;
  reset_dashboard_date_basis?: boolean;
}

/**
 * BatchFulfillmentDay describes one weekly day on which all pre-orders are
 * fulfilled, along with optional time windows per service type. `day` uses
 * weekday numbers (0=Sunday … 6=Saturday). Times are "HH:MM".
 */
export interface BatchFulfillmentDay {
  day: number;
  pickup_start?: string;
  pickup_end?: string;
  delivery_start?: string;
  delivery_end?: string;
}

export type PricingMode = 'standard' | 'by_weight';
export type TableAssignmentMode = 'free' | 'collaborative' | 'strict';

/** Reusable checkout policy assigned to physical devices in this restaurant. */
/** Restaurant-wide names for predefined POS checks. */
export interface TicketGroup {
 id: string; restaurant_id: number; name: string; naming: 'automatic' | 'custom'; names: string[];
 created_at: string; updated_at: string;
}
/** A named open bill, independent of individual kitchen batches. */
export interface OpenTicket {
 id: string; restaurant_id: number; group_id: string | null; name: string; order_type: 'dine_in' | 'pickup' | 'delivery';
 closed_at: string | null; created_at: string; updated_at: string;
}

export interface POSCheckBehavior {
 allow_hold_fire: boolean; collapse_sent: boolean; open_checks_enabled: boolean; open_checks_home: boolean; predefined_tickets: boolean;
}
export interface POSMode {
 check_behavior?: POSCheckBehavior;
 id: string; name: string; device_ids: string[];
 seating_mode: FullServiceSettings['seating_mode']; send_and_stay: boolean;
 coursing_enabled: boolean; auto_progression: boolean;
 tile_size: 'tall' | 'wide'; sort_cart: FullServiceSettings['sort_cart'];
}
/** Staff fulfillment prompts are independent from guest checkout. */
export interface POSFulfillmentMethod {
 id: string; name: string; order_type: 'dine_in' | 'pickup' | 'delivery';
 /** Offer customer details after whole-order fulfillment selection; absent preserves legacy behavior. */
 show_customer_information?: boolean;
 track_preparation?: boolean;
 track_handoff?: boolean;
}
export interface POSFulfillment {
 methods?: POSFulfillmentMethod[];
 prompt: 'never' | 'start' | 'checkout'; default: string;
 enabled: string[];
}
/** Restaurant POS policy, independent of online/QR checkout payment requirements. */
export interface FullServiceSettings {
 check_behavior?: POSCheckBehavior;
 seating_mode: 'disabled' | 'coversOnly' | 'optionalSeats' | 'requiredSeats';
 send_and_stay: boolean;
 coursing_enabled: boolean;
 /** Advance to the next required selection during POS item entry. Defaults to false. */
 auto_progression?: boolean;
 order_entry?: { tile_size: 'tall' | 'wide'; return_to_menu: 'home' | 'previous' };
 fulfillment?: POSFulfillment;
 immediate_category_ids?: number[];
 course_ticket_policy?: 'fired_only' | 'fired_and_held';
 modes?: POSMode[];
 courses: string[];
 show_held_on_kds: boolean;
 sort_cart: 'course' | 'seat' | 'entry';
 comp_reasons: string[];
 void_reasons: string[];
}

export interface DeliverySameDayPolicy {
  enabled: boolean;
  allowed_days: number[];
  restricted_days: number[];
  coverage_zone_ids: number[];
  transit_minutes: number;
  time_mode: 'inherit' | 'restaurant';
}
export interface DeliveryEstimate { date: string; windows: { start: string; end: string }[] }

export interface RestaurantSettings {
  ordering_settings_merge_supported?: boolean;
  opening_hours_config_base?: OpeningHoursConfig | null;
  delivery_same_day_policy?: DeliverySameDayPolicy;
  delivery_same_day_policy_base?: DeliverySameDayPolicy;
  /** Supports conflict-safe three-way saves of restaurant and assigned POS policies. */
  pos_settings_merge_supported?: boolean;
  pos_custom_dining_supported?: boolean;
  pos_fulfillment_customer_information_supported?: boolean;
  pos_fulfillment_tracking_supported?: boolean;
 full_service?: FullServiceSettings;
  /** Require the configured calendar for guest pickup and delivery. */
  preorders_only?: boolean;
  pickup_enabled?: boolean;
  delivery_enabled?: boolean;
  dine_in_enabled?: boolean;
  opening_hours_config?: OpeningHoursConfig;
  id: number;
  restaurant_id: number;
  require_order_approval: boolean;
  /** Safety margin added on top of an item's estimated weight when placing the
   *  card hold for by-weight orders, so the captured amount at weigh-in rarely
   *  exceeds the authorized hold. Percent (e.g. 20 = +20%). Default 20. */
  weight_hold_buffer_percent?: number;
  require_dine_in_prepayment: boolean;
  require_pickup_prepayment?: boolean;
  require_delivery_prepayment?: boolean;
  service_mode: string;
  table_assignment_mode: TableAssignmentMode;
  scheduling_enabled: boolean;
  scheduling_available_hours?: { start: string; end: string; days?: number[] }[];
  // Slot-based scheduling detail (mutually exclusive with batch fulfillment).
  scheduling_min_days_ahead?: number;
  /** Precise default preparation promise. Supersedes the legacy day field. */
  scheduling_lead_time_minutes?: number;
  scheduling_preparation_time_basis?: 'elapsed' | 'opening_hours' | 'custom_start';
  scheduling_preparation_start_time?: string;
  scheduling_preparation_splittable?: boolean;
  scheduling_max_days_ahead?: number;
  scheduling_slot_duration_minutes?: number;
  scheduling_require_prepayment?: boolean;
  tips_enabled: boolean;
  auto_accept_prepaid: boolean;
  auto_send_to_kitchen: boolean;
  auto_send_dine_in_to_kitchen?: boolean | null;
  auto_send_pickup_to_kitchen?: boolean | null;
  auto_send_delivery_to_kitchen?: boolean | null;
  print_poll_interval_seconds?: number;
  rush_mode: boolean;
  // Order-lifecycle profile. "full" (default) keeps the manual step-by-step
  // flow; "simple" auto-marks an order ready when it is ticked done on the
  // production sheet. Absent/unknown values are treated as "full".
  order_workflow?: "full" | "simple";
  // One-click online ordering pause. When orders_paused is true (and
  // orders_paused_until is null or still in the future) all online ordering is
  // blocked, overriding opening hours and both pre-order modes. Send
  // orders_paused_until as an RFC3339 string, or "" to clear it (pause until
  // manually reopened).
  /** Staff-only temporary exception; IPs are never included in public responses. */
  ordering_test_access?: { enabled: boolean; allowed_ips: string[]; expires_at: string | null };
  ordering_test_access_available?: boolean;
  orders_paused?: boolean;
  orders_paused_until?: string | null;
  calendar_closures?: { start_date: string; end_date: string; services: ('pickup' | 'delivery' | 'dine_in')[] }[];
  floor_plan_color_indicators: boolean;
  table_in_service_color: string;
  table_yellow_after_minutes: number;
  table_red_after_minutes: number;
  /** Limits guest-to-staff calls that have not yet been acknowledged. The
   *  counter is scoped to one active table session. */
  table_assistance_rate_limit_enabled?: boolean;
  table_assistance_rate_limit_max_requests?: number;
  table_assistance_rate_limit_window_minutes?: number;
  pickup_prep_time_minutes?: number;
  vat_rate: number;
  /**
   * Refuse every payment that does not go through a payment provider — no
   * cash, no cheque, no staff-recorded settlement.
   *
   * This exists for restaurants that rely on the French administrative
   * tolerance exempting distance sellers from the secured cash-register
   * obligation: it holds only while every payment is intermediated by a bank
   * (card or transfer). One cash order voids it for the whole business, so
   * the restriction has to live in configuration rather than in a habit.
   *
   * The guest app and this admin both honour it, but neither is the guard
   * that matters: the server must reject a non-provider settlement for such
   * a restaurant, since a client can always be bypassed.
   */
  online_payment_only?: boolean;
  cash_payment_policy?: 'disabled' | 'trusted_only' | 'all';
  cash_card_guarantee_required?: boolean;
  cash_card_guarantee_supported?: boolean;
  // Stock management
  // Auto-deactivate a menu item when its linked ingredients reach 0.
  auto_disable_soldout?: boolean;
  // Default predefined-stock unit for new items with weighted sizes:
  //   '' — portions (default), 'g' — grams, 'kg' — kilograms.
  default_stock_unit?: '' | 'g' | 'kg';
  // Delivery — minimum cart total to allow a delivery order (0 = no minimum).
  // Drives the "Min ₪X" pill on the foodyweb hero in delivery mode.
  minimum_order_delivery?: number;
  // Batch fulfillment — pre-orders that all ship on a fixed weekly day.
  // Mutually exclusive with `scheduling_enabled` (slot-based).
  batch_fulfillment_enabled?: boolean;
  batch_cutoff_day?: number; // 0=Sun..6=Sat
  batch_cutoff_time?: string; // "HH:MM"
  // When the next batch's ordering window opens. Defaults match cutoff
  // (zero-gap) on legacy data; set explicitly to introduce a switchover gap.
  /** Manual intake retains delivery days and uses the explicit ordering pause. */
  batch_ordering_mode?: 'calendar' | 'manual';
  batch_order_open_day?: number; // 0=Sun..6=Sat
  batch_order_open_time?: string; // "HH:MM"
  batch_fulfillment_days?: BatchFulfillmentDay[];
  batch_require_prepayment?: boolean;
  // OTP mode for guest checkout (pickup/delivery):
  //   "required" — ask phone + send a code, customer types it back (default)
  //   "skip"     — skip the code entirely, phone is optional (notifications only)
  otp_mode?: 'required' | 'skip';
  // AI ordering assistant (guest-facing concierge on foodyweb)
  ai_assistant_enabled?: boolean;
  ai_assistant_upsell?: boolean;
  ai_assistant_auto_order?: boolean;
  ai_assistant_guidance?: string;
  // Restaurant-specific knowledge (e.g. mined from past WhatsApp orders) that
  // sharpens the assistant: name synonyms, popular pairings, and FAQ answers.
  ai_assistant_aliases?: string;
  ai_assistant_pairings?: string;
  ai_assistant_faq?: string;
  ai_assistant_catalog?: AssistantCatalog;
  // How the assistant proactively offers help: only when tapped, immediately
  // on load, or after a delay (if the cart is still empty).
  ai_assistant_trigger?: 'manual' | 'immediate' | 'delay';
  ai_assistant_trigger_delay?: number; // seconds
}

export interface MenuAvailabilityHour {
  id: number;
  menu_id: number;
  day_of_week: number; // 0=Sun … 6=Sat
  open_time: string;   // "HH:MM" 24h
  close_time: string;  // "HH:MM" 24h
  is_closed: boolean;
}

export interface CategoryAvailabilityHour {
  id: number;
  category_id: number;
  day_of_week: number;
  open_time: string;
  close_time: string;
  is_closed: boolean;
}

export interface Location {
  id: number;
  restaurant_id: number;
  name: string;
  address: string;
  is_active: boolean;
  created_at: string;
}

export interface Menu {
  is_catering?: boolean;
  publication_enabled?: boolean;
  id: number;
  restaurant_id: number;
  name: string;
  sort_order: number;
  is_active: boolean;
  pos_enabled: boolean;
  web_enabled: boolean;
  follows_restaurant_hours: boolean;
  // Gates the batch-aware UX on the carte detail page (week picker + per-batch
  // item filtering). Unrelated to ItemCategory.is_weekly_rotating.
  is_weekly_rotating?: boolean;
  availability_hours?: MenuAvailabilityHour[];
  groups?: MenuGroup[];
  categories?: MenuCategory[]; // Deprecated: use groups
  locations?: Location[];
  pos_display?: PosDisplayLayout;
}

export interface GroupAvailabilityHour {
  id: number;
  menu_group_id: number;
  day_of_week: number;
  open_time: string;
  close_time: string;
  is_closed: boolean;
}

/** One image placed on a "color-title" category banner. Position is the sticker
 *  CENTER as a percent of the banner box; width is a percent of the banner width. */
export interface BannerSticker {
  id: string;
  imageUrl: string;
  xPct: number;
  yPct: number;
  widthPct: number;
  rotationDeg: number;
}

export interface BannerTitleDesign {
  text?: string;
  font?: string;
  size?: number;
  color?: string;
  align?: 'left' | 'center' | 'right';
}

/** Per-category "color + title" banner design (category banner style 'color-title'). */
export interface BannerDesign {
  bgColor?: string;
  title?: BannerTitleDesign;
  stickers?: BannerSticker[];
}

export interface MenuGroup {
  id: number;
  restaurant_id: number;
  menu_id: number;
  parent_id?: number;
  name: string;
  image_url: string;
  /** Banner image focal point (0-100, percent from left/top) → CSS object-position. */
  banner_focal_x?: number;
  banner_focal_y?: number;
  /** Per-category "color + title" banner design. */
  banner_design?: BannerDesign | null;
  sort_order: number;
  pos_enabled: boolean;
  web_enabled: boolean;
  follows_menu_hours: boolean;
  is_hidden: boolean;
  items?: MenuItem[];
  availability_hours?: GroupAvailabilityHour[];
  /** Per-locale name overrides. Source-locale value lives in `name`. */
  translations?: TranslationMap;
}

export interface MenuCategory {
  id: number;
  restaurant_id: number;
  menu_id?: number;
  parent_id?: number;
  name: string;
  image_url: string;
  sort_order: number;
  pos_enabled: boolean;
  web_enabled: boolean;
  follows_menu_hours: boolean;
  is_hidden: boolean;
  is_weekly_rotating?: boolean;
  availability_hours?: CategoryAvailabilityHour[];
  items?: MenuItem[];
  /** Default availability rule for items in this category (null = inherit default). */
  availability_rule_id?: number | null;
}

/** Text requested from a guest when this catalog choice is selected. */
export interface CustomerNoteConfig {
  enabled: boolean;
  label: string;
  placeholder: string;
  required: boolean;
}

export interface MenuItemModifier {
  customer_note?: CustomerNoteConfig | null;
  id: number;
  menu_item_id?: number;
  modifier_set_id?: number;
  name: string;
  kitchen_name: string;
  kitchen_color?: string;
  action: 'add' | 'remove';
  category: string;
  price_delta: number;
  is_active: boolean;
  is_preselected: boolean;
  hide_online: boolean;
  is_required: boolean;
  sort_order: number;
  // Stock consumption: picking this modifier consumes `quantity` of the linked
  // stock/prep item (`unit`). Multi-pick count multiplies consumption at cost time.
  stock_item_id?: number;
  prep_item_id?: number;
  quantity?: number;
  unit?: string;
  /** Per-locale name overrides. Source-locale value lives in `name`. */
  translations?: TranslationMap;
}

/** Item-specific visibility and repetition of a shared modifier group. */
export interface ModifierSelectionConfig {
  /** Descriptive variant positions only; omission preserves required choices. */
  required?: boolean;
  source: '' | 'option' | 'modifier';
  source_id: number;
  choices: { id: number; count: number }[];
  presentation: 'auto' | 'list' | 'characters';
}

export interface ModifierSet {
  selection_config?: ModifierSelectionConfig | null;
  id: number;
  restaurant_id: number;
  name: string;
  display_name: string;
  is_required: boolean;
  allow_multiple: boolean;
  min_selections: number;
  max_selections: number;
  hide_on_receipt: boolean;
  use_conversational: boolean;
  /** Which conversational verbs the palette shows. Empty/absent = all verbs. */
  enabled_verbs?: string[];
  sort_order: number;
  modifiers: MenuItemModifier[];
  menu_items?: { id: number; name: string }[];
  created_at: string;
  /** Per-locale display_name overrides. Source-locale value lives in `display_name`. */
  translations?: TranslationMap;
}

export interface MenuItemVariant {
  size_id?: number | null;
  id: number;
  group_id: number;
  name: string;
  price: number;
  online_price?: number | null;
  sku?: string;
  is_active: boolean;
  sort_order: number;
}

export interface ItemVariantGroup {
  id: number;
  menu_item_id: number;
  title: string;
  sort_order: number;
  variants: MenuItemVariant[];
}

export type ItemType = 'food_and_beverage' | 'combo';

export interface ComboStepItem {
  id?: number;
  combo_step_id?: number;
  menu_item_id: number;
  option_id?: number | null;
  price_delta: number;
  // Off-carte items are dropped by the server resolver at order time unless
  // this is true. Defaults to true (preserves pre-flag behavior); the admin
  // surfaces a toggle on rows where the item is currently off-carte.
  force_off_carte?: boolean;
  menu_item?: MenuItem;
}

export type ComboStepSourceType = 'explicit' | 'group';

/** Per-size pick rule on a group-sourced step (e.g. up to 4 at 500g). */
export interface ComboStepVariantRule {
  size_id?: number | null;
  id?: number;
  variant_label: string;
  min_picks: number;
  max_picks: number;
  sort_order?: number;
}

/** Per-item pick cap override within a step (e.g. "Tuna max 1"). */
export interface ComboStepItemLimit {
  id?: number;
  menu_item_id: number;
  max_qty: number;
}

export interface ComboStep {
  id?: number;
  menu_item_id?: number;
  combo_menu_id?: number;
  name: string;
  description?: string;
  min_picks: number;
  max_picks: number;
  sort_order: number;
  fixed_modifier_name?: string;
  source_type?: ComboStepSourceType;
  source_group_id?: number | null;
  source_variant_label?: string | null;
  source_size_id?: number | null;
  variant_rules?: ComboStepVariantRule[];
  /** Default cap on repeats of any single item in the step (0 = unlimited). */
  max_per_item?: number;
  /** Per-item overrides of max_per_item. */
  item_limits?: ComboStepItemLimit[];
  /** The API can return null before any eligible items have been resolved. */
  items: ComboStepItem[] | null;
}

export interface ComboStepInput {
  name: string;
  description?: string;
  min_picks: number;
  max_picks: number;
  sort_order: number;
  fixed_modifier_name?: string;
  source_type?: ComboStepSourceType;
  source_group_id?: number | null;
  source_variant_label?: string | null;
  source_size_id?: number | null;
  variant_rules?: {
    size_id?: number;
    variant_label?: string;
    min_picks: number;
    max_picks: number;
    sort_order?: number;
  }[];
  max_per_item?: number;
  item_limits?: { menu_item_id: number; max_qty: number }[];
  items: {
    menu_item_id: number;
    option_id?: number | null;
    price_delta: number;
    force_off_carte?: boolean;
  }[];
}

/**
 * Per-locale overrides for an entity's translatable fields. The source-locale
 * value lives in the entity's regular column (name, description, etc.) — it is
 * never stored here. Shape:
 *   { name: { he: '…', en: '…' }, description: { he: '…', en: '…' } }
 */
export type TranslationMap = Partial<Record<string, Partial<Record<'en' | 'he' | 'fr', string>>>>;

export interface CustomerIngredient {
  name: string;
  removable: boolean;
}

/** Customer-safe composition. It never contains recipe quantities or costs.
 * `complete` is required before absence may be treated as a reliable "no". */
export interface MenuItemCustomerFacts {
  ingredients: CustomerIngredient[];
  allergens: string[];
  may_contain: string[];
  dietary_tags: string[];
  complete: boolean;
}

export const EMPTY_CUSTOMER_FACTS: MenuItemCustomerFacts = {
  ingredients: [],
  allergens: [],
  may_contain: [],
  dietary_tags: [],
  complete: false,
};

/** Normalizes older menu payloads where customer_facts or one of its arrays is
 * absent, keeping the item editor safe during rolling deployments. */
export function normalizeMenuItemCustomerFacts(
  value?: Partial<MenuItemCustomerFacts> | null,
): MenuItemCustomerFacts {
  return {
    ingredients: value?.ingredients ?? [],
    allergens: value?.allergens ?? [],
    may_contain: value?.may_contain ?? [],
    dietary_tags: value?.dietary_tags ?? [],
    complete: value?.complete ?? false,
  };
}

/** Conditions for receiving an item on the selected weekdays (0 = Sunday). */
export interface PreparationRule {
  days: number[];
  lead_time_minutes?: number;
  cutoff_days_before?: number;
  cutoff_time?: string;
}

export interface MenuItem {
  id: number;
  category_id: number;
  name: string;
  description: string;
  /** How this item is priced. "standard" (default) uses `price` (or size
   *  variants); "by_weight" charges `price_per_kg` against the weight measured
   *  at fulfillment, with `estimated_weight_grams` driving the pre-auth hold. */
  pricing_mode?: PricingMode;
  /** Price per kilogram, in ₪. Only meaningful when `pricing_mode` is "by_weight". */
  price_per_kg?: number;
  /** Estimated weight per unit, in grams. Drives the card hold amount for
   *  by-weight items before the real weight is known. */
  estimated_weight_grams?: number;
  /** Private staff guidance for the AI ordering assistant (never shown to guests). */
  ai_context?: string;
  /** Verified customer-safe composition used by guest surfaces, POS and AI. */
  customer_facts?: MenuItemCustomerFacts;
  /** Short serving-size label shown under the title when the item has no size
   *  options (e.g. "par personne"). Translatable via the translations map. */
  portion?: string;
  image_url: string;
  /** Ordered additional photos; image_url remains the cover. */
  image_urls?: string[];
  price: number;
  is_active: boolean;
  /** Per-item toggle for the guest "special instructions" field (guest web only).
   *  null/undefined = default (shown); true = shown; false = hidden. */
  allow_notes?: boolean | null;
  /** POS checkout: select the first active variant automatically. Defaults to true. */
  pos_auto_select_first_variant?: boolean;
  /** POS checkout: add new items once their required selections are satisfied. Defaults to false. */
  pos_skip_customization?: boolean;
  /** Show the lowest option price on website order cards, without changing the variants. */
  web_starting_price_only?: boolean;
  /** Combo-level toggle: allow guests to order several of this combo at once.
   *  null/undefined = default (allowed = true); false = single combo only. */
  combo_allow_quantity?: boolean | null;
  /** Component reserved for combos; excluded from standalone website selections. */
  combo_only?: boolean;
  item_type: ItemType;
  sort_order: number;
  rotation_group?: string;
  modifiers?: MenuItemModifier[];
  modifier_sets?: ModifierSet[];
  variant_groups?: ItemVariantGroup[];
  option_sets?: OptionSet[];
  combo_steps?: ComboStep[];
  prep_time_mins?: number;
  recipe_notes?: string;
  recipe_steps?: RecipeStep[];
  /** Per-locale name/description overrides. Source-locale is never stored here. */
  translations?: TranslationMap;
  /** Uses recipe availability while retaining dormant manual pools for frozen orders. */
  stock_from_recipe?: boolean;
  /** Recipe-aware availability rule assignment (null = inherit category/default). */
  availability_rule_id?: number | null;
  /** Staff "86" switch: 'auto' | 'force_available' | 'force_sold_out'. */
  availability_override?: AvailabilityOverride;
  /** Optional per-item manual stock count for restaurants not tracking
   *  recipes yet. When set (and the item has no recipe), availability follows
   *  the item's rule based on this number; it decrements as orders come in.
   *  null = not tracked (unlimited unless a recipe constrains it). */
  stock_quantity?: number | null;
  /** How predefined stock is tracked. "" / "count" = one shared counter
   *  (`stock_quantity`); "per_variant" = a separate count per size, stored on
   *  each option (see `OptionSetOption.stock_remaining`); "measure" = a g/ml
   *  budget. Empty when predefined stock isn't used. */
  stock_mode?: string;
  stock_revision?: number;
  /** Display unit for weight/volume-based predefined stock ("g"/"kg"/"ml"/"l"),
   *  empty for portion counts. In "measure" mode the value is stored in the base
   *  unit (g or ml) and this only drives how it's shown/entered. In "per_variant"
   *  mode it is a display hint: the per-option values stay portion counts, and the
   *  admin renders them as weight (count x size weight) when this is set. */
  stock_unit?: string;
  /** Immediate-sale channel ("Disponible maintenant"). "" = pre-order only;
   *  "surplus" = pre-orderable in the weekly lot before the cutoff AND sellable
   *  as same-day surplus after the cutoff while count stock remains;
   *  "standalone" = never in the lot, sold same-day whenever count stock remains.
   *  Requires count stock. NOT exclusive with a preparation notice: the notice is
   *  the made-to-order promise, immediate sale is the exception counted stock on
   *  the shelf lets a guest skip. */
  immediate_sale_mode?: ImmediateSaleMode;
  /** Item's own preparation notice, in MINUTES. null/absent inherits the
   *  restaurant default (Réglages → Commandes). Batch collection dates read it
   *  rounded up to whole days, so 90 minutes still means "not today". */
  preparation_lead_time_minutes?: number | null;
  /** Null inherits the fixed notice; unlisted weekdays cannot be fulfilled. */
  preparation_schedule?: PreparationRule[] | null;
  /** Computed (read-only) availability stamped onto staff menu responses. */
  availability_state?: AvailabilityState;
  buildable_count?: number | null;
  availability_bottleneck?: string;
  /** Per-item overrides on attached modifier sets — present only for sets
   *  with at least one non-null override. The values in `modifier_sets`
   *  are already effective (set defaults with overrides applied). */
  modifier_set_overrides?: ModifierSetItemOverrideRow[];
}

export interface ModifierSetItemOverrideRow {
  selection_config?: ModifierSelectionConfig | null;
  modifier_set_id: number;
  menu_item_id: number;
  min_selections_override?: number | null;
  max_selections_override?: number | null;
  is_required_override?: boolean | null;
}

export interface ModifierSetItemOverridesInput {
  selection_config?: ModifierSelectionConfig | null;
  min_selections?: number | null;
  max_selections?: number | null;
  is_required?: boolean | null;
}

export interface OrderItemModifier {
  id: number;
  order_item_id: number;
  menu_item_modifier_id: number;
  name: string;
  action: string;
  price_delta: number;
}

export interface OptionSelection {
  option_set_id: number; option_id: number; selection_index: number;
  group_name?: string; name?: string; note?: string;
}

export interface OrderItem {
  source_menu_id?: number; source_menu_name?: string;
  option_selections?: OptionSelection[];
  /** Preparation override; empty/absent inherits the order method. */
  dining_option?: string;
  dining_option_label?: string;
  dining_option_version?: number;
  /** Immutable financial/production adjustment; original price snapshots remain. */
  adjustment?: { kind: 'comp' | 'void'; reason: string; at: string } | null;
  /** Numbered table seat; absent/null means shared by the table. */
  seat_number?: number | null;
  seat_numbers?: number[];
  id: number;
  menu_item_id: number;
  name: string;
  price: number;
  quantity: number;
  notes?: string;
  /** Pricing snapshot for by-weight lines. "standard" (default) prices via
   *  `price`; "by_weight" prices `price_per_kg` × actual weight at fulfillment. */
  pricing_mode?: PricingMode;
  /** Price per kilogram snapshotted at order time (by-weight lines only). */
  price_per_kg?: number;
  /** Estimated weight per unit in grams, snapshotted at order time. */
  estimated_weight_grams?: number;
  /** Actual weighed grams captured by staff at fulfillment. null until weighed. */
  actual_weight_grams?: number | null;
  selected_variant_id?: number;
  selected_variant_name?: string;
  selected_variant_price?: number;
  // variant_portion is a formatted label like "250 g" / "1 kg", snapshotted
  // at order creation from the recipe. Empty/undefined when no portion mass
  // is computable for the item+variant (no recipe, no numeric variant name).
  variant_portion?: string;
  modifiers?: OrderItemModifier[];
  combo_item_id?: number;
  combo_group?: string;
  /** Which combo step this pick came from. Snapshotted at order time; nil on
   *  pre-feature rows (re-derived when editing a combo's composition). */
  combo_step_id?: number;
  combo_substitution?: boolean;
  combo_name?: string;
  combo_price?: number;
  // Snapshot of the item's category at order time. NULL on older/fake rows
  // that pre-date the snapshot migration — render those under an "Other" bucket.
  category_id?: number;
  category_name?: string;
  /** Set once a settled payment has covered this line; null = added but not yet paid for. */
  billed_at?: string | null;
  billed_invoice_number?: string;
}

/** Event requirements and answers frozen on a staff-prepared order. */
export interface OrderEventConfig {
 name: string; guests: number; event_date: string; event_time: string; venue: string; contact: string; notes: string;
 require_guests: boolean; require_date: boolean; require_time: boolean; allow_date_change?: boolean;
 payment_mode: 'none' | 'full' | 'deposit' | 'hold' | 'deposit_hold';
 revision?: number; hold_type?: 'fixed' | 'percent'; hold_value?: number; hold?: {status:'pending'|'declined'|'verified';amount_minor:number;currency:string;verified_at?:string;transaction_id?:string;reference?:string}; deposit_type: 'fixed' | 'percent'; deposit_value: number;
 balance_due_date: string; finalized_at?: string;
}

export interface Order {
  event_config?: OrderEventConfig;
  /** Read-only independent lifecycle facts for this Order ID. */
  lifecycle?: OrderLifecycle | null;
  lifecycle_v2?: OrderLifecycleV2 | null;
	/** Selected contact from staff read metadata; never part of the persisted order. */
	customer_whatsapp_phone?: string;
  dining_option?: string;
  dining_option_label?: string;
  dining_option_is_default?: boolean;
  pos_discount_rules?: POSDiscountSelection[];
  delivery_zone_id?: number;
  delivery_schedule?: DeliverySchedule;
  delivery_slot_pending?: boolean;
  delivery_estimate?: DeliveryEstimate | null;
  check_id?: string | null;
  course_name?: string;
  kitchen_held?: boolean;
  assigned_staff_id?: number | null;
  id: number;
  restaurant_id: number;
  order_type: 'dine_in' | 'pickup' | 'delivery';
  order_source?: string;
  status: OrderStatus;
  payment_status: PaymentStatus;
  payment_method?: string;
  pending_payment_provider?: string;
  pending_payment_started_at?: string;
  /** Settlement lifecycle for by-weight orders paid via card hold. "" = not a
   *  held order; "held" = card pre-authorized, awaiting weigh-in; "captured" =
   *  final weight confirmed and charged; "released" = hold voided;
   *  "over_hold_flagged" = final total exceeded the hold, needs staff attention. */
  settlement_status?: '' | 'held' | 'captured' | 'released' | 'over_hold_flagged';
  /** Amount authorized on the customer's card (₪) while awaiting weigh-in. */
  hold_amount?: number;
  /** Amount actually captured (₪) after weights were confirmed. */
  captured_amount?: number;
  customer_name: string;
  customer_name_order_only?: boolean;
  customer_phone: string;
  total_amount: number;
  items: OrderItem[];
  created_at: string;
  updated_at?: string;
  table_number?: string;
  table_code?: string;
  is_scheduled?: boolean;
  scheduled_for?: string;
  fulfillment_series_key?: string;
  scheduled_pickup_window_start?: string;
  scheduled_pickup_window_end?: string;
  scheduled_accepted_at?: string;
  // Staff "add to production plan" override. When true the order appears on the
  // production sheet regardless of scheduling/payment (see setOrderForceProduction).
  force_production?: boolean;
  // Which stage of the restaurant's configured pipeline the order sits in
  // (see OrderWorkflow below). The server has always sent this; it lets the
  // stepper resolve the exact stage instead of inferring one from the status,
  // which matters when a custom workflow has two stages of the same kind.
  workflow_stage_id?: number | null;
  accepted_at?: string;
  in_kitchen_at?: string;
  ready_at?: string;
  completed_at?: string;
  // Courier assignment (delivery orders)
  courier_id?: number | null;
  courier_name?: string;
  courier_phone?: string;
  courier_assigned_at?: string;
  /** Delivery tour this order was placed on, when it came in through one.
   *  Preloaded on every staff order list (never served on a guest route). */
  tour_id?: number | null;
  tour?: { id: number; name: string; delivery_date?: string } | null;
  delivery_address?: string;
  delivery_city?: string;
  delivery_entrance_confirmed_at?: string;
  delivery_latitude?: number | null;
  delivery_longitude?: number | null;
  delivery_floor?: string;
  delivery_apt?: string;
  delivery_entry_code?: string; // building entry code ("code immeuble" / digicode)
  delivery_notes?: string;
  // Zone-based delivery fee charged for this order. Already folded into
  // total_amount by the server; omitted (undefined) for non-delivery orders or
  // zones without a fee. Treat missing as 0.
  delivery_fee?: number;
  // Answers to the owner's custom checkout-form fields, keyed by field id (e.g.
  // { code_immeuble: "A12" }). Labels are resolved from the restaurant's
  // checkout_config. Empty/false answers are omitted server-side.
  custom_fields?: Record<string, string | number | boolean> | null;
  // Public receipt page token (foodyweb /receipt/[token]). Set at order creation;
  // absent only on very old orders that predate tokenization.
  receipt_token?: string;
  // Optional confirmation email captured at checkout (e.g. Google sign-in). May be absent.
  customer_email?: string;
  // Language the customer ordered in (he/fr/en), captured from foodyweb's display
  // locale at checkout. Absent on staff-created orders and orders placed before
  // this was recorded — consumers fall back to the restaurant's default_locale.
  customer_locale?: string;
  // Payment-provider metadata serialized from the server's ExternalMeta
  // (e.g. Summit's document_id on a paid order). Shape is provider-specific.
  external_metadata?: Record<string, unknown> | null;
  // Outstanding amount (₪) for items added after the order was paid. Server
  // omits this field (undefined) when there is nothing outstanding.
  balance_due?: number;
  // Discount applied to this order. discount_amount is the total reduction (₪)
  // already folded into total_amount. discount is the snapshot of the applied
  // discount rule. discount_source is 'code' | 'manual' | '' (or absent).
  discount_amount?: number;
  discount_source?: string;
  discount?: { code?: string; type: string; value: number; scope: string; reason?: string };
}

export interface StaffMember {
  job_ids?: number[];
  employee_reference?: string;
  id: number;
  full_name: string;
  email: string;
  phone: string;
  address?: string;
  courier_final_address?: string;
  courier_final_same_as_address?: boolean;
  courier_default_end_address?: string;
  role: Role;
  role_id?: number;
  role_name?: string;
  is_default_courier?: boolean;
  invite_status?: 'pending' | 'expired' | 'active' | 'not_invited' | 'delivery_link';
  pos_pin_configured?: boolean;
  pos_pin_required?: boolean;
  table_assignment_eligible: boolean;
  unrestricted_table_access: boolean;
  last_login_at?: string;
}

export interface StaffTableAssignment {
  user_id: number;
  table_ids: number[];
  section_ids: number[];
  floor_plan_ids: number[];
  effective_table_ids: number[];
}

export interface StaffShiftSummary {
  id: number;
  restaurant_id: number;
  user_id: number;
  pos_device_id?: number;
  started_at: string;
  ended_at?: string;
  start_method: 'password' | 'pin' | string;
  end_reason?: string;
  staff_name: string;
  staff_email: string;
  role_name: string;
  duration_seconds: number;
  order_count: number;
  table_count: number;
  sales_total: number;
}

/** A revocable credential that authorizes FoodyPOS access on an installation. */
export interface POSAccessCredential {
  id: number;
  restaurant_id: number;
  name: string;
  enrolled_by_user_id: number;
  enrolled_by_name: string;
  last_used_at?: string;
  expires_at: string;
  revoked_at?: string;
  created_at: string;
  updated_at: string;
}

export interface Subscription {
  id: number;
  restaurant_id: number;
  status: SubscriptionStatus;
  plan_tier: PlanTier;
  payplus_recurring_uid?: string;
  card_last_four?: string;
  card_brand?: string;
  current_period_start?: string;
  current_period_end?: string;
  trial_ends_at?: string;
  grace_period_until?: string;
  created_at: string;
  updated_at: string;
}

export interface SubscriptionEvent {
  id: number;
  subscription_id: number;
  event_type: string;
  amount?: number;
  currency?: string;
  created_at: string;
}

export interface SubscriptionDetail extends Subscription {
  events: SubscriptionEvent[];
}

// ─── Order-page info placement ────────────────────────────────────────
// Which restaurant-info items appear in the order page's metadata bar (per
// order mode) vs the "Plus" modal. Mirrors order_page_info on the server and
// the OrderPageInfo type in foodyweb. Stored snake_case.
export type OrderPageBarItem =
  | 'batch_week' | 'hours' | 'min_order' | 'fulfilment_time' | 'wifi'
  | 'instagram' | 'whatsapp' | 'facebook' | 'tiktok' | 'more';
export type OrderPageModalSection =
  | 'about' | 'hours' | 'address' | 'contact' | 'social' | 'custom_text';
export type OrderPageNavigationStyle =
  | 'hidden' | 'inline' | 'buttons' | 'banner';
export type OrderPageNavigationShape =
  | 'square' | 'soft' | 'rounded' | 'pill';
export type OrderPageNavigationShadow =
  | 'none' | 'soft' | 'strong';
export interface OrderPageNavigationAppearance {
  surface_color?: string;
  text_color?: string;
  muted_text_color?: string;
  border_color?: string;
  button_background_color?: string;
  button_text_color?: string;
  button_border_color?: string;
  shape?: OrderPageNavigationShape;
  shadow?: OrderPageNavigationShadow;
  font_family?: string;
  font_weight?: number;
  label_font_size_desktop?: number;
  label_font_size_mobile?: number;
  description_font_size_desktop?: number;
  description_font_size_mobile?: number;
  letter_spacing?: number;
  uppercase?: boolean;
}
export interface OrderPageNavigation {
  desktop_style: OrderPageNavigationStyle;
  mobile_style: OrderPageNavigationStyle;
  featured_page_slug?: string;
  featured_label?: string;
  featured_description?: string;
  discover_enabled: boolean;
  discover_label?: string;
  discover_page_slugs: string[];
  /** Optional visual overrides. Missing fields preserve the historical renderer. */
  appearance?: OrderPageNavigationAppearance;
}
export interface OrderPageInfo {
  bar: {
    pickup: OrderPageBarItem[];
    delivery: OrderPageBarItem[];
    dine_in: OrderPageBarItem[];
  };
  modal: OrderPageModalSection[];
  modal_text?: string;
  navigation?: OrderPageNavigation;
}

/** Optional per-section color overrides (hex strings). Any omitted section or
 *  field falls back to the global theme token for that color. */
export interface CategoryBarColors {
  bg?: string;
  text?: string;
  accent?: string;
  divider?: string;
  activeBg?: string;
  activeText?: string;
  searchBg?: string;
  searchText?: string;
  iconBg?: string;
  icon?: string;
  cartBg?: string;
  cartText?: string;
}

export interface SectionColors {
  navbar?: { bg?: string; text?: string };
  hero?: { bg?: string; text?: string };
  metadata?: { bg?: string; text?: string };
  categoryBar?: CategoryBarColors;
  categoryBarSticky?: CategoryBarColors;
  /** Catering shop: bg, buttons/accent, and button-label text. */
  catering?: { bg?: string; text?: string; accent?: string };
}

export interface NavbarCtaSurfaceStyle {
  variant?: 'filled' | 'outline' | 'ghost';
  bg?: string;
  text_color?: string;
  border_color?: string;
}

export interface WebsiteConfig {
  id: number;
  restaurant_id: number;
  // Theme system (menu/order page)
  theme_id: string;
  pairing_id: string;
  brand_color: string | null;
  layout_default: 'compact' | 'magazine';
  /** Initial menu layout on phones. Empty = follow layout_default. */
  layout_default_mobile: '' | 'compact' | 'magazine';
  // Landing-page concerns
  hero_layout: string;
  welcome_text: string;
  tagline: string;
  social_links: Record<string, string>;
  show_address: boolean;
  show_phone: boolean;
  show_hours: boolean;
  favicon_url: string;
  hero_cta_text: string;
  mid_cta_enabled: boolean;
  mid_cta_title: string;
  mid_cta_body: string;
  mid_cta_btn_text: string;
  footer_text: string;
  navbar_style: string;
  navbar_color: string;
  logo_size: number;
  hide_navbar_name: boolean;
  /** Landing navbar customization. navbar_style 'overlay' = transparent over the
   *  hero, solid on hover; the two states can use different logos and text
   *  colors. navbar_color is the solid-state background. */
  navbar_logo_position?: 'left' | 'center' | 'right';
  navbar_scrolled_logo_url?: string;
  navbar_text_color?: string;
  navbar_overlay_text_color?: string;
  navbar_cta?: {
    enabled?: boolean;
    text?: string;
    link?: string;
    bg?: string;
    text_color?: string;
    border_color?: string;
    /** Button style. shape = corner radius; size = padding scale; variant = fill treatment. */
    shape?: 'pill' | 'rounded' | 'square';
    size?: 'sm' | 'md' | 'lg';
    variant?: 'filled' | 'outline' | 'ghost';
    transparent?: NavbarCtaSurfaceStyle;
    solid?: NavbarCtaSurfaceStyle;
  } | null;
  /** Navbar composition: inline page links on/off, and the hamburger drawer
   *  button ('mobile' = phones only, 'always', or 'off'). */
  navbar_show_links?: boolean;
  navbar_hamburger?: 'mobile' | 'always' | 'off';
  /** Navbar typography: a navbar-specific font family (links + restaurant name)
   *  plus weight/size/letter-spacing/uppercase. */
  navbar_font?: string;
  navbar_type?: { weight?: number; size?: number; letter_spacing?: number; uppercase?: boolean } | null;
  /** Inline nav-link visual treatment. */
  navbar_link_style?: 'text' | 'underline' | 'pill' | 'bordered';
  /** Per-(page-type × device) navigation composition (Phase B). NULL ⇒ derived
   *  from the legacy navbar_* fields. */
  nav_layout?: NavLayout | null;
  hide_hero_logo: boolean;
  /** Background of the rounded-square logo box on the order-page hero. Default 'white'. */
  hero_logo_bg: 'white' | 'black';
  /** Order-page cover composition. 'card' (default) shows the logo box with the
   *  restaurant name + tagline; 'logo' centers the logo alone on the cover;
   *  'bare' keeps the logo at the card position without box, name or tagline. */
  hero_cover_layout: 'card' | 'logo' | 'bare';
  /** Scales the cover logo, as a percentage of its default size (100 = default). */
  hero_logo_size: number;
  custom_palette?: {
    mode: 'light' | 'dark';
    bg: string;
    surface: string;
    accent: string;
    ink: string;
    /** Text color for category banners/dividers. Optional — inherits `ink`
     *  on the customer-facing app when unset. */
    categoryInk?: string;
    /** Background fill of the search field. Optional — inherits the muted
     *  surface on the customer-facing app when unset. */
    searchBg?: string;
    /** Text color for item/combo detail modals ("fiches"). Optional — inherits
     *  `ink` on the customer-facing app when unset. */
    menuText?: string;
  } | null;
  /** Optional per-section color overrides; omitted section/field inherits the theme. */
  section_colors?: SectionColors | null;
  hero_name_font: string;
  category_banner_style: '' | 'image-overlay' | 'image-only' | 'text-block' | 'striped-rule' | 'color-title' | 'none';
  category_banner_overlay: number;
  category_banner_fit: '' | 'cover' | 'contain' | 'natural';
  category_banner_fit_mobile: '' | 'cover' | 'contain' | 'natural';
  /** Per-role typography overrides for the order/menu page. Opaque blob (camelCase keys) read verbatim by foodyweb. */
  typography?: TypographyOverrides | null;
  /** Custom pages beyond home + menu. Each renders at /r/<slug>/<page.slug> and shows in the nav. */
  pages?: WebsitePageMeta[] | null;
  landing_enabled: boolean;
  /** Whether the customer Stories/Reels page is shown. */
  stories_enabled?: boolean;
  /** Whether public navigation shows the guest order-history destination. */
  show_orders_link?: boolean;
  checkout_config?: CheckoutConfig | null;
  order_page_info?: OrderPageInfo | null;
  order_type_selector?: OrderTypeSelectorConfig | null;
  // Draft / publish workflow (added in v2)
  draft_dirty?: boolean;
  draft_saved_at?: string | null;
  published_at?: string | null;
}

export interface OrderTypeSelectorConfig {
  shape?: 'pill' | 'rounded' | 'square';
  size?: 'sm' | 'md' | 'lg';
  variant?: 'filled' | 'outline' | 'ghost';
  bg?: string;
  text_color?: string;
  border_color?: string;
}

// ─── Typography overrides ────────────────────────────────────────────────
// Stored as an opaque JSON blob on WebsiteConfig.typography (the server never
// inspects its internals). foodyweb reads the SAME camelCase shape verbatim in
// lib/themes/typography.ts — keep the two in sync.
export type TypographyRoleKey = 'categoryBar' | 'categoryTitle' | 'itemName' | 'itemPrice' | 'itemDescription' | 'navigation'
  | 'orderEntryTitle' | 'orderEntryOption' | 'orderCatalogueTitle' | 'orderPickupTitle' | 'orderDeliveryTitle';

export interface TypographyRoleOverride {
  /** Curated font family. Empty/absent = inherit the pairing's font. */
  font?: string;
  /** Size multiplier relative to the role's base size. 1 = unchanged. */
  sizeMult?: number;
  /** Font weight (100-900). Absent = keep the section's default weight. */
  weight?: number;
  /** Text case. Absent = Auto (keep the theme's behavior). */
  transform?: 'uppercase' | 'none';
  /** Text color for this semantic role. Empty/absent = inherit the theme. */
  color?: string;
}

/** One uploaded font file = one @font-face at a given weight/style. A custom
 *  family groups several of these (e.g. Léger 300 + Solide 700). */
export interface FontFace {
  /** S3 source of the font file. */
  url: string;
  /** S3 object key — kept so the file can be deleted when the font/variant is removed. */
  key?: string;
  /** CSS @font-face format() hint: 'woff2' | 'woff' | 'truetype' | 'opentype'. */
  format?: string;
  /** Weight this file provides (100-900). Absent = unweighted (matches any). */
  weight?: number;
  /** 'italic' when the file is an italic/oblique cut. Absent = normal. */
  style?: 'normal' | 'italic';
}

/** A font the restaurant added to its own library, beyond the curated list.
 *  Three kinds share this shape:
 *   - Google Fonts picked from the browser (no `url`/`faces`): weights are
 *     stored so foodyweb can load the real axes.
 *   - Single-file custom fonts (`url` set, `category: 'custom'`): one uploaded
 *     file loaded via @font-face.
 *   - Multi-variant custom fonts (`faces` set): several uploaded files grouped
 *     under one family, each an @font-face at its own weight/style. `weights`
 *     lists the covered weights so the style picker offers them.
 *  Presence of `url` or `faces` marks a custom (uploaded) font. */
export interface ExtraFont {
  family: string;
  category: 'sans' | 'serif' | 'display' | 'handwriting' | 'mono' | 'custom';
  weights: number[];
  supportsHebrew: boolean;
  /** Single-file custom source (S3). Legacy/simple case; `faces` supersedes it. */
  url?: string;
  /** CSS @font-face format() hint for the single-file `url`. */
  format?: string;
  /** Multi-variant custom faces — one uploaded file per weight/style. */
  faces?: FontFace[];
}

export interface TypographyOverrides {
  /** Global website design. Page/section overrides remain more specific. */
  site?: {
    template?: string;
    headingFont?: string;
    bodyFont?: string;
    headingSizeMult?: number;
    bodySizeMult?: number;
    headingWeight?: number;
    bodyWeight?: number;
    buttonShape?: 'pill' | 'rounded' | 'square';
  };

  roles?: Partial<Record<TypographyRoleKey, TypographyRoleOverride>>;
  /** Restaurant-curated Google Fonts additions, offered alongside the curated list. */
  extraFonts?: ExtraFont[];
  /** Font weight for the hero restaurant name. Absent = hero's default weight. */
  heroWeight?: number;
}

// Custom website page metadata. Stored on WebsiteConfig.pages; the page's
// content is the set of WebsiteSection rows whose `page` equals the slug.
export interface WebsitePageMeta {
  slug: string;
  label: string;
  sort_order: number;
  /** Show this page in the horizontal top nav. Defaults to true when omitted. */
  show_in_nav?: boolean;
  /** Treat this custom page as a "shopping" page (drops the full top nav, uses
   *  the shopping navigation). Defaults to false (content page). */
  is_shopping?: boolean;
}

/** A single navbar composition mode for one device.
 *  full = logo + inline links + CTA; slim = a thinner bar with links + CTA and no logo;
 *  compact = floating hamburger + CTA + logo; compact_no_logo = the same task bar without branding;
 *  hidden = no top bar. */
export type NavMode = 'full' | 'slim' | 'compact' | 'compact_no_logo' | 'hidden';
export type NavLayoutSide = { desktop: NavMode; mobile: NavMode };
/** Per-page-type navigation composition. content = landing + content pages;
 *  shopping = order, catering, and custom pages flagged shopping. */
export type CompactNavigationStyle = {
  hamburger_position?: 'left' | 'right';
  actions_position?: 'left' | 'right';
  icon_color?: string;
  button_background_color?: string;
};
export type NavLayout = {
  header?: import("./website-v3/header").WebsiteHeader;
  content: NavLayoutSide;
  shopping: NavLayoutSide;
  compact_navigation?: CompactNavigationStyle;
};

// ─── Checkout-form builder ──────────────────────────────────────────────
// Mirrors foodyserver/internal/restaurants/checkout_config.go. Null/undefined
// means "use legacy flow" — the foodyweb checkout falls back to the hard-coded
// fields it had before this feature shipped.

export type CheckoutFieldKind = 'builtin' | 'custom';
export type CheckoutFieldType = 'text' | 'textarea' | 'tel' | 'email' | 'select' | 'checkbox';
export type CheckoutVisibilityOperator = 'equals' | 'not_empty' | 'one_of';

export interface CheckoutVisibilityRule {
  field: string;
  operator: CheckoutVisibilityOperator;
  value?: string | number | boolean;
  values?: string[];
}

export interface CheckoutOption {
  value: string;
  label?: Record<string, string>;
}

export interface CheckoutFieldConfig {
  id: string;
  kind: CheckoutFieldKind;
  type?: CheckoutFieldType;
  enabled: boolean;
  required: boolean;
  label?: Record<string, string>;
  placeholder?: Record<string, string>;
  options?: CheckoutOption[];
  visible_when?: CheckoutVisibilityRule | null;
}

export interface CheckoutFormConfig {
  require_auth: boolean;
  address_autocomplete?: boolean;
  date_only?: boolean;
  fields: CheckoutFieldConfig[];
}

/** Owner-controlled digital receipt content; omitted flags inherit the defaults. */
export type ReceiptConfig = {
  title?: Record<string, string>;
  message?: Record<string, string>;
  layout?: "comfortable" | "compact";
  show_logo?: boolean;
  show_address?: boolean;
  show_phone?: boolean;
  show_status?: boolean;
  show_customer_info?: boolean;
  show_print?: boolean;
  show_share?: boolean;
  show_order_history?: boolean;
  show_new_order?: boolean;
};

export interface CheckoutConfig {
  offer_sign_in?: boolean;
  delivery?: CheckoutFormConfig | null;
  pickup?: CheckoutFormConfig | null;
  confirmation?: ConfirmationConfig | null;
  receipt?: ReceiptConfig | null;
  // When true, the guest order page's fulfilment chip is read-only (no
  // "Modifier" affordance) and the customer picks pickup/delivery only at
  // checkout. Mirrors foodyserver CheckoutConfig.LockOrderType.
  lock_order_type?: boolean;
}

export interface ConfirmationAction {
  id: string;
  kind: 'builtin' | 'custom';
  enabled: boolean;
  label?: Record<string, string>;
  config?: Record<string, unknown>;
}

export interface ConfirmationFAQ {
  question?: Record<string, string>;
  answer?: Record<string, string>;
}

// ConfirmationDelivery controls what delivery / courier info the confirmation
// page surfaces. Mirrors the server's restaurants.ConfirmationDelivery.
export interface ConfirmationDelivery {
  show_courier?: boolean;
  show_eta?: boolean;
  note?: string;
}

export interface ConfirmationConfig {
  show_order_date?: boolean;
  title?: Record<string, string>;
  subtitle?: Record<string, string>;
  actions?: ConfirmationAction[];
  faq?: ConfirmationFAQ[];
  delivery?: ConfirmationDelivery;
}

// Built-in confirmation action ids — order matches what the foodyweb tracking
// page shows by default before any owner customisation.
export const BUILTIN_CONFIRMATION_ACTIONS: ReadonlyArray<{ id: string; defaultEnabled: boolean }> = [
  { id: 'track_order',  defaultEnabled: true  },
  { id: 'view_receipt', defaultEnabled: true  },
  { id: 'new_order',    defaultEnabled: true  },
  { id: 'whatsapp',     defaultEnabled: false },
];

export function defaultConfirmationConfig(): ConfirmationConfig {
  return {
    actions: BUILTIN_CONFIRMATION_ACTIONS.map((a) => ({
      id: a.id,
      kind: 'builtin' as const,
      enabled: a.defaultEnabled,
    })),
    faq: [],
  };
}

// Built-in field catalogue per order type. The IDs match the server's
// builtinDeliveryFields / builtinPickupFields maps. Owners can disable, retitle,
// reorder, and toggle required, but the mapping to Order columns is fixed.
export const BUILTIN_DELIVERY_FIELDS: ReadonlyArray<{ id: string; type: CheckoutFieldType; defaultRequired: boolean }> = [
  { id: 'customer_first_name', type: 'text',  defaultRequired: false },
  { id: 'customer_name',    type: 'text',     defaultRequired: true  },
  { id: 'customer_phone',   type: 'tel',      defaultRequired: true  },
  { id: 'customer_email',   type: 'email',    defaultRequired: true  },
  { id: 'delivery_address', type: 'text',     defaultRequired: true  },
  { id: 'delivery_city',    type: 'text',     defaultRequired: true  },
  { id: 'delivery_floor',   type: 'text',     defaultRequired: false },
  { id: 'delivery_apt',     type: 'text',     defaultRequired: false },
  { id: 'delivery_entry_code', type: 'text',  defaultRequired: false },
  { id: 'delivery_notes',   type: 'textarea', defaultRequired: false },
  { id: 'whatsapp_number',  type: 'tel',      defaultRequired: false },
];

export const BUILTIN_PICKUP_FIELDS: ReadonlyArray<{ id: string; type: CheckoutFieldType; defaultRequired: boolean }> = [
  { id: 'customer_first_name', type: 'text', defaultRequired: false },
  { id: 'customer_name',   type: 'text',     defaultRequired: true  },
  { id: 'customer_phone',  type: 'tel',      defaultRequired: true  },
  { id: 'customer_email',   type: 'email',    defaultRequired: true  },
  { id: 'pickup_notes',    type: 'textarea', defaultRequired: false },
  { id: 'whatsapp_number', type: 'tel',      defaultRequired: false },
];

// Builtins that are part of the catalogue (offered as addable chips) but OFF in
// the default/legacy form, so opening the editor never silently introduces them.
const OPT_IN_BUILTINS = new Set(['whatsapp_number', 'customer_first_name', 'customer_email']);

export function legacyCheckoutForm(orderType: 'delivery' | 'pickup'): CheckoutFormConfig {
  const fields = (orderType === 'delivery' ? BUILTIN_DELIVERY_FIELDS : BUILTIN_PICKUP_FIELDS).map((f) => ({
    id: f.id,
    kind: 'builtin' as const,
    enabled: !OPT_IN_BUILTINS.has(f.id),
    required: f.defaultRequired,
  }));
  return { require_auth: true, fields };
}

export interface ThemeCatalogEntry {
  id: string;
  name: string;
  description: string;
  mode: 'dark' | 'light';
  preview: { swatches: [string, string, string, string]; sampleImage: string };
  suggestedFor: string[];
  tokens: Record<string, unknown>;
  layout: Record<string, unknown>;
}

export interface TypographyPairingEntry {
  id: string;
  name: string;
  description: string;
  pairing: {
    displayLatin: { family: string; weights: number[] };
    bodyLatin: { family: string; weights: number[] };
    displayHebrew: { family: string; weights: number[] };
    bodyHebrew: { family: string; weights: number[] };
  };
  scale: Record<string, unknown>;
}

export interface ThemeCatalog {
  themes: ThemeCatalogEntry[];
  typography_pairings: TypographyPairingEntry[];
}

export async function getThemeCatalog(): Promise<ThemeCatalog> {
  return apiFetch<ThemeCatalog>(`/api/v1/public/themes/catalog`);
}

export interface TodayStats {
  total_revenue: number;
  total_orders: number;
}

export interface TopSeller {
  name: string;
  quantity: number;
  revenue: number;
}

// ─── Dashboard Analytics Types ──────────────────────────────────────────────

export interface HourlyBucket {
  hour: number;
  order_count: number;
  total_amount: number;
}

export interface DaySummary {
  date: string;
  gross_sales: number;
  net_sales: number;
  transactions: number;
  avg_sale: number;
  items_sold: number;
  tips: number;
  discounts: number;
  labor_percent: number;
}

export interface HourlyPair {
  hour: number;
  current_amt: number;
  previous_amt: number;
  current_count: number;
  previous_count: number;
}

export interface ComparisonResult {
  current: DaySummary;
  previous: DaySummary;
  hourly: HourlyPair[];
}

// Named-period totals (session-grouped) for the dashboard period toggle.
export type AnalyticsRange = 'today' | 'yesterday' | 'week' | 'month';

/** Analytics period scope: a named preset OR an explicit inclusive date window
 *  (YYYY-MM-DD). The server resolves from/to against the restaurant's timezone
 *  and computes the previous period as the equal-length window before it. */
export interface AnalyticsWindow {
  from: string;
  to: string;
  seriesKey?: string;
}
export type AnalyticsScope = AnalyticsRange | AnalyticsWindow;

/** Date used for order and analytics filters. */
export type DateBasis = 'created' | 'fulfillment' | 'serie';
export type DashboardRevenueMode =
  | 'paid_only'
  | 'accepted_orders'
  | 'completed_orders'
  | 'all_active_orders';

/** Serializes an analytics scope into query params for the period/top-sellers
 *  endpoints. A string becomes `range=`, a window becomes `from=&to=`. */
function analyticsScopeParams(scope?: AnalyticsScope): Record<string, string> {
  if (!scope) return {};
  if (typeof scope === 'string') return { range: scope };
  return { from: scope.from, to: scope.to, ...(scope.seriesKey ? { series_key: scope.seriesKey } : {}) };
}

/** Serializes a non-default date basis. */
function dateBasisParams(basis?: DateBasis): Record<string, string> {
  return basis && basis !== 'created' ? { basis } : {};
}

export interface RangeSummary {
  total_orders: number;
  total_revenue: number;
  avg_ticket: number;
  items_sold: number;
  start: string;
  end: string;
}

export interface PeriodComparison {
  current: RangeSummary;
  previous: RangeSummary;
}

/** A breakdown pivot dimension. Time dimensions (month/week/day/serie) double as
 *  a full-range revenue time series; the rest slice by an order attribute. */
export type BreakdownDimension =
  | 'month'
  | 'week'
  | 'day'
  | 'serie'
  | 'order_type'
  | 'payment_method'
  | 'day_of_week'
  | 'customer';

export interface BreakdownRow {
  key: string;
  label: string;
  orders: number;
  revenue: number;
}

export interface BreakdownResult {
  dimension: BreakdownDimension;
  rows: BreakdownRow[];
  total: { orders: number; revenue: number };
}

// ─── Customer Insights Types ────────────────────────────────────────────────

export interface FavoriteItem {
  menu_item_id: number;
  name: string;
  quantity: number;
}

export interface CustomerInsight {
  customer_phone: string;
  customer_name: string;
  total_orders: number;
  total_spent: number;
  avg_order_value: number;
  first_order_date: string;
  last_order_date: string;
  days_since_last_order: number;
  favorite_items: FavoriteItem[];
  order_type_breakdown: Record<string, number>;
  payment_method_breakdown: Record<string, number>;
  order_source_breakdown: Record<string, number>;
  preferred_day_of_week: string;
  preferred_hour: number;
  /** Last known delivery address, from the customer's most recent delivery order. */
  address?: string;
  city?: string;
  floor?: string;
  apt?: string;
  entry_code?: string;
  /** Tous les numéros du client, principal en tête. Un seul si non fusionné. */
  phones?: string[];
}

export interface CustomerListResult {
  customers: CustomerInsight[];
  total: number;
  page: number;
  per_page: number;
  total_active: number;
  total_at_risk: number;
  total_churned: number;
}

export interface OrderBrief {
  id: number;
  order_type: string;
  total_amount: number;
  payment_method: string;
  status: string;
  created_at: string;
  item_count: number;
}

export interface ProductBreakdown {
  menu_item_id: number;
  name: string;
  times_ordered: number;
  total_quantity: number;
  total_spent: number;
}

export interface MonthlySpend {
  month: string;
  total_spent: number;
  order_count: number;
}

/** A distinct delivery address the customer has used, with usage stats. */
export interface CustomerAddress {
  address: string;
  city: string;
  floor: string;
  apt: string;
  entry_code: string;
  order_count: number;
  last_used: string;
}

export interface CustomerDetailResponse extends CustomerInsight {
  orders: OrderBrief[];
  product_breakdown: ProductBreakdown[];
  monthly_spending: MonthlySpend[];
  /** Every distinct delivery address used, most-recent first. */
  addresses: CustomerAddress[];
}

// ─── Sales by Item (analytics) Types ─────────────────────────────────────────

/** One item's aggregated sales within the selected window. */
export interface ItemSalesInsight {
  menu_item_id: number;
  name: string;
  category_name: string;
  quantity: number;
  revenue: number;
  avg_price: number;
  order_count: number;
  /** Units and attributed revenue sold inside combos (à-la-carte = total − combo). */
  combo_quantity: number;
  combo_revenue: number;
  /** Share of the window's total item revenue, 0–100. */
  pct_of_revenue: number;
}

/** Paginated response for the item-sales list, with window totals for the KPI strip. */
export interface ItemSalesListResult {
  items: ItemSalesInsight[];
  total: number;
  page: number;
  per_page: number;
  /** Item line revenue only (price × quantity) — excludes delivery and combo base. */
  total_revenue: number;
  total_quantity: number;
  items_sold: number;
  /**
   * Reconciliation with the dashboard's gross revenue. Over the same window:
   * total_revenue + delivery_total + combo_extras_total − discount_total = gross_revenue.
   * gross_revenue equals the dashboard's Revenu brut for the same window/basis.
   */
  gross_revenue: number;
  delivery_total: number;
  discount_total: number;
  combo_extras_total: number;
  /** Units sold inside combos and the revenue attributed to them (part of total_revenue). */
  combo_revenue_total: number;
  combo_quantity_total: number;
}

export interface ItemDailyPoint {
  date: string;
  quantity: number;
  revenue: number;
}

export interface ItemTopCustomer {
  customer_phone: string;
  customer_name: string;
  orders: number;
  quantity: number;
  revenue: number;
  combo_quantity: number;
  combo_revenue: number;
}

export interface ItemVariantBreakdown {
  variant_name: string;
  quantity: number;
  revenue: number;
  combo_quantity: number;
  combo_revenue: number;
}

/** Full drill-down for one item within the selected window. */
export interface ItemSalesDetail {
  menu_item_id: number;
  name: string;
  category_name: string;
  quantity: number;
  revenue: number;
  order_count: number;
  avg_price: number;
  /** Units and attributed revenue sold inside combos (à-la-carte = total − combo). */
  combo_quantity: number;
  combo_revenue: number;
  daily: ItemDailyPoint[];
  top_customers: ItemTopCustomer[];
  order_type_breakdown: Record<string, number>;
  order_source_breakdown: Record<string, number>;
  variants: ItemVariantBreakdown[];
}

// ─── Stock & Kitchen Types ───────────────────────────────────────────────────

export type StockUnit = 'kg' | 'g' | 'l' | 'ml' | 'unit' | 'pack' | 'box' | 'bag' | 'dose' | 'other';
export type StockTransactionType = 'receive' | 'waste' | 'adjust' | 'deduct' | 'produce';
export type PrepTransactionType = 'produce' | 'waste' | 'adjust' | 'deduct';

export interface StockItemAlias {
  id: number;
  stock_item_id: number;
  alias: string;
  language: string;
  created_at: string;
}

export interface StockItem {
  id: number;
  restaurant_id: number;
  name: string;
  translations?: TranslationMap;
  unit: StockUnit;
  quantity: number;
  reorder_threshold: number;
  cost_per_unit: number;
  supplier: string;
  supplier_id?: number | null;
  category: string;
  notes: string;
  unit_content?: number;
  unit_content_unit?: string;
  pack_size: number;
  container_type: string;
  unit_type: string;
  /** @deprecated cost_per_unit is always ex-VAT now. Field kept for backward parsing only. */
  price_includes_vat: boolean;
  /** Per-item VAT rate. `null` means "use restaurant default". `0` means exempt (e.g. Israeli produce). */
  vat_rate_override: number | null;
  image_url: string;
  sku: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  aliases?: StockItemAlias[];
  /** Per-item conversions from a custom unit to this item's base unit. */
  unit_conversions?: StockItemUnitConversion[];
}

// ─── Custom units ───────────────────────────────────────────────────────────

/** A restaurant-defined measurement unit (e.g. "piece", "slice"). Managed from
 *  the Units screen; the concrete size of one custom unit is set per stock item
 *  via StockItemUnitConversion. */
export interface CustomUnit {
  id: number;
  restaurant_id: number;
  name: string;
  abbreviation: string;
  created_at: string;
  updated_at: string;
}

export interface CustomUnitInput {
  name: string;
  abbreviation?: string;
}

/** How much of a stock item's base unit equals one custom unit
 *  (e.g. base_quantity 0.15 with the item's unit = kg means 1 piece = 0.15 kg). */
export interface StockItemUnitConversion {
  id: number;
  stock_item_id: number;
  custom_unit_id: number;
  base_quantity: number;
  custom_unit?: CustomUnit;
}

/** Write payload for a single per-item conversion (see StockItemInput.unit_conversions). */
export interface UnitConversionInput {
  custom_unit_id: number;
  base_quantity: number;
}

// StockItemAliasInput mirrors the server's write payload: the list replaces
// the item's alias set when passed to create/update (nil/absent = untouched).
export interface StockItemAliasInput {
  alias: string;
  language: string;
}

export interface StockCategory {
  /** Metadata-row id. 0 when no StockCategoryMeta row exists yet (category
   *  is implied by a distinct `category` string on one or more items). */
  id: number;
  name: string;
  color: string;
  image_url: string;
  sort_order: number;
  is_active: boolean;
}

export interface StockCategoryInput {
  name: string;
  color?: string;
  image_url?: string;
  sort_order?: number;
  is_active?: boolean;
}

export interface PrepCategory {
  id: number;
  name: string;
  color: string;
  image_url: string;
  sort_order: number;
  is_active: boolean;
}

export type PrepCategoryInput = StockCategoryInput;

export interface StockTransaction {
  id: number;
  stock_item_id: number;
  restaurant_id: number;
  type: StockTransactionType;
  quantity_delta: number;
  notes: string;
  batch_id: string;
  document_url?: string;
  document_type?: string;
  created_by_id: number;
  created_at: string;
  stock_item?: StockItem;
}

export interface StockItemInput {
  name: string;
  translations?: TranslationMap;
  unit: StockUnit;
  quantity?: number;
  reorder_threshold?: number;
  cost_per_unit?: number;
  supplier?: string;
  supplier_id?: number | null;
  category?: string;
  notes?: string;
  unit_content?: number;
  unit_content_unit?: string;
  pack_size?: number;
  container_type?: string;
  unit_type?: string;
  /** @deprecated cost_per_unit is always ex-VAT now. UI should stop writing this. */
  price_includes_vat?: boolean;
  /** Per-item VAT rate. Omit or send `null` to use restaurant default; `0` for exempt. */
  vat_rate_override?: number | null;
  image_url?: string;
  sku?: string;
  is_active?: boolean;
  aliases?: StockItemAliasInput[];
  /** nil/absent = leave conversions untouched; non-nil (incl. []) = replace them. */
  unit_conversions?: UnitConversionInput[];
}

export interface StockTransactionInput {
  stock_item_id: number;
  type: StockTransactionType;
  quantity_delta: number;
  notes?: string;
}

export interface PrepItemIngredient {
  id: number;
  prep_item_id: number;
  stock_item_id: number;
  quantity_needed: number;
  recipe_quantity: number;
  recipe_unit: string;
  created_at: string;
  stock_item?: StockItem;
}

export interface PrepItem {
  id: number;
  restaurant_id: number;
  name: string;
  unit: StockUnit;
  quantity: number;
  yield_per_batch: number;
  reorder_threshold: number;
  shelf_life_hours: number;
  category: string;
  notes: string;
  prep_time_mins?: number;
  is_active: boolean;
  cost_per_unit: number;
  created_at: string;
  updated_at: string;
  ingredients?: PrepItemIngredient[];
  recipe_steps?: PrepRecipeStep[];
}

export interface PrepItemInput {
  name: string;
  unit: StockUnit;
  quantity?: number;
  yield_per_batch?: number;
  reorder_threshold?: number;
  shelf_life_hours?: number;
  category?: string;
  notes?: string;
  is_active?: boolean;
}

export interface PrepTransaction {
  id: number;
  prep_item_id: number;
  restaurant_id: number;
  type: PrepTransactionType;
  quantity_delta: number;
  report_id?: number;
  notes: string;
  created_by_id: number;
  created_at: string;
  prep_item?: PrepItem;
}

export interface PrepTransactionInput {
  prep_item_id: number;
  type: PrepTransactionType;
  quantity_delta: number;
  notes?: string;
}

export interface ProduceBatchInput {
  quantity?: number;
  batches?: number;
}

export interface IngredientUsed {
  stock_item_id: number;
  stock_item_name: string;
  unit: StockUnit;
  quantity_used: number;
  remaining: number;
}

export interface Shortage {
  stock_item_id: number;
  stock_item_name: string;
  unit: StockUnit;
  required: number;
  available: number;
}

export interface ProduceBatchResult {
  prep_item: PrepItem;
  produced: number;
  ingredients: IngredientUsed[];
  insufficient: Shortage[];
}

export interface IngredientVariantOverride {
  id?: number;
  ingredient_id?: number;
  option_id: number;
  quantity: number;
  unit?: string;
}

export interface MenuItemIngredient {
  id: number;
  menu_item_id: number;
  // option_id = null → base recipe (applies to every variant).
  // option_id set   → variant-specific ingredient (lives on that variant).
  option_id?: number | null;
  stock_item_id?: number;
  prep_item_id?: number;
  quantity_needed: number;
  unit?: string;
  created_at: string;
  stock_item?: StockItem;
  prep_item?: PrepItem;
  variant_overrides?: IngredientVariantOverride[];
}

export interface IngredientInput {
  option_id?: number | null;
  stock_item_id?: number;
  prep_item_id?: number;
  quantity_needed: number;
  unit?: string;
  variant_overrides?: IngredientVariantOverride[];
}

export interface PrepIngredientInput {
  stock_item_id: number;
  quantity_needed: number;
  unit?: string;
}

export interface DeliveryItem {
  original_name: string;
  translated_name: string;
  sku: string;
  quantity: number;
  unit: string;
  pack_count: number;
  units_per_pack: number;
  unit_size: number;
  unit_size_unit: string;
  container_type: string;
  unit_type: string;
  category: string;
  estimated_cost: number;
  price_per_pack: number;
  total_price: number;
  matched_item_id?: number;
  matched_item_name: string;
  confidence: number;
  is_new: boolean;
  row_index?: number;
  needs_review?: boolean;
  review_reason?: string;
}

export interface DeliveryExtraction {
  supplier_name: string;
  delivery_date: string;
  items: DeliveryItem[];
  raw_notes: string;
}

export interface ConfirmDeliveryItemInput {
  stock_item_id?: number;
  name: string;
  original_name: string;
  sku?: string;
  quantity: number;
  unit: string;
  category: string;
  cost_per_unit: number;
  pack_count?: number;
  units_per_pack?: number;
  price_per_pack?: number;
  total_price?: number;
  unit_size?: number;
  unit_size_unit?: string;
  container_type?: string;
  unit_type?: string;
  /** @deprecated cost is always ex-VAT now. */
  price_includes_vat?: boolean;
  vat_rate_override?: number | null;
  skipped?: boolean;
  row_index?: number;
  needs_review?: boolean;
  review_reason?: string;
}

export interface ConfirmDeliveryInput {
  supplier_name: string;
  /** S3 URL of the scanned bill, propagated from the import draft so the
   *  Approvisionnement page can render the document. */
  document_url?: string;
  document_type?: string;
  items: ConfirmDeliveryItemInput[];
}

export interface DailyPlanItem {
  prep_item_id: number;
  prep_item_name: string;
  unit: string;
  current_qty: number;
  required_qty: number;
  shortfall_qty: number;
  batches_needed: number;
  yield_per_batch: number;
  shelf_life_hours: number;
  category: string;
  priority: 'high' | 'medium' | 'low';
}

export interface DemandForecastItem {
  menu_item_id: number | null;
  menu_item_name: string;
  avg_daily_quantity: number;
  predicted_qty: number;
  day_of_week: number;
}

export interface DemandForecast {
  target_date: string;
  day_of_week: string;
  top_items: DemandForecastItem[];
  weeks_analyzed: number;
  sample_days: number;
}

// ─── HTTP helpers ─────────────────────────────────────────────────────────────

// ─── Session storage ──────────────────────────────────────────────────────────
// "Remember me" decides where the session lives: localStorage survives PWA
// restarts (stay signed in), sessionStorage is wiped when the app/tab closes.
// Reads check both stores so an in-flight session works whichever one holds it.

function readAuthValue(key: string): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(key) ?? sessionStorage.getItem(key);
}

/** Writes a full session to the store chosen by `remember`, clearing any copy
 *  left in the other store so a token never lingers where it shouldn't. */
function persistSession(token: string, user: User, restaurantIds: number[], remember: boolean) {
  if (typeof window === 'undefined') return;
  localStorage.setItem(REMEMBER_KEY, remember ? '1' : '0');
  const store = remember ? localStorage : sessionStorage;
  const other = remember ? sessionStorage : localStorage;
  [SESSION_KEY, USER_KEY, RIDS_KEY].forEach((k) => other.removeItem(k));
  if (!isPortalSession(token)) throw new Error('Invalid protected session');
  store.setItem(SESSION_KEY, token);
  store.setItem(USER_KEY, JSON.stringify(user));
  store.setItem(RIDS_KEY, JSON.stringify(restaurantIds));
}

export function getToken(): string | null {
  if (typeof window === 'undefined') return null;
  for (const storage of [localStorage, sessionStorage]) storage.removeItem(LEGACY_TOKEN_KEY);
  const value = readAuthValue(SESSION_KEY);
  return isPortalSession(value) ? value : null;
}

/** Milliseconds until the stored token's `exp` (negative if already expired),
 *  or null when there's no token or no exp claim. Used to refresh proactively. */
export function tokenTimeToExpiryMs(): number | null {
  const token = getToken();
  if (!token) return null;
  const claims = parseJwtClaims(token);
  const exp = typeof claims?.exp === 'number' ? claims.exp : null;
  return exp === null ? null : exp * 1000 - Date.now();
}

/** Identifies the current browser session across access-token refreshes. */
export function adminBrowserSession(reference = getToken()): { id: string; persistent: boolean } | undefined {
  const claims = reference ? parseJwtClaims(reference) : null;
  if (typeof claims?.admin_sid !== 'string') return undefined;
  return { id: claims.admin_sid, persistent: claims.admin_persistent === true };
}

/** Reads the remaining session time, or reports the age of a real interaction. */
export async function adminSessionStatus(elapsedMs?: number): Promise<{ remainingMs: number; tracksActivity: boolean } | null> {
  let token = getToken();
  if (!token) return null;
  const ttl = tokenTimeToExpiryMs();
  const needsRenewal = ttl !== null && ttl <= 0;
  if (needsRenewal) {
    token = await renewBrowserSession();
    if (!token) return null;
  }
  const request = (reference: string) => portalRequest(API_URL, API_URL + '/api/v1/auth/portal-session/activity', {
    method: elapsedMs === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + reference, 'Content-Type': 'application/json' },
    body: elapsedMs === undefined ? undefined : JSON.stringify({ elapsed_ms: elapsedMs }),
    signal: AbortSignal.timeout(5000),
  });
  let response = await request(token);
  if (response.status === 401 && !needsRenewal) {
    token = await renewBrowserSession();
    if (!token) return null;
    response = await request(token);
  }
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new Error('Session status unavailable');
  const { remaining_ms, tracks_activity } = await response.json();
  if (!Number.isFinite(remaining_ms) || remaining_ms < 0) throw new Error('Invalid session deadline');
  return { remainingMs: remaining_ms, tracksActivity: tracks_activity !== false };
}

let pendingRefresh: { token: string; result: Promise<string | null> } | undefined;

async function renewBrowserSession(): Promise<string | null> {
  const token = getToken();
  const user = getStoredUser();
  if (!token || !user) return null;
  if (pendingRefresh?.token === token) return pendingRefresh.result;
  const result = (async () => {
    const res = await portalRequest(API_URL, `${API_URL}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 401 || res.status === 403) return null;
    if (!res.ok) throw new Error('Session renewal unavailable');
    const data = await res.json();
    if (!isPortalSession(data?.token)) return null;
    const current = getToken();
    if (current !== token) {
      const id = adminBrowserSession(token)?.id;
      return id && current && adminBrowserSession(current)?.id === id ? current : null;
    }
    const remember = readAuthValue(REMEMBER_KEY) !== '0';
    const claims = parseJwtClaims(data.token);
    const rids = (claims?.restaurant_ids as number[]) ?? getStoredRestaurantIds();
    persistSession(data.token, user, rids, remember);
    return data.token;
  })();
  pendingRefresh = { token, result };
  try {
    return await result;
  } finally {
    if (pendingRefresh?.result === result) pendingRefresh = undefined;
  }
}

/** Refreshes the access token while the server still recognizes the browser session. */
export async function refreshToken(): Promise<string | null> {
  try {
    return await renewBrowserSession();
  } catch {
    return null;
  }
}

/** Error thrown by apiFetch on a non-ok response. `message` is the server's
 *  top-level `error` (a short code/label); `details` carries the human-readable
 *  `details` field when present (e.g. "CAVIAR (250g) is sold out…"), so callers
 *  can show the specific reason instead of the generic message. */
export class ApiError extends Error {
  status: number;
  details?: string;
  requestId?: string;
  detailCode?: string;
  licence?: { resource: string; used: number; limit: number; required: number };
  feature?: string;
  constructor(message: string, status: number, details?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

export interface PaymentAdjustment {
  id: string;
  payment_id: number;
  kind: 'refund' | 'void';
  amount_minor: number;
  currency: string;
  reason: string;
  state: 'processing' | 'unknown' | 'succeeded' | 'declined';
  provider_transaction_id?: string;
  actor_user_id: number;
  created_at: string;
}

export interface PaymentAdjustmentSummary {
  supported: boolean;
  blocked_reason?: string;
  currency: string;
  paid_minor: number;
  refunded_minor: number;
  remaining_minor: number;
  can_void: boolean;
  can_refund: boolean;
  settlement_state?: 'unsettled' | 'settled';
  operations: PaymentAdjustment[];
}

/** Read-only provider verification and staff money-movement history. */
export function getOrderPaymentAdjustments(rid: number, oid: number): Promise<PaymentAdjustmentSummary> {
  return apiFetch(`/api/v1/orders/${oid}/payment/adjustments`, rid);
}

/** Retain request_id on uncertain responses; never submit a replacement command. */
export async function createOrderPaymentAdjustment(rid: number, oid: number, input: {
  request_id: string; kind: 'refund' | 'void'; amount_minor: number; reason: string;
}): Promise<PaymentAdjustment> {
  const provider = 'verifone';
  const { data, telemetry } = await commerceRequest<PaymentAdjustment>(
    `/api/v1/orders/${oid}/payment/adjustments`, rid, { method: 'POST', body: JSON.stringify(input) },
    { event: 'payment.adjustment_failed', provider },
  );
  if (data?.state === 'declined') reportCommerceEvent('payment.adjustment_declined', { ...telemetry, provider });
  return data;
}

/** Reconciliation only: this endpoint never resends a provider money request. */
export async function refreshOrderPaymentAdjustment(rid: number, oid: number, id: string): Promise<PaymentAdjustment> {
  const provider = 'verifone';
  const { data, telemetry } = await commerceRequest<PaymentAdjustment>(
    `/api/v1/orders/${oid}/payment/adjustments/${encodeURIComponent(id)}/refresh`, rid, { method: 'POST' },
    { event: 'payment.adjustment_failed', provider },
  );
  if (data?.state === 'declined') reportCommerceEvent('payment.adjustment_declined', { ...telemetry, provider });
  return data;
}

/** Immutable restaurant loyalty contract; amounts are integer minor units. */
/** Optional activities that share the restaurant member's balance and reward threshold. */
export interface LoyaltyEarningOptions {
  purchase_bonus?: {units:number;spend_minor:number};
  products?: { item_id?: number; category_id?: number; units: number }[];
  products_only?: boolean;
  double_days?: number;
  double_from?: string;
  double_until?: string;
  welcome?: number;
  survey?: number;
  referral?: number;
  birthday?: number;
  birthday_gift?: boolean;
  welcome_gift?: boolean;
}
export interface LoyaltyRules { earning?: LoyaltyEarningOptions; mode: 'points' | 'visits'; currency: string; spend_step_minor: number; units_per_step: number; minimum_purchase_minor: number; reward_threshold: number; reward_type: 'fixed' | 'item'; reward_amount_minor: number; reward_item_id?: number; reward_variant_id?: number; reward_validity_days: number; terms_version: string }
export interface LoyaltyProgram { id: string; version_id: string; revision: number; enabled: boolean; rules: LoyaltyRules; content: Record<'en' | 'fr' | 'he', { name: string; terms: string }>; updated_at: string }
export interface LoyaltyProgramState { pilot?: boolean; pilot_emails?: string[]; survey?:{count:number;average:number}; program: LoyaltyProgram | null; restaurant_currency: string; identity_locked: boolean; can_manage_program: boolean }
export interface LoyaltyProgramInput { pilot_emails?: string[]; reset_pilot?: boolean; program_id: string | null; request_id: string; expected_revision: number; enabled: boolean; rules: LoyaltyRules; content: LoyaltyProgram['content'] }
/** Read current server authority and the exact program revision with no cache. */
export async function getLoyaltyProgram(rid: number, signal?: AbortSignal): Promise<LoyaltyProgramState> {
  return checkedLoyaltyProgramState(await apiFetch<unknown>('/api/v1/loyalty/program', rid, { cache: 'no-store', signal }));
}
/** Retain the same scoped request body until its exact acknowledgement is known. */
export async function saveLoyaltyProgram(saved: PendingLoyaltyProgram): Promise<LoyaltyProgram> {
  return checkedProgramAck(await apiFetch<unknown>('/api/v1/loyalty/program', saved.restaurant, { method: 'PUT', cache: 'no-store', body: JSON.stringify(saved.input) }), saved);
}

/** Appearance of one restaurant's visit stamps, independent of the reward threshold. */
export interface WalletStampStyle {
  enabled: true;
  icon: WalletStampIcon;
  columns: number;
  paper: string;
  ink: string;
}

export interface WalletStudioArtwork {
  stamp_style?: WalletStampStyle | {enabled: false};
  composition?: import('./wallet-composition').Composition | {version:1;template:'classic'};
  background_color: string;
  foreground_color: string;
  hide_restaurant_name?: boolean;
  logo_png: string | null;
  banner_png: string | null;
  banner_original?: string;
  banner_layout?: import('./wallet-banner').WalletBannerLayout;
}

export interface WalletStudioDesign extends WalletStudioArtwork {
  revision: number;
}

export interface WalletStudioState {
  composed_visit_stamps?: boolean;
  visit_stamps?: boolean;
  composition_version?: number;
  restaurant_id: number;
  restaurant_name: string;
  can_edit: boolean;
  can_sign_test: boolean;
  published_revision?: number;
  design: WalletStudioDesign;
  program: { enabled?: boolean; mode: LoyaltyRules['mode']; threshold: number; names: Record<'en' | 'fr' | 'he', string>; reward_labels?: Record<string,string> } | null;
}

const walletStudioPath = '/api/v1/loyalty/wallet-studio';

/** Read a restaurant's private design and Apple test capability. */
export function getWalletStudio(rid: number, signal?: AbortSignal): Promise<WalletStudioState> {
  return apiFetch(walletStudioPath, rid, { cache: 'no-store', signal });
}

/** Published site artwork available to editors of this restaurant's Wallet. */
export interface WalletWebsiteDesign {
  restaurant_id: number;
  palette?: Record<string, unknown>;
  logo?: string;
  banner?: string;
  missing_images: boolean;
}

/** Read the website's existing brand assets without saving or publishing a Wallet draft. */
export function getWalletWebsiteDesign(rid: number, signal: AbortSignal): Promise<WalletWebsiteDesign> {
  return apiFetch(`${walletStudioPath}/website-design`, rid, { cache: 'no-store', signal });
}

/** Replace the draft only if its saved revision still matches. */
export function saveWalletStudio(rid: number, revision: number, artwork: WalletStudioArtwork & { composed_visit_stamps?: boolean; poster_png?: string; apple_strip_png?: string; google_hero_png?: string }, signal?: AbortSignal): Promise<WalletStudioDesign> {
  return apiFetch(walletStudioPath, rid, {
    method: 'PUT', cache: 'no-store', signal,
    body: JSON.stringify({ expected_revision: revision, ...artwork }),
  });
}

/** Publish the specified saved design for eligible customer Wallet passes. */
export async function publishWalletStudio(rid: number, revision: number, signal?: AbortSignal): Promise<number> {
  const result = await apiFetch<{ published_revision: number }>(`${walletStudioPath}/publish`, rid, {
    method: 'POST', cache: 'no-store', signal,
    body: JSON.stringify({ expected_revision: revision }),
  });
  if (result?.published_revision !== revision) {
    throw new ApiError('wallet_studio_invalid_publication', 502);
  }
  return result.published_revision;
}

/** Request the native archive without putting staff credentials in a URL. */
export async function generateWalletStudioTest(rid: number, revision: number, signal?: AbortSignal, sample?: number): Promise<Blob> {
  const response = await apiResponse(`${walletStudioPath}/apple-test`, rid, {
    method: 'POST', cache: 'no-store', signal,
    body: JSON.stringify({ expected_revision: revision, sample }),
  });
  if (response.headers.get('content-type') !== 'application/vnd.apple.pkpass') {
    throw new ApiError('wallet_studio_invalid_pass', 502);
  }
  return response.blob();
}

export interface LoyaltyCheckoutView {
  order_id: number;
  checkout_state: string;
  reward_state: string;
  payment_state: string;
  fulfillment_state: string;
  provider?: string;
  expected_amount_minor?: number | null;
  currency?: string;
  next_step: string;
  reason_code?: string;
  revision: string;
  latest_request?: { request_id: string; status: 'pending' | 'completed'; last_error_code?: string; updated_at: string } | null;
}
export interface LoyaltyCheckoutDetail extends LoyaltyCheckoutView { can_request_close: boolean }
export interface LoyaltyCheckoutPage { items: LoyaltyCheckoutView[]; next_after?: number }
export interface LoyaltyCloseInput { request_id: string; expected_revision: string; reason: string }
export type LoyaltyCloseResult = { request_id: string; order_id: number; state: 'closed' | 'settled'; status?: never } | { request_id: string; order_id: number; status: 'pending'; state?: never };

/** Read a bounded local projection; it does not ask a provider to change a payment. */
export async function listLoyaltyCheckouts(rid: number, after = 0, signal?: AbortSignal): Promise<LoyaltyCheckoutPage> {
  return parseLoyaltyCheckoutPage(await apiFetch<unknown>(`/api/v1/loyalty/checkout-resolutions?after=${after}&limit=50`, rid, { cache: 'no-store', signal }), after);
}

/** The API supplies current close authority; role names in the browser are insufficient. */
export async function getLoyaltyCheckout(rid: number, oid: number, signal?: AbortSignal): Promise<LoyaltyCheckoutDetail> {
  return parseLoyaltyCheckoutDetail(await apiFetch<unknown>(`/api/v1/loyalty/checkout-resolutions/${oid}`, rid, { cache: 'no-store', signal }), oid);
}

/** Send the original stored body on every retry, including after a lost response. */
export async function closeLoyaltyCheckout(rid: number, oid: number, input: LoyaltyCloseInput): Promise<LoyaltyCloseResult> {
  return parseLoyaltyCloseResult(await apiFetch<unknown>(`/api/v1/loyalty/checkout-resolutions/${oid}/close`, rid, { method: 'POST', cache: 'no-store', body: JSON.stringify(input) }), oid, input.request_id);
}

export async function apiFetch<T>(
  path: string,
  restaurantId?: number,
  options?: RequestInit,
  _retried = false,
): Promise<T> {
  const res = await apiResponse(path, restaurantId, options, _retried);
  return readApiResponse<T>(res);
}

async function readApiResponse<T>(res: Response, commerce?: CommerceFailure): Promise<T> {
  if (res.status === 204 || res.headers.get('content-length') === '0') {
    return undefined as T;
  }
  try {
    return await res.json();
  } catch (error) {
    if ((error as Error | null)?.name !== 'AbortError') {
      reportRequestFailure('api', 'invalid_response', {
        ...responseTelemetry(res.headers),
        commerce,
      });
    }
    throw error;
  }
}

async function commerceRequest<T>(path: string, restaurantId: number, options: RequestInit, failure: CommerceFailure) {
  const res = await apiResponse(path, restaurantId, options, false, failure);
  const data = await readApiResponse<T>(res, failure);
  return { data, telemetry: responseTelemetry(res.headers) };
}

async function updateOrderRequest<T>(path: string, restaurantId: number, options: RequestInit): Promise<T> {
  const { data, telemetry } = await commerceRequest<T>(path, restaurantId, options, { event: 'order.update_failed' });
  reportCommerceEvent('order.updated', telemetry);
  return data;
}

async function apiResponse(
  path: string,
  restaurantId?: number,
  options?: RequestInit,
  retried = false,
  commerce?: CommerceFailure,
): Promise<Response> {
  const anonymous = /^\/api\/v1\/auth\/(login|policy|setup-account|forgot-password|reset-password|validate-reset-token|webauthn\/login\/)/.test(path);
  const token = anonymous ? null : getToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(restaurantId ? { 'X-Restaurant-ID': String(restaurantId) } : {}),
    ...(options?.headers as Record<string, string>),
  };

  const res = await portalRequest(API_URL, `${API_URL}${path}`, { ...options, headers }, commerce);
  if (!res.ok) {
    // Auth endpoints (login, refresh, setup, reset) use 401 to mean "bad
    // credentials" — surface that to the caller instead of hijacking it.
    const isAuthEndpoint = path.startsWith('/api/v1/auth/');
    if (res.status === 401 && typeof window !== 'undefined' && !isAuthEndpoint) {
      // Token expired mid-session: try one silent refresh and replay the
      // request before forcing a re-login.
      if (!retried) {
        const refreshed = await refreshToken();
        if (refreshed) return apiResponse(path, restaurantId, options, true, commerce);
      }
      // Refresh impossible (beyond grace window / revoked) — clear and re-login.
      logout();
      window.location.href = '/login';
      // Stop execution — don't throw, which could trigger competing redirects
      return new Promise<never>(() => {});
    }
    const body = await res.json().catch(() => ({}));
    const detail = typeof body.details === 'string' ? body.details : undefined;
    const failure = new ApiError(body.error || body.message || `API error ${res.status}`, res.status, detail);
    failure.requestId = telemetryRequestId(res.headers.get('X-Request-ID'));
    if (typeof body.details?.code === 'string') failure.detailCode = body.details.code;
    if (body.error === 'foody_licence_required' && body.licence && typeof body.licence.resource === 'string') failure.licence = body.licence;
    if (body.error === 'foody_feature_required' && typeof body.feature === 'string') failure.feature = body.feature;
    if (typeof window !== 'undefined' && restaurantId && failure.feature && !['GET', 'HEAD'].includes((options?.method ?? 'GET').toUpperCase())) {
      window.dispatchEvent(new CustomEvent('foody-feature-denied', { detail: { restaurantId, feature: failure.feature } }));
    }
    throw failure;
  }
  return res;
}

// ─── Order workflow builder ──────────────────────────────────────────────────
// Per-order-type pipelines. Each stage has a free-form name, a semantic `kind`
// the engine understands, automation triggers, and a customer-notify toggle.

export type WorkflowStageKind = 'received' | 'in_progress' | 'ready' | 'out_for_delivery' | 'completed';
export type WorkflowOrderType = 'pickup' | 'dine_in' | 'delivery';

/** Approved Meta template and timing attached to one workflow stage. */
export interface WorkflowWhatsAppTemplate {
 attachment?: WhatsAppAttachment;
 name: string; language: string; kind: MetaTemplateKind | ''; timing: 'stage' | 'day_before' | ''; send_time: string;
}

export interface WorkflowStage {
  id?: number;
  name: string;
  kind: WorkflowStageKind;
  color?: string;
  trigger_payment_confirmed: boolean;
  trigger_production_done: boolean;
  trigger_courier_assigned: boolean;
  trigger_courier_delivered: boolean;
  notify_customer: boolean;
  customer_message?: string;
  whatsapp_template?: WorkflowWhatsAppTemplate;
}

export interface OrderWorkflow {
  id: number;
  order_type: WorkflowOrderType;
  template_source: string; // full | simple | custom
  accept_sends_to_kitchen?: boolean;
  accept_adds_to_production?: boolean;
  accept_prompts_whatsapp?: boolean;
  delivery_reminder_enabled?: boolean;
  stages: WorkflowStage[];
}

export interface WorkflowGuidedActions {
  accept_sends_to_kitchen: boolean;
  accept_adds_to_production: boolean;
  accept_prompts_whatsapp: boolean;
  delivery_reminder_enabled: boolean;
}

/** GET /api/v1/order-workflows — one pipeline per order type (seeded on first read). */
export async function getOrderWorkflows(restaurantId: number): Promise<OrderWorkflow[]> {
  const data = await apiFetch<{ workflows: OrderWorkflow[] }>('/api/v1/order-workflows', restaurantId);
  return data.workflows ?? [];
}

/** PUT /api/v1/order-workflows/:orderType — replace one pipeline wholesale. */
export async function updateOrderWorkflow(
  restaurantId: number,
  orderType: WorkflowOrderType,
  stages: WorkflowStage[],
  actions: WorkflowGuidedActions,
): Promise<OrderWorkflow> {
  return apiFetch<OrderWorkflow>(`/api/v1/order-workflows/${orderType}`, restaurantId, {
    method: 'PUT',
    body: JSON.stringify({ stages, actions }),
  });
}

/** DELETE /api/v1/order-workflows/:orderType — reset one pipeline to the default template. */
export async function resetOrderWorkflow(
  restaurantId: number,
  orderType: WorkflowOrderType
): Promise<OrderWorkflow> {
  return apiFetch<OrderWorkflow>(`/api/v1/order-workflows/${orderType}`, restaurantId, {
    method: 'DELETE',
  });
}

// ─── Guided table service ───────────────────────────────────────────────────

export type ServiceGuidanceType = 'check_in' | 'offer_dessert';

export interface ServiceGuidanceRule {
  id?: number;
  restaurant_id?: number;
  type: ServiceGuidanceType;
  enabled: boolean;
  enabled_at?: string;
  delay_minutes: number;
  overdue_minutes: number;
}

/** GET /api/v1/restaurants/:id/service-guidance — configured or safe defaults. */
export async function getServiceGuidanceRules(restaurantId: number): Promise<ServiceGuidanceRule[]> {
  const data = await apiFetch<{ rules: ServiceGuidanceRule[] }>(
    `/api/v1/restaurants/${restaurantId}/service-guidance`,
    restaurantId,
  );
  return data.rules ?? [];
}

/** PUT /api/v1/restaurants/:id/service-guidance — save both MVP reminder slots. */
export async function updateServiceGuidanceRules(
  restaurantId: number,
  rules: ServiceGuidanceRule[],
): Promise<ServiceGuidanceRule[]> {
  const data = await apiFetch<{ rules: ServiceGuidanceRule[] }>(
    `/api/v1/restaurants/${restaurantId}/service-guidance`,
    restaurantId,
    { method: 'PUT', body: JSON.stringify({ rules }) },
  );
  return data.rules ?? [];
}

// ─── Saved date ranges (orders filter presets) ───────────────────────────────
// Reusable filter windows for the orders list (e.g. "Vendredi à vendredi").
// Stored as a recurring rule — start_weekday (0=Sun…6=Sat) + length_days — so
// each one re-resolves to its current occurrence rather than freezing on a date.

export interface SavedDateRange {
  id: number;
  name: string;
  start_weekday: number; // 0 = Sunday … 6 = Saturday
  length_days: number; // inclusive span (1 = a single day)
  sort_order: number;
}

/** GET /api/v1/orders/saved-ranges — the restaurant's saved filter windows. */
export async function getSavedDateRanges(restaurantId: number): Promise<SavedDateRange[]> {
  const data = await apiFetch<{ saved_ranges: SavedDateRange[] }>(
    '/api/v1/orders/saved-ranges',
    restaurantId
  );
  return data.saved_ranges ?? [];
}

/** POST /api/v1/orders/saved-ranges — persist a new saved filter window. */
export async function createSavedDateRange(
  restaurantId: number,
  input: { name: string; start_weekday: number; length_days: number }
): Promise<SavedDateRange> {
  return apiFetch<SavedDateRange>('/api/v1/orders/saved-ranges', restaurantId, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/** DELETE /api/v1/orders/saved-ranges/:id — remove a saved filter window. */
export async function deleteSavedDateRange(restaurantId: number, id: number): Promise<void> {
  await apiFetch<void>(`/api/v1/orders/saved-ranges/${id}`, restaurantId, {
    method: 'DELETE',
  });
}

// ─── Auth ─────────────────────────────────────────────────────────────────────

export interface LoginResponse {
  token: string;
  user: User;
  restaurant_ids: number[];
}

/**
 * Who may use the admin app: platform superadmins, or any staff member linked
 * to at least one restaurant. We no longer gate on the global owner/manager
 * role — per-restaurant permissions decide what each user can see and do
 * (the sidebar and pages are permission-driven). A user with no restaurant
 * link has nothing to manage and is rejected.
 */
export function canAccessAdmin(user: User | null, restaurantIds: number[]): boolean {
  if (!user) return false;
  if (user.role === 'superadmin') return true;
  return restaurantIds.length > 0;
}

export async function login(
  email: string,
  password: string,
  mfa?: MFAPrompt,
  secondFactor?: { enable: boolean; locale: string },
): Promise<LoginResponse> {
  const reply = await apiFetch<MFAReply>('/api/v1/auth/login', undefined, {
    method: 'POST',
    body: JSON.stringify({ email, password, enable_mfa: secondFactor?.enable, locale: secondFactor?.locale }),
  });
  if (secondFactor?.enable && !isMFAChallenge(reply)) throw new ApiError('mfa_unavailable', 503);
  const data = await resolveMFASignIn(reply, mfa);
  // Decode JWT to get restaurant_ids from claims
  const claims = parseJwtClaims(data.token);
  const restaurantIds: number[] = (claims?.restaurant_ids as number[]) ?? [];

  if (!canAccessAdmin(data.user, restaurantIds)) {
    throw new Error('Access denied. Your account is not linked to any restaurant.');
  }

  const session = await bindPortalSession(API_URL, data.token, true);
  persistSession(session, data.user, restaurantIds, true);

  return { token: session, user: data.user, restaurant_ids: restaurantIds };
}

export function logout() {
  if (typeof window === 'undefined') return;
  const session = getToken();
  [SESSION_KEY, LEGACY_TOKEN_KEY, USER_KEY, RIDS_KEY, REMEMBER_KEY].forEach((k) => {
    localStorage.removeItem(k);
    sessionStorage.removeItem(k);
  });
  if (session) return endPortalSession(API_URL, session);
}

export function getStoredUser(): User | null {
  const raw = readAuthValue(USER_KEY);
  return raw ? JSON.parse(raw) : null;
}

export function getStoredRestaurantIds(): number[] {
  const raw = readAuthValue(RIDS_KEY);
  return raw ? JSON.parse(raw) : [];
}

export function isAuthenticated(): boolean {
  return !!getToken();
}

// ─── Account Setup (invite flow) ─────────────────────────────────────────────

export interface ValidateInviteResponse {
  valid: boolean;
  // Discriminates the setup flow: 'owner_onboarding' (full wizard) vs 'staff_setup'
  // (password + profile only). Older servers may omit this.
  kind?: 'owner_onboarding' | 'staff_setup' | 'modular_onboarding';
  // Computed from current restaurant permissions, including existing invites.
  pos_pin_required?: boolean;
  user: { email: string; full_name: string; phone: string };
  restaurant?: {
    id: number;
    name: string;
    slug: string;
    address: string;
    phone: string;
    pos_platform: string;
    default_locale?: string;
  };
}

/** Check if an invite token is valid before showing the setup form. */
export async function validateInviteToken(token: string): Promise<ValidateInviteResponse> {
  return apiFetch<ValidateInviteResponse>(`/api/v1/auth/validate-invite?token=${encodeURIComponent(token)}`);
}

/** Check if a password reset token is valid before showing the reset form. */
export async function validateResetToken(token: string): Promise<ValidateInviteResponse> {
  return apiFetch<ValidateInviteResponse>(`/api/v1/auth/validate-reset-token?token=${encodeURIComponent(token)}`);
}

/** Requests an email without revealing whether the address has an account. */
export function requestStaffPasswordReset(email: string): Promise<{ ok: true }> {
  return apiFetch('/api/v1/auth/forgot-password', undefined, {
    method: 'POST',
    body: JSON.stringify({ email }),
  });
}

/** Reads the active sign-in policy for the forms that describe it. */
export function getStaffAuthPolicy(): Promise<{ fiscal_mfa_only: boolean }> {
  return apiFetch('/api/v1/auth/policy');
}

/** Reset the password and finish the account’s required verification before opening a session. */
export async function resetPassword(input: {
  token: string;
  password: string;
}, mfa?: MFAPrompt): Promise<LoginResponse> {
  const reply = await apiFetch<MFAReply>('/api/v1/auth/reset-password', undefined, {
    method: 'POST',
    body: JSON.stringify(input),
  });

  const data = await resolveMFASignIn(reply, mfa);
  const claims = parseJwtClaims(data.token);
  const restaurantIds: number[] = (claims?.restaurant_ids as number[]) ?? [];

  const session = await bindPortalSession(API_URL, data.token, true);
  persistSession(session, data.user, restaurantIds, true);

  return { token: session, user: data.user, restaurant_ids: restaurantIds };
}

/** Complete account setup: set password, profile, restaurant details, and POS choice. */
export async function setupAccount(input: {
  token: string;
  password: string;
  full_name?: string;
  phone?: string;
  restaurant_name?: string;
  restaurant_slug?: string;
  restaurant_address?: string;
  restaurant_phone?: string;
  pos_platform?: string;
  pos_pin?: string;
}, mfa?: MFAPrompt): Promise<LoginResponse> {
  const reply = await apiFetch<MFAReply>('/api/v1/auth/setup-account', undefined, {
    method: 'POST',
    body: JSON.stringify(input),
  });

  const data = await resolveMFASignIn(reply, mfa);
  // Store auth just like login
  const claims = parseJwtClaims(data.token);
  const restaurantIds: number[] = (claims?.restaurant_ids as number[]) ?? [];

  const session = await bindPortalSession(API_URL, data.token, true);
  persistSession(session, data.user, restaurantIds, true);

  return { token: session, user: data.user, restaurant_ids: restaurantIds };
}

function parseJwtClaims(token: string): Record<string, unknown> | null {
  try {
    const payload = token.split('.')[1];
    return JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
  } catch {
    return null;
  }
}

// ─── Passkeys (WebAuthn / Face ID) ──────────────────────────────────────────
// The server verifies every assertion; the private key never leaves the device.
// Enrolment requires an existing (password) session; login is password-less.

type PasskeyRegOptions = Parameters<typeof startRegistration>[0]['optionsJSON'];
type PasskeyAuthOptions = Parameters<typeof startAuthentication>[0]['optionsJSON'];

export interface PasskeyCredential {
  id: number;
  name: string;
  created_at: string;
  last_used_at?: string;
}

/** True when this browser can use a platform authenticator (Face ID / Touch ID). */
export async function passkeysSupported(): Promise<boolean> {
  if (typeof window === 'undefined' || !browserSupportsWebAuthn()) return false;
  try {
    return await platformAuthenticatorIsAvailable();
  } catch {
    return false;
  }
}

// A UX hint (never a security boundary) remembering that a passkey was enrolled
// or used on THIS device+browser, so the login screen can lead with Face ID and
// hide the password form. A stale hint is harmless: the Face ID prompt simply
// finds nothing and the screen falls back to the password form.
const PASSKEY_DEVICE_KEY = 'foody.passkey.device';

/** Records that a passkey was enrolled or used on this device. */
export function markPasskeyOnDevice(): void {
  try {
    localStorage.setItem(PASSKEY_DEVICE_KEY, '1');
  } catch {
    /* storage unavailable — degrade to password-first login */
  }
}

/** True when a passkey has previously been enrolled or used on this device. */
export function hasPasskeyOnDevice(): boolean {
  try {
    return localStorage.getItem(PASSKEY_DEVICE_KEY) === '1';
  } catch {
    return false;
  }
}

/** Forgets the device passkey hint (e.g. after the last passkey is removed). */
export function clearPasskeyOnDevice(): void {
  try {
    localStorage.removeItem(PASSKEY_DEVICE_KEY);
  } catch {
    /* storage unavailable — nothing to clear */
  }
}

/** Enrols a new passkey for the signed-in user. `name` labels the device. */
export async function registerPasskey(name: string): Promise<PasskeyCredential> {
  const begin = await apiFetch<{ options: { publicKey: PasskeyRegOptions }; session_id: string }>(
    '/api/v1/auth/webauthn/register/begin',
    undefined,
    { method: 'POST' },
  );
  const attestation = await startRegistration({ optionsJSON: begin.options.publicKey });
  const data = await apiFetch<{ credential: PasskeyCredential }>(
    `/api/v1/auth/webauthn/register/finish?session_id=${encodeURIComponent(begin.session_id)}&name=${encodeURIComponent(name)}`,
    undefined,
    { method: 'POST', body: JSON.stringify(attestation) },
  );
  markPasskeyOnDevice();
  return data.credential;
}

/** Password-less, usernameless sign-in: the device offers the passkeys for this
 *  site and the user picks one with Face ID — no email needed. */
export async function loginWithPasskey(mfa?: MFAPrompt): Promise<LoginResponse> {
  const begin = await apiFetch<{ options: { publicKey: PasskeyAuthOptions }; session_id: string }>(
    '/api/v1/auth/webauthn/login/begin',
    undefined,
    { method: 'POST' },
  );
  const assertion = await startAuthentication({ optionsJSON: begin.options.publicKey });
  const reply = await apiFetch<MFAReply>(
    `/api/v1/auth/webauthn/login/finish?session_id=${encodeURIComponent(begin.session_id)}`,
    undefined,
    { method: 'POST', body: JSON.stringify(assertion) },
  );
  const data = await resolveMFASignIn(reply, mfa);
  const claims = parseJwtClaims(data.token);
  const restaurantIds: number[] = (claims?.restaurant_ids as number[]) ?? [];
  if (!canAccessAdmin(data.user, restaurantIds)) {
    throw new Error('Access denied. Your account is not linked to any restaurant.');
  }
  const session = await bindPortalSession(API_URL, data.token, true);
  persistSession(session, data.user, restaurantIds, true);
  markPasskeyOnDevice();
  return { token: session, user: data.user, restaurant_ids: restaurantIds };
}

/** Lists the signed-in user's registered passkeys, newest first. */
export async function listPasskeys(): Promise<PasskeyCredential[]> {
  const data = await apiFetch<{ credentials: PasskeyCredential[] }>('/api/v1/auth/webauthn/credentials');
  return data.credentials ?? [];
}

/** Removes one of the signed-in user's passkeys. */
export async function deletePasskey(id: number): Promise<void> {
  await apiFetch(`/api/v1/auth/webauthn/credentials/${id}`, undefined, { method: 'DELETE' });
}

// ─── POS Downloads ────────────────────────────────────────────────────────────

export interface POSPlatformDownload {
  url: string;
  name: string;
  version?: string;
}

export interface POSDownloads {
  ipad?: POSPlatformDownload;
  macos?: POSPlatformDownload;
}

/** Fetch POS download URLs from the server (public, no auth). */
export async function getPosDownloads(): Promise<POSDownloads> {
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/public/pos-downloads`);
  if (!res.ok) return {};
  return res.json();
}

// ─── Restaurant ───────────────────────────────────────────────────────────────

export interface SupportRestaurant { id: number; name: string }
export interface SupportVisit {
  session: { id: string; restaurant_id: number; ticket: string; expires_at: string };
  restaurant: SupportRestaurant;
  terminals: { name: string; authorized: boolean; last_used_at: string | null }[];
  devices: { id: string; name: string; last_seen_at: string | null }[];
  roles: { name: string; permissions: string[] }[];
}

const supportPath = '/api/v1/platform-support';

/** Returns only the active support deadline for this restaurant's staff. */
export async function getSupportDeadline(restaurantId: number): Promise<string | null> {
  const status = await apiFetch<{ expires_at: string | null }>(`/api/v1/restaurants/${restaurantId}/support-status`, restaurantId);
  return status.expires_at;
}

/** List names available to the authenticated Foody support operator. */
export async function listSupportRestaurants(): Promise<SupportRestaurant[]> {
  return (await apiFetch<{ restaurants: SupportRestaurant[] }>(supportPath + '/restaurants')).restaurants;
}

/** Restore the visit bound to this sign-in, if it is still active. */
export async function currentSupportVisit(): Promise<SupportVisit | null> {
  const data = await apiFetch<SupportVisit | { session: null }>(supportPath + '/session');
  return data.session ? data as SupportVisit : null;
}

/** Start a ticketed, restaurant-scoped diagnostic session. */
export function startSupportVisit(restaurantId: number, ticket: string): Promise<SupportVisit> {
  return apiFetch(supportPath + '/sessions', undefined, { method: 'POST', body: JSON.stringify({ restaurant_id: restaurantId, ticket }) });
}

/** Close only the visit displayed to this operator. */
export function endSupportVisit(id: string): Promise<void> {
  return apiFetch(supportPath + '/sessions/' + encodeURIComponent(id), undefined, { method: 'DELETE' });
}

/** Apply the single device setting available in a support visit. */
export function renameSupportDevice(visitId: string, deviceId: string, name: string): Promise<void> {
  return apiFetch(supportPath + '/sessions/' + encodeURIComponent(visitId) + '/devices/' + encodeURIComponent(deviceId) + '/name', undefined,
    { method: 'PATCH', body: JSON.stringify({ name }) });
}

export async function getRestaurant(id: number): Promise<Restaurant> {
  const data = await apiFetch<{ restaurant: Restaurant; module_access?: FoodyModuleAccess }>(
    `/api/v1/restaurants/${id}`, id
  );
  return data.module_access ? { ...data.restaurant, module_access: data.module_access } : data.restaurant;
}

/** Loads public navigation eligibility without blocking protected admin flows. */
export async function getPublicRestaurantNavigationState(
  idOrSlug: number | string,
): Promise<{ storiesNavigationAvailable: boolean | undefined }> {
  try {
    const data = await apiFetch<{
      restaurant?: { stories_navigation_available?: boolean };
    }>(
      `/api/v1/public/restaurants/${encodeURIComponent(String(idOrSlug))}`,
      typeof idOrSlug === "number" ? idOrSlug : undefined,
    );
    return {
      storiesNavigationAvailable:
        data.restaurant?.stories_navigation_available === true,
    };
  } catch {
    return { storiesNavigationAvailable: undefined };
  }
}

export async function updateRestaurant(id: number, input: Partial<Restaurant>): Promise<Restaurant> {
  const data = await apiFetch<{ restaurant: Restaurant }>(
    `/api/v1/restaurants/${id}`, id,
    { method: 'PUT', body: JSON.stringify(input) }
  );
  return data.restaurant;
}

/** Resolve the calling user's display preferences over the restaurant defaults. */
export async function getDisplayPreferences(restaurantId: number): Promise<DisplayPreferences> {
  return apiFetch<DisplayPreferences>(
    `/api/v1/display-preferences?restaurant_id=${restaurantId}`,
    restaurantId,
  );
}

/** Persist the calling user's view defaults for one restaurant. */
export async function updateDisplayPreferences(
  restaurantId: number,
  patch: DisplayPreferencePatch,
): Promise<DisplayPreferences> {
  return apiFetch<DisplayPreferences>(
    `/api/v1/display-preferences?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'PUT', body: JSON.stringify(patch) },
  );
}

export async function getRestaurantSettings(id: number): Promise<RestaurantSettings> {
  const data = await apiFetch<{ settings: RestaurantSettings }>(
    `/api/v1/restaurants/${id}/settings`, id
  );
  return data.settings;
}

export type AssistantLocalizedText = { en: string; fr: string; he: string };

export type AssistantPairing = {
  source_item_id: number;
  source_variant_id?: number;
  source_option_id?: number;
  source_modifier_id?: number;
  item_id?: number;
  modifier_id?: number;
  alternative_item_id?: number;
  alcohol_free?: boolean;
  reason: AssistantLocalizedText;
  alternative_reason: AssistantLocalizedText;
  format: AssistantLocalizedText;
  modifier_image?: string;
};

export type AssistantMedia = {
  item_id: number;
  whole?: string;
  reveal?: string;
  plate?: string;
  box?: string;
  video?: string;
};

export type AssistantCatalog = {
  discovery: number[];
  pairings: AssistantPairing[];
  media: AssistantMedia[];
};

export type AssistantPreview = {
  message: string;
  can_add: boolean;
  quick_replies?: string[];
  quick_reply_min?: number;
  quick_reply_max?: number;
  meal_total_minor?: number;
  suggested_items?: { id: number; name: string; description?: string; image_url?: string; price: number; quantity?: number; media?: AssistantMedia }[];
  pairings?: { key: string; source_id: number; name: string; reason?: string; format?: string; alcohol_free?: boolean; price_minor: number; item?: { image_url?: string }; image_url?: string; chef: boolean }[];
};

/** Try the ordering assistant with a draft and the restaurant's published menu. */
export async function previewOrderAssistant(id: number, input: {
  history?: AiHistoryMessage[];
  message: string; locale: string; menu_id: number; order_type: "pickup" | "delivery" | "dine_in";
  catalog: AssistantCatalog; upsell: boolean; auto_order: boolean; guidance: string; aliases: string; pairings: string; faq: string;
}, signal: AbortSignal, onText?: (value: string) => void): Promise<AssistantPreview> {
  const res = await apiResponse(`/api/v1/restaurants/${id}/ai-assistant/preview`, id, {
    method: "POST", body: JSON.stringify(input), signal,
    headers: onText ? { Accept: assistantEventMediaType } : undefined,
  });
  if (onText && res.headers.get("content-type")?.split(";")[0] === assistantEventMediaType) {
    if (!res.body) throw new Error("Missing preview response");
    return readOrderAssistantStream(res.body, onText);
  }
  return readApiResponse<AssistantPreview>(res);
}

export async function updateRestaurantSettings(
  id: number, input: Partial<RestaurantSettings> & {
    /** Original unedited policy from GET, required for conflict-safe POS policy saves. */
    full_service_base?: FullServiceSettings;
  }
): Promise<RestaurantSettings> {
  const data = await apiFetch<{ settings: RestaurantSettings }>(
    `/api/v1/restaurants/${id}/settings`, id,
    { method: 'PUT', body: JSON.stringify(input) }
  );
  return data.settings;
}

// ─── Server printing ─────────────────────────────────────────────────────────

export type PrinterVendor = 'star' | 'epson' | 'verifone';
export type PrinterProtocol = 'http' | 'mqtt' | 'spooler';
export type PrinterStatus = 'unknown' | 'online' | 'offline' | 'error';
export type PrintJobState = 'queued' | 'claimed' | 'printed' | 'failed' | 'uncertain' | 'cancelled';
export type PrintJobKind =
  | 'kitchen_ticket'
  | 'customer_receipt'
  | 'end_of_day_report'
  | 'cash_report'
  | 'duplicate_receipt'
  | 'test'
  | 'production';
export interface PrintPrinter {
  id: string;
  restaurant_id: number;
  name: string;
  display_name?: string;
  identifier: string;
  vendor: PrinterVendor;
  model?: string;
  profile: 'tm_u220iib' | 'tm_m30iii' | 'victa_portable';
  connection_type?: 'network' | 'integrated';
  host: string;
  port: number;
  use_https: boolean;
  device_id: string;
  compatibility_port: number;
  protocol: PrinterProtocol;
  enabled: boolean;
  epson_polling_id?: string;
  gateway_printer_id?: string;
  status: PrinterStatus;
  last_seen_at?: string;
  last_error?: string;
  expected_poll_seconds: number;
  offline_after_seconds: number;
  paper_width_dots: number;
  pending_job_count?: number;
  mqtt_username?: string;
  mqtt_credentials_configured?: boolean;
  last_test_succeeded_at?: string;
}

export interface PrintJob {
  id: string;
  kind: PrintJobKind;
  route_id?: string;
  order_id?: number;
  current_printer_id: string;
  state: PrintJobState;
  attempts: number;
  last_error?: string;
  created_at: string;
  printed_at?: string;
  cancelled_at?: string;
  cancelled_by_user_id?: number;
  cancellation_reason?: string;
}

export interface PrinterConfiguration extends PrintPrinter {
  profiles?: PrinterProfile[];
}

/** Load the complete restaurant-scoped printers inventory. */
export async function listPrinterConfigurations(id: number): Promise<PrinterConfiguration[]> {
  const data = await apiFetch<{ printers: PrinterConfiguration[] }>(
    `/api/v1/restaurants/${id}/printing/printers`, id,
  );
  if (!data || !(Array.isArray(data.printers) || data.printers === null)) throw new Error('Invalid printers response');
  return data.printers ?? [];
}

export type PrinterProfileJobType =
  | 'receipts'
  | 'dine_in_tickets'
  | 'online_tickets';

export type PrinterTicketMargins = 'none' | 'top' | 'bottom' | 'both';
export type PrinterTicketLayout = 'classic' | 'compact';
export type PrinterTicketFontSize = 'small' | 'medium' | 'large';
export type PrinterItemSortOrder =
  | 'default'
  | 'alphabetical'
  | 'category_alphabetical'
  | 'category_custom'
  | 'seat';

export interface PrinterProfileAssignment {
  id: string;
  device_id: string;
  device_name: string;
  printer_id: string;
  printer_name: string;
  printer_model: string;
}

export interface PrinterProfile {
  id: string;
  restaurant_id: number;
  name: string;
  job_types: PrinterProfileJobType[];
  dine_in_category_ids: number[];
  online_category_ids: number[];
  auto_print_new_categories: boolean;
  one_item_per_ticket: boolean;
  print_recipient_information: boolean;
  hide_ticket_footer: boolean;
  ticket_margins: PrinterTicketMargins;
  print_kitchen_names: boolean;
  combine_identical_items: boolean;
  ticket_layout: PrinterTicketLayout;
  font_size: PrinterTicketFontSize;
  item_sort_order: PrinterItemSortOrder;
  copies: number;
  enabled: boolean;
  assignments: PrinterProfileAssignment[];
  created_at: string;
  updated_at: string;
}

export interface SavePrinterProfileInput {
  name: string;
  job_types: PrinterProfileJobType[];
  dine_in_category_ids: number[];
  online_category_ids: number[];
  auto_print_new_categories: boolean;
  one_item_per_ticket: boolean;
  print_recipient_information: boolean;
  hide_ticket_footer: boolean;
  ticket_margins: PrinterTicketMargins;
  print_kitchen_names: boolean;
  combine_identical_items: boolean;
  ticket_layout: PrinterTicketLayout;
  font_size: PrinterTicketFontSize;
  item_sort_order: PrinterItemSortOrder;
  copies: number;
  enabled: boolean;
}

export interface SavePrinterProfileAssignmentInput {
  device_id: string;
  device_name: string;
  printer_id: string;
}

export interface PrintAgent {
  id: string;
  restaurant_id: number;
  spooler_id: string;
  name: string;
  display_name?: string;
  platform?: string;
  model?: string;
  last_seen_at: string;
  printer_ids: string[];
}

export type DeviceKind = 'unknown' | 'tablet' | 'phone' | 'computer' | 'display' | 'printer' | 'payment_terminal';
export type DeviceStatus = 'unknown' | 'online' | 'offline' | 'attention' | 'unconfigured';
export type DeviceCapabilityType = 'printer' | 'payment_terminal' | 'kitchen_display' | 'customer_display';

export interface DeviceCapability {
  type: DeviceCapabilityType;
  status: DeviceStatus;
  last_seen_at?: string;
}

export interface DeviceComponent {
  type: 'application' | 'network' | 'printer' | string;
  status: string;
  details: Record<string, unknown>;
}

export interface DeviceConnection {
  id: string;
  kind: DeviceKind;
  system_name: string;
  display_name: string;
  status: DeviceStatus;
}

/** One physical restaurant device with its installed capabilities. */
export interface RestaurantDevice {
  id: string;
  restaurant_id: number;
  kind: DeviceKind;
  system_name: string;
  display_name: string;
  manufacturer: string;
  model: string;
  os_name: string;
  os_version: string;
  battery_level?: number;
  battery_state?: string;
  identifier: string;
  status: DeviceStatus;
  last_seen_at?: string;
  created_at: string;
  updated_at: string;
  capabilities: DeviceCapability[];
  components: DeviceComponent[];
  connections: DeviceConnection[];
  profile_names: string[];
  cash_counter_role?: 'primary' | 'eligible';
}

/** Read the physical inventory without mistaking an incomplete response for an empty list. */
export async function listDevices(restaurantId: number): Promise<RestaurantDevice[]> {
  const data = await apiFetch<{ devices: RestaurantDevice[] }>(
    `/api/v1/restaurants/${restaurantId}/devices`, restaurantId,
  );
  if (!data || !Array.isArray(data.devices)) throw new Error('Incomplete device inventory');
  return data.devices;
}

/** Sets the selected iPad as the restaurant's primary cash counter. */
export async function assignDeviceCashCounter(restaurantId: number, deviceId: string): Promise<void> {
  await apiFetch<void>(
    `/api/v1/restaurants/${restaurantId}/devices/${encodeURIComponent(deviceId)}/cash-counter`,
    restaurantId,
    { method: 'PUT' },
  );
}

export async function updateDeviceDisplayName(
  restaurantId: number,
  deviceId: string,
  displayName: string,
): Promise<RestaurantDevice> {
  const data = await apiFetch<{ device: RestaurantDevice }>(
    `/api/v1/restaurants/${restaurantId}/devices/${encodeURIComponent(deviceId)}`,
    restaurantId,
    { method: 'PATCH', body: JSON.stringify({ display_name: displayName }) },
  );
  return data.device;
}

export async function forgetDevice(restaurantId: number, deviceId: string): Promise<void> {
  await apiFetch<void>(
    `/api/v1/restaurants/${restaurantId}/devices/${encodeURIComponent(deviceId)}`,
    restaurantId,
    { method: 'DELETE' },
  );
}

export interface CancelPendingPrintJobsResult {
  cancelled_job_ids: string[];
  cancelled_count: number;
}

export async function cancelPendingPrintJobs(
  restaurantId: number,
  printerId: string,
  reason = 'cancelled from FoodyAdmin device management',
): Promise<CancelPendingPrintJobsResult> {
  return apiFetch<CancelPendingPrintJobsResult>(
    `/api/v1/restaurants/${restaurantId}/printing/printers/${encodeURIComponent(printerId)}/cancel-pending`,
    restaurantId,
    { method: 'POST', body: JSON.stringify({ reason }) },
  );
}

/** Minimal category identity exposed to printer roles. */
export interface PrinterProfileCategory { id: number; name: string }

/** Load restaurant-global categories with printer permissions. */
export async function listPrinterProfileCategories(id: number): Promise<PrinterProfileCategory[]> {
  const data = await apiFetch<{ categories: PrinterProfileCategory[] }>(`/api/v1/restaurants/${id}/printing/spooler/categories`, id);
  if (!data || !(Array.isArray(data.categories) || data.categories === null) || (data.categories ?? []).some(row => !row || !Number.isInteger(row.id) || row.id <= 0 || typeof row.name !== 'string')) throw new Error('Invalid printer categories');
  return data.categories ?? [];
}

/** Load the complete restaurant-scoped profile inventory. */
export async function listPrinterProfiles(id: number): Promise<PrinterProfile[]> {
  const data = await apiFetch<{ profiles: PrinterProfile[] }>(
    `/api/v1/restaurants/${id}/printing/profiles`, id,
  );
  if (!data || !(Array.isArray(data.profiles) || data.profiles === null)) throw new Error('Invalid profiles response');
  return data.profiles ?? [];
}

export async function createPrinterProfile(id: number, input: SavePrinterProfileInput): Promise<PrinterProfile> {
  const data = await apiFetch<{ profile: PrinterProfile }>(
    `/api/v1/restaurants/${id}/printing/profiles`, id,
    { method: 'POST', body: JSON.stringify(input) },
  );
  return data.profile;
}

export async function updatePrinterProfile(id: number, profileId: string, input: SavePrinterProfileInput): Promise<PrinterProfile> {
  const data = await apiFetch<{ profile: PrinterProfile }>(
    `/api/v1/restaurants/${id}/printing/profiles/${profileId}`, id,
    { method: 'PUT', body: JSON.stringify(input) },
  );
  return data.profile;
}

export async function duplicatePrinterProfile(id: number, profileId: string): Promise<PrinterProfile> {
  const data = await apiFetch<{ profile: PrinterProfile }>(
    `/api/v1/restaurants/${id}/printing/profiles/${profileId}/duplicate`, id,
    { method: 'POST' },
  );
  return data.profile;
}

export async function deletePrinterProfile(id: number, profileId: string): Promise<void> {
  await apiFetch<void>(`/api/v1/restaurants/${id}/printing/profiles/${profileId}`, id, { method: 'DELETE' });
}

export async function replacePrinterProfileAssignments(
  id: number,
  profileId: string,
  assignments: SavePrinterProfileAssignmentInput[],
): Promise<PrinterProfile> {
  const data = await apiFetch<{ profile: PrinterProfile }>(
    `/api/v1/restaurants/${id}/printing/profiles/${profileId}/assignments`, id,
    { method: 'PUT', body: JSON.stringify({ assignments }) },
  );
  return data.profile;
}

/** Load the complete restaurant-scoped agents inventory. */
export async function listPrintAgents(id: number): Promise<PrintAgent[]> {
  const data = await apiFetch<{ agents: PrintAgent[] }>(
    `/api/v1/restaurants/${id}/printing/agents`, id,
  );
  if (!data || !(Array.isArray(data.agents) || data.agents === null)) throw new Error('Invalid agents response');
  return data.agents ?? [];
}

export async function testPrinter(restaurantId: number, printerId: string, locale?: string): Promise<PrintJob> {
  const data = await apiFetch<{ job: PrintJob }>(`/api/v1/restaurants/${restaurantId}/printing/printers/${printerId}/test`, restaurantId, { method: 'POST', body: JSON.stringify({ locale }) });
  return data.job;
}

// ─── Cibus (Pluxee) terminal credentials (merchant self-serve) ──────────────
// The restaurant enters its own Cibus terminal identity. Cibus must first be
// enabled (selected as the payment provider) by a Foody superadmin; `enabled`
// reflects that. Credentials are write-only from here — reads return masked hints.

export interface CibusCreds {
  enabled: boolean;
  masked_restaurant_id?: string;
  masked_pos_id?: string;
  masked_company_code?: string;
}

/** Complete replacement: omitted values would clear the stored identity. */
export interface UpdateCibusCredsInput {
  cibus_restaurant_id: string;
  cibus_pos_id: string;
  cibus_company_code: string;
}

export async function getCibusCreds(id: number): Promise<CibusCreds> {
  return apiFetch<CibusCreds>(`/api/v1/restaurants/${id}/cibus-credentials`, id);
}

export async function updateCibusCreds(
  id: number, input: UpdateCibusCredsInput
): Promise<{ message: string }> {
  return apiFetch<{ message: string }>(
    `/api/v1/restaurants/${id}/cibus-credentials`, id,
    { method: 'PUT', body: JSON.stringify(input) }
  );
}

// ─── Batch fulfillment config (public-shape) ────────────────────────────────
// Mirrors the foodyserver response from GET /api/v1/public/batch-fulfillment-config/:idOrSlug.
// foodyadmin reads this to drive the carte-page batch picker.

export interface BatchFulfillmentWindow {
  start: string; // "HH:MM"
  end: string;   // "HH:MM"
}

export interface BatchFulfillmentDayInfo {
  date: string;     // "YYYY-MM-DD"
  day_name: string; // e.g. "Friday"
  pickup_window?: BatchFulfillmentWindow;
  delivery_window?: BatchFulfillmentWindow;
}

export interface BatchCycleSummary {
  series_key?: string;
  open_at: string;   // ISO 8601 datetime
  cutoff_at: string; // ISO 8601 datetime
  fulfillment_days: BatchFulfillmentDayInfo[];
  /** Cycle whose ordering window has closed but is still in production. Only ever
   *  set on the staff config (getStaffBatchFulfillmentConfig); lets staff force an
   *  order into the série already in production. */
  ordering_closed?: boolean;
}

export interface BatchFulfillmentConfigResponse {
  enabled: boolean;
  ordering_open: boolean;
  ordering_mode?: 'calendar' | 'manual';
  current_batch_open_at: string;  // ISO 8601 datetime
  current_batch_cutoff: string;   // ISO 8601 datetime
  cutoff_day_name: string;
  cutoff_time: string;
  open_day_name: string;
  open_time: string;
  fulfillment_days: BatchFulfillmentDayInfo[];
  next_batch_open_at: string;
  next_batch_cutoff: string;
  next_fulfillment_days: BatchFulfillmentDayInfo[];
  upcoming_cycles: BatchCycleSummary[];
  require_prepayment: boolean;
}

export async function getBatchFulfillmentConfig(
  restaurantId: number
): Promise<BatchFulfillmentConfigResponse> {
  return apiFetch<BatchFulfillmentConfigResponse>(
    `/api/v1/public/restaurants/${restaurantId}/batch-fulfillment-config`,
    restaurantId,
  );
}

/** Staff-only batch config. Same shape as the public one, but its upcoming_cycles
 *  may include the current in-production série past its ordering cutoff (flagged
 *  ordering_closed). Drives the série picker in the manual order create/edit flows,
 *  letting staff force an order into the série already in production. */
export async function getStaffBatchFulfillmentConfig(
  restaurantId: number
): Promise<BatchFulfillmentConfigResponse> {
  return apiFetch<BatchFulfillmentConfigResponse>(
    `/api/v1/restaurants/${restaurantId}/staff-batch-fulfillment-config`,
    restaurantId,
  );
}

/** Draft batch config the operator is editing, sent to the preview endpoint. */
export interface BatchPreviewInput {
  batch_ordering_mode?: 'calendar' | 'manual';
  batch_order_open_day: number;
  batch_order_open_time: string;
  batch_cutoff_day: number;
  batch_cutoff_time: string;
  batch_fulfillment_days: BatchFulfillmentDay[];
}

/**
 * Computes the upcoming batch cycles for an unsaved configuration. Reuses the
 * server's single date resolver so the admin editor can reflect the exact
 * opening / cutoff / delivery dates a customer would see — catching a cutoff
 * that silently pushes delivery a week out before it is saved.
 */
export async function previewBatchFulfillment(
  restaurantId: number,
  input: BatchPreviewInput
): Promise<{ upcoming_cycles: BatchCycleSummary[] }> {
  return apiFetch<{ upcoming_cycles: BatchCycleSummary[] }>(
    `/api/v1/restaurants/${restaurantId}/batch-preview`,
    restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
}

/** Scheduling values currently displayed in the restaurant editor. */
export interface PreparationPreviewInput {
  scheduling_lead_time_minutes: number;
  scheduling_preparation_time_basis: 'elapsed' | 'opening_hours' | 'custom_start';
  scheduling_preparation_start_time: string;
  scheduling_preparation_splittable: boolean;
  scheduling_max_days_ahead: number;
  scheduling_slot_duration_minutes: number;
  scheduling_available_hours: NonNullable<RestaurantSettings['scheduling_available_hours']>;
  opening_hours_config?: OpeningHoursConfig;
  pickup_enabled: boolean;
  delivery_enabled: boolean;
}

/** Actual restaurant-local results from the production preparation resolver. */
export interface PreparationPreviewResponse {
  ordered_at: string;
  timezone: string;
  lead_time_minutes: number;
  preparation_time_basis: PreparationPreviewInput['scheduling_preparation_time_basis'];
  preparation_start_time: string;
  preparation_splittable: boolean;
  services: { order_type: 'pickup' | 'delivery'; enabled: boolean; first_slot: { date: string; start: string; end: string } | null; service_hours: DayHours | null; hours_defaulted: boolean }[];
}

/** Previews draft scheduling settings without saving or placing an order. */
export function previewPreparation(restaurantId: number, input: PreparationPreviewInput): Promise<PreparationPreviewResponse> {
  return apiFetch<PreparationPreviewResponse>(`/api/v1/restaurants/${restaurantId}/preparation-preview`, restaurantId, { method: 'POST', body: JSON.stringify(input) });
}

// ─── Menu translations backfill ──────────────────────────────────────────────

/**
 * Counts of rows touched by a backfill run. All zero is fine — means nothing
 * needed translating.
 */
export interface BackfillResult {
  restaurant_id: number;
  reset: boolean;
  items: number;
  groups: number;
  modifier_sets: number;
  modifiers: number;
  variant_groups: number;
  variants: number;
  /** Option counts returned by recent translation endpoints. */
  option_sets?: number;
  options?: number;
}

/**
 * Regenerate auto-translations for every customer-visible menu entity owned
 * by the current restaurant. When `reset` is true, existing translations are
 * wiped before refilling — use that after changing the restaurant's source
 * language so values generated under the wrong source assumption don't
 * survive the re-run.
 */
export async function backfillTranslations(
  restaurantId: number,
  reset: boolean = false
): Promise<BackfillResult> {
  const qs = reset ? '?reset=true' : '';
  return apiFetch<BackfillResult>(
    `/api/v1/menu/translations/backfill${qs}`,
    restaurantId,
    { method: 'POST' }
  );
}

// ─── Translation review (preview / edit / apply) ─────────────────────────────

/** One unique source text in a review table: where it is used + its translations. */
export interface TranslationReviewEntry {
  text: string;
  /** kind -> occurrence count, e.g. {item_name: 2, option: 1} */
  usage: Record<string, number>;
  /** locale -> machine translation (source locale excluded) */
  translations: Record<string, string>;
}

/** Machine-translate unique texts into the supported locales. Writes nothing. */
export async function previewTranslations(
  restaurantId: number,
  texts: string[]
): Promise<{ sourceLocale: string; translations: Record<string, Record<string, string>> }> {
  const data = await apiFetch<{ source_locale: string; translations: Record<string, Record<string, string>> }>(
    `/api/v1/menu/translations/preview?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify({ texts }) }
  );
  return { sourceLocale: data.source_locale, translations: data.translations ?? {} };
}

/** One set of source texts sharing a single source language (e.g. all item names). */
export interface TranslationPreviewGroup {
  source_locale: string;
  texts: string[];
}

/**
 * Machine-translate each group FROM its own source language into every locale
 * (the language-aware import). Unlike previewTranslations, the returned map is a
 * FULL per-text locale map (en/fr/he all present, the source slot being the
 * original text) — so a mixed menu with Latin names and Hebrew descriptions is
 * translated correctly per section. Writes nothing.
 */
export async function previewTranslationsGrouped(
  restaurantId: number,
  groups: TranslationPreviewGroup[]
): Promise<Record<string, Record<string, string>>> {
  const data = await apiFetch<{ translations: Record<string, Record<string, string>> }>(
    `/api/v1/menu/translations/preview?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify({ groups }) }
  );
  return data.translations ?? {};
}

/** Gather every catalog text with usage counts + fresh translations. Writes nothing. */
export async function retranslatePreview(
  restaurantId: number
): Promise<{ sourceLocale: string; entries: TranslationReviewEntry[] }> {
  const data = await apiFetch<{ source_locale: string; entries: TranslationReviewEntry[] }>(
    `/api/v1/menu/translations/retranslate-preview?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST' }
  );
  return { sourceLocale: data.source_locale, entries: data.entries ?? [] };
}

/**
 * Apply reviewed translations (text -> locale -> value) to every catalog
 * entity whose text matches. An empty value removes that translation.
 */
export async function applyTranslations(
  restaurantId: number,
  entries: Record<string, Record<string, string>>
): Promise<BackfillResult> {
  return apiFetch<BackfillResult>(
    `/api/v1/menu/translations/apply?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify({ entries }) }
  );
}

// ─── Menu ─────────────────────────────────────────────────────────────────────

/** Loads the POS catalogue, optionally for the series containing a fulfillment day. */
export async function getMenu(restaurantId: number, seriesDate?: string): Promise<Menu[]> {
  const query = new URLSearchParams({ restaurant_id: String(restaurantId) });
  if (seriesDate) query.set('serie_date', seriesDate);
  const data = await apiFetch<{ menus: Menu[]; serie_date?: string }>(
    `/api/v1/menu/?${query}`, restaurantId, seriesDate ? { cache: 'no-store' } : undefined,
  );
  if (seriesDate && (data.serie_date !== seriesDate || !Array.isArray(data.menus))) {
    throw new ApiError('menu_series_mismatch', 502);
  }
  return data.menus ?? [];
}

/**
 * Returns all item categories for a restaurant (global, independent of menus).
 * Pass `withRecipeOnly: true` to scope to items that can be costed standalone —
 * excludes combos, combo-only items, and items without any ingredients.
 * Pass `comboConfiguration: true` to read saved combo choices for editing.
 */
export async function getAllCategories(
  restaurantId: number,
  opts: { withRecipeOnly?: boolean; comboConfiguration?: boolean } = {},
): Promise<MenuCategory[]> {
  const params = new URLSearchParams({ restaurant_id: String(restaurantId) });
  if (opts.withRecipeOnly) params.set("with_recipe_only", "true");
  if (opts.comboConfiguration) params.set("combo_configuration", "true");
  const data = await apiFetch<{ categories: MenuCategory[] }>(
    `/api/v1/menu/item-categories?${params.toString()}`,
    restaurantId,
  );
  return data.categories ?? [];
}

/** Returns the full library, optionally with the selected staff series' stock and combo choices. */
export async function listAllItems(restaurantId: number, seriesDate?: string): Promise<MenuItem[]> {
  const query = new URLSearchParams({ restaurant_id: String(restaurantId) });
  if (seriesDate) query.set('serie_date', seriesDate);
  const data = await apiFetch<{ items: MenuItem[]; serie_date?: string }>(
    `/api/v1/menu/items?${query}`, restaurantId, seriesDate ? { cache: 'no-store' } : undefined,
  );
  if (seriesDate && (data.serie_date !== seriesDate || !Array.isArray(data.items))) {
    throw new ApiError('menu_series_mismatch', 502);
  }
  return data.items ?? [];
}

export interface ComboStepPreviewItem {
  menu_item_id: number;
  name: string;
  option_id?: number;
  /** What the guest sees for this option, pinned size included. Absent when the
   *  server could not compute it — treat the option as orderable then. */
  availability_state?: AvailabilityState;
}

/** Runs the server's combo resolver for a draft dynamic step (category or
 *  group) and returns the items a customer would currently see. Source of truth
 *  for the combo editor's "N article(s) disponible(s)" preview — it can never
 *  drift from checkout the way the old client-side estimate did. */
export async function resolveComboStepPreview(
  restaurantId: number,
  params: { sourceType: 'group'; sourceId: number; sizeId?: number; variantLabel?: string; serieDate?: string },
): Promise<{ items: ComboStepPreviewItem[]; count: number }> {
  const qs = new URLSearchParams({
    restaurant_id: String(restaurantId),
    source_type: params.sourceType,
    source_id: String(params.sourceId),
  });
  if (params.sizeId) {
    qs.set('size_id', String(params.sizeId));
  } else if (params.variantLabel && params.variantLabel.trim()) {
    qs.set('variant_label', params.variantLabel.trim());
  }
  // Scope a rotating carte's group step to the batch/série the caller is ordering
  // for (the manual-order picker passes the operator's selected série date).
  if (params.serieDate && params.serieDate.trim()) {
    qs.set('serie_date', params.serieDate.trim());
  }
  const data = await apiFetch<{ items: ComboStepPreviewItem[]; count: number }>(
    `/api/v1/menu/combo/resolve-preview?${qs.toString()}`, restaurantId,
  );
  return { items: data.items ?? [], count: data.count ?? 0 };
}

export async function listMenus(restaurantId: number): Promise<Menu[]> {
  const data = await apiFetch<{ menus: Menu[] }>(
    `/api/v1/menu/menus?restaurant_id=${restaurantId}`, restaurantId
  );
  return data.menus ?? [];
}

/** Persists the complete display order for a restaurant's menus atomically. */
export async function reorderMenus(restaurantId: number, menuIds: number[]): Promise<void> {
  await apiFetch<void>(
    `/api/v1/menu/menus/reorder?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify({ menu_ids: menuIds }) }
  );
}

export async function createMenu(restaurantId: number, input: Partial<Menu>): Promise<Menu> {
  const data = await apiFetch<{ menu: Menu }>(
    `/api/v1/menu/menus?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
  return data.menu;
}

export async function updateMenu(restaurantId: number, id: number, input: Partial<Menu>): Promise<Menu> {
  const data = await apiFetch<{ menu: Menu }>(
    `/api/v1/menu/menus/${id}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify(input) }
  );
  return data.menu;
}

export async function deleteMenu(restaurantId: number, id: number): Promise<void> {
  await apiFetch<void>(
    `/api/v1/menu/menus/${id}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'DELETE' }
  );
}

/** Server-side clone of a carte (menu) with its groups, sub-groups, attached
 *  items, availability hours and locations preserved (the POS display layout is
 *  NOT copied). The copy is named "<source> (copie)". Returns the new menu so
 *  the caller can navigate to it for editing. Mirrors duplicateMenuItem. */
export async function duplicateMenu(restaurantId: number, menuId: number): Promise<Menu> {
  const data = await apiFetch<{ menu: Menu }>(
    `/api/v1/menu/menus/${menuId}/duplicate?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST' }
  );
  return data.menu;
}

export async function getMenuHours(restaurantId: number, menuId: number): Promise<MenuAvailabilityHour[]> {
  const data = await apiFetch<{ hours: MenuAvailabilityHour[] }>(
    `/api/v1/menu/menus/${menuId}/hours?restaurant_id=${restaurantId}`, restaurantId
  );
  return data.hours ?? [];
}

export async function setMenuHours(restaurantId: number, menuId: number, hours: Omit<MenuAvailabilityHour, 'id' | 'menu_id'>[]): Promise<MenuAvailabilityHour[]> {
  const data = await apiFetch<{ hours: MenuAvailabilityHour[] }>(
    `/api/v1/menu/menus/${menuId}/hours?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify(hours) }
  );
  return data.hours ?? [];
}

export async function getPosDisplay(restaurantId: number, menuId: number): Promise<PosDisplayLayout> {
  return apiFetch<PosDisplayLayout>(
    `/api/v1/menu/menus/${menuId}/pos-display?restaurant_id=${restaurantId}`, restaurantId
  );
}

export async function savePosDisplay(
  restaurantId: number, menuId: number, payload: PosDisplayLayout
): Promise<PosDisplayLayout> {
  return apiFetch<PosDisplayLayout>(
    `/api/v1/menu/menus/${menuId}/pos-display?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify(payload) }
  );
}

export async function createCategory(restaurantId: number, input: { name: string; sort_order?: number; menu_id?: number; parent_id?: number; image_url?: string; pos_enabled?: boolean; web_enabled?: boolean; follows_menu_hours?: boolean; is_hidden?: boolean; is_weekly_rotating?: boolean }): Promise<MenuCategory> {
  const data = await apiFetch<{ category: MenuCategory }>(
    `/api/v1/menu/categories?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
  return data.category;
}

export async function updateCategory(restaurantId: number, id: number, input: Partial<MenuCategory>): Promise<MenuCategory> {
  const data = await apiFetch<{ category: MenuCategory }>(
    `/api/v1/menu/categories/${id}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify(input) }
  );
  return data.category;
}

export async function deleteCategory(restaurantId: number, id: number): Promise<void> {
  await apiFetch<void>(
    `/api/v1/menu/categories/${id}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'DELETE' }
  );
}

export async function getCategoryHours(restaurantId: number, categoryId: number): Promise<CategoryAvailabilityHour[]> {
  const data = await apiFetch<{ hours: CategoryAvailabilityHour[] }>(
    `/api/v1/menu/categories/${categoryId}/hours?restaurant_id=${restaurantId}`, restaurantId
  );
  return data.hours ?? [];
}

export async function setCategoryHours(restaurantId: number, categoryId: number, hours: Omit<CategoryAvailabilityHour, 'id' | 'category_id'>[]): Promise<CategoryAvailabilityHour[]> {
  const data = await apiFetch<{ hours: CategoryAvailabilityHour[] }>(
    `/api/v1/menu/categories/${categoryId}/hours?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify(hours) }
  );
  return data.hours ?? [];
}

// ─── Menu Groups ─────────────────────────────────────────────────────────────

export async function createGroup(restaurantId: number, input: Partial<MenuGroup> & { menu_id: number; name: string }): Promise<MenuGroup> {
  const data = await apiFetch<{ group: MenuGroup }>(
    `/api/v1/menu/groups?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
  return data.group;
}

export async function updateGroup(restaurantId: number, id: number, input: Partial<MenuGroup>): Promise<MenuGroup> {
  const data = await apiFetch<{ group: MenuGroup }>(
    `/api/v1/menu/groups/${id}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify(input) }
  );
  return data.group;
}

export async function deleteGroup(restaurantId: number, id: number): Promise<void> {
  await apiFetch<void>(
    `/api/v1/menu/groups/${id}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'DELETE' }
  );
}

export async function reorderGroups(restaurantId: number, menuId: number, groupIds: number[]): Promise<void> {
  await apiFetch<void>(
    `/api/v1/menu/groups/reorder?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify({ menu_id: menuId, group_ids: groupIds }) }
  );
}

export async function reorderGroupItems(restaurantId: number, groupId: number, itemIds: number[]): Promise<void> {
  await apiFetch<void>(
    `/api/v1/menu/groups/${groupId}/items/reorder?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify({ item_ids: itemIds }) }
  );
}

export interface GroupItemScope {
  /** ISO date "YYYY-MM-DD" — inclusive lower bound. Omit for "from forever". */
  effective_from?: string;
  /** ISO date "YYYY-MM-DD" — inclusive upper bound. Omit for "until forever". */
  effective_until?: string;
}

export async function addItemsToGroup(
  restaurantId: number,
  groupId: number,
  itemIds: number[],
  scope: GroupItemScope = {},
): Promise<void> {
  await apiFetch<void>(
    `/api/v1/menu/groups/${groupId}/items?restaurant_id=${restaurantId}`, restaurantId,
    {
      method: 'POST',
      body: JSON.stringify({
        item_ids: itemIds,
        effective_from: scope.effective_from,
        effective_until: scope.effective_until,
      }),
    }
  );
}

export async function removeItemFromGroup(
  restaurantId: number,
  groupId: number,
  itemId: number,
  /** When set, soft-retire by setting effective_until = that ISO date instead
   *  of hard-deleting the membership. */
  effectiveUntil?: string,
): Promise<void> {
  const qs = new URLSearchParams({ restaurant_id: String(restaurantId) });
  if (effectiveUntil) qs.set('effective_until', effectiveUntil);
  await apiFetch<void>(
    `/api/v1/menu/groups/${groupId}/items/${itemId}?${qs.toString()}`, restaurantId,
    { method: 'DELETE' }
  );
}

export interface MenuGroupMembership {
  id: number;
  menu_group_id: number;
  menu_item_id: number;
  sort_order: number;
  effective_from?: string;
  effective_until?: string;
  item?: MenuItem;
}

export async function listGroupMemberships(
  restaurantId: number,
  groupId: number,
): Promise<MenuGroupMembership[]> {
  const data = await apiFetch<{ memberships: MenuGroupMembership[] }>(
    `/api/v1/menu/groups/${groupId}/memberships?restaurant_id=${restaurantId}`, restaurantId,
  );
  return data.memberships ?? [];
}

export async function getGroupHours(restaurantId: number, groupId: number): Promise<GroupAvailabilityHour[]> {
  const data = await apiFetch<{ hours: GroupAvailabilityHour[] }>(
    `/api/v1/menu/groups/${groupId}/hours?restaurant_id=${restaurantId}`, restaurantId
  );
  return data.hours ?? [];
}

export async function setGroupHours(restaurantId: number, groupId: number, hours: Omit<GroupAvailabilityHour, 'id' | 'menu_group_id'>[]): Promise<GroupAvailabilityHour[]> {
  const data = await apiFetch<{ hours: GroupAvailabilityHour[] }>(
    `/api/v1/menu/groups/${groupId}/hours?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify(hours) }
  );
  return data.hours ?? [];
}

// --- Locations ---

export async function getLocations(restaurantId: number): Promise<Location[]> {
  const data = await apiFetch<{ locations: Location[] }>(
    `/api/v1/locations?restaurant_id=${restaurantId}`, restaurantId
  );
  return data.locations ?? [];
}

export async function createLocation(restaurantId: number, input: { name: string; address?: string; is_active?: boolean }): Promise<Location> {
  return apiFetch<Location>(
    `/api/v1/locations?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
}

export async function updateLocation(restaurantId: number, id: number, input: { name: string; address?: string; is_active?: boolean }): Promise<Location> {
  return apiFetch<Location>(
    `/api/v1/locations/${id}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify(input) }
  );
}

export async function deleteLocation(restaurantId: number, id: number): Promise<void> {
  await apiFetch<void>(
    `/api/v1/locations/${id}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'DELETE' }
  );
}

export async function getMenuLocations(restaurantId: number, menuId: number): Promise<Location[]> {
  const data = await apiFetch<{ locations: Location[] }>(
    `/api/v1/menu/menus/${menuId}/locations?restaurant_id=${restaurantId}`, restaurantId
  );
  return data.locations ?? [];
}

export async function setMenuLocations(restaurantId: number, menuId: number, locationIds: number[]): Promise<Location[]> {
  const data = await apiFetch<{ locations: Location[] }>(
    `/api/v1/menu/menus/${menuId}/locations?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify({ location_ids: locationIds }) }
  );
  return data.locations ?? [];
}

// --- Chain (multi-branch) ---

/** One branch (restaurant) of a chain, as returned by the switcher endpoint. */
export interface ChainBranch {
  id: number;
  name: string;
  public_name: string;
  slug: string;
  address?: string;
  phone?: string;
  short_description?: string;
  opening_hours?: string;
  pickup_enabled: boolean;
  delivery_enabled: boolean;
  dine_in_enabled: boolean;
  listing_status: 'setup' | 'live' | 'hidden' | 'archived';
  is_active: boolean;
  is_current: boolean;
  is_primary: boolean;
  manager?: { user_id: number; full_name: string; email: string };
  publication_checklist?: {
    access: boolean;
    contact: boolean;
    catalog: boolean;
    hours: boolean;
    order_mode: boolean;
    payment: boolean;
    payment_required: boolean;
    branding: boolean;
    completed: number;
    total: number;
    ready: boolean;
  };
}

/** Chain overview for the current restaurant. chain_id is null for a standalone
 *  restaurant, in which case `branches` contains only that restaurant. */
export interface ChainOverview {
  chain_id: number | null;
  chain_name?: string;
  chain_slug?: string;
  primary_restaurant_id?: number;
  public_enabled: boolean;
  branches: ChainBranch[];
}

export interface EnsureChainInput {
  name: string;
  slug?: string;
  primary_branch_name?: string;
}

export interface UpdateChainInput {
  name?: string;
  slug?: string;
  primary_restaurant_id?: number;
}

export interface CreateBranchInput {
  name: string;
  chain_name?: string;
  address?: string;
  phone?: string;
  manager_name?: string;
  manager_email?: string;
  manager_phone?: string;
  catalog_source_restaurant_id?: number;
}

export async function ensureChain(restaurantId: number, input: EnsureChainInput): Promise<ChainOverview> {
  return apiFetch<ChainOverview>(`/api/v1/chain`, restaurantId, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateChain(restaurantId: number, input: UpdateChainInput): Promise<ChainOverview> {
  return apiFetch<ChainOverview>(`/api/v1/chain`, restaurantId, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

/** Returns the chain of the current restaurant and the branches the caller can access. */
export async function getChainBranches(restaurantId: number): Promise<ChainOverview> {
  return apiFetch<ChainOverview>(`/api/v1/chain/branches`, restaurantId);
}

/** Self-serve create of a new branch under the current restaurant's chain
 *  (creating the chain lazily on the first branch). Requires chain.manage. */
export async function createChainBranch(restaurantId: number, input: CreateBranchInput): Promise<{ branch_id: number; manager_email?: string; manager_linked: boolean; catalog_copied: boolean }> {
  return apiFetch<{ branch_id: number; manager_email?: string; manager_linked: boolean; catalog_copied: boolean }>(
    `/api/v1/chain/branches`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
}

export async function updateChainBranch(
  restaurantId: number,
  branchId: number,
  input: {
    name?: string;
    public_name?: string;
    slug?: string;
    address?: string;
    phone?: string;
    listing_status?: ChainBranch['listing_status'];
    short_description?: string;
  },
): Promise<ChainBranch> {
  const data = await apiFetch<{ branch: ChainBranch }>(
    `/api/v1/chain/branches/${branchId}`,
    restaurantId,
    { method: 'PATCH', body: JSON.stringify(input) },
  );
  return data.branch;
}

export async function updateChainPublication(restaurantId: number, enabled: boolean): Promise<boolean> {
  const data = await apiFetch<{ public_enabled: boolean }>(
    `/api/v1/chain/publication`, restaurantId,
    { method: 'PATCH', body: JSON.stringify({ enabled }) },
  );
  return data.public_enabled;
}

/** Lists a chain's branches by chain id (no single-restaurant context), for the
 *  Global reports view. Access is authorized server-side. */
export async function getChainOverview(chainId: number): Promise<ChainOverview> {
  return apiFetch<ChainOverview>(`/api/v1/chains/${chainId}/branches`);
}

/** Merged period summary across every branch of the chain (chain-scoped, no
 *  single restaurant). Powers the Global dashboard KPIs. */
export async function getChainPeriodSummary(chainId: number, scope: AnalyticsScope, basis?: DateBasis): Promise<PeriodComparison> {
  const params = new URLSearchParams({
    chain_id: String(chainId),
    ...analyticsScopeParams(scope),
    ...dateBasisParams(basis),
  });
  return apiFetch<PeriodComparison>(`/api/v1/analytics/period?${params}`);
}

/** Merged top sellers across every branch of the chain. */
export async function getChainTopSellers(chainId: number, scope?: AnalyticsScope, basis?: DateBasis): Promise<TopSeller[]> {
  const params = new URLSearchParams({
    chain_id: String(chainId),
    ...analyticsScopeParams(scope),
    ...dateBasisParams(basis),
  });
  const data = await apiFetch<{ top_items: TopSeller[] }>(`/api/v1/analytics/top-sellers?${params}`);
  return data.top_items ?? [];
}

export async function createMenuItem(restaurantId: number, input: Partial<MenuItem> & { category_id: number; name: string; price: number }): Promise<MenuItem> {
  const data = await apiFetch<{ item: MenuItem }>(
    `/api/v1/menu/items?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
  return data.item;
}

export async function updateMenuItem(restaurantId: number, id: number, input: Partial<MenuItem>): Promise<MenuItem> {
  const data = await apiFetch<{ item: MenuItem }>(
    `/api/v1/menu/items/${id}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify(input) }
  );
  return data.item;
}

export async function deleteMenuItem(restaurantId: number, id: number): Promise<void> {
  await apiFetch<void>(
    `/api/v1/menu/items/${id}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'DELETE' }
  );
}

/** Server-side clone of a menu item plus its full configuration (modifiers,
 *  variants, ingredients, combo steps, menu group memberships, etc.). The new
 *  item lands inactive with " (copie)" suffixed to the name so the operator
 *  can adjust before publishing. Returns the new item's ID. */
export async function duplicateMenuItem(restaurantId: number, id: number): Promise<{ id: number }> {
  const data = await apiFetch<{ id: number }>(
    `/api/v1/menu/items/${id}/duplicate?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST' }
  );
  return data;
}

/** Force a fresh auto-translation pass on a single menu item. Pass `fields`
 *  to refresh only some (e.g. `['name']`); omit it to refresh every
 *  translatable field. Returns the new translation map so the caller can
 *  apply it to in-memory editor state without a full reload. */
export async function retranslateMenuItem(
  restaurantId: number,
  id: number,
  fields?: string[],
): Promise<TranslationMap> {
  const qs = new URLSearchParams({ restaurant_id: String(restaurantId) });
  if (fields && fields.length > 0) qs.set('fields', fields.join(','));
  const data = await apiFetch<{ translations: TranslationMap | null }>(
    `/api/v1/menu/items/${id}/retranslate?${qs.toString()}`, restaurantId,
    { method: 'POST' },
  );
  return data.translations ?? {};
}

export async function uploadMenuItemImage(restaurantId: number, itemId: number, file: File): Promise<string> {
  const form = new FormData();
  form.append('image', file);
  const token = getToken();
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/menu/items/${itemId}/image?restaurant_id=${restaurantId}`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Upload failed' }));
    throw new Error(err.error || 'Upload failed');
  }
  const data = await res.json();
  return data.image_url as string;
}

export async function uploadCategoryImage(restaurantId: number, categoryId: number, file: File): Promise<string> {
  const form = new FormData();
  form.append('image', file);
  const token = getToken();
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/menu/categories/${categoryId}/image?restaurant_id=${restaurantId}`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Upload failed' }));
    throw new Error(err.error || 'Upload failed');
  }
  const data = await res.json();
  return data.image_url as string;
}

export async function uploadGroupImage(restaurantId: number, groupId: number, file: File): Promise<string> {
  const form = new FormData();
  form.append('image', file);
  const token = getToken();
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/menu/groups/${groupId}/image?restaurant_id=${restaurantId}`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Upload failed' }));
    throw new Error(err.error || 'Upload failed');
  }
  const data = await res.json();
  return data.image_url as string;
}

/** Prepares a group or tile image without changing the saved menu or POS layout. */
export async function uploadMenuImage(restaurantId: number, file: File, signal: AbortSignal): Promise<string> {
  const form = new FormData();
  form.append('image', file);
  const token = getToken();
  const response = await portalRequest(API_URL, `${API_URL}/api/v1/menu/upload/image`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Restaurant-ID': String(restaurantId),
    },
    body: form,
    signal,
  });
  if (!response.ok) throw new ApiError('Upload failed', response.status);

  const data = await response.json();
  if (typeof data?.image_url !== 'string' || !data.image_url) throw new Error('Missing uploaded image URL');
  return data.image_url;
}

// ─── Modifiers ────────────────────────────────────────────────────────────────

export interface ModifierInput {
  customer_note?: CustomerNoteConfig | null;
  menu_item_id: number;
  name: string;
  action: 'add' | 'remove';
  category: string;
  price_delta: number;
  is_active?: boolean;
  is_required?: boolean;
  sort_order?: number;
  stock_item_id?: number | null;
  prep_item_id?: number | null;
  quantity?: number;
  unit?: string;
}

export async function createModifier(restaurantId: number, input: ModifierInput): Promise<MenuItemModifier> {
  const data = await apiFetch<{ modifier: MenuItemModifier }>(
    `/api/v1/menu/modifiers?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
  return data.modifier;
}

export async function updateModifier(restaurantId: number, id: number, input: Partial<ModifierInput>): Promise<MenuItemModifier> {
  const data = await apiFetch<{ modifier: MenuItemModifier }>(
    `/api/v1/menu/modifiers/${id}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify(input) }
  );
  return data.modifier;
}

export async function deleteModifier(restaurantId: number, id: number): Promise<void> {
  await apiFetch<void>(
    `/api/v1/menu/modifiers/${id}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'DELETE' }
  );
}

// ─── Modifier Sets ────────────────────────────────────────────────────────────

export interface ModifierInSetInput {
  customer_note?: CustomerNoteConfig | null;
  name: string;
  kitchen_name?: string;
  kitchen_color?: string;
  action?: 'add' | 'remove';
  price_delta?: number;
  is_active?: boolean;
  is_preselected?: boolean;
  hide_online?: boolean;
  sort_order?: number;
  stock_item_id?: number | null;
  prep_item_id?: number | null;
  quantity?: number;
  unit?: string;
  translations?: TranslationMap;
}

export interface ModifierSetInput {
  name: string;
  display_name?: string;
  is_required?: boolean;
  allow_multiple?: boolean;
  min_selections?: number;
  max_selections?: number;
  hide_on_receipt?: boolean;
  use_conversational?: boolean;
  enabled_verbs?: string[];
  sort_order?: number;
  modifiers?: ModifierInSetInput[];
  translations?: TranslationMap;
}

export async function listModifierSets(restaurantId: number): Promise<ModifierSet[]> {
  const data = await apiFetch<{ modifier_sets: ModifierSet[] }>(
    `/api/v1/menu/modifier-sets?restaurant_id=${restaurantId}`, restaurantId
  );
  return data.modifier_sets;
}

export async function getModifierSet(restaurantId: number, id: number): Promise<ModifierSet> {
  const data = await apiFetch<{ modifier_set: ModifierSet }>(
    `/api/v1/menu/modifier-sets/${id}?restaurant_id=${restaurantId}`, restaurantId
  );
  return data.modifier_set;
}

export async function createModifierSet(restaurantId: number, input: ModifierSetInput): Promise<ModifierSet> {
  const data = await apiFetch<{ modifier_set: ModifierSet }>(
    `/api/v1/menu/modifier-sets?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
  return data.modifier_set;
}

export async function updateModifierSet(restaurantId: number, id: number, input: ModifierSetInput): Promise<ModifierSet> {
  const data = await apiFetch<{ modifier_set: ModifierSet }>(
    `/api/v1/menu/modifier-sets/${id}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify(input) }
  );
  return data.modifier_set;
}

export async function deleteModifierSet(restaurantId: number, id: number): Promise<void> {
  await apiFetch<void>(
    `/api/v1/menu/modifier-sets/${id}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'DELETE' }
  );
}

export async function duplicateModifierSet(restaurantId: number, id: number): Promise<ModifierSet> {
  const data = await apiFetch<{ modifier_set: ModifierSet }>(
    `/api/v1/menu/modifier-sets/${id}/duplicate?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST' }
  );
  return data.modifier_set;
}

export async function attachModifierSetToItems(restaurantId: number, setId: number, menuItemIds: number[]): Promise<void> {
  await apiFetch<void>(
    `/api/v1/menu/modifier-sets/${setId}/items?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify({ menu_item_ids: menuItemIds }) }
  );
}

export async function detachModifierSetFromItem(restaurantId: number, setId: number, menuItemId: number): Promise<void> {
  await apiFetch<void>(
    `/api/v1/menu/modifier-sets/${setId}/items/${menuItemId}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'DELETE' }
  );
}

export async function setModifierSetItemOverrides(
  restaurantId: number,
  setId: number,
  menuItemId: number,
  input: ModifierSetItemOverridesInput,
): Promise<void> {
  await apiFetch<void>(
    `/api/v1/menu/modifier-sets/${setId}/items/${menuItemId}/overrides?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'PUT', body: JSON.stringify(input) },
  );
}

export async function reorderModifierSetModifiers(restaurantId: number, setId: number, modifierIds: number[]): Promise<void> {
  await apiFetch<void>(
    `/api/v1/menu/modifier-sets/${setId}/modifiers/reorder?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify({ modifier_ids: modifierIds }) }
  );
}

export async function createModifierInSet(restaurantId: number, setId: number, input: ModifierInSetInput): Promise<MenuItemModifier> {
  const data = await apiFetch<{ modifier: MenuItemModifier }>(
    `/api/v1/menu/modifier-sets/${setId}/modifiers?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
  return data.modifier;
}

/**
 * Persist edits to an existing modifier that lives inside a modifier set
 * (name, kitchen name, price, flags, stock link, translations). The set-scoped
 * fields map onto the shared `PUT /menu/modifiers/:id` endpoint, which already
 * scopes by restaurant and supports set-owned modifiers.
 */
export async function updateModifierInSet(restaurantId: number, id: number, input: ModifierInSetInput): Promise<MenuItemModifier> {
  const data = await apiFetch<{ modifier: MenuItemModifier }>(
    `/api/v1/menu/modifiers/${id}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify(input) }
  );
  return data.modifier;
}

export async function migrateLegacyModifiers(restaurantId: number): Promise<{ sets_created: number }> {
  return apiFetch<{ sets_created: number }>(
    `/api/v1/menu/modifier-sets/migrate-legacy?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST' }
  );
}

// ─── Option Sets (reusable variant groups — Square "Item Options") ───────────

export interface CatalogSize {
  id: number;
  name: string;
  translations?: TranslationMap;
}

/** Lists the shared sizes owned by the restaurant. */
export async function listCatalogSizes(restaurantId: number): Promise<CatalogSize[]> {
  const data = await apiFetch<{ sizes: CatalogSize[] }>('/api/v1/menu/catalog-sizes', restaurantId);
  return data.sizes;
}

/** Creates a shared size or renames an existing size by ID. */
export async function saveCatalogSize(restaurantId: number, name: string, id?: number): Promise<CatalogSize> {
  const data = await apiFetch<{ size: CatalogSize }>(
    id ? `/api/v1/menu/catalog-sizes/${id}` : '/api/v1/menu/catalog-sizes',
    restaurantId,
    { method: id ? 'PUT' : 'POST', body: JSON.stringify({ name }) },
  );
  return data.size;
}

export interface OptionSetOption {
  size_id?: number | null;
  customer_note?: CustomerNoteConfig | null;
  id: number;
  option_set_id: number;
  name: string;
  price: number;
  online_price?: number | null;
  sku?: string;
  /** Short serving-size label shown next to this option (e.g. "250g").
   *  Shared across items using this set. Translatable via the translations map. */
  portion?: string;
  is_active: boolean;
  sort_order: number;
  /** Per-item flag (carried via the override application pass on the server).
   *  True when this option is combo-only on the surrounding item — should be
   *  excluded from à la carte price ranges and cost summaries. */
  is_combo_only?: boolean;
  /** Computed per-size availability ("available" | "sold_out") under the parent
   *  item's stock config. Transient — stamped by the menu service on staff menu
   *  responses. Empty when the item isn't per-size tracked. */
  availability_state?: AvailabilityState;
  /** Units left for this size when known (per-variant pool). */
  stock_remaining?: number | null;
  /** Per-locale name overrides. Source-locale value lives in `name`. */
  translations?: TranslationMap;
}

export interface OptionSet {
  selection_role?: "price" | "identity";
  selection_config?: ModifierSelectionConfig | null;
  id: number;
  restaurant_id: number;
  name: string;
  sort_order: number;
  options?: OptionSetOption[];
  menu_items?: MenuItem[];
  /** Per-locale name overrides. Source-locale value lives in `name`. */
  translations?: TranslationMap;
}

export interface OptionInSetInput {
  size_id?: number;
  customer_note?: CustomerNoteConfig | null;
  name: string;
  price: number;
  online_price?: number | null;
  sku?: string;
  is_active: boolean;
  sort_order: number;
  translations?: TranslationMap;
}

export interface OptionSetInput {
  name: string;
  sort_order?: number;
  options?: OptionInSetInput[];
  translations?: TranslationMap;
}

export async function listOptionSets(restaurantId: number): Promise<OptionSet[]> {
  const data = await apiFetch<{ option_sets: OptionSet[] }>(
    `/api/v1/menu/option-sets?restaurant_id=${restaurantId}`, restaurantId
  );
  return data.option_sets ?? [];
}

export async function getOptionSet(restaurantId: number, id: number): Promise<OptionSet> {
  const data = await apiFetch<{ option_set: OptionSet }>(
    `/api/v1/menu/option-sets/${id}?restaurant_id=${restaurantId}`, restaurantId
  );
  return data.option_set;
}

export async function createOptionSet(restaurantId: number, input: OptionSetInput): Promise<OptionSet> {
  const data = await apiFetch<{ option_set: OptionSet }>(
    `/api/v1/menu/option-sets?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
  return data.option_set;
}

export async function updateOptionSet(restaurantId: number, id: number, input: OptionSetInput): Promise<OptionSet> {
  const data = await apiFetch<{ option_set: OptionSet }>(
    `/api/v1/menu/option-sets/${id}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify(input) }
  );
  return data.option_set;
}

export async function deleteOptionSet(restaurantId: number, id: number): Promise<void> {
  await apiFetch<void>(
    `/api/v1/menu/option-sets/${id}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'DELETE' }
  );
}

export async function attachOptionSetToItems(restaurantId: number, setId: number, menuItemIds: number[]): Promise<void> {
  await apiFetch<void>(
    `/api/v1/menu/option-sets/${setId}/items?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify({ menu_item_ids: menuItemIds }) }
  );
}

export async function detachOptionSetFromItem(restaurantId: number, setId: number, itemId: number): Promise<void> {
  await apiFetch<void>(
    `/api/v1/menu/option-sets/${setId}/items/${itemId}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'DELETE' }
  );
}

export async function createOptionInSet(restaurantId: number, setId: number, input: OptionInSetInput): Promise<OptionSetOption> {
  const data = await apiFetch<{ option: OptionSetOption }>(
    `/api/v1/menu/option-sets/${setId}/options?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
  return data.option;
}

export async function updateOptionInSet(restaurantId: number, setId: number, optionId: number, input: OptionInSetInput): Promise<OptionSetOption> {
  const data = await apiFetch<{ option: OptionSetOption }>(
    `/api/v1/menu/option-sets/${setId}/options/${optionId}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify(input) }
  );
  return data.option;
}

export async function deleteOptionInSet(restaurantId: number, setId: number, optionId: number): Promise<void> {
  await apiFetch(`/api/v1/menu/option-sets/${setId}/options/${optionId}?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'DELETE',
  });
}

// ─── Per-item option pricing ────────────────────────────────────────────────

export interface ItemOptionOverride {
  id: number;
  option_set_id: number;
  menu_item_id: number;
  option_id: number;
  price: number;
  online_price?: number | null;
  sku: string;
  is_active: boolean;
  /** Hides the variant from à la carte browsing on guest apps; combos that
   *  reference it explicitly still show it. Used for variants that exist
   *  purely for combo recipe scaling (e.g. "Pour Table 8" of a meat item). */
  is_combo_only?: boolean;
}

export interface ItemOptionPriceInput {
  price: number;
  online_price?: number | null;
  sku?: string;
  is_active: boolean;
}

export async function setItemOptionPrice(restaurantId: number, setId: number, itemId: number, optionId: number, input: ItemOptionPriceInput): Promise<ItemOptionOverride> {
  const data = await apiFetch<{ item_option: ItemOptionOverride }>(
    `/api/v1/menu/option-sets/${setId}/items/${itemId}/options/${optionId}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify(input) }
  );
  return data.item_option;
}

// Sets (or clears, with null) the per-item predefined-stock count for a single
// option — the write path for "per_variant" stock mode. Narrow by design: it
// never touches price/visibility, unlike the full variants sync.
export async function setItemOptionStock(
  restaurantId: number,
  setId: number,
  itemId: number,
  optionId: number,
  stockQuantity: number | null,
): Promise<ItemOptionOverride> {
  const data = await apiFetch<{ item_option: ItemOptionOverride }>(
    `/api/v1/menu/option-sets/${setId}/items/${itemId}/options/${optionId}/stock?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify({ stock_quantity: stockQuantity }) },
  );
  return data.item_option;
}

export async function getItemOptionPrices(restaurantId: number, itemId: number): Promise<ItemOptionOverride[]> {
  const data = await apiFetch<{ item_options: ItemOptionOverride[] }>(
    `/api/v1/menu/items/${itemId}/option-prices?restaurant_id=${restaurantId}`, restaurantId
  );
  return data.item_options ?? [];
}

export async function migrateVariantsToOptionSets(restaurantId: number): Promise<number> {
  const data = await apiFetch<{ sets_created: number }>(
    `/api/v1/menu/option-sets/migrate-variants?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST' }
  );
  return data.sets_created;
}

// ── Atomic variants sync for a single item ───────────────────────────────────

export interface VariantSyncInput {
  option_id?: number | null;
  name: string;
  price: number;
  /** Short serving-size label for this option (e.g. "250g"). */
  portion?: string;
  is_active: boolean;
  is_combo_only?: boolean;
  sort_order: number;
  translations?: TranslationMap;
}

export interface VariantGroupSyncInput {
  selection_role?: "price" | "identity";
  selection_config?: ModifierSelectionConfig | null;
  option_set_id?: number | null;
  name: string;
  sort_order: number;
  variants: VariantSyncInput[];
  translations?: TranslationMap;
}

export interface ItemVariantsSyncInput {
  groups: VariantGroupSyncInput[];
}

export interface ItemVariantsSyncResult {
  option_sets: OptionSet[];
  overrides: ItemOptionOverride[];
}

// Replaces the full variants state for a menu item in one transactional call.
// Creates missing option sets / options, updates existing ones (renames,
// sort, active flags), upserts per-item price+portion overrides, and detaches
// option sets dropped from the payload.
export async function syncItemVariants(
  restaurantId: number,
  itemId: number,
  input: ItemVariantsSyncInput,
): Promise<ItemVariantsSyncResult> {
  return apiFetch<ItemVariantsSyncResult>(
    `/api/v1/menu/items/${itemId}/variants-sync?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify(input) },
  );
}

// ─── Item Variants (legacy per-item — prefer Option Sets) ───────────────────

export interface VariantInput {
  name: string;
  price: number;
  online_price?: number | null;
  sku?: string;
  is_active: boolean;
  sort_order: number;
}

export interface VariantGroupInput {
  title: string;
  sort_order: number;
  variants?: VariantInput[];
}

export async function listVariantGroups(restaurantId: number, itemId: number): Promise<ItemVariantGroup[]> {
  const data = await apiFetch<{ variant_groups: ItemVariantGroup[] }>(
    `/api/v1/menu/items/${itemId}/variants?restaurant_id=${restaurantId}`, restaurantId
  );
  return data.variant_groups;
}

export async function createVariantGroup(restaurantId: number, itemId: number, input: VariantGroupInput): Promise<ItemVariantGroup> {
  const data = await apiFetch<{ variant_group: ItemVariantGroup }>(
    `/api/v1/menu/items/${itemId}/variants?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
  return data.variant_group;
}

export async function updateVariantGroup(restaurantId: number, itemId: number, groupId: number, input: VariantGroupInput): Promise<ItemVariantGroup> {
  const data = await apiFetch<{ variant_group: ItemVariantGroup }>(
    `/api/v1/menu/items/${itemId}/variants/${groupId}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify(input) }
  );
  return data.variant_group;
}

export async function deleteVariantGroup(restaurantId: number, itemId: number, groupId: number): Promise<void> {
  await apiFetch<void>(
    `/api/v1/menu/items/${itemId}/variants/${groupId}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'DELETE' }
  );
}

export async function createVariant(restaurantId: number, itemId: number, groupId: number, input: VariantInput): Promise<MenuItemVariant> {
  const data = await apiFetch<{ variant: MenuItemVariant }>(
    `/api/v1/menu/items/${itemId}/variants/${groupId}/items?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
  return data.variant;
}

export async function updateVariant(restaurantId: number, itemId: number, groupId: number, variantId: number, input: VariantInput): Promise<MenuItemVariant> {
  const data = await apiFetch<{ variant: MenuItemVariant }>(
    `/api/v1/menu/items/${itemId}/variants/${groupId}/items/${variantId}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify(input) }
  );
  return data.variant;
}

export async function deleteVariant(restaurantId: number, itemId: number, groupId: number, variantId: number): Promise<void> {
  await apiFetch<void>(
    `/api/v1/menu/items/${itemId}/variants/${groupId}/items/${variantId}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'DELETE' }
  );
}

// ─── AI Menu Import ──────────────────────────────────────────────────────────

export interface ExtractedItem {
  name: string;
  description: string;
  price: number;
}

export interface ExtractedCategory {
  name: string;
  items: ExtractedItem[];
}

export interface MenuExtraction {
  categories: ExtractedCategory[];
}

export async function importMenuAI(restaurantId: number, file: File): Promise<RichExtraction> {
  const token = getToken();
  const formData = new FormData();
  formData.append('file', file);
  const params = new URLSearchParams({ restaurant_id: String(restaurantId) });
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/menu/import?${params}`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Restaurant-ID': String(restaurantId),
    },
    body: formData,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || body.message || `Import failed (${res.status})`);
  }
  const data = await res.json();
  return normalizeRichExtraction(data.extraction);
}

// ─── Wolt menu import (rich) ─────────────────────────────────────────────────
// A RichExtraction is a superset of MenuExtraction: items carry an optional photo
// and option/modifier groups, and the venue logo/cover can be imported. The Wolt
// importer produces it; the photo/PDF importer produces the plain subset.

export interface RichOptionValue {
  name: string;
  price: number; // absolute
}

export interface RichOptionSet {
  name: string;
  default_option_name?: string;
  options: RichOptionValue[];
}

export interface RichModifier {
  name: string;
  price_delta: number;
}

export interface RichModifierSet {
  name: string;
  is_required: boolean;
  min_selections: number;
  max_selections: number;
  modifiers: RichModifier[];
}

export interface RichItem {
  name: string;
  description: string;
  price: number;
  pricing_mode?: 'standard' | 'by_weight';
  price_per_kg?: number;
  estimated_weight_grams?: number;
  image_url?: string;
  option_sets?: RichOptionSet[];
  modifier_sets?: RichModifierSet[];
}

export interface RichCategory {
  name: string;
  items: RichItem[];
}

export interface RichExtraction {
  categories: RichCategory[];
  restaurant_logo_url?: string;
  restaurant_cover_url?: string;
}

/**
 * Import a menu from any public URL. The server auto-detects the source: Wolt
 * links are parsed from their structured page data, any other website is
 * rendered headless and read by AI. Both return the same RichExtraction shape.
 */
export async function importMenuFromURL(restaurantId: number, url: string): Promise<RichExtraction> {
  const result = await apiFetch<unknown>(
    `/api/v1/menu/import/url?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify({ url }) }
  );
  return normalizeRichExtraction(result);
}

export interface ConfirmMenuImportOptions {
  importBranding?: boolean;
  /** Also create a carte whose groups mirror the imported categories. */
  createCarte?: boolean;
  carteName?: string;
  /** Fill en/he/fr translations in the background after the import. */
  autoTranslate?: boolean;
  /**
   * User-reviewed translations (source text -> locale -> value). When set,
   * entities are created with exactly these translations and the background
   * backfill is skipped. In the language-aware import each entry is a full
   * locale map so the primary-locale value can be promoted to the base column.
   */
  translations?: Record<string, Record<string, string>>;
  /**
   * The restaurant's canonical display language for this import. When it
   * differs from the current default_locale the existing catalog is re-keyed
   * losslessly and default_locale is updated. Empty preserves legacy behaviour.
   */
  primaryLocale?: string;
}

export interface ConfirmMenuImportResult {
  categories: MenuCategory[];
  /** ID of the created carte when createCarte was requested. */
  carteId?: number;
}

export async function confirmMenuImport(
  restaurantId: number,
  extraction: RichExtraction,
  options: ConfirmMenuImportOptions = {}
): Promise<ConfirmMenuImportResult> {
  const data = await apiFetch<{ categories: MenuCategory[]; carte_id?: number }>(
    `/api/v1/menu/import/confirm?restaurant_id=${restaurantId}`, restaurantId,
    {
      method: 'POST',
      body: JSON.stringify({
        ...extraction,
        import_branding: options.importBranding ?? false,
        create_carte: options.createCarte ?? false,
        carte_name: options.carteName ?? '',
        auto_translate: options.autoTranslate ?? false,
        translations: options.translations ?? undefined,
        primary_locale: options.primaryLocale ?? undefined,
      }),
    }
  );
  return { categories: data.categories, carteId: data.carte_id };
}

// ─── Orders ───────────────────────────────────────────────────────────────────

export interface ListOrdersParams {
  status?: string;
  active?: boolean;
  /** Filter on the durable scheduled flag, independent of lifecycle status. */
  is_scheduled?: boolean;
  q?: string;
  type?: string;
  from?: string;
  to?: string;
  /** Date used for the from/to window. Defaults to order creation. */
  date_field?: DateBasis;
  series_key?: string;
  limit?: number;
  offset?: number;
  sort_by?: string;
  sort_dir?: string;
  payment_status?: string;
}

export interface ListOrdersResult {
  orders: Order[];
  total: number;
}

export async function listOrders(restaurantId: number, params?: ListOrdersParams): Promise<ListOrdersResult> {
  const qs = new URLSearchParams({ restaurant_id: String(restaurantId) });
  if (params?.status) qs.set('status', params.status);
  if (params?.active) qs.set('active', 'true');
  if (params?.is_scheduled) qs.set('is_scheduled', 'true');
  if (params?.q) qs.set('q', params.q);
  if (params?.type) qs.set('type', params.type);
  if (params?.from) qs.set('from', params.from);
  if (params?.to) qs.set('to', params.to);
  if (params?.series_key) qs.set('series_key', params.series_key);
  if (params?.date_field && params.date_field !== 'created') qs.set('date_field', params.date_field);
  if (params?.limit != null) qs.set('limit', String(params.limit));
  if (params?.offset != null) qs.set('offset', String(params.offset));
  if (params?.sort_by) qs.set('sort_by', params.sort_by);
  if (params?.sort_dir) qs.set('sort_dir', params.sort_dir);
  if (params?.payment_status) qs.set('payment_status', params.payment_status);
  const data = await apiFetch<{ orders: Order[]; total: number }>(
    `/api/v1/orders?${qs.toString()}`, restaurantId
  );
  return { orders: data.orders ?? [], total: data.total ?? 0 };
}

/** Read one order from the restaurant, optionally cancelling an obsolete preview. */
export async function getOrder(restaurantId: number, orderId: number, signal?: AbortSignal): Promise<Order> {
  const data = await apiFetch<{ order: Order; customer_contact?: { whatsapp_phone: string } }>(
    `/api/v1/orders/${orderId}?restaurant_id=${restaurantId}`, restaurantId, { signal }
  );
  return data.customer_contact ? { ...data.order, customer_whatsapp_phone: data.customer_contact.whatsapp_phone } : data.order;
}

export interface AcceptOrderResult {
  order: Order;
  follow_up: { whatsapp_recap: boolean };
}

export async function acceptOrder(restaurantId: number, orderId: number): Promise<AcceptOrderResult> {
  return updateOrderRequest<AcceptOrderResult>(`/api/v1/orders/${orderId}/accept?restaurant_id=${restaurantId}`, restaurantId, { method: 'POST' });
}

export async function rejectOrder(
  restaurantId: number,
  orderId: number,
  reasonCode: string,
  note = '',
): Promise<void> {
  await updateOrderRequest<void>(`/api/v1/orders/${orderId}/reject?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'POST',
    body: JSON.stringify({ reason_code: reasonCode, note }),
  });
}

/** Restores a cancelled order. A prior Sumit checkout is regenerated because
 * its old link has expired; other payment methods are restored without a link. */
export async function reactivateOrder(
  restaurantId: number,
  orderId: number,
): Promise<{ order: Order; payment_url?: string; payment_link_error?: string }> {
  const { data, telemetry } = await commerceRequest<{ order: Order; payment_url?: string; payment_link_error?: string }>(
    `/api/v1/orders/${orderId}/reactivate?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'POST' },
    { event: 'order.update_failed' },
  );
  reportCommerceEvent('order.updated', telemetry);
  reportCommercePaymentLink(data?.payment_url, { ...telemetry, provider: 'sumit' }, Boolean(data?.payment_link_error));
  return data;
}

// Permanently deletes an order (hard delete, not archive). Restricted to
// restaurant owners/admins on the server. Irreversible.
export async function deleteOrder(restaurantId: number, orderId: number): Promise<void> {
  await apiFetch<void>(`/api/v1/orders/${orderId}?restaurant_id=${restaurantId}`, restaurantId, { method: 'DELETE' });
}

export async function updateOrderStatus(restaurantId: number, orderId: number, status: OrderStatus): Promise<Order> {
  const data = await updateOrderRequest<{ order: Order }>(`/api/v1/orders/${orderId}/status?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'PUT',
    body: JSON.stringify({ status }),
  });
  return data.order;
}

/** Corrects the scoped order status, subject to its recorded handoff requirements. */
export async function overrideOrderStatus(
  restaurantId: number,
  orderId: number,
  status: OrderStatus,
  note = '',
  review?: { status: OrderStatus; updated_at?: string; lifecycle_revision?: string },
): Promise<Order> {
  const data = await updateOrderRequest<{ order: Order }>(`/api/v1/orders/${orderId}/status/override?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'PUT',
    body: JSON.stringify({ status, note, review }),
  });
  return data.order;
}

// ─── Internal order notes ────────────────────────────────────────────────────
// Free-text staff notes on an order (staff-only, never shown to the customer).
// A stopgap for things without a dedicated feature yet, e.g. recording an ad-hoc
// discount. Any authenticated staff member scoped to the restaurant can add or
// remove them.

export interface OrderNote {
  id: number;
  order_id: number;
  restaurant_id: number;
  author_user_id: number;
  author_name: string;
  body: string;
  created_at: string;
}

export async function getOrderNotes(restaurantId: number, orderId: number): Promise<OrderNote[]> {
  const data = await apiFetch<{ notes: OrderNote[] }>(
    `/api/v1/orders/${orderId}/notes?restaurant_id=${restaurantId}`,
    restaurantId,
  );
  return data.notes ?? [];
}

export async function addOrderNote(restaurantId: number, orderId: number, body: string): Promise<OrderNote> {
  const data = await apiFetch<{ note: OrderNote }>(
    `/api/v1/orders/${orderId}/notes?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'POST', body: JSON.stringify({ body }) },
  );
  return data.note;
}

export async function deleteOrderNote(restaurantId: number, orderId: number, noteId: number): Promise<void> {
  await apiFetch<void>(
    `/api/v1/orders/${orderId}/notes/${noteId}?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'DELETE' },
  );
}

// ─── Order audit trail ──────────────────────────────────────────────────────
// Recorded staff changes to an order, stored in their own table rather than on
// the order, so they survive it and never ride along on the public order
// endpoint. Read requires orders.manage: the trail names which staff member made
// each change. Written by the server; there is no client write path.

export interface AuditEvent {
  id: number;
  restaurant_id: number;
  subject_type: string;
  subject_id: number;
  /** e.g. "order.fulfillment.rescheduled". */
  action: string;
  field?: string;
  old_value?: string;
  new_value?: string;
  reason_code?: string;
  reason_note?: string;
  actor_user_id: number;
  /** Snapshotted at write time, so it survives a staff rename or removal. */
  actor_name?: string;
  actor_role?: string;
  created_at: string;
}

export async function getOrderAudit(restaurantId: number, orderId: number): Promise<AuditEvent[]> {
  const data = await apiFetch<{ events: AuditEvent[] }>(
    `/api/v1/orders/${orderId}/audit?restaurant_id=${restaurantId}`,
    restaurantId,
  );
  return data.events ?? [];
}

// overrideOrderPaymentStatus manually corrects an order's payment status
// (paid ⇄ unpaid ⇄ pending), bypassing the forward-only payment transition rule.
// Owner/manager only, and only for cash/manual orders (provider-settled orders
// are rejected server-side and must be refunded). Silent for the customer, but
// refreshes POS/admin screens and is audit-logged. For undoing a mistake such as
// an internal order wrongly marked "paid in cash".
export async function overrideOrderPaymentStatus(
  restaurantId: number,
  orderId: number,
  paymentStatus: PaymentStatus,
  note = '',
): Promise<Order> {
  const data = await apiFetch<{ order: Order }>(
    `/api/v1/orders/${orderId}/payment-status/override?restaurant_id=${restaurantId}`,
    restaurantId,
    {
      method: 'PUT',
      body: JSON.stringify({ payment_status: paymentStatus, note }),
    },
  );
  return data.order;
}

// correctOrderPaymentMethod relabels HOW a settled order was paid (cash ⇄ card)
// and optionally attaches a reference for a charge taken outside Foody (a card
// slip or provider invoice number). It never moves the payment status and never
// moves money. Owner/manager only; provider-settled orders are rejected
// server-side and must go through a refund. Audit-logged.
export async function correctOrderPaymentMethod(
  restaurantId: number,
  orderId: number,
  paymentMethod: ManualPaymentMethod,
  reference = '',
  note = '',
): Promise<Order> {
  const data = await apiFetch<{ order: Order }>(
    `/api/v1/orders/${orderId}/payment-method?restaurant_id=${restaurantId}`,
    restaurantId,
    {
      method: 'PUT',
      body: JSON.stringify({ payment_method: paymentMethod, reference, note }),
    },
  );
  return data.order;
}

/** Fields staff can correct on an order's customer, from the order screen. */
export interface OrderCustomerDetailsInput {
  retry_delivery_position?: boolean;
  expected_updated_at?: string;
  update_customer_profile?: boolean;
  reuse_delivery_entrance?: boolean;
  name: string;
  /** Delivery fields are only applied for delivery orders (ignored otherwise). */
  delivery_address?: string;
  delivery_city?: string;
  delivery_floor?: string;
  delivery_apt?: string;
  delivery_entry_code?: string;
  delivery_notes?: string;
  /** True when staff explicitly supplies the destination pin for this address. */
  delivery_pin_confirmed?: boolean;
  /** Verified map coordinates; both values must be supplied together. */
  delivery_latitude?: number;
  delivery_longitude?: number;
}

/**
 * Corrects an order's customer name (canonically, keyed by the customer's
 * phone, so it reflects on their other orders and the client page) and — for
 * delivery orders — this order's delivery address. Used to fix typos from the
 * order detail screen. Returns the updated order.
 */
export async function updateOrderCustomerDetails(
  restaurantId: number,
  orderId: number,
  input: OrderCustomerDetailsInput,
): Promise<Order> {
  const data = await apiFetch<{ order: Order }>(
    `/api/v1/orders/${orderId}/customer-details?restaurant_id=${restaurantId}`,
    restaurantId,
    {
      method: 'PUT',
      body: JSON.stringify(input),
    },
  );
  return data.order;
}

async function postOrderAction(restaurantId: number, orderId: number, action: string): Promise<Order> {
  const data = await apiFetch<{ order: Order }>(
    `/api/v1/orders/${orderId}/${action}?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'POST' },
  );
  return data.order;
}

export const sendOrderToKitchen = (restaurantId: number, orderId: number) =>
  postOrderAction(restaurantId, orderId, 'send-to-kitchen');
export const markOrderReady = (restaurantId: number, orderId: number) =>
  postOrderAction(restaurantId, orderId, 'mark-ready');
export const markOrderServed = (restaurantId: number, orderId: number) =>
  postOrderAction(restaurantId, orderId, 'mark-served');
export const markOrderReceived = (restaurantId: number, orderId: number) =>
  postOrderAction(restaurantId, orderId, 'mark-received');
export const markOrderReadyForDelivery = (restaurantId: number, orderId: number) =>
  postOrderAction(restaurantId, orderId, 'mark-ready-for-delivery');
export const markOrderOutForDelivery = (restaurantId: number, orderId: number) =>
  postOrderAction(restaurantId, orderId, 'mark-out-for-delivery');
export const markOrderDelivered = (restaurantId: number, orderId: number) =>
  postOrderAction(restaurantId, orderId, 'mark-delivered');

export async function updateOrderPaymentStatus(
  restaurantId: number,
  orderId: number,
  paymentStatus: PaymentStatus,
  paymentMethod?: ManualPaymentMethod,
  /** Optional trace for a payment taken outside Foody (card slip, provider
   *  invoice number) so the settlement stays reconcilable against the
   *  provider's own books. */
  reference?: string,
  /** Portion applied now. When omitted, preserves the legacy full-settlement
   * behavior; new collection UIs always send the explicit amount. */
  amount?: number,
): Promise<Order> {
  const body: Record<string, string | number> = { payment_status: paymentStatus };
  if (paymentMethod) body.payment_method = paymentMethod;
  if (reference) body.reference = reference;
  if (amount != null) body.amount = amount;
  const data = await apiFetch<{ order: Order }>(
    `/api/v1/orders/${orderId}/payment-status?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'PUT', body: JSON.stringify(body) },
  );
  return data.order;
}

// ─── By-weight settlement ────────────────────────────────────────────────────

/** One weighed line submitted to the weigh endpoint. */
export interface OrderItemWeightInput {
  order_item_id: number;
  actual_weight_grams: number;
}

/** Result of confirming actual weights on a held by-weight order. */
export interface ConfirmWeightsResult {
  order_id: number;
  final_total: number;
  captured_amount: number;
  hold_amount: number;
  settlement_status: '' | 'held' | 'captured' | 'released' | 'over_hold_flagged';
}

/**
 * Confirm the real weights for a held by-weight order. The server prices each
 * line at `price_per_kg` × grams, captures the card hold up to `hold_amount`,
 * and returns the settled totals. Flags `over_hold_flagged` if the final total
 * exceeded the authorized hold.
 */
export async function confirmOrderWeights(
  restaurantId: number,
  orderId: number,
  weights: OrderItemWeightInput[],
): Promise<ConfirmWeightsResult> {
  return apiFetch<ConfirmWeightsResult>(
    `/api/v1/orders/${orderId}/weigh?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'PUT', body: JSON.stringify({ weights }) },
  );
}

// ─── Manual order creation (staff-built orders) ──────────────────────────────

/** One applied modifier on a manually-built order line. `operator` is omitted
 *  — the server derives the conversational verb from the modifier's action. */
export interface CreateOrderModifierInput {
  modifier_id: number;
  applied: boolean;
}

/** One line on a manually-built order. Price is recomputed server-side from the
 *  menu item, selected variant, and modifiers — the client value is ignored. */
export interface CreateOrderItemInput {
  source_menu_id?: number;
  option_selections?: OptionSelection[];
  dining_option?: string;
  seat_number?: number | null;
  seat_numbers?: number[];
  menu_item_id: number;
  quantity: number;
  selected_variant_id?: number;
  notes?: string;
  modifiers?: CreateOrderModifierInput[];
}

/** One picked sub-item within a combo on a manually-built order. */
export interface CreateOrderComboSelectionInput {
  /** Staff-authorized component exception, included without an upcharge. */
  is_substitution?: boolean;
  step_id: number;
  menu_item_id: number;
  option_id?: number;
  quantity: number;
  notes?: string;
}

/** One combo (meal-deal) on a manually-built order. The server validates the
 *  step picks (min/max, availability) and computes the price. */
export interface CreateOrderComboInput {
  dining_option?: string;
  seat_number?: number | null;
  seat_numbers?: number[];
  combo_item_id: number;
  selections: CreateOrderComboSelectionInput[];
  notes?: string;
}

export interface CreateOrderInput {
  delivery_address_token?: string;
  address_choice_observation?: import('./address-field-observation').AddressChoiceOutcome;
  order_type: 'pickup' | 'delivery';
  customer_name: string;
  customer_phone: string;
  payment_method?: string;
  /** Initial payment status. Defaults to "unpaid" server-side. Set "paid" when
   *  staff already collected cash/card in person. Ignored when
   *  payment_required is true (the order is then held "pending"). */
  payment_status?: PaymentStatus;
  /** When true the server holds the order pending payment and returns a
   *  payment_url to forward to the customer. */
  payment_required?: boolean;
  /** Staff-prepared Sumit checkout; the server enforces provider and payment authority. */
  internal_checkout?: 'link' | 'card';
  event_config?: OrderEventConfig;
  // Delivery-only address fields.
  delivery_address?: string;
  delivery_city?: string;
  delivery_floor?: string;
  delivery_apt?: string;
  delivery_entry_code?: string;
  delivery_notes?: string;
  /** Explicit delivery fee for a manual (staff-created) delivery order. The
   *  staff endpoint has no delivery-zone resolution, so this is the only way a
   *  manual delivery order gets a non-zero fee. Ignored server-side for pickup. */
  delivery_fee?: number;
  /** Preserve this explicit staff fee through private-link address validation. */
  delivery_fee_fixed?: boolean;
  /** When true the order is created as scheduled (status "scheduled") for
   *  `scheduled_for`. The server persists these for any order. */
  is_scheduled?: boolean;
  scheduled_for?: string;
  fulfillment_series_key?: string;                 // "YYYY-MM-DD"
  scheduled_pickup_window_start?: string; // "HH:MM"
  scheduled_pickup_window_end?: string;   // "HH:MM"
  /** When true the order is pinned onto the production sheet regardless of
   *  scheduling/payment — the "Ajouter au plan de production" checkbox. */
  force_production?: boolean;
  /** Explicit staff inclusion choice; false suppresses automatic admission.
   *  Omitted by legacy clients to retain their existing production rules. */
  production_plan?: boolean;
  items: CreateOrderItemInput[];
  combos?: CreateOrderComboInput[];
  discount_code?: string;
  manual_discount?: { type: 'fixed' | 'percent'; value: number; reason: string };
}

/** Creates an order manually from the admin (POS-style). Mirrors the staff
 *  `POST /api/v1/orders` endpoint; `order_source` defaults to "manual". */
export async function createOrder(
  restaurantId: number,
  input: CreateOrderInput,
): Promise<{ order: Order; payment_url?: string; checkout_url?: string }> {
  const { data, telemetry } = await commerceRequest<{ order: Order; payment_url?: string; checkout_url?: string }>(
    `/api/v1/orders?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'POST', body: JSON.stringify(input) },
    { event: 'order.create_failed' },
  );
  if (data?.order?.id != null) {
    reportCommerceEvent('order.created', telemetry);
    const provider = input.internal_checkout ? 'sumit' : commerceProvider(data.order.payment_method);
    reportCommercePaymentLink(data.checkout_url ?? data.payment_url, { ...telemetry, provider },
      Boolean(input.internal_checkout || input.payment_required));
  } else {
    reportCommerceEvent('order.create_failed', telemetry);
  }
  return data;
}

/** Adds a single line to an existing order. The server recomputes the line
 *  price (item + variant + modifiers), the order total, and broadcasts
 *  `order.updated`. Mirrors `POST /api/v1/orders/:id/items`. */
export async function addOrderItem(
  restaurantId: number,
  orderId: number,
  input: CreateOrderItemInput,
): Promise<{ item: OrderItem }> {
  return updateOrderRequest<{ item: OrderItem }>(
    `/api/v1/orders/${orderId}/items?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'POST', body: JSON.stringify(input) },
  );
}

/** Updates an existing order line wholesale (quantity, notes, variant, and the
 *  full modifier set — modifiers are replaced, not merged). The server
 *  re-resolves the price and recomputes the order total. Mirrors
 *  `PUT /api/v1/orders/items/:itemId`. */
export async function updateOrderItem(
  restaurantId: number,
  itemId: number,
  input: CreateOrderItemInput,
): Promise<{ item: OrderItem }> {
  return updateOrderRequest<{ item: OrderItem }>(
    `/api/v1/orders/items/${itemId}?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'PUT', body: JSON.stringify(input) },
  );
}

/** Removes a line from an order. The server recomputes the total and
 *  broadcasts `order.updated`. Mirrors `DELETE /api/v1/orders/items/:itemId`. */
export async function removeOrderItem(
  restaurantId: number,
  itemId: number,
): Promise<void> {
  return updateOrderRequest<void>(
    `/api/v1/orders/items/${itemId}?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'DELETE' },
  );
}

/** Re-composes an existing combo instance on an order (swaps its component
 *  selections in place). The combo is identified by its `combo_group` UUID; the
 *  server preserves the original base-price snapshot and recomputes only the
 *  per-pick upcharges. `serie_date` pins group-sourced step resolution for
 *  rotating/batch cartes (omit for non-rotating — the server falls back to the
 *  order's scheduled date, else today). */
export interface ReplaceComboInput {
  seat_number?: number | null;
  seat_numbers?: number[];
  source_menu_id?: number;
    combo_item_id: number;
  selections: CreateOrderComboSelectionInput[];
  serie_date?: string; // "YYYY-MM-DD"
}

/** Edits a combo's contents on an existing order. Returns the refreshed order so
 *  the caller can re-render the recomputed combo lines and total. Mirrors
 *  `PUT /api/v1/orders/:id/combo/:comboGroup`. */
export async function replaceOrderCombo(
  restaurantId: number,
  orderId: number,
  comboGroup: string,
  input: ReplaceComboInput,
): Promise<{ order: Order }> {
  return apiFetch<{ order: Order }>(
    `/api/v1/orders/${orderId}/combo/${encodeURIComponent(comboGroup)}?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'PUT', body: JSON.stringify(input) },
  );
}

/** Fields for retargeting an existing order's fulfillment. Mirrors the server
 *  `orders.FulfillmentInput`. is_scheduled=false + omitted scheduled fields
 *  clears the schedule and sends the order to the kitchen. */
export interface FulfillmentUpdateInput {
  order_type: 'pickup' | 'delivery';
  is_scheduled: boolean;
  fulfillment_series_key?: string;
  scheduled_for?: string;                 // "YYYY-MM-DD"
  scheduled_pickup_window_start?: string; // "HH:MM"
  scheduled_pickup_window_end?: string;   // "HH:MM"
  delivery_address?: string;
  delivery_city?: string;
  delivery_floor?: string;
  delivery_apt?: string;
  delivery_entry_code?: string;
  /** Explicit delivery fee (₪). Omitted → the server leaves the existing fee
   *  unchanged; sent → it replaces the fee and the order total is recomputed.
   *  Ignored server-side for pickup (which always has a zero fee). */
  delivery_fee?: number;
  /** Why the order is being moved to a different collection day. REQUIRED by the
   *  server whenever `scheduled_for` changes on an already-scheduled order — the
   *  call is rejected without it. Ignored for address/type/fee-only edits.
   *  See src/lib/orders/fulfillment-reason.ts for the allowed codes. */
  reason_code?: string;
  /** Free text for the move. Mandatory server-side when reason_code is 'other'. */
  reason_note?: string;
}

/** Updates an existing order's fulfillment (type, address, schedule). The server
 *  adjusts status (immediate<->scheduled) and broadcasts `order.updated`. Mirrors
 *  `PUT /api/v1/orders/:id/fulfillment`. */
export async function updateOrderFulfillment(
  restaurantId: number,
  orderId: number,
  input: FulfillmentUpdateInput,
): Promise<{ order: Order }> {
  return apiFetch<{ order: Order }>(
    `/api/v1/orders/${orderId}/fulfillment?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'PUT', body: JSON.stringify(input) },
  );
}

/** Applies, replaces, or removes a staff manual discount on an EXISTING order.
 *  Pass `{ remove: true }` to clear any discount, or `{ type, value, reason }`
 *  to apply/replace one (`type` is 'fixed' ₪ or 'percent'). Gated server-side by
 *  the orders.discount permission. Returns the recomputed order. */
export async function setOrderDiscount(
  restaurantId: number,
  orderId: number,
  input: { remove: true } | { type: 'fixed' | 'percent'; value: number; reason: string },
): Promise<{ order: Order }> {
  return apiFetch<{ order: Order }>(
    `/api/v1/orders/${orderId}/discount?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'PUT', body: JSON.stringify(input) },
  );
}

/** (Re)generates a payment link for an existing unpaid/pending order so staff
 *  can copy/share it again. The URL is not persisted server-side — it's minted
 *  on demand by the provider — so each call returns a fresh link. Wraps the
 *  public payment-init endpoint (also used by the guest "retry payment" flow). */
export async function initOrderPaymentLink(
  restaurantId: number,
  orderId: number,
  provider?: CommerceProvider,
): Promise<{ payment_url?: string }> {
  const { data, telemetry } = await commerceRequest<{ payment_url?: string }>(
    `/api/v1/public/orders/${orderId}/payment/init?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'POST' },
    { event: 'payment_link.create_failed', provider },
  );
  reportCommercePaymentLink(data?.payment_url, { ...telemetry, provider }, true);
  return data;
}

export async function collectOrderBalance(
  restaurantId: number,
  orderId: number,
  provider?: CommerceProvider,
): Promise<{ balance_due: number; payment_url?: string }> {
  const { data, telemetry } = await commerceRequest<{ balance_due: number; payment_url?: string }>(
    `/api/v1/orders/${orderId}/payment/collect-balance?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'POST' },
    { event: 'payment_link.create_failed', provider },
  );
  reportCommercePaymentLink(data?.payment_url, { ...telemetry, provider }, data?.balance_due > 0);
  return data;
}

export async function getOrderInvoice(
  restaurantId: number,
  orderId: number,
  documentNumber?: number,
): Promise<{ document_number: number; document_url: string }> {
  const qs = documentNumber != null ? `?document_number=${documentNumber}` : '';
  return apiFetch<{ document_number: number; document_url: string }>(`/api/v1/orders/${orderId}/invoice${qs}`, restaurantId);
}

export async function sendOrderInvoice(
  restaurantId: number,
  orderId: number,
  email?: string,
): Promise<{ sent: boolean }> {
  return apiFetch<{ sent: boolean }>(`/api/v1/orders/${orderId}/invoice/send`, restaurantId, {
    method: 'POST',
    body: JSON.stringify(email ? { email_address: email } : {}),
  });
}

// Fetches the Summit invoice PDF bytes through our server (Summit forces a
// download + blocks cross-origin fetches, so we proxy it). The caller turns the
// Blob into an object URL to view inline or download.
export async function fetchOrderInvoicePdf(
  restaurantId: number,
  orderId: number,
  documentNumber?: number,
): Promise<Blob> {
  const token = getToken();
  const qs = documentNumber != null ? `?document_number=${documentNumber}` : '';
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/orders/${orderId}/invoice/pdf${qs}`, {
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Restaurant-ID': String(restaurantId),
    },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || body.message || `API error ${res.status}`);
  }
  return res.blob();
}

// ─── Kitchen Plan (scheduled-orders aggregation) ─────────────────────────────

export interface KitchenPlanModifierBreakdown {
  modifier_label: string;
  quantity: number;
}

export interface KitchenPlanItem {
  source_menu_id?: number;
    menu_item_id: number;
  name: string;
  variant?: string;
  variant_portion?: string;
  total_quantity: number;
  modifiers?: KitchenPlanModifierBreakdown[];
}

export interface KitchenPlanSlot {
  start: string;
  end: string;
  order_count: number;
  order_ids: string[];
}

export interface KitchenPlanDay {
  date: string;
  total_orders: number;
  order_ids: string[];
  items: KitchenPlanItem[];
  slots: KitchenPlanSlot[];
}

export async function fetchKitchenPlan(
  restaurantId: number,
  from: string,
  to: string,
): Promise<KitchenPlanDay[]> {
  const qs = new URLSearchParams({
    restaurant_id: String(restaurantId),
    from,
    to,
  });
  const data = await apiFetch<{ plan: KitchenPlanDay[] }>(
    `/api/v1/orders/kitchen-plan?${qs.toString()}`,
    restaurantId,
  );
  return data.plan ?? [];
}

export interface KitchenPlanDetailItem {
  menu_item_id: number;
  name: string;
  selected_variant_name?: string;
  variant_portion?: string;
  quantity: number;
  modifier_label: string;
}

export interface KitchenPlanOrderDetail {
  order_id: number;
  customer_name: string;
  customer_phone?: string;
  pickup_window?: string;
  items: KitchenPlanDetailItem[];
}

export interface KitchenPlanProductCol {
  menu_item_id: number;
  name: string;
}

export interface KitchenPlanDetailsResponse {
  date: string;
  products: KitchenPlanProductCol[];
  orders: KitchenPlanOrderDetail[];
}

export async function fetchKitchenPlanDetails(
  restaurantId: number,
  date: string,
): Promise<KitchenPlanDetailsResponse> {
  const qs = new URLSearchParams({
    restaurant_id: String(restaurantId),
    date,
  });
  const data = await apiFetch<KitchenPlanDetailsResponse>(
    `/api/v1/orders/kitchen-plan/details?${qs.toString()}`,
    restaurantId,
  );
  return {
    date: data.date,
    products: data.products ?? [],
    orders: data.orders ?? [],
  };
}

// ----- Production sheet -----
export interface ProductionSheetPortion {
  portion_g: number;
  count: number;
}
export interface ProductionSheetItem {
  menu_item_id: number;
  name: string;
  category_id: number;
  measure: 'weight' | 'unit';
  total: number;
  /** Day's ordered container count (sum of line quantities), regardless of
   *  measure — e.g. 11 pots for a 3 750 g column. Feeds units display mode. */
  total_units?: number;
  unit: 'g' | 'u';
  packaging?: ProductionSheetPortion[];
  combo_breakdown?: ProductionComboRef[]; // aggregated combo portions for the day total
  standalone_count?: number; // aggregated individually-ordered portions
}
export interface ProductionSheetCategory {
  id: number;
  name: string;
  measure: 'weight' | 'unit';
  item_ids: number[];
}
export interface ProductionComboRef {
  name: string;
  qty: number;
  portions?: ProductionSheetPortion[]; // weighed items: breakdown of qty (e.g. 2×250g)
}
export interface ProductionCellProvenance {
  combos: ProductionComboRef[];
  standalone: number; // count ordered individually (not via a combo)
  standalone_portions?: ProductionSheetPortion[]; // weighed items: breakdown of standalone count
}
export interface ProductionSheetOrder {
  is_event?: boolean;
  order_id: number;
  customer_name: string;
  order_type: 'dine_in' | 'pickup' | 'delivery';
  window_start?: string;
  window_end?: string;
  cells: Record<string, number>; // menu_item_id (string key) -> grams or count
  units?: Record<string, number>; // menu_item_id -> ordered container count (2 pots, not 1000 g)
  /** menu_item_id -> packaging behind that cell (weighed items only): a 500 g
   *  cell made of two 250 g pots reads [{250, 2}]. Summing the rows rebuilds the
   *  day's packaging for whatever subset of clients is on screen. */
  portions?: Record<string, ProductionSheetPortion[]>;
  provenance?: Record<string, ProductionCellProvenance>; // menu_item_id -> combo/individual split
  prepared?: boolean; // shared "done" flag (Order.prepared_at set); synced live across tablets
}
// Restaurant-wide saved production-sheet layout: category-band order + item-column
// order within each category. Shared across all staff/devices (server-persisted).
export interface ProductionColumnOrderConfig {
  categories: number[];
  items: Record<number, number[]>;
}
/** How the sheet turns a client's grams into containers.
 *  - `ordered`: the containers actually ordered — three 250 g pots read 3×250.
 *  - `packed`: the fewest containers for the same weight — 1×500 + 1×250.
 *  Restaurant-wide, saved on the restaurant (managers/owners only). */
export type ProductionPortioningMode = 'ordered' | 'packed';
export interface ProductionPortioning {
  mode: ProductionPortioningMode;
  /** Packed mode only: largest box allowed, in grams. Absent/0 = the article's
   *  own largest portion. */
  max_box?: number;
}
export interface ProductionSheetResponse {
  sections?: { menu_id: number; name: string; is_catering: boolean; sheet: ProductionSheetResponse }[];
  date: string;
  /** Stock pool for sales on this handover date. Empty for persistent stock. */
  stock_series_key?: string;
  categories: ProductionSheetCategory[];
  items: ProductionSheetItem[];
  orders: ProductionSheetOrder[];
  column_order?: ProductionColumnOrderConfig | null;
  /** The restaurant's saved container rule; null when none is saved, which the
   *  sheet reads as `ordered`. */
  portioning?: ProductionPortioning | null;
}
export interface ProductionDay {
  date: string;
  order_count: number;
}

export async function fetchProductionSheet(
  restaurantId: number,
  date: string,
  seriesKey?: string,
): Promise<ProductionSheetResponse> {
  const qs = new URLSearchParams({ restaurant_id: String(restaurantId), date });
  if (seriesKey) qs.set('series_key', seriesKey);
  const data = await apiFetch<ProductionSheetResponse>(
    `/api/v1/orders/production-sheet?${qs.toString()}`,
    restaurantId,
  );
  return {
    date: data.date,
    stock_series_key: data.stock_series_key,
    sections: data.sections ?? [],
    categories: data.categories ?? [],
    items: data.items ?? [],
    orders: data.orders ?? [],
    column_order: data.column_order ?? null,
    portioning: data.portioning ?? null,
  };
}

// Persist the restaurant-wide production-sheet column layout (managers/owners
// only — the server enforces SettingsEdit). Shared across all staff/devices.
export async function saveProductionColumnOrder(
  restaurantId: number,
  config: ProductionColumnOrderConfig,
): Promise<void> {
  await apiFetch<void>(
    `/api/v1/orders/production-config?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'PUT', body: JSON.stringify(config) },
  );
}

/** Persist the restaurant's default container rule (managers/owners only — the
 *  server enforces SettingsEdit). Same endpoint as the column layout, which
 *  merges per key, so saving the rule leaves the saved layout untouched. */
export async function saveProductionPortioning(
  restaurantId: number,
  portioning: ProductionPortioning,
): Promise<void> {
  await apiFetch<void>(
    `/api/v1/orders/production-config?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'PUT', body: JSON.stringify({ portioning }) },
  );
}

/**
 * Persists the restaurant-wide column layout of the admin orders table. Read
 * back off `Restaurant.orders_table_config`, which the orders page already
 * loads — there is deliberately no matching GET. Requires SettingsEdit.
 */
export async function saveOrdersTableConfig(
  restaurantId: number,
  config: OrdersTableConfig,
): Promise<void> {
  await apiFetch<void>(
    `/api/v1/orders/table-config?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'PUT', body: JSON.stringify(config) },
  );
}

// Toggle an order's shared production-sheet "done" flag (kitchen staff — the
// server enforces KitchenManage and broadcasts the change live to other tablets).
export async function setOrderPrepared(
  restaurantId: number,
  orderId: number,
  prepared: boolean,
): Promise<void> {
  await apiFetch<void>(
    `/api/v1/orders/${orderId}/prepared?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'POST', body: JSON.stringify({ prepared }) },
  );
}

// Pin (force=true) or unpin an order onto the production sheet, overriding the
// normal scheduled + paid/trusted gates. Server enforces KitchenManage. Backs
// the "Ajouter au plan de production" override in the order overflow menu.
//
// Pinning a CANCELLED order also restores it server-side (the sheet, the
// delivery export and the tours all exclude dead statuses), so the response
// carries the updated order: its status moved, and an optimistic patch of
// force_production alone would leave the drawer showing "Annulée".
export async function setOrderForceProduction(
  restaurantId: number,
  orderId: number,
  force: boolean,
): Promise<Order | null> {
  const data = await apiFetch<{ force_production: boolean; order?: Order }>(
    `/api/v1/orders/${orderId}/force-production?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'POST', body: JSON.stringify({ force }) },
  );
  return data?.order ?? null;
}

export async function fetchProductionDays(restaurantId: number): Promise<ProductionDay[]> {
  const qs = new URLSearchParams({ restaurant_id: String(restaurantId) });
  const data = await apiFetch<{ days: ProductionDay[] }>(
    `/api/v1/orders/production-sheet/days?${qs.toString()}`,
    restaurantId,
  );
  return data.days ?? [];
}

export interface ServiceIngredient {
  name: string; amount: number; unit: string; stock_id?: number; prep_id?: number;
}
export interface ServiceRecipe {
  name: string; image_url?: string; notes?: string; ingredients?: ServiceIngredient[];
  steps?: { text: string; minutes?: number; image_url?: string }[];
}
export type ServiceWork = { key: string; prep_id?: number; step?: number };
export type ServiceIssue = 'ok' | 'quantity' | 'damage' | 'wrong';
export type ServiceReceipt = { quantity: number; issue: ServiceIssue };
export type ServiceDelivery = {
  key: string; order_id: number; stock_id?: number; supplier_id: number; supplier: string; name: string;
  image_url?: string; unit: string; expected: number; price: number; posted: boolean; received?: number;
};
export type ServiceProgress = {
  day: string; revision: number; editable: boolean; done: Record<string, boolean>;
  receipts: Record<string, ServiceReceipt>; deliveries: ServiceDelivery[] | null;
};
export type ServiceEdit = { keys: string[]; checked: boolean } | { line: string; issue: 'clear' } | (ServiceReceipt & { line: string });
/** Read or update the shared restaurant checklist without posting stock movements. */
export function serviceProgress(restaurantId: number, day: string, change?: ServiceEdit & { revision: number }) {
  return apiFetch<ServiceProgress>(
    `/api/v1/ai/conversations/service-plan/progress?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', cache: 'no-store', body: JSON.stringify({ day, ...change }) },
  );
}
export type ServiceDish = ServiceRecipe & { work?: ServiceWork[]; item_id: number; option_id?: number; variant?: string; quantity: number };
export type ServiceNeed = ServiceRecipe & {
  unit_cost?: number;
  id: number; required: number; available: number; missing: number; incoming?: number; direct?: number;
  unit: string; yield?: number; minutes?: number; category?: string; supplier?: string; supplier_id?: number;
  packs?: number; pack_size?: number; pack_unit?: string; cost?: number; slot?: { order_by?: string; window?: string };
};
export interface ServicePlan {
  venue: string; currency: string; day?: string; cutoff?: string; basis: string; version: number;
  orders?: number; days?: number; dishes?: ServiceDish[]; stock?: ServiceNeed[]; preparations?: ServiceNeed[];
  problems?: { code: string; name: string; choices?: string[]; index?: number }[];
}

/** Only quantities and references are accepted. Re-read the active restaurant's recipes and stock. */
export function previewService(restaurantId: number, message?: string, previous?: ServicePlan) {
  const dishes = previous?.dishes?.map(({ item_id, option_id, variant, quantity }) => ({ item_id, option_id, variant, quantity }));
  return apiFetch<{ matched: boolean; status?: string; plan?: ServicePlan }>(
    `/api/v1/ai/conversations/service-plan?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', cache: 'no-store', body: JSON.stringify({ message, day: previous?.day, cutoff: previous?.cutoff, dishes }) }
  );
}

// Foody AI views store queries only. Always re-evaluate using the active session.
export type BoardTile = { metric: string; format: string; wide?: boolean; source?: number };
export type BoardDefinition = { name: string; period: string; series_day?: string; comparison?: 'average' | 'previous'; compare: number; threshold?: number; tiles: BoardTile[] };
export type OwnerBoard = { id: string; revision: number; definition: BoardDefinition };
export type BoardPoint = { label: string; image_url?: string; value: number; unit?: string; secondary?: number; alert?: boolean; capacity?: number; measure?: string; stock_state?: 'sold_out' | 'low' | 'available' };
export type BoardReference = { mode: 'average' | 'previous'; value: number; keys?: string[]; from?: string; to?: string };
export type BoardResult = { reference?: BoardReference; delta?: number; compared_to?: string; metric: string; status?: string; unit: string; other?: string; points: BoardPoint[]; scope?: string; svg?: string; visible?: number };
export type BoardPreview = { currency: string; series?: string; from?: string; to?: string; tiles: BoardResult[] };

export function ownerBoards(restaurantId: number) {
  const request = <T,>(path: string, method: string, data?: unknown, extra = '', headers?: Record<string, string>) =>
    apiFetch<T>(`/api/v1/ai/conversations/${path}?restaurant_id=${restaurantId}${extra}`, restaurantId,
      { method, body: data === undefined ? undefined : JSON.stringify(data), headers, cache: 'no-store' });
  return {
    list: () => request<{ dashboards: OwnerBoard[] }>('dashboards', 'GET'),
    preview: (definition: BoardDefinition) => request<BoardPreview>('dashboards/preview', 'POST', definition),
    put: ({ id, revision, definition }: OwnerBoard) => request<OwnerBoard>(`dashboards/${id}`, 'PUT', { revision, definition }),
    remove: ({ id, revision }: OwnerBoard) => request<void>(`dashboards/${id}`, 'DELETE', undefined, `&revision=${revision}`),
    ask: (thread: string, message: string, locale: string) =>
      request<{ reply: { dashboard: BoardDefinition } }>(`${thread}/messages`, 'POST',
        { message, request_id: crypto.randomUUID(), dashboard_only: true }, '', { 'Accept-Language': locale }),
  };
}

export interface FulfillmentSeries {
  key: string;
  timezone: string;
  days: BatchFulfillmentDayInfo[];
  committed_days?: string[];
  open_at?: string;
  cutoff_at?: string;
  revision: number;
  is_current: boolean;
}

/** Loads whole lots scoped to the active restaurant. */
export async function fetchOrderSeries(restaurantId: number): Promise<FulfillmentSeries[]> {
  const data = await apiFetch<{ series: FulfillmentSeries[] }>(
    '/api/v1/orders/fulfillment-series', restaurantId, { cache: 'no-store' },
  );
  return data.series ?? [];
}

/** Counts existing orders promised for a lot's service day. */
export function getSeriesCommitments(restaurantId: number, key: string, date: string): Promise<{ order_count: number }> {
  const query = new URLSearchParams({ date });
  return apiFetch('/api/v1/orders/fulfillment-series/' + encodeURIComponent(key) + '/commitments?' + query, restaurantId, { cache: 'no-store' });
}

/** Moves future service for a lot after reviewing existing commitments. */
export function moveSeriesDay(restaurantId: number, key: string, input: { from: string; to: string; revision: number; order_count: number }): Promise<{ ok: boolean }> {
  return apiFetch('/api/v1/orders/fulfillment-series/' + encodeURIComponent(key) + '/day', restaurantId, {
    method: 'PUT', body: JSON.stringify(input),
  });
}

export interface KitchenPlanVariantCount {
  name: string;
  qty: number;
}

export interface KitchenPlanStockLine {
  stock_item_id: number;
  name: string;
  total_qty: number;
  unit: string;
}

export interface KitchenPlanPrepBreakdownLine {
  stock_item_id: number;
  name: string;
  qty: number;
  unit: string;
}

export interface KitchenPlanPrepLine {
  prep_item_id: number;
  name: string;
  total_qty: number;
  unit: string;
  breakdown: KitchenPlanPrepBreakdownLine[];
}

export interface KitchenPlanItemBreakdown {
  menu_item_id: number;
  name: string;
  total_count: number;
  variants: KitchenPlanVariantCount[];
  total_prep_mass: number; // total grams across all prep lines, 0 when none
  stock_lines: KitchenPlanStockLine[];
  prep_lines: KitchenPlanPrepLine[];
}

export interface KitchenPlanItemBreakdownResponse {
  date: string;
  items: KitchenPlanItemBreakdown[];
}

export async function fetchKitchenPlanIngredients(
  restaurantId: number,
  date: string,
): Promise<KitchenPlanItemBreakdownResponse> {
  const qs = new URLSearchParams({
    restaurant_id: String(restaurantId),
    date,
  });
  const data = await apiFetch<KitchenPlanItemBreakdownResponse>(
    `/api/v1/orders/kitchen-plan/ingredients?${qs.toString()}`,
    restaurantId,
  );
  return {
    date: data.date,
    items: data.items ?? [],
  };
}

// ─── Analytics ───────────────────────────────────────────────────────────────

export async function getAnalyticsToday(restaurantId: number): Promise<TodayStats> {
  const data = await apiFetch<{ summary: TodayStats }>(
    `/api/v1/analytics/today?restaurant_id=${restaurantId}`, restaurantId
  );
  return data.summary;
}

export async function getTopSellers(
  restaurantId: number,
  scope?: AnalyticsScope,
  basis?: DateBasis
): Promise<TopSeller[]> {
  const params = new URLSearchParams({
    restaurant_id: String(restaurantId),
    ...analyticsScopeParams(scope),
    ...dateBasisParams(basis),
  });
  const data = await apiFetch<{ top_items: TopSeller[] }>(
    `/api/v1/analytics/top-sellers?${params}`, restaurantId
  );
  return data.top_items ?? [];
}

// ─── Dashboard Analytics ────────────────────────────────────────────────────

export async function getHourlyAnalytics(
  restaurantId: number,
  date?: string
): Promise<HourlyBucket[]> {
  const params = new URLSearchParams({ restaurant_id: String(restaurantId) });
  if (date) params.set('date', date);
  const data = await apiFetch<{ buckets: HourlyBucket[] }>(
    `/api/v1/analytics/hourly?${params}`, restaurantId
  );
  return data.buckets ?? [];
}

export async function getDayComparison(
  restaurantId: number,
  date?: string,
  compare?: string
): Promise<ComparisonResult> {
  const params = new URLSearchParams({ restaurant_id: String(restaurantId) });
  if (date) params.set('date', date);
  if (compare) params.set('compare', compare);
  return apiFetch<ComparisonResult>(
    `/api/v1/analytics/comparison?${params}`, restaurantId
  );
}

export async function getPeriodSummary(
  restaurantId: number,
  scope: AnalyticsScope,
  basis?: DateBasis,
  /** Explicit previous window for the delta (série mode: the previous série(s)).
   *  When omitted the server uses the equal-length window immediately before. */
  prev?: AnalyticsWindow
): Promise<PeriodComparison> {
  const params = new URLSearchParams({
    restaurant_id: String(restaurantId),
    ...analyticsScopeParams(scope),
    ...dateBasisParams(basis),
  });
  if (prev) {
    params.set('prev_from', prev.from);
    params.set('prev_to', prev.to);
    if (prev.seriesKey) params.set('prev_series_key', prev.seriesKey);
  }
  return apiFetch<PeriodComparison>(
    `/api/v1/analytics/period?${params}`, restaurantId
  );
}

export async function getDailySeries(
  restaurantId: number,
  days = 7,
  date?: string,
  basis?: DateBasis,
  /** In série mode, the fulfillment window used to select orders. The API
   *  still groups the matching orders by their created-at day for the chart. */
  serieScope?: AnalyticsWindow
): Promise<DaySummary[]> {
  const params = new URLSearchParams({
    restaurant_id: String(restaurantId),
    days: String(days),
    ...dateBasisParams(basis),
  });
  if (date) params.set('date', date);
  if (basis === 'serie' && serieScope) {
    params.set('from', serieScope.from);
    params.set('to', serieScope.to);
    if (serieScope.seriesKey) params.set('series_key', serieScope.seriesKey);
  }
  const data = await apiFetch<{ days: DaySummary[] }>(
    `/api/v1/analytics/daily?${params}`, restaurantId
  );
  return data.days ?? [];
}

/**
 * Groups dashboard-scoped orders in a scope by a chosen dimension (month/week/day/série,
 * order type, payment method, day-of-week, or customer), returning per-group
 * order counts + revenue plus the period total. Order-level, so it also covers
 * historical orders imported without line items. `limit` caps rows (top-N).
 */
export async function getBreakdown(
  restaurantId: number,
  opts: { dimension: BreakdownDimension; scope?: AnalyticsScope; basis?: DateBasis; limit?: number }
): Promise<BreakdownResult> {
  const params = new URLSearchParams({
    restaurant_id: String(restaurantId),
    dimension: opts.dimension,
    ...analyticsScopeParams(opts.scope),
    ...dateBasisParams(opts.basis),
  });
  if (opts.limit) params.set('limit', String(opts.limit));
  return apiFetch<BreakdownResult>(`/api/v1/analytics/breakdown?${params}`, restaurantId);
}

// ─── Customer Insights ──────────────────────────────────────────────────────

export async function getAnalyticsCustomers(
  restaurantId: number,
  params?: { sort_by?: string; sort_dir?: string; search?: string; page?: number; per_page?: number }
): Promise<CustomerListResult> {
  const query = new URLSearchParams({ restaurant_id: String(restaurantId) });
  if (params?.sort_by) query.set('sort_by', params.sort_by);
  if (params?.sort_dir) query.set('sort_dir', params.sort_dir);
  if (params?.search) query.set('search', params.search);
  if (params?.page) query.set('page', String(params.page));
  if (params?.per_page) query.set('per_page', String(params.per_page));
  return apiFetch<CustomerListResult>(`/api/v1/analytics/customers?${query}`, restaurantId);
}

export async function getAnalyticsCustomerDetail(
  restaurantId: number,
  phone: string
): Promise<CustomerDetailResponse> {
  const data = await apiFetch<{ customer: CustomerDetailResponse }>(
    `/api/v1/analytics/customers/${encodeURIComponent(phone)}?restaurant_id=${restaurantId}`,
    restaurantId
  );
  return data.customer;
}

// ─── Sales by Item ──────────────────────────────────────────────────────────

/** Paginated item-sales report for the given period (scope) + date basis. */
export async function getAnalyticsItems(
  restaurantId: number,
  scope: AnalyticsScope,
  basis?: DateBasis,
  params?: { sort_by?: string; sort_dir?: string; search?: string; page?: number; per_page?: number }
): Promise<ItemSalesListResult> {
  const query = new URLSearchParams({
    restaurant_id: String(restaurantId),
    ...analyticsScopeParams(scope),
    ...dateBasisParams(basis),
  });
  if (params?.sort_by) query.set('sort_by', params.sort_by);
  if (params?.sort_dir) query.set('sort_dir', params.sort_dir);
  if (params?.search) query.set('search', params.search);
  if (params?.page) query.set('page', String(params.page));
  if (params?.per_page) query.set('per_page', String(params.per_page));
  return apiFetch<ItemSalesListResult>(`/api/v1/analytics/items?${query}`, restaurantId);
}

/** Drill-down for one item, scoped to the same period + date basis as the list. */
export async function getAnalyticsItemDetail(
  restaurantId: number,
  itemId: number,
  scope: AnalyticsScope,
  basis?: DateBasis
): Promise<ItemSalesDetail> {
  const query = new URLSearchParams({
    restaurant_id: String(restaurantId),
    ...analyticsScopeParams(scope),
    ...dateBasisParams(basis),
  });
  const data = await apiFetch<{ item: ItemSalesDetail }>(
    `/api/v1/analytics/items/${itemId}?${query}`, restaurantId
  );
  return data.item;
}

// ─── Staff ────────────────────────────────────────────────────────────────────

export async function listStaff(restaurantId: number): Promise<StaffMember[]> {
  const data = await apiFetch<{ staff: StaffMember[] }>(
    `/api/v1/restaurants/${restaurantId}/staff`, restaurantId
  );
  return data.staff ?? [];
}

// isCourier identifies staff that can be assigned to deliver orders: either the
// legacy "courier" role or anyone in a custom RBAC role named "Courier".
export function isCourier(staff: Pick<StaffMember, 'role' | 'role_name'>): boolean {
  return staff.role === 'courier' || (staff.role_name ?? '').trim().toLowerCase() === 'courier';
}

// listCouriers returns the staff members eligible to be assigned as couriers.
export async function listCouriers(restaurantId: number): Promise<StaffMember[]> {
  const staff = await listStaff(restaurantId);
  return staff.filter(isCourier);
}

/** Add an assignment contact that opens routes through shared links. */
export async function createDeliveryCourier(restaurantId: number, contact: {
  name: string;
  phone: string;
  address: string;
  courier_final_address: string;
}): Promise<StaffMember> {
  const result = await apiFetch<{ staff_member: StaffMember }>(
    `/api/v1/delivery/courier-profiles?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(contact) },
  );
  return result.staff_member;
}

/** Outcome of the invite-email send, reported by the server. */
export type InviteEmailStatus = 'sent' | 'not_configured' | 'failed' | 'skipped';

export async function inviteStaff(restaurantId: number, input: {
  job_ids?: number[];
  employee_reference?: string;
  full_name: string;
  email: string;
  phone?: string;
  role?: Role;
  role_id?: number;
}): Promise<{ member: StaffMember; emailStatus: InviteEmailStatus }> {
  const data = await apiFetch<{ staff_member: StaffMember; email_status?: InviteEmailStatus }>(
    `/api/v1/restaurants/${restaurantId}/staff/invite`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
  return { member: data.staff_member, emailStatus: data.email_status ?? 'skipped' };
}

export async function resendStaffInvite(
  restaurantId: number,
  userId: number,
): Promise<InviteEmailStatus> {
  const data = await apiFetch<{ email_status?: InviteEmailStatus }>(
    `/api/v1/restaurants/${restaurantId}/staff/${userId}/resend-invite`, restaurantId,
    { method: 'POST' },
  );
  return data.email_status ?? 'skipped';
}

export async function updateStaffRole(
  restaurantId: number, userId: number, update: { role?: Role; role_id?: number }
): Promise<void> {
  await apiFetch<void>(
    `/api/v1/restaurants/${restaurantId}/staff/${userId}/role`, restaurantId,
    { method: 'PUT', body: JSON.stringify(update) }
  );
}

/** Restaurant-owned contact details; login credentials and roles are edited separately. */
export interface StaffContactProfile {
  job_ids?: number[];
  employee_reference?: string;
  full_name: string;
  phone: string;
  address: string;
  courier_final_address?: string;
  courier_final_same_as_address?: boolean;
}

/** Saves staff contacts and courier defaults for future routes in the active restaurant. */
export async function updateStaffProfile(restaurantId: number, userId: number, input: StaffContactProfile): Promise<StaffContactProfile> {
  const data = await apiFetch<{ profile: StaffContactProfile }>(
    `/api/v1/restaurants/${restaurantId}/staff/${userId}/profile`, restaurantId,
    { method: 'PUT', body: JSON.stringify(input) },
  );
  return data.profile;
}

/** A job title shared by employees of one restaurant. */
export interface StaffJob {
  id: number;
  restaurant_id: number;
  name: string;
}

/** Loads the active restaurant's job catalogue. */
export async function listStaffJobs(rid: number): Promise<StaffJob[]> {
  const data = await apiFetch<{ jobs: StaffJob[] }>(`/api/v1/restaurants/${rid}/staff/jobs`, rid);
  return data.jobs;
}

/** Creates or renames a job title independently of its employees' permission sets. */
export async function saveStaffJob(rid: number, name: string, id?: number): Promise<StaffJob> {
  const path = `/api/v1/restaurants/${rid}/staff/jobs${id ? `/${id}` : ''}`;
  const data = await apiFetch<{ job: StaffJob }>(path, rid, { method: id ? 'PUT' : 'POST', body: JSON.stringify({ name }) });
  return data.job;
}

export async function removeStaff(restaurantId: number, userId: number): Promise<void> {
  await apiFetch<void>(
    `/api/v1/restaurants/${restaurantId}/staff/${userId}`, restaurantId,
    { method: 'DELETE' }
  );
}

export async function getTableAssignmentMode(restaurantId: number): Promise<TableAssignmentMode> {
  const data = await apiFetch<{ mode: TableAssignmentMode }>(
    `/api/v1/restaurants/${restaurantId}/staff/table-assignment-mode`, restaurantId,
  );
  return data.mode ?? 'free';
}

export async function updateTableAssignmentMode(
  restaurantId: number,
  mode: TableAssignmentMode,
): Promise<TableAssignmentMode> {
  const data = await apiFetch<{ mode: TableAssignmentMode }>(
    `/api/v1/restaurants/${restaurantId}/staff/table-assignment-mode`, restaurantId,
    { method: 'PUT', body: JSON.stringify({ mode }) },
  );
  return data.mode;
}

export async function getStaffTableAssignments(
  restaurantId: number,
  userId: number,
): Promise<StaffTableAssignment> {
  const data = await apiFetch<{ assignment: StaffTableAssignment }>(
    `/api/v1/restaurants/${restaurantId}/staff/${userId}/table-assignments`, restaurantId,
  );
  return data.assignment;
}

export async function updateStaffTableAssignments(
  restaurantId: number,
  userId: number,
  input: Pick<StaffTableAssignment, 'table_ids' | 'section_ids' | 'floor_plan_ids'>,
): Promise<StaffTableAssignment> {
  const data = await apiFetch<{ assignment: StaffTableAssignment }>(
    `/api/v1/restaurants/${restaurantId}/staff/${userId}/table-assignments`, restaurantId,
    { method: 'PUT', body: JSON.stringify(input) },
  );
  return data.assignment;
}

export async function listStaffShifts(
  restaurantId: number,
  params: { from: string; to: string; userId?: number },
): Promise<StaffShiftSummary[]> {
  const query = new URLSearchParams({ from: params.from, to: params.to });
  if (params.userId) query.set('user_id', String(params.userId));
  const data = await apiFetch<{ shifts: StaffShiftSummary[] }>(
    `/api/v1/restaurants/${restaurantId}/shifts?${query}`,
    restaurantId,
  );
  return data.shifts ?? [];
}

export async function listPOSAccessCredentials(restaurantId: number): Promise<POSAccessCredential[]> {
  const data = await apiFetch<{ devices: POSAccessCredential[] }>(
    `/api/v1/restaurants/${restaurantId}/pos-devices`,
    restaurantId,
  );
  if (!data || !Array.isArray(data.devices)) throw new Error('Incomplete device inventory');
  return data.devices;
}

export async function revokePOSAccessCredential(restaurantId: number, deviceId: number): Promise<void> {
  await apiFetch<void>(
    `/api/v1/restaurants/${restaurantId}/pos-devices/${deviceId}`,
    restaurantId,
    { method: 'DELETE' },
  );
}

// setDefaultCourier marks a staff member as the restaurant's default courier
// (or clears the flag). Only one default per restaurant — promoting a new
// member clears the previous one server-side.
export async function setDefaultCourier(
  restaurantId: number, userId: number, isDefault: boolean
): Promise<void> {
  await apiFetch<void>(
    `/api/v1/restaurants/${restaurantId}/staff/${userId}/default-courier`, restaurantId,
    { method: 'PUT', body: JSON.stringify({ is_default: isDefault }) }
  );
}

// ─── Subscription ─────────────────────────────────────────────────────────────

export async function getSubscription(restaurantId: number): Promise<SubscriptionDetail> {
  const data = await apiFetch<{ subscription: SubscriptionDetail }>(
    `/api/v1/restaurants/${restaurantId}/subscription`, restaurantId
  );
  return data.subscription;
}

export async function changePlan(restaurantId: number, planTier: PlanTier): Promise<void> {
  await apiFetch<void>(
    `/api/v1/restaurants/${restaurantId}/subscription/change-plan`, restaurantId,
    { method: 'POST', body: JSON.stringify({ plan_tier: planTier }) }
  );
}

// ─── Website Config ──────────────────────────────────────────────────────────

export async function getWebsiteConfig(restaurantId: number): Promise<WebsiteConfig> {
  const data = await apiFetch<{ website_config: WebsiteConfig }>(
    `/api/v1/restaurants/${restaurantId}/website-config`, restaurantId
  );
  return data.website_config;
}

export async function updateWebsiteConfig(
  restaurantId: number, input: Partial<WebsiteConfig>
): Promise<WebsiteConfig> {
  // The Go server uses pointer-based partial updates: an absent field and a
  // JSON `null` field both unmarshal to a nil pointer, indistinguishable.
  // Server treats empty string as the explicit "clear" sentinel for
  // brand_color, so translate null → "" here.
  const payload: Record<string, unknown> = { ...input };
  if (payload.brand_color === null) payload.brand_color = '';
  const data = await apiFetch<{ website_config: WebsiteConfig }>(
    `/api/v1/restaurants/${restaurantId}/website-config`, restaurantId,
    { method: 'PUT', body: JSON.stringify(payload) }
  );
  return data.website_config;
}

export async function resetWebsiteConfig(restaurantId: number): Promise<{ website_config: WebsiteConfig; sections: WebsiteSection[] }> {
  const data = await apiFetch<{ website_config: WebsiteConfig; sections: WebsiteSection[] }>(
    `/api/v1/restaurants/${restaurantId}/website-config/reset`, restaurantId,
    { method: 'POST' }
  );
  return data;
}

// ─── Restaurant Branding Uploads ─────────────────────────────────────────────

export async function uploadRestaurantLogo(restaurantId: number, file: File): Promise<string> {
  const token = getToken();
  const formData = new FormData();
  formData.append('image', file);
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/restaurants/${restaurantId}/logo`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Restaurant-ID': String(restaurantId),
    },
    body: formData,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || body.message || `Upload failed (${res.status})`);
  }
  const data = await res.json();
  return data.image_url;
}

export async function uploadRestaurantBackground(restaurantId: number, file: File): Promise<string> {
  const token = getToken();
  const formData = new FormData();
  formData.append('image', file);
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/restaurants/${restaurantId}/background`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Restaurant-ID': String(restaurantId),
    },
    body: formData,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || body.message || `Upload failed (${res.status})`);
  }
  const data = await res.json();
  return data.image_url;
}

export async function uploadQrHeroImage(restaurantId: number, file: File): Promise<string> {
  const token = getToken();
  const formData = new FormData();
  formData.append('image', file);
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/restaurants/${restaurantId}/qr-hero`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Restaurant-ID': String(restaurantId),
    },
    body: formData,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || body.message || `Upload failed (${res.status})`);
  }
  const data = await res.json();
  return data.image_url;
}

export async function uploadSectionImage(restaurantId: number, file: File): Promise<string> {
  const token = getToken();
  const formData = new FormData();
  formData.append('image', file);
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/restaurants/${restaurantId}/sections/upload-image`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Restaurant-ID': String(restaurantId),
    },
    body: formData,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const details = typeof body.details === 'string' ? ` — ${body.details}` : '';
    throw new Error(`${body.error || body.message || `Upload failed (${res.status})`}${details}`);
  }
  const data = await res.json();
  return data.image_url;
}

export async function uploadSectionVideo(restaurantId: number, file: File): Promise<string> {
  const token = getToken();
  const formData = new FormData();
  formData.append('video', file);
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/restaurants/${restaurantId}/sections/upload-video`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Restaurant-ID': String(restaurantId),
    },
    body: formData,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || body.message || `Upload failed (${res.status})`);
  }
  const data = await res.json();
  return data.video_url;
}

/** Upload a custom font file for the website builder's typography controls.
 *  Returns the public S3 URL and the @font-face format() hint the caller stores
 *  on the ExtraFont entry. */
export async function uploadWebsiteFont(
  restaurantId: number,
  file: File,
): Promise<{ url: string; format: string; key: string }> {
  const token = getToken();
  const formData = new FormData();
  formData.append('font', file);
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/restaurants/${restaurantId}/website-fonts`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Restaurant-ID': String(restaurantId),
    },
    body: formData,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || body.message || `Upload failed (${res.status})`);
  }
  const data = await res.json();
  return { url: data.url, format: data.format, key: data.key };
}

/** Delete uploaded custom-font files from S3 (when a font or variant is removed
 *  in the builder's font manager). Best-effort — only this restaurant's own
 *  font objects are deletable server-side. */
export async function deleteWebsiteFonts(restaurantId: number, keys: string[]): Promise<void> {
  const clean = keys.filter(Boolean);
  if (clean.length === 0) return;
  const token = getToken();
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/restaurants/${restaurantId}/website-fonts`, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Restaurant-ID': String(restaurantId),
    },
    body: JSON.stringify({ keys: clean }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || body.message || `Delete failed (${res.status})`);
  }
}

// ─── Website Sections ───────────────────────────────────────────────────────

export interface WebsiteSection {
  id: number;
  restaurant_id: number;
  section_type: string;
  page: string;
  sort_order: number;
  is_visible: boolean;
  layout: string;
  content: Record<string, any>;
  settings: Record<string, any>;
  created_at: string;
  updated_at: string;
}

export interface SiteStylePreset {
  id: string;
  name: string;
  primary_color: string;
  secondary_color: string;
  font_family: string;
}

export async function listWebsiteSections(restaurantId: number): Promise<WebsiteSection[]> {
  const data = await apiFetch<{ sections: WebsiteSection[] }>(
    `/api/v1/restaurants/${restaurantId}/website-sections`, restaurantId
  );
  return data.sections || [];
}

export async function createWebsiteSection(
  restaurantId: number, input: Partial<WebsiteSection>
): Promise<WebsiteSection> {
  const data = await apiFetch<{ section: WebsiteSection }>(
    `/api/v1/restaurants/${restaurantId}/website-sections`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
  return data.section;
}

export async function updateWebsiteSection(
  restaurantId: number, sectionId: number, input: Partial<WebsiteSection>
): Promise<WebsiteSection> {
  const data = await apiFetch<{ section: WebsiteSection }>(
    `/api/v1/restaurants/${restaurantId}/website-sections/${sectionId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify(input) }
  );
  return data.section;
}

export async function deleteWebsiteSection(
  restaurantId: number, sectionId: number
): Promise<void> {
  await apiFetch(
    `/api/v1/restaurants/${restaurantId}/website-sections/${sectionId}`, restaurantId,
    { method: 'DELETE' }
  );
}

export async function reorderWebsiteSections(
  restaurantId: number, order: { id: number; sort_order: number }[]
): Promise<WebsiteSection[]> {
  const data = await apiFetch<{ sections: WebsiteSection[] }>(
    `/api/v1/restaurants/${restaurantId}/website-sections-reorder`, restaurantId,
    { method: 'PUT', body: JSON.stringify(order) }
  );
  return data.sections || [];
}

export async function listSiteStyles(): Promise<SiteStylePreset[]> {
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/public/site-styles`);
  if (!res.ok) return [];
  const data = await res.json();
  return data.styles || [];
}

// ─── Website Editor v2 / v3 — Draft / Publish ────────────────────────────────

export type {
  DraftPagePayload as WebsiteV3DraftPagePayload,
  DraftResponse as WebsiteV3DraftResponse,
  DraftSectionPayload as WebsiteV3DraftSectionPayload,
  DraftStatePayload as WebsiteV3DraftStatePayload,
} from './website-v3/types';

export type DraftSectionPayload = {
  id?: number;
  tmp_id?: string;
  section_type: string;
  page: string;
  page_id?: number;
  page_tmp_id?: string;
  sort_order: number;
  is_visible: boolean;
  layout: string;
  content: Record<string, any>;
  settings: Record<string, any>;
};

export type DraftPagePayload = {
  id?: number;
  tmp_id?: string;
  type: string;
  slug: string;
  title: string;
  sort_order: number;
  nav_visible?: boolean;
  is_default?: boolean;
  seo?: Record<string, any>;
  settings?: Record<string, any>;
  appearance_overrides?: Record<string, any>;
};

export type DraftStatePayload = {
  config: Record<string, any>;
  pages?: DraftPagePayload[];
  sections: DraftSectionPayload[];
  deleted_section_ids: number[];
  deleted_page_ids?: number[];
};

export type DraftResponse = {
  state: DraftStatePayload;
  revision?: string;
  draft_dirty: boolean;
  draft_saved_at?: string | null;
  published_at?: string | null;
};

export async function getWebsiteDraft(restaurantId: number): Promise<DraftResponse> {
  return apiFetch<DraftResponse>(
    `/api/v1/restaurants/${restaurantId}/website-draft`, restaurantId, { cache: "no-store" }
  );
}

export async function saveWebsiteDraft(
  restaurantId: number, payload: DraftStatePayload, revision: string
): Promise<DraftResponse> {
  return apiFetch<DraftResponse>(
    `/api/v1/restaurants/${restaurantId}/website-draft`, restaurantId,
    { method: 'PUT', body: JSON.stringify(payload), headers: { 'X-Website-Draft-Revision': revision } }
  );
}

/** The live WebsitePage rows (typed pages + their commerce settings) for a
 *  restaurant, independent of the draft snapshot. Backed by the public
 *  page-centric read. Used by the commerce-connection panel. */
export async function getWebsitePages(restaurantId: number): Promise<DraftPagePayload[]> {
  const res = await apiFetch<{ pages: DraftPagePayload[] }>(
    `/api/v1/public/restaurants/${restaurantId}/website-pages`,
    restaurantId,
  );
  return res.pages ?? [];
}

/** Set a builder page's settings_json (per-page commerce connection:
 *  {commerce, menu_ids, service_ids}). Isolated from the draft — saves
 *  immediately, does not touch the builder's autosave/publish snapshot. */
export async function setWebsitePageSettings(
  restaurantId: number,
  pageId: number,
  settings: Record<string, unknown>,
): Promise<void> {
  await apiFetch<void>(
    `/api/v1/restaurants/${restaurantId}/website-pages/${pageId}/settings`,
    restaurantId,
    { method: 'PUT', body: JSON.stringify({ settings }) },
  );
}

export async function publishWebsiteDraft(restaurantId: number, revision: string): Promise<DraftResponse> {
  return apiFetch<DraftResponse>(
    `/api/v1/restaurants/${restaurantId}/website-publish`, restaurantId,
    { method: 'POST', headers: { 'X-Website-Draft-Revision': revision } }
  );
}

export async function discardWebsiteDraft(restaurantId: number, revision: string): Promise<DraftResponse> {
  return apiFetch<DraftResponse>(
    `/api/v1/restaurants/${restaurantId}/website-discard`, restaurantId,
    { method: 'POST', headers: { 'X-Website-Draft-Revision': revision } }
  );
}

// ─── Stock Management ────────────────────────────────────────────────────────

export async function listStockItems(
  restaurantId: number,
  params?: { category?: string; search?: string; low_stock?: boolean; is_active?: boolean }
): Promise<StockItem[]> {
  const qs = new URLSearchParams({ restaurant_id: String(restaurantId) });
  if (params?.category) qs.set('category', params.category);
  if (params?.search) qs.set('search', params.search);
  if (params?.low_stock) qs.set('low_stock', 'true');
  if (params?.is_active !== undefined) qs.set('is_active', String(params.is_active));
  const data = await apiFetch<{ items: StockItem[] }>(`/api/v1/stock/items?${qs}`, restaurantId);
  return data.items ?? [];
}

export async function getStockItem(restaurantId: number, id: number): Promise<StockItem> {
  const data = await apiFetch<{ item: StockItem }>(`/api/v1/stock/items/${id}?restaurant_id=${restaurantId}`, restaurantId);
  return data.item;
}

export async function createStockItem(restaurantId: number, input: StockItemInput): Promise<StockItem> {
  const data = await apiFetch<{ item: StockItem }>(`/api/v1/stock/items?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'POST', body: JSON.stringify(input),
  });
  return data.item;
}

export async function updateStockItem(restaurantId: number, id: number, input: Partial<StockItemInput>): Promise<StockItem> {
  const data = await apiFetch<{ item: StockItem }>(`/api/v1/stock/items/${id}?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'PUT', body: JSON.stringify(input),
  });
  return data.item;
}

export async function deleteStockItem(restaurantId: number, id: number): Promise<void> {
  await apiFetch(`/api/v1/stock/items/${id}?restaurant_id=${restaurantId}`, restaurantId, { method: 'DELETE' });
}

// ─── Ingredient Icon Library (read-only picker) ─────────────────────────────
// The library is curated by superadmins from the backoffice. Restaurant admins
// can only list and pick.

export interface IngredientIcon {
  id: number;
  name: string;
  slug: string;
  image_url: string;
  category: string;
  aliases: string[];
  tags: string[];
  created_at: string;
  updated_at: string;
}

export async function listIngredientIcons(
  restaurantId: number,
  params?: { q?: string; category?: string; limit?: number },
): Promise<IngredientIcon[]> {
  const qs = new URLSearchParams();
  if (params?.q) qs.set('q', params.q);
  if (params?.category) qs.set('category', params.category);
  if (params?.limit) qs.set('limit', String(params.limit));
  const query = qs.toString() ? `?${qs.toString()}` : '';
  const data = await apiFetch<{ icons: IngredientIcon[] }>(
    `/api/v1/ingredient-icons${query}`,
    restaurantId,
  );
  return data.icons || [];
}

export async function uploadStockItemImage(restaurantId: number, itemId: number, file: File): Promise<string> {
  const form = new FormData();
  form.append('image', file);
  const token = getToken();
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/stock/items/${itemId}/image?restaurant_id=${restaurantId}`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Upload failed' }));
    throw new Error(err.error || 'Upload failed');
  }
  const data = await res.json();
  return data.image_url as string;
}

export async function batchUpdateStockCategory(
  restaurantId: number, input: { item_ids: number[]; category: string }
): Promise<void> {
  await apiFetch(`/api/v1/stock/items/batch-category?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'PATCH', body: JSON.stringify(input),
  });
}

// `vat_rate_override`: `null` clears the override (items fall back to the
// restaurant default); a number sets an explicit rate (0 = exempt).
export async function batchUpdateStockVat(
  restaurantId: number, input: { item_ids: number[]; vat_rate_override: number | null }
): Promise<void> {
  await apiFetch(`/api/v1/stock/items/batch-vat?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'PATCH', body: JSON.stringify(input),
  });
}

export async function listStockTransactions(
  restaurantId: number, params?: { stock_item_id?: number; limit?: number; type?: string }
): Promise<StockTransaction[]> {
  const qs = new URLSearchParams({ restaurant_id: String(restaurantId) });
  if (params?.stock_item_id) qs.set('stock_item_id', String(params.stock_item_id));
  if (params?.limit) qs.set('limit', String(params.limit));
  if (params?.type) qs.set('type', params.type);
  const data = await apiFetch<{ transactions: StockTransaction[] }>(`/api/v1/stock/transactions?${qs}`, restaurantId);
  return data.transactions ?? [];
}

export async function createStockTransaction(restaurantId: number, input: StockTransactionInput): Promise<StockTransaction> {
  const data = await apiFetch<{ transaction: StockTransaction }>(`/api/v1/stock/transactions?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'POST', body: JSON.stringify(input),
  });
  return data.transaction;
}

export async function getStockCategories(restaurantId: number): Promise<StockCategory[]> {
  const data = await apiFetch<{ categories: StockCategory[] }>(`/api/v1/stock/categories?restaurant_id=${restaurantId}`, restaurantId);
  return data.categories ?? [];
}

export async function updateStockCategoryColor(restaurantId: number, input: { category: string; color: string }): Promise<void> {
  await apiFetch(`/api/v1/stock/category-color?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'PUT', body: JSON.stringify(input),
  });
}

export async function createStockCategory(restaurantId: number, input: StockCategoryInput): Promise<StockCategory> {
  const data = await apiFetch<{ category: StockCategory }>(`/api/v1/stock/categories?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'POST', body: JSON.stringify(input),
  });
  return data.category;
}

export async function updateStockCategory(restaurantId: number, id: number, input: StockCategoryInput): Promise<StockCategory> {
  const data = await apiFetch<{ category: StockCategory }>(`/api/v1/stock/categories/${id}?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'PUT', body: JSON.stringify(input),
  });
  return data.category;
}

export async function deleteStockCategory(restaurantId: number, id: number): Promise<void> {
  await apiFetch(`/api/v1/stock/categories/${id}?restaurant_id=${restaurantId}`, restaurantId, { method: 'DELETE' });
}

export async function getLowStockCount(restaurantId: number): Promise<number> {
  const data = await apiFetch<{ count: number }>(`/api/v1/stock/low-stock-count?restaurant_id=${restaurantId}`, restaurantId);
  return data.count ?? 0;
}

export async function getMenuItemIngredients(restaurantId: number, menuItemId: number): Promise<MenuItemIngredient[]> {
  const data = await apiFetch<{ ingredients: MenuItemIngredient[] }>(
    `/api/v1/stock/menu-items/${menuItemId}/ingredients?restaurant_id=${restaurantId}`, restaurantId
  );
  return data.ingredients ?? [];
}

export async function setMenuItemIngredients(restaurantId: number, menuItemId: number, ingredients: IngredientInput[]): Promise<MenuItemIngredient[]> {
  const data = await apiFetch<{ ingredients: MenuItemIngredient[] }>(
    `/api/v1/stock/menu-items/${menuItemId}/ingredients?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify({ ingredients }) }
  );
  return data.ingredients ?? [];
}

export async function getStockItemMenuLinks(restaurantId: number, stockItemId: number): Promise<MenuItem[]> {
  const data = await apiFetch<{ menu_items: MenuItem[] }>(
    `/api/v1/stock/items/${stockItemId}/menu-links?restaurant_id=${restaurantId}`, restaurantId
  );
  return data.menu_items ?? [];
}

export async function importDelivery(restaurantId: number, file: File, lang?: string, method?: string, supplier?: string, supplierId?: number): Promise<DeliveryExtraction> {
  const token = getToken();
  const formData = new FormData();
  formData.append('file', file);
  const params = new URLSearchParams({ restaurant_id: String(restaurantId) });
  if (lang) params.set('lang', lang);
  if (method) params.set('method', method);
  if (supplier) params.set('supplier', supplier);
  if (supplierId) params.set('supplier_id', String(supplierId));
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/stock/import/delivery?${params}`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Restaurant-ID': String(restaurantId),
    },
    body: formData,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || body.message || `Import failed (${res.status})`);
  }
  const data = await res.json();
  return data.extraction;
}

export interface DeliveryStreamMeta {
  supplier_name?: string;
  delivery_date?: string;
}

export interface DeliveryStreamLateFlags {
  duplicate_row_indexes: number[];
  deduped_indexes: number[];
}

export interface DeliveryStreamDone {
  total: number;
  raw_notes?: string;
  late_flags?: DeliveryStreamLateFlags;
  usage?: { input_tokens: number; output_tokens: number };
}

export interface DeliveryStreamHandlers {
  onMeta: (m: DeliveryStreamMeta) => void;
  onItem: (item: DeliveryExtraction['items'][number]) => void;
  onProgress: (p: { count: number }) => void;
  onDone: (d: DeliveryStreamDone) => void;
  onError: (e: { message: string }) => void;
}

export async function importDeliveryStream(
  restaurantId: number,
  file: File,
  opts: { lang?: string; supplierId?: number },
  handlers: DeliveryStreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  const token = getToken();
  const formData = new FormData();
  formData.append('file', file);
  const params = new URLSearchParams({ restaurant_id: String(restaurantId) });
  if (opts.lang) params.set('lang', opts.lang);
  if (opts.supplierId) params.set('supplier_id', String(opts.supplierId));

  const res = await portalRequest(API_URL, `${API_URL}/api/v1/stock/import/delivery/stream?${params}`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Restaurant-ID': String(restaurantId),
    },
    body: formData,
    signal,
  });
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || body.message || `Stream failed (${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buf = '';
  const dispatch = (event: string, data: string) => {
    let payload: unknown;
    try { payload = JSON.parse(data); } catch { return; }
    switch (event) {
      case 'meta':     handlers.onMeta(payload as DeliveryStreamMeta); break;
      case 'item':     handlers.onItem(payload as DeliveryExtraction['items'][number]); break;
      case 'progress': handlers.onProgress(payload as { count: number }); break;
      case 'done':     handlers.onDone(payload as DeliveryStreamDone); break;
      case 'error':    handlers.onError(payload as { message: string }); break;
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });

    let sep = buf.indexOf('\n\n');
    while (sep >= 0) {
      const frame = buf.slice(0, sep);
      buf = buf.slice(sep + 2);
      let event = '';
      let data = '';
      for (const line of frame.split('\n')) {
        if (line.startsWith('event: ')) event = line.slice(7);
        else if (line.startsWith('data: ')) data = data ? data + '\n' + line.slice(6) : line.slice(6);
      }
      if (event) dispatch(event, data);
      sep = buf.indexOf('\n\n');
    }
  }
}

// ─── AI Chat: targeted delivery edits ─────────────────────────────────
//
// The chat endpoint runs one Anthropic tool-use round on the current
// item list and returns either a clarifying question or a set of
// patches the client applies to editedItems.

export interface ChatItemSnapshot {
  index: number;
  name: string;
  original_name?: string;
  category?: string;
  unit: string;
  quantity: number;
  cost_per_unit: number;
  total_price: number;
  pack_count?: number;
  units_per_pack?: number;
  unit_size?: number;
  unit_size_unit?: string;
  container_type?: string;
  unit_type?: string;
  vat_rate_override?: number | null;
  skipped?: boolean;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatPatch {
  item_index: number;
  name?: string;
  category?: string;
  quantity?: number;
  total_price?: number;
  cost_per_unit?: number;
  vat_rate_override?: number | null;
  skipped?: boolean;
}

export interface ChatDeliveryRequest {
  items: ChatItemSnapshot[];
  history: ChatTurn[];
  message: string;
  vat_display_mode: 'ex' | 'inc';
  default_vat_rate: number;
  lang?: string;
}

export interface ChatDeliveryResponse {
  assistant_message: string;
  patches: ChatPatch[];
  clarification_needed: boolean;
}

export async function chatDeliveryEdit(restaurantId: number, body: ChatDeliveryRequest): Promise<ChatDeliveryResponse> {
  return apiFetch<ChatDeliveryResponse>(
    `/api/v1/stock/import/delivery/chat?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'POST', body: JSON.stringify(body) },
  );
}

// importDeliveryVoice uploads a voice recording of the owner describing a
// delivery and returns the same DeliveryExtraction shape as importDelivery.
// Reuses the entire review flow downstream.
export interface VoiceImportResult {
  extraction: DeliveryExtraction;
  transcript: string;
}

export async function importDeliveryVoice(
  restaurantId: number,
  audioBlob: Blob,
  mediaType: string,
  lang?: string,
  supplierId?: number,
): Promise<VoiceImportResult> {
  const token = getToken();
  const formData = new FormData();
  // The backend matches Content-Type by prefix; the filename extension is
  // only cosmetic for server logs.
  const ext = mediaType.includes('webm') ? 'webm'
    : mediaType.includes('mp4')  ? 'mp4'
    : mediaType.includes('mpeg') || mediaType.includes('mp3') ? 'mp3'
    : mediaType.includes('ogg')  ? 'ogg'
    : mediaType.includes('wav')  ? 'wav'
    : 'audio';
  formData.append('file', new File([audioBlob], `voice.${ext}`, { type: mediaType }));
  const params = new URLSearchParams({ restaurant_id: String(restaurantId) });
  if (lang) params.set('lang', lang);
  if (supplierId) params.set('supplier_id', String(supplierId));
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/stock/import/delivery/voice?${params}`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Restaurant-ID': String(restaurantId),
    },
    body: formData,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || body.message || `Voice import failed (${res.status})`);
  }
  const data = await res.json();
  return { extraction: data.extraction, transcript: data.transcript ?? '' };
}

export async function confirmDelivery(restaurantId: number, input: ConfirmDeliveryInput): Promise<void> {
  await apiFetch(`/api/v1/stock/import/delivery/confirm?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'POST', body: JSON.stringify(input),
  });
}

// ─── Delivery Import Drafts ───────────────────────────────────────

export interface DeliveryImportDraft {
  id: number;
  restaurant_id: number;
  supplier_id?: number;
  supplier_name: string;
  item_count: number;
  document_url: string;
  document_type: string;
  created_by_id: number;
  created_at: string;
  updated_at: string;
}

export interface DeliveryImportDraftDetail {
  draft: DeliveryImportDraft;
  extraction: DeliveryExtraction;
  edited_items: ConfirmDeliveryItemInput[];
}

export async function listImportDrafts(restaurantId: number): Promise<DeliveryImportDraft[]> {
  const data = await apiFetch<{ drafts: DeliveryImportDraft[] }>(
    `/api/v1/stock/import/drafts?restaurant_id=${restaurantId}`, restaurantId
  );
  return data.drafts;
}

export async function getImportDraft(restaurantId: number, draftId: number): Promise<DeliveryImportDraftDetail> {
  const data = await apiFetch<DeliveryImportDraftDetail>(
    `/api/v1/stock/import/drafts/${draftId}?restaurant_id=${restaurantId}`, restaurantId
  );
  return data;
}

export async function createImportDraft(
  restaurantId: number, file: File | null, input: {
    supplier_id?: number; supplier_name: string;
    extraction: DeliveryExtraction; edited_items: ConfirmDeliveryItemInput[];
  }
): Promise<DeliveryImportDraft> {
  const token = getToken();
  const formData = new FormData();
  formData.append('input', JSON.stringify(input));
  if (file) formData.append('file', file);
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/stock/import/drafts?restaurant_id=${restaurantId}`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Restaurant-ID': String(restaurantId),
    },
    body: formData,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Failed to create draft (${res.status})`);
  }
  const data = await res.json();
  return data.draft;
}

/** Update a restaurant-scoped draft while retaining its existing document attachment. */
export async function updateImportDraft(
  restaurantId:number,draftId:number,input:{supplier_id?:number;supplier_name:string;extraction:DeliveryExtraction;edited_items:ConfirmDeliveryItemInput[]},
):Promise<DeliveryImportDraft> {
  const data=await apiFetch<{draft:DeliveryImportDraft}>(`/api/v1/stock/import/drafts/${draftId}?restaurant_id=${restaurantId}`,restaurantId,{method:'PUT',body:JSON.stringify(input)});
  return data.draft;
}

export async function deleteImportDraft(restaurantId: number, draftId: number): Promise<void> {
  await apiFetch(`/api/v1/stock/import/drafts/${draftId}?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'DELETE',
  });
}

// ─── Recipe Import ────────────────────────────────────────────────

export interface ExtractedIngredient {
  original_name: string;
  translated_name: string;
  quantity: number;
  unit: string;
  matched_item_id?: number | null;
  matched_item_name: string;
  confidence: number;
  is_new: boolean;
}

export interface ExtractedRecipeStep {
  title: string;
  description: string;
  duration_mins: number;
}

export interface ExtractedRecipe {
  dish_name: string;
  dish_description: string;
  servings: number;
  total_yield: number;
  total_yield_unit: string;
  ingredients: ExtractedIngredient[];
  steps?: ExtractedRecipeStep[];
  matched_menu_item_id?: number | null;
  matched_menu_item_name: string;
  confidence: number;
}

export interface RecipeExtraction {
  recipes: ExtractedRecipe[];
}

export interface ConfirmRecipeIngredientInput {
  stock_item_id?: number | null;
  name: string;
  original_name: string;
  quantity_needed: number;
  unit: string;
  category: string;
  cost_per_unit?: number;
  /** @deprecated cost is always ex-VAT now. */
  price_includes_vat?: boolean;
  vat_rate_override?: number | null;
}

export interface ConfirmRecipeItemInput {
  menu_item_id: number;
  ingredients: ConfirmRecipeIngredientInput[];
}

export interface ConfirmRecipeInput {
  recipes: ConfirmRecipeItemInput[];
}

export async function importRecipesFromFile(restaurantId: number, file: File, lang?: string): Promise<RecipeExtraction> {
  const token = getToken();
  const formData = new FormData();
  formData.append('file', file);
  const params = new URLSearchParams({ restaurant_id: String(restaurantId) });
  if (lang) params.set('lang', lang);
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/stock/import/recipes?${params}`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Restaurant-ID': String(restaurantId),
    },
    body: formData,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || body.message || `Import failed (${res.status})`);
  }
  const data = await res.json();
  return data.extraction;
}

export async function importRecipesFromText(restaurantId: number, text: string, lang?: string): Promise<RecipeExtraction> {
  const data = await apiFetch<{ extraction: RecipeExtraction }>(
    `/api/v1/stock/import/recipes/text?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify({ text, lang: lang || 'en' }) }
  );
  return data.extraction;
}

export async function confirmRecipes(restaurantId: number, input: ConfirmRecipeInput): Promise<void> {
  await apiFetch(`/api/v1/stock/import/recipes/confirm?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'POST', body: JSON.stringify(input),
  });
}

export interface ConfirmPrepRecipeStepInput {
  instruction: string;
  duration_mins?: number;
  image_url?: string;
}

export interface ConfirmPrepRecipeInput {
  /** nil = create a new prep; set = replace the recipe of this existing prep. */
  prep_item_id?: number | null;
  name: string;
  category?: string;
  notes?: string;
  yield: number;
  yield_unit: string;
  prep_time_mins?: number;
  ingredients: ConfirmRecipeIngredientInput[];
  steps?: ConfirmPrepRecipeStepInput[];
}

export async function confirmPrepRecipe(restaurantId: number, input: ConfirmPrepRecipeInput): Promise<PrepItem> {
  const data = await apiFetch<{ item: PrepItem }>(
    `/api/v1/stock/import/recipes/confirm-prep?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
  return data.item;
}

export async function getDemandForecast(
  restaurantId: number, params?: { day_of_week?: number; weeks?: number }
): Promise<DemandForecast> {
  const qs = new URLSearchParams({ restaurant_id: String(restaurantId) });
  if (params?.day_of_week !== undefined) qs.set('day_of_week', String(params.day_of_week));
  if (params?.weeks) qs.set('weeks', String(params.weeks));
  const data = await apiFetch<{ forecast: DemandForecast }>(`/api/v1/stock/forecast?${qs}`, restaurantId);
  return { ...data.forecast, top_items: data.forecast.top_items ?? [] };
}

// ─── Prep / Recipes ──────────────────────────────────────────────────────────

export async function listPrepItems(
  restaurantId: number,
  params?: { category?: string; search?: string; low_stock?: boolean; is_active?: boolean }
): Promise<PrepItem[]> {
  const qs = new URLSearchParams({ restaurant_id: String(restaurantId) });
  if (params?.category) qs.set('category', params.category);
  if (params?.search) qs.set('search', params.search);
  if (params?.low_stock) qs.set('low_stock', 'true');
  if (params?.is_active !== undefined) qs.set('is_active', String(params.is_active));
  const data = await apiFetch<{ items: PrepItem[] }>(`/api/v1/prep/items?${qs}`, restaurantId);
  return data.items ?? [];
}

/** Fetch the preparation details for the given restaurant. */
export async function getPrepItem(restaurantId: number, id: number): Promise<PrepItem> {
  return apiFetch<PrepItem>(`/api/v1/prep/items/${id}?restaurant_id=${restaurantId}`, restaurantId);
}

export async function createPrepItem(restaurantId: number, input: PrepItemInput): Promise<PrepItem> {
  return apiFetch<PrepItem>(`/api/v1/prep/items?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'POST', body: JSON.stringify(input),
  });
}

export async function updatePrepItem(restaurantId: number, id: number, input: Partial<PrepItemInput>): Promise<PrepItem> {
  return apiFetch<PrepItem>(`/api/v1/prep/items/${id}?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'PUT', body: JSON.stringify(input),
  });
}

export async function deletePrepItem(restaurantId: number, id: number): Promise<void> {
  await apiFetch(`/api/v1/prep/items/${id}?restaurant_id=${restaurantId}`, restaurantId, { method: 'DELETE' });
}

export async function getPrepIngredients(restaurantId: number, prepItemId: number): Promise<PrepItemIngredient[]> {
  const data = await apiFetch<{ ingredients: PrepItemIngredient[] }>(
    `/api/v1/prep/items/${prepItemId}/ingredients?restaurant_id=${restaurantId}`, restaurantId
  );
  return data.ingredients ?? [];
}

export async function setPrepIngredients(restaurantId: number, prepItemId: number, ingredients: PrepIngredientInput[]): Promise<PrepItemIngredient[]> {
  const data = await apiFetch<{ ingredients: PrepItemIngredient[] }>(
    `/api/v1/prep/items/${prepItemId}/ingredients?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify({ ingredients }) }
  );
  return data.ingredients ?? [];
}

export async function getPrepMenuLinks(restaurantId: number, prepItemId: number): Promise<MenuItem[]> {
  const data = await apiFetch<{ menu_items: MenuItem[] }>(
    `/api/v1/prep/items/${prepItemId}/menu-links?restaurant_id=${restaurantId}`, restaurantId
  );
  return data.menu_items ?? [];
}

export async function producePrepBatch(restaurantId: number, prepItemId: number, input: ProduceBatchInput): Promise<ProduceBatchResult> {
  const data = await apiFetch<ProduceBatchResult>(
    `/api/v1/prep/items/${prepItemId}/produce?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
  return data;
}

export async function previewPrepBatch(restaurantId: number, prepItemId: number, input: ProduceBatchInput): Promise<ProduceBatchResult> {
  const data = await apiFetch<ProduceBatchResult>(
    `/api/v1/prep/items/${prepItemId}/preview?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
  return data;
}

export async function listPrepTransactions(
  restaurantId: number, params?: { prep_item_id?: number; limit?: number }
): Promise<PrepTransaction[]> {
  const qs = new URLSearchParams({ restaurant_id: String(restaurantId) });
  if (params?.prep_item_id) qs.set('prep_item_id', String(params.prep_item_id));
  if (params?.limit) qs.set('limit', String(params.limit));
  const data = await apiFetch<{ transactions: PrepTransaction[] }>(`/api/v1/prep/transactions?${qs}`, restaurantId);
  return data.transactions ?? [];
}

export async function createPrepTransaction(restaurantId: number, input: PrepTransactionInput): Promise<PrepTransaction> {
  const data = await apiFetch<{ transaction: PrepTransaction }>(`/api/v1/prep/transactions?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'POST', body: JSON.stringify(input),
  });
  return data.transaction;
}

export async function getPrepCategories(restaurantId: number): Promise<PrepCategory[]> {
  const data = await apiFetch<{ categories: PrepCategory[] }>(`/api/v1/prep/categories?restaurant_id=${restaurantId}`, restaurantId);
  return data.categories ?? [];
}

export async function createPrepCategory(restaurantId: number, input: PrepCategoryInput): Promise<PrepCategory> {
  const data = await apiFetch<{ category: PrepCategory }>(`/api/v1/prep/categories?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'POST', body: JSON.stringify(input),
  });
  return data.category;
}

export async function updatePrepCategory(restaurantId: number, id: number, input: PrepCategoryInput): Promise<PrepCategory> {
  const data = await apiFetch<{ category: PrepCategory }>(`/api/v1/prep/categories/${id}?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'PUT', body: JSON.stringify(input),
  });
  return data.category;
}

export async function deletePrepCategory(restaurantId: number, id: number): Promise<void> {
  await apiFetch(`/api/v1/prep/categories/${id}?restaurant_id=${restaurantId}`, restaurantId, { method: 'DELETE' });
}

export async function getPrepLowStockCount(restaurantId: number): Promise<number> {
  const data = await apiFetch<{ count: number }>(`/api/v1/prep/low-stock-count?restaurant_id=${restaurantId}`, restaurantId);
  return data.count ?? 0;
}

export async function getDailyPrepPlan(
  restaurantId: number, params?: { day_of_week?: number; weeks_back?: number }
): Promise<DailyPlanItem[]> {
  const qs = new URLSearchParams({ restaurant_id: String(restaurantId) });
  if (params?.day_of_week !== undefined) qs.set('day_of_week', String(params.day_of_week));
  if (params?.weeks_back) qs.set('weeks_back', String(params.weeks_back));
  const data = await apiFetch<{ items: DailyPlanItem[] }>(`/api/v1/prep/daily-plan?${qs}`, restaurantId);
  return data.items ?? [];
}

// ── Spoke (Circuit) Delivery Config ─────────────────────────────────

export interface SpokeConfigResponse {
  configured: boolean;
  enabled?: boolean;
  depot_id?: string;
  default_driver_name?: string;
  default_driver_phone?: string;
}

export interface SpokeConfigInput {
  api_key: string;
  enabled: boolean;
  depot_id: string;
  default_driver_name: string;
  default_driver_phone: string;
}

export async function getSpokeConfig(restaurantId: number): Promise<SpokeConfigResponse> {
  return apiFetch<SpokeConfigResponse>(`/api/v1/spoke/config`, restaurantId);
}

export async function updateSpokeConfig(
  restaurantId: number,
  config: SpokeConfigInput
): Promise<{ message: string }> {
  return apiFetch<{ message: string }>(`/api/v1/spoke/config`, restaurantId, {
    method: 'PUT',
    body: JSON.stringify(config),
  });
}

// ─── Trusted Customers ──────────────────────────────────────────────────────

export interface TrustedCustomer {
	phones?: string[];
  id: number;
  restaurant_id: number;
  phone: string;
  name: string;
  notes?: string;
  created_at: string;
}

export async function listTrustedCustomers(restaurantId: number): Promise<TrustedCustomer[]> {
  const data = await apiFetch<{ trusted_customers: TrustedCustomer[]; phones_by_customer?: Record<string, string[]> }>(
    `/api/v1/restaurants/${restaurantId}/customers/trusted`, restaurantId
  );
  return (data.trusted_customers ?? []).map(customer => data.phones_by_customer?.[customer.phone.replace(/\D/g, '').slice(-9)]
    ? { ...customer, phones: data.phones_by_customer[customer.phone.replace(/\D/g, '').slice(-9)] } : customer);
}

export async function addTrustedCustomer(
  restaurantId: number,
  input: { phone: string; name: string; notes?: string }
): Promise<TrustedCustomer> {
  const data = await apiFetch<{ trusted_customer: TrustedCustomer }>(
    `/api/v1/restaurants/${restaurantId}/customers/trusted`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
  return data.trusted_customer;
}

export async function removeTrustedCustomer(restaurantId: number, customerId: number): Promise<void> {
  await apiFetch<void>(
    `/api/v1/restaurants/${restaurantId}/customers/trusted/${customerId}`, restaurantId,
    { method: 'DELETE' }
  );
}

// ─── Customer profile (restaurant identity overrides and optional account) ──

export interface CustomerDeliverySeed {
  address: string;
  city: string;
  floor: string;
  apt: string;
  entry_code: string;
  delivery_notes: string;
}

export interface CustomerProfile {
	phones?: { phone: string; is_whatsapp: boolean }[];
	whatsapp_phone?: string;
  account_id: number | null;
  has_account: boolean;
  name: string;
  phone: string;
  email?: string;
  address: string;
  city: string;
  floor: string;
  apt: string;
  entry_code: string;
  delivery_notes: string;
  /** Latest delivery order, used to pre-fill the editor when nothing is saved yet. */
  last_delivery?: CustomerDeliverySeed | null;
}

export interface CustomerProfileInput {
	phones?: { phone: string; original_phone?: string; is_whatsapp: boolean }[];
  name: string;
  address: string;
  city: string;
  floor: string;
  apt: string;
  entry_code: string;
  delivery_notes: string;
}

export async function getCustomerProfile(
  restaurantId: number,
  phone: string
): Promise<CustomerProfile> {
  const data = await apiFetch<{ profile: CustomerProfile }>(
    `/api/v1/restaurants/${restaurantId}/customers/profile?phone=${encodeURIComponent(phone)}`,
    restaurantId
  );
  return data.profile;
}

export async function updateCustomerProfile(
  restaurantId: number,
  phone: string,
  input: CustomerProfileInput
): Promise<CustomerProfile> {
  const data = await apiFetch<{ profile: CustomerProfile }>(
    `/api/v1/restaurants/${restaurantId}/customers/profile?phone=${encodeURIComponent(phone)}`,
    restaurantId,
    { method: 'PUT', body: JSON.stringify(input) }
  );
  return data.profile;
}

/** Correct saved customer contacts atomically within the active restaurant. */
export async function correctCustomerPhones(restaurantId: number, corrections: {phone: string; replacement: string}[]): Promise<void> {
  await apiFetch(`/api/v1/restaurants/${restaurantId}/customers/phones`, restaurantId, {
    method: 'PUT', body: JSON.stringify({corrections}),
  });
}

// ─── Recherche et fusion de clients ──────────────────────────────────────────

/** Une adresse de livraison connue du client, prête à remplir le formulaire. */
export interface CustomerSearchAddress {
  address: string;
  city: string;
  floor: string;
  apt: string;
  entry_code: string;
  delivery_notes: string;
  last_used: string;
}

/** Un client trouvé par le sélecteur, avec tout ce qu'il faut pour remplir la
 *  fiche en un seul aller-retour. */
export interface CustomerSearchResult {
  name: string;
  phone: string;
  phones: string[];
  order_count: number;
  /** Lifetime spend across every order on this phone. Optional: the field is
   *  added to the customers/search response separately, so the admin renders
   *  the history strip without it until the server ships it. */
  total_spent?: number;
  last_order_at: string;
  addresses: CustomerSearchAddress[];
}

export async function searchCustomers(
  restaurantId: number,
  q: string,
  limit = 8
): Promise<CustomerSearchResult[]> {
  const query = new URLSearchParams({ q, limit: String(limit), restaurant_id: String(restaurantId) });
  const data = await apiFetch<{ customers: CustomerSearchResult[] }>(
    `/api/v1/restaurants/${restaurantId}/customers/search?${query}`,
    restaurantId
  );
  return data.customers ?? [];
}

/** Une fiche d'un groupe de doublons suspects. */
export interface DuplicateCandidate {
  name: string;
  phone: string;
  order_count: number;
  total_spent: number;
  last_order_at: string;
}

/** Deux fiches ou plus qui désignent probablement la même personne. */
export interface DuplicateGroup {
  reason: 'same_name' | 'same_address';
  value: string;
  customers: DuplicateCandidate[];
}

export async function getCustomerDuplicates(restaurantId: number): Promise<DuplicateGroup[]> {
  const data = await apiFetch<{ groups: DuplicateGroup[] }>(
    `/api/v1/restaurants/${restaurantId}/customers/duplicates`,
    restaurantId
  );
  return data.groups ?? [];
}

export async function mergeCustomers(
  restaurantId: number,
  primaryPhone: string,
  aliasPhones: string[]
): Promise<void> {
  await apiFetch<void>(`/api/v1/restaurants/${restaurantId}/customers/merge`, restaurantId, {
    method: 'POST',
    body: JSON.stringify({ primary_phone: primaryPhone, alias_phones: aliasPhones }),
  });
}

export async function unmergeCustomer(restaurantId: number, phone: string): Promise<void> {
  await apiFetch<void>(
    `/api/v1/restaurants/${restaurantId}/customers/merge/${encodeURIComponent(phone)}`,
    restaurantId,
    { method: 'DELETE' }
  );
}

export async function dismissCustomerDuplicate(
  restaurantId: number,
  phoneA: string,
  phoneB: string
): Promise<void> {
  await apiFetch<void>(
    `/api/v1/restaurants/${restaurantId}/customers/duplicates/dismiss`,
    restaurantId,
    { method: 'POST', body: JSON.stringify({ phone_a: phoneA, phone_b: phoneB }) }
  );
}

// ─── RBAC: Roles & Permissions ────────────────────────────────────────────────

export interface RolePermission {
  id: number;
  restaurant_role_id: number;
  permission: string;
}

export interface RestaurantRole {
  id: number;
  restaurant_id: number;
  name: string;
  description: string;
  is_system_default: boolean;
  require_mfa?: boolean;
  permissions: RolePermission[];
  user_count: number;
  created_at: string;
}

export interface PermissionInfo {
  key: string;
  label: string;
  description: string;
}

export interface PermissionGroup {
  domain: string;
  permissions: PermissionInfo[];
}

export interface MeWithPermissions {
  user: User;
  permissions?: string[];
  role_name?: string;
}

export async function listRoles(restaurantId: number): Promise<RestaurantRole[]> {
  const data = await apiFetch<{ roles: RestaurantRole[] }>(
    `/api/v1/restaurants/${restaurantId}/roles`, restaurantId
  );
  return (data.roles ?? []).map(role => ({ ...role, permissions: role.permissions ?? [] }));
}

export async function createRole(
  restaurantId: number,
  input: { name: string; description: string; permissions: string[]; require_mfa?: boolean }
): Promise<RestaurantRole> {
  const data = await apiFetch<{ role: RestaurantRole }>(
    `/api/v1/restaurants/${restaurantId}/roles`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
  return data.role;
}

export async function updateRole(
  restaurantId: number,
  roleId: number,
  input: { name?: string; description?: string; permissions?: string[]; require_mfa?: boolean }
): Promise<RestaurantRole> {
  const data = await apiFetch<{ role: RestaurantRole }>(
    `/api/v1/restaurants/${restaurantId}/roles/${roleId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify(input) }
  );
  return data.role;
}

export async function deleteRole(restaurantId: number, roleId: number): Promise<void> {
  await apiFetch<void>(
    `/api/v1/restaurants/${restaurantId}/roles/${roleId}`, restaurantId,
    { method: 'DELETE' }
  );
}

export async function listPermissions(): Promise<PermissionGroup[]> {
  const data = await apiFetch<{ permissions: PermissionGroup[] }>('/api/v1/permissions');
  return data.permissions ?? [];
}

export async function getMyPermissions(restaurantId: number): Promise<MeWithPermissions> {
  return apiFetch<MeWithPermissions>(
    `/api/v1/users/me?restaurant_id=${restaurantId}`
  );
}

// ─── AI Streaming ─────────────────────────────────────────────────────────────

export interface AiHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

export async function streamAiChat(
  restaurantId: number,
  message: string,
  history: AiHistoryMessage[],
  onDelta: (delta: string) => void,
): Promise<void> {
  const token = getToken();
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/ai/chat/stream?restaurant_id=${restaurantId}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ message, history }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'AI error' }));
    throw new Error(err.error || 'AI error');
  }
  const reader = res.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buf = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (line.startsWith('data: ')) {
        try {
          const obj = JSON.parse(line.slice(6));
          if (obj.type === 'delta' && typeof obj.text === 'string') {
            onDelta(obj.text);
          }
        } catch { /* ignore non-JSON lines */ }
      }
    }
  }
}

// ─── Suppliers ────────────────────────────────────────────────────────────────

export interface Supplier {
  id: number;
  restaurant_id: number;
  name: string;
  translations: TranslationMap;
  contact_name: string;
  phone: string;
  email: string;
  address: string;
  notes: string;
  extraction_hints: string;
  preferred_channel: SupplierOrderChannel;
  preferred_language: SupplierOrderLanguage;
  is_active: boolean;
  products?: SupplierProduct[];
  schedules: SupplierDeliverySchedule[];
  created_at: string;
  updated_at: string;
}

export interface SupplierInput {
  name: string;
  translations?: TranslationMap;
  contact_name?: string;
  phone?: string;
  email?: string;
  address?: string;
  notes?: string;
  extraction_hints?: string;
  preferred_channel?: SupplierOrderChannel;
  preferred_language?: SupplierOrderLanguage;
  schedules?: SupplierDeliveryScheduleInput[];
  is_active?: boolean;
}

export type SupplierOrderChannel = 'whatsapp' | 'email';
export type SupplierOrderLanguage = 'he' | 'fr' | 'en';

export interface SupplierDeliverySchedule {
  id: number;
  supplier_id: number;
  restaurant_id: number;
  /** Sunday = 0, matching JavaScript Date#getDay. */
  weekday: number;
  window_start: string;
  window_end: string;
  order_cutoff_days_before: number;
  order_cutoff_time: string;
}

export type SupplierDeliveryScheduleInput = Omit<
  SupplierDeliverySchedule,
  'id' | 'supplier_id' | 'restaurant_id'
>;

export interface SupplierProduct {
  id: number;
  supplier_id: number;
  restaurant_id: number;
  name: string;
  translations?: TranslationMap;
  sku: string;
  unit: string;
  price_per_unit: number;
  stock_item_id: number | null;
  is_active: boolean;
  stock_item?: { id: number; name: string };
  created_at: string;
  updated_at: string;
}

export interface SupplierProductInput {
  name: string;
  translations?: TranslationMap;
  sku?: string;
  unit?: string;
  price_per_unit?: number;
  stock_item_id?: number | null;
  is_active?: boolean;
}

export type PurchaseOrderStatus = 'draft' | 'sent' | 'received' | 'cancelled';

export interface PurchaseOrder {
  id: number;
  restaurant_id: number;
  supplier_id: number;
  status: PurchaseOrderStatus;
  notes: string;
  total_amount: number;
  order_date: string | null;
  expected_delivery_at: string | null;
  expected_delivery_end_at: string | null;
  received_date: string | null;
  source_report_id?: number | null;
  send_channel: SupplierOrderChannel | '';
  send_language: SupplierOrderLanguage | '';
  sent_at: string | null;
  created_by_id: number;
  supplier: Supplier;
  items: PurchaseOrderItem[];
  created_at: string;
  updated_at: string;
}

export interface PurchaseOrderItem {
  id: number;
  purchase_order_id: number;
  supplier_product_id: number | null;
  stock_item_id: number | null;
  name: string;
  unit: string;
  quantity: number;
  order_quantity: number;
  order_unit: string;
  packaging_set: boolean;
  package_count: number;
  units_per_pack: number;
  unit_size: number;
  unit_size_unit: string;
  container_type: string;
  unit_type: string;
  translations: TranslationMap;
  price_per_unit: number;
  total_price: number;
  received_qty: number | null;
}

export interface PurchaseOrderItemInput {
  supplier_product_id?: number | null;
  stock_item_id?: number | null;
  name: string;
  unit?: string;
  quantity: number;
  order_quantity?: number;
  order_unit?: string;
  packaging_set?: boolean;
  package_count?: number;
  units_per_pack?: number;
  unit_size?: number;
  unit_size_unit?: string;
  container_type?: string;
  unit_type?: string;
  translations?: TranslationMap;
  price_per_unit: number;
}

export interface SupplierOrderUnitPreference {
  id: number;
  user_id: number;
  restaurant_id: number;
  supplier_id: number;
  stock_item_id: number;
  unit: string;
  created_at: string;
  updated_at: string;
}

export async function listSuppliers(restaurantId: number): Promise<Supplier[]> {
  const data = await apiFetch<{ suppliers: Supplier[] }>(`/api/v1/suppliers?restaurant_id=${restaurantId}`, restaurantId);
  return data.suppliers ?? [];
}

export async function createSupplier(restaurantId: number, input: SupplierInput): Promise<Supplier> {
  const data = await apiFetch<{ supplier: Supplier }>(`/api/v1/suppliers?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'POST', body: JSON.stringify(input),
  });
  return data.supplier;
}

export async function updateSupplier(restaurantId: number, id: number, input: Partial<SupplierInput>): Promise<Supplier> {
  const data = await apiFetch<{ supplier: Supplier }>(`/api/v1/suppliers/${id}?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'PUT', body: JSON.stringify(input),
  });
  return data.supplier;
}

export async function deleteSupplier(restaurantId: number, id: number): Promise<void> {
  await apiFetch<void>(`/api/v1/suppliers/${id}?restaurant_id=${restaurantId}`, restaurantId, { method: 'DELETE' });
}

// ─── Custom units ───────────────────────────────────────────────────────────

export async function listCustomUnits(restaurantId: number): Promise<CustomUnit[]> {
  const data = await apiFetch<{ units: CustomUnit[] }>(`/api/v1/units`, restaurantId);
  return data.units ?? [];
}

export async function createCustomUnit(restaurantId: number, input: CustomUnitInput): Promise<CustomUnit> {
  const data = await apiFetch<{ unit: CustomUnit }>(`/api/v1/units`, restaurantId, {
    method: 'POST', body: JSON.stringify(input),
  });
  return data.unit;
}

export async function updateCustomUnit(restaurantId: number, id: number, input: CustomUnitInput): Promise<CustomUnit> {
  const data = await apiFetch<{ unit: CustomUnit }>(`/api/v1/units/${id}`, restaurantId, {
    method: 'PUT', body: JSON.stringify(input),
  });
  return data.unit;
}

export async function deleteCustomUnit(restaurantId: number, id: number): Promise<void> {
  await apiFetch<void>(`/api/v1/units/${id}`, restaurantId, { method: 'DELETE' });
}

export async function listSupplierProducts(restaurantId: number, supplierId: number): Promise<SupplierProduct[]> {
  const data = await apiFetch<{ products: SupplierProduct[] }>(`/api/v1/suppliers/${supplierId}/products?restaurant_id=${restaurantId}`, restaurantId);
  return data.products ?? [];
}

export async function listSupplierOrderUnitPreferences(
  restaurantId: number,
  supplierId: number,
): Promise<SupplierOrderUnitPreference[]> {
  const data = await apiFetch<{ preferences: SupplierOrderUnitPreference[] }>(
    `/api/v1/suppliers/${supplierId}/order-unit-preferences?restaurant_id=${restaurantId}`,
    restaurantId,
  );
  return data.preferences ?? [];
}

export async function createSupplierProduct(restaurantId: number, supplierId: number, input: SupplierProductInput): Promise<SupplierProduct> {
  const data = await apiFetch<{ product: SupplierProduct }>(`/api/v1/suppliers/${supplierId}/products?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'POST', body: JSON.stringify(input),
  });
  return data.product;
}

export async function updateSupplierProduct(restaurantId: number, supplierId: number, pid: number, input: Partial<SupplierProductInput>): Promise<SupplierProduct> {
  const data = await apiFetch<{ product: SupplierProduct }>(`/api/v1/suppliers/${supplierId}/products/${pid}?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'PUT', body: JSON.stringify(input),
  });
  return data.product;
}

export async function deleteSupplierProduct(restaurantId: number, supplierId: number, pid: number): Promise<void> {
  await apiFetch<void>(`/api/v1/suppliers/${supplierId}/products/${pid}?restaurant_id=${restaurantId}`, restaurantId, { method: 'DELETE' });
}

export async function listPurchaseOrders(restaurantId: number, params?: { supplier_id?: number; status?: string; source_report_id?: number }): Promise<PurchaseOrder[]> {
  const qs = new URLSearchParams({ restaurant_id: String(restaurantId) });
  if (params?.supplier_id) qs.set('supplier_id', String(params.supplier_id));
  if (params?.status) qs.set('status', params.status);
  if (params?.source_report_id) qs.set('source_report_id', String(params.source_report_id));
  const data = await apiFetch<{ orders: PurchaseOrder[] }>(`/api/v1/purchase-orders?${qs}`, restaurantId);
  return data.orders ?? [];
}

export async function createPurchaseOrder(restaurantId: number, input: { supplier_id: number; expected_delivery_at?: string | null; expected_delivery_end_at?: string | null; notes?: string; items: PurchaseOrderItemInput[] }): Promise<PurchaseOrder> {
  const data = await apiFetch<{ order: PurchaseOrder }>(`/api/v1/purchase-orders?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'POST', body: JSON.stringify(input),
  });
  return data.order;
}

export async function updatePurchaseOrder(restaurantId: number, id: number, input: { supplier_id: number; expected_delivery_at?: string | null; expected_delivery_end_at?: string | null; notes?: string; items: PurchaseOrderItemInput[] }): Promise<PurchaseOrder> {
  const data = await apiFetch<{ order: PurchaseOrder }>(`/api/v1/purchase-orders/${id}?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'PUT', body: JSON.stringify(input),
  });
  return data.order;
}

export async function refreshPurchaseOrderTranslations(restaurantId: number, id: number): Promise<PurchaseOrder> {
  const data = await apiFetch<{ order: PurchaseOrder }>(`/api/v1/purchase-orders/${id}/refresh-translations?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'POST',
  });
  return data.order;
}

export async function updatePurchaseOrderStatus(
  restaurantId: number,
  id: number,
  status: PurchaseOrderStatus,
  send?: { channel?: SupplierOrderChannel; language?: SupplierOrderLanguage },
): Promise<PurchaseOrder> {
  const data = await apiFetch<{ order: PurchaseOrder }>(`/api/v1/purchase-orders/${id}/status?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'PUT', body: JSON.stringify({ status, ...send }),
  });
  return data.order;
}

export async function receivePurchaseOrder(restaurantId: number, id: number, items: { item_id: number; received_qty: number }[]): Promise<PurchaseOrder> {
  const data = await apiFetch<{ order: PurchaseOrder }>(`/api/v1/purchase-orders/${id}/receive?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'POST', body: JSON.stringify({ items }),
  });
  return data.order;
}

export async function deletePurchaseOrder(restaurantId: number, id: number): Promise<void> {
  await apiFetch<void>(`/api/v1/purchase-orders/${id}?restaurant_id=${restaurantId}`, restaurantId, { method: 'DELETE' });
}

export async function sendOrderEmail(
  restaurantId: number,
  poId: number,
  options?: { to?: string; language?: SupplierOrderLanguage },
): Promise<{ sent: boolean }> {
  return await apiFetch<{ sent: boolean }>(`/api/v1/purchase-orders/${poId}/send-email?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'POST',
    body: JSON.stringify({ to: options?.to || '', language: options?.language || '' }),
  });
}

export interface EstimatedSuppliesResult {
  purchase_orders: PurchaseOrder[];
  forecasted_items: number;
  items_with_recipe: number;
  total_shortages: number;
  target_day: string;
}

export async function generateEstimatedSupplies(restaurantId: number, reportId: number, source: 'pos' | 'manual' | 'both' = 'both'): Promise<EstimatedSuppliesResult> {
  const response = await apiFetch<EstimatedSuppliesResult>(`/api/v1/stock/daily-reports/${reportId}/estimated-supplies?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'POST',
    body: JSON.stringify({ source }),
  });
  return {
    ...response,
    purchase_orders: response.purchase_orders ?? [],
  };
}

// ─── Floor Plans & Table Sections ─────────────────────────────────────────────

export interface TableSection {
  id: number;
  restaurant_id: number;
  name: string;
  sort_order: number;
  tables: RestaurantTableRef[];
  created_at: string;
  updated_at: string;
}

export interface RestaurantTableRef {
  /** Actual covers in this service, separate from configured capacity. */
  cover_count?: number | null;
  active_session_id?: string | null;
  service_started_at?: string | null;
  checkout_requested_at?: string | null;
  id: number;
  code: string;
  name: string;
  seats: number;
  active: boolean;
  section_id: number | null;
  assigned_to_me?: boolean;
  /** Locale code (en/he/fr) used when rendering this table's QR card. Empty = inherit restaurant default. */
  language?: string;
}

export interface FloorPlanPlacement {
  id: number;
  floor_plan_id: number;
  table_id: number;
  x: number;
  y: number;
  width: number;
  height: number;
  shape: 'square' | 'circle' | 'rectangle';
  rotation: number; // degrees
  geometry_version?: number;
  table: RestaurantTableRef;
}

export interface FloorPlanDecoration {
  id: number;
  floor_plan_id: number;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  shape: 'rectangle' | 'circle';
  color: string;
  rotation: number; // degrees
}

export interface DecorationInput {
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  shape: 'rectangle' | 'circle';
  color: string;
  rotation: number; // degrees
}

export interface FloorPlan {
  layout_geometry_version?: number;
  id: number;
  restaurant_id: number;
  name: string;
  sort_order: number;
  placements?: FloorPlanPlacement[];
  decorations?: FloorPlanDecoration[];
  created_at: string;
  updated_at: string;
}

export interface SectionInput {
  name: string;
  label?: string;
  table_count?: number;
  custom_names?: string[];
}

export interface PlacementInput {
  table_id: number;
  x: number;
  y: number;
  width: number;
  height: number;
  shape: 'square' | 'circle' | 'rectangle';
  rotation: number; // degrees
  geometry_version?: number;
}

// Sections
export async function listSections(restaurantId: number): Promise<TableSection[]> {
  const data = await apiFetch<{ sections: TableSection[] }>(
    `/api/v1/restaurants/${restaurantId}/sections?restaurant_id=${restaurantId}`, restaurantId
  );
  return data.sections ?? [];
}

export async function createSection(restaurantId: number, input: SectionInput): Promise<TableSection> {
  const data = await apiFetch<{ section: TableSection }>(
    `/api/v1/restaurants/${restaurantId}/sections?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
  return data.section;
}

export async function updateSection(restaurantId: number, sectionId: number, name: string): Promise<TableSection> {
  const data = await apiFetch<{ section: TableSection }>(
    `/api/v1/restaurants/${restaurantId}/sections/${sectionId}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify({ name }) }
  );
  return data.section;
}

export async function deleteSection(restaurantId: number, sectionId: number): Promise<void> {
  await apiFetch<void>(
    `/api/v1/restaurants/${restaurantId}/sections/${sectionId}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'DELETE' }
  );
}

// Floor Plans
export async function listFloorPlans(restaurantId: number): Promise<FloorPlan[]> {
  const data = await apiFetch<{ floor_plans: FloorPlan[] }>(
    `/api/v1/restaurants/${restaurantId}/floor-plans?restaurant_id=${restaurantId}`, restaurantId
  );
  return data.floor_plans ?? [];
}

export async function getFloorPlan(restaurantId: number, planId: number): Promise<FloorPlan> {
  const data = await apiFetch<{ floor_plan: FloorPlan }>(
    `/api/v1/restaurants/${restaurantId}/floor-plans/${planId}?restaurant_id=${restaurantId}`, restaurantId
  );
  return data.floor_plan;
}

export async function createFloorPlan(restaurantId: number, name: string): Promise<FloorPlan> {
  const data = await apiFetch<{ floor_plan: FloorPlan }>(
    `/api/v1/restaurants/${restaurantId}/floor-plans?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify({ name }) }
  );
  return data.floor_plan;
}

export async function updateFloorPlan(restaurantId: number, planId: number, name: string): Promise<FloorPlan> {
  const data = await apiFetch<{ floor_plan: FloorPlan }>(
    `/api/v1/restaurants/${restaurantId}/floor-plans/${planId}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify({ name }) }
  );
  return data.floor_plan;
}

export async function deleteFloorPlan(restaurantId: number, planId: number): Promise<void> {
  await apiFetch<void>(
    `/api/v1/restaurants/${restaurantId}/floor-plans/${planId}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'DELETE' }
  );
}

export async function saveFloorPlanLayout(restaurantId: number, planId: number, placements: PlacementInput[], decorations: DecorationInput[] = []): Promise<FloorPlan> {
  const data = await apiFetch<{ floor_plan: FloorPlan }>(
    `/api/v1/restaurants/${restaurantId}/floor-plans/${planId}/layout?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify({ placements, decorations }) }
  );
  return data.floor_plan;
}

export async function reorderFloorPlans(restaurantId: number, ids: number[]): Promise<void> {
  await apiFetch<void>(
    `/api/v1/restaurants/${restaurantId}/floor-plans/reorder?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify({ ids }) }
  );
}


// ─── Tables CRUD ──────────────────────────────────────────────────────────────

export interface TableInput {
  code: string;
  name?: string;
  seats?: number;
  is_open?: boolean;
  /** Optional. Pass 0 to clear an existing section assignment on update. */
  section_id?: number;
  /** Optional locale code (en/he/fr). Empty string clears the override. */
  language?: string;
}

export async function listTables(restaurantId: number): Promise<RestaurantTableRef[]> {
  const data = await apiFetch<{ tables: RestaurantTableRef[] }>(
    `/api/v1/restaurants/${restaurantId}/tables?restaurant_id=${restaurantId}`, restaurantId
  );
  return data.tables ?? [];
}

export async function createTable(restaurantId: number, input: TableInput): Promise<RestaurantTableRef> {
  const data = await apiFetch<{ table: RestaurantTableRef }>(
    `/api/v1/restaurants/${restaurantId}/tables?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
  return data.table;
}

export async function updateTable(
  restaurantId: number,
  tableCode: string,
  input: Omit<TableInput, 'code'>,
): Promise<RestaurantTableRef> {
  const data = await apiFetch<{ table: RestaurantTableRef }>(
    `/api/v1/restaurants/${restaurantId}/tables/${encodeURIComponent(tableCode)}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify({ code: tableCode, ...input }) }
  );
  return data.table;
}

export async function deleteTable(restaurantId: number, tableCode: string): Promise<void> {
  await apiFetch<void>(
    `/api/v1/restaurants/${restaurantId}/tables/${encodeURIComponent(tableCode)}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'DELETE' }
  );
}

// ─── Table QR Codes ───────────────────────────────────────────────────────────

export interface TableQrPayload {
  url: string;
  signature: string;
  tableId: string;
}

export async function generateTableQr(
  restaurantId: number,
  tableCode: string,
): Promise<TableQrPayload> {
  return apiFetch<TableQrPayload>(
    `/api/v1/restaurants/${restaurantId}/tables/${encodeURIComponent(tableCode)}/qr?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'POST' },
  );
}

// ─── QR Card Customization ────────────────────────────────────────────────────

export type QrCardTemplate = 'compact' | 'wide' | 'tall' | 'round';
export type QrCardBrandMode = 'text' | 'logo';
export type QrCardLocale = 'en' | 'he' | 'fr';

export const QR_CARD_LOCALES: QrCardLocale[] = ['en', 'he', 'fr'];

/** Per-language text content on a QR card. All fields optional; empty falls back to other locales then defaults. */
export interface QrCardTexts {
  brand_text?: string;
  title?: string;
  subtitle?: string;
  step1?: string;
  step2?: string;
  step3?: string;
}

/** The five styleable text sections on a QR card. "powered by foody" is platform
 *  branding and deliberately not stylable. */
export type QrSectionKey = 'brand' | 'title' | 'subtitle' | 'steps' | 'table';

/** Per-section text styling. Every field is optional: absent means "keep the
 *  template's built-in value", so an untouched card renders exactly as before. */
export interface QrSectionStyle {
  /** Font family (curated, Google catalog, or an uploaded family). Absent = the card's default stack. */
  font?: string;
  /** Size multiplier on the template's base size for this section. 1 = unchanged. */
  sizeMult?: number;
  /** Font weight 100-900. Absent = the section's built-in weight. */
  weight?: number;
  /** Text colour. Absent = the card's global text_color. */
  color?: string;
  /** Text case. Absent = the section's built-in casing. */
  transform?: 'uppercase' | 'capitalize' | 'none';
  /** Letter-spacing in em. Absent = the section's built-in tracking. */
  tracking?: number;
}

/** QR card typography, shared across all four templates: each template applies
 *  these on top of its own width-derived base sizes, so one config stays
 *  balanced on both the 90mm round sticker and the 178mm poster. */
export interface QrCardTypography {
  sections?: Partial<Record<QrSectionKey, QrSectionStyle>>;
  /** Fonts this restaurant added beyond the curated list (same shape as the website builder's). */
  extraFonts?: ExtraFont[];
}

export interface QrCardConfig {
  id: number;
  restaurant_id: number;
  template: QrCardTemplate;
  background_color: string;
  text_color: string;
  brand_mode: QrCardBrandMode;
  /** Background photo for the round template. Empty for other templates. */
  hero_image_url?: string;
  /** Photo box left edge, % of sticker width. Default 0. */
  hero_x?: number;
  /** Photo box top edge, % of sticker height. Default 50 (anchored at vertical midpoint). */
  hero_y?: number;
  /** Photo box width, % of sticker width. Default 100 (full width). */
  hero_width?: number;
  /** Photo box height, % of sticker height. Default 50 (bottom half). */
  hero_height?: number;
  /** Locale code (en/he/fr) → text content. */
  texts: Partial<Record<QrCardLocale, QrCardTexts>>;
  /** Per-section text styling. Absent = every section uses its template default. */
  typography?: QrCardTypography | null;
  created_at?: string;
  updated_at?: string;
}

export async function getQrCardConfig(restaurantId: number): Promise<QrCardConfig> {
  const data = await apiFetch<{ qr_card_config: QrCardConfig }>(
    `/api/v1/restaurants/${restaurantId}/qr-card-config`, restaurantId
  );
  return data.qr_card_config;
}

export async function updateQrCardConfig(
  restaurantId: number, input: Partial<QrCardConfig>
): Promise<QrCardConfig> {
  const data = await apiFetch<{ qr_card_config: QrCardConfig }>(
    `/api/v1/restaurants/${restaurantId}/qr-card-config`, restaurantId,
    { method: 'PUT', body: JSON.stringify(input) }
  );
  return data.qr_card_config;
}


// ─── Rotation Schedule ────────────────────────────────────────────────────────

export interface RotationSchedule {
  id: number;
  restaurant_id: number;
  rotation_group: string;
  menu_item_id: number;
  week_start: string;
  created_at: string;
}

export async function getRotationSchedules(restaurantId: number, weeks = 4): Promise<RotationSchedule[]> {
  const data = await apiFetch<{ schedules: RotationSchedule[] }>(
    `/api/v1/menus/rotation-schedules?weeks=${weeks}`, restaurantId
  );
  return data.schedules;
}

export async function setRotationSchedule(
  restaurantId: number,
  input: { rotation_group: string; menu_item_id: number; week_start: string }
): Promise<RotationSchedule> {
  const data = await apiFetch<{ schedule: RotationSchedule }>(
    `/api/v1/menus/rotation-schedules`, restaurantId,
    { method: 'PUT', body: JSON.stringify(input) }
  );
  return data.schedule;
}

export async function deleteRotationSchedule(restaurantId: number, id: number): Promise<void> {
  await apiFetch<void>(`/api/v1/menus/rotation-schedules/${id}`, restaurantId, { method: 'DELETE' });
}

export async function renameRotationGroup(restaurantId: number, old_name: string, new_name: string): Promise<void> {
  await apiFetch<void>(`/api/v1/menus/rotation-groups/rename`, restaurantId, {
    method: 'PUT',
    body: JSON.stringify({ old_name, new_name }),
  });
}

export async function deleteRotationGroup(restaurantId: number, name: string): Promise<void> {
  await apiFetch<void>(`/api/v1/menus/rotation-groups/${encodeURIComponent(name)}`, restaurantId, {
    method: 'DELETE',
  });
}

// ─── Opening Hours ────────────────────────────────────────────────────────────

export interface DayHours {
  open: string;
  close: string;
  closed: boolean;
}

export type WeeklyHours = {
  monday: DayHours;
  tuesday: DayHours;
  wednesday: DayHours;
  thursday: DayHours;
  friday: DayHours;
  saturday: DayHours;
  sunday: DayHours;
};

export interface OpeningHoursConfig {
  dine_in?: WeeklyHours;
  pickup?: WeeklyHours;
  delivery?: WeeklyHours;
}

// ─── Recipe Steps (Cooking Instructions) ─────────────────────────────────────

export interface RecipeStep {
  id: number;
  menu_item_id: number;
  step_number: number;
  instruction: string;
  image_url: string;
  duration_mins: number;
  created_at: string;
  updated_at: string;
}

export interface RecipeStepInput {
  step_number: number;
  instruction: string;
  image_url?: string;
  duration_mins?: number;
}

export interface RecipeCardItem {
  id: number;
  name: string;
  category_name: string;
  image_url: string;
  price: number;
  prep_time_mins: number;
  has_steps: boolean;
  step_count: number;
  has_ingredients: boolean;
  ingredient_count: number;
}

export interface RecipeDetail {
  item: MenuItem;
  ingredients: MenuItemIngredient[];
  steps: RecipeStep[];
  category_name: string;
}

export async function listRecipeItems(restaurantId: number): Promise<RecipeCardItem[]> {
  const res = await apiFetch<{ items: RecipeCardItem[] }>('/api/v1/recipes/items', restaurantId);
  return res.items;
}

export async function getRecipeDetail(restaurantId: number, menuItemId: number): Promise<RecipeDetail> {
  return apiFetch<RecipeDetail>(`/api/v1/recipes/items/${menuItemId}`, restaurantId);
}

export async function getRecipeSteps(restaurantId: number, menuItemId: number): Promise<RecipeStep[]> {
  const res = await apiFetch<{ steps: RecipeStep[] }>(`/api/v1/recipes/items/${menuItemId}/steps`, restaurantId);
  return res.steps;
}

export async function setRecipeSteps(restaurantId: number, menuItemId: number, steps: RecipeStepInput[]): Promise<RecipeStep[]> {
  const res = await apiFetch<{ steps: RecipeStep[] }>(`/api/v1/recipes/items/${menuItemId}/steps`, restaurantId, {
    method: 'PUT',
    body: JSON.stringify({ steps }),
  });
  return res.steps;
}

export async function updateRecipeMeta(restaurantId: number, menuItemId: number, meta: { prep_time_mins: number; recipe_notes: string }): Promise<void> {
  await apiFetch<{ ok: boolean }>(`/api/v1/recipes/items/${menuItemId}/meta`, restaurantId, {
    method: 'PUT',
    body: JSON.stringify(meta),
  });
}

export async function uploadRecipeStepImage(restaurantId: number, menuItemId: number, stepId: number, file: File): Promise<string> {
  const token = getToken();
  const formData = new FormData();
  formData.append('image', file);
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/recipes/items/${menuItemId}/steps/${stepId}/image`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Restaurant-ID': String(restaurantId),
    },
    body: formData,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || body.message || `Upload failed (${res.status})`);
  }
  const data = await res.json();
  return data.image_url;
}

// ─── Prep Recipe Steps (Cooking Instructions for Préparations) ────────────────
// Mirrors the menu-item recipe step API, scoped under /prep/items/:id.

export interface PrepRecipeStep {
  id: number;
  prep_item_id: number;
  step_number: number;
  instruction: string;
  image_url: string;
  duration_mins: number;
  created_at: string;
  updated_at: string;
}

export interface PrepRecipeStepInput {
  step_number: number;
  instruction: string;
  image_url?: string;
  duration_mins?: number;
}

export async function getPrepRecipeSteps(restaurantId: number, prepItemId: number): Promise<PrepRecipeStep[]> {
  const res = await apiFetch<{ steps: PrepRecipeStep[] }>(`/api/v1/prep/items/${prepItemId}/steps`, restaurantId);
  return res.steps;
}

export async function setPrepRecipeSteps(restaurantId: number, prepItemId: number, steps: PrepRecipeStepInput[]): Promise<PrepRecipeStep[]> {
  const res = await apiFetch<{ steps: PrepRecipeStep[] }>(`/api/v1/prep/items/${prepItemId}/steps`, restaurantId, {
    method: 'PUT',
    body: JSON.stringify({ steps }),
  });
  return res.steps;
}

export async function updatePrepRecipeMeta(restaurantId: number, prepItemId: number, meta: { prep_time_mins: number; notes: string }): Promise<void> {
  await apiFetch<{ ok: boolean }>(`/api/v1/prep/items/${prepItemId}/recipe-meta`, restaurantId, {
    method: 'PUT',
    body: JSON.stringify(meta),
  });
}

export async function uploadPrepStepImage(restaurantId: number, prepItemId: number, stepId: number, file: File): Promise<string> {
  const token = getToken();
  const formData = new FormData();
  formData.append('image', file);
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/prep/items/${prepItemId}/steps/${stepId}/image`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Restaurant-ID': String(restaurantId),
    },
    body: formData,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || body.message || `Upload failed (${res.status})`);
  }
  const data = await res.json();
  return data.image_url;
}

// ─── Supplies (Grouped Receive History) ──────────────────────────────────────

export interface SupplySummary {
  batch_id: string;
  supplier_name: string;
  item_count: number;
  total_cost: number;
  created_at: string;
  created_by_id: number;
  document_url?: string;
  document_type?: string;
}

export async function listSupplies(restaurantId: number, supplier?: string): Promise<SupplySummary[]> {
  const params = new URLSearchParams();
  if (supplier) params.set('supplier', supplier);
  const qs = params.toString();
  const res = await apiFetch<{ supplies: SupplySummary[] }>(`/api/v1/stock/supplies${qs ? '?' + qs : ''}`, restaurantId);
  return res.supplies;
}

export async function getSupplyDetail(restaurantId: number, batchId: string): Promise<StockTransaction[]> {
  const res = await apiFetch<{ transactions: StockTransaction[] }>(`/api/v1/stock/supplies/${encodeURIComponent(batchId)}`, restaurantId);
  return res.transactions;
}

// ─── Daily Food Cost Reports ──────────────────────────────────────────────────

export interface DailyFoodCostReport {
  historical_only?: boolean;
  data_operation_id?: string;
  id: number;
  restaurant_id: number;
  report_date: string;
  status: 'open' | 'closed' | 'reviewed';
  sales_source: string;
  total_theoretical_cost: number;
  total_actual_cost: number;
  total_sales_revenue: number;
  total_waste_value: number;
  total_variance_value: number;
  food_cost_percent: number;
  went_well: string;
  went_wrong: string;
  to_improve: string;
  closed_by_id: number | null;
  closed_at: string | null;
  created_by_id: number;
  created_at: string;
  updated_at: string;
  items?: DailyFoodCostItem[];
  sales?: DailySalesEntry[];
}

export interface DailyFoodCostItem {
  id: number;
  report_id: number;
  stock_item_id: number | null;
  prep_item_id: number | null;
  item_name: string;
  unit: string;
  cost_per_unit: number;
  opening_stock: number;
  closing_stock: number;
  closing_stock_counted: boolean;
  received_qty: number;
  waste_qty: number;
  actual_usage: number;
  theoretical_usage: number;
  variance: number;
  variance_percent: number;
  variance_cost: number;
  stock_item?: StockItem;
}

export interface KitchenStockSummary {
  stock_item_id: number;
  name: string;
  unit: string;
  opening_qty: number;
  received_qty: number;
  production_usage: number;
  order_usage: number;
  pending_usage: number;
  waste_qty: number;
  adjustment_qty: number;
  recorded_remaining: number;
  expected_remaining: number;
  counted_remaining: number | null;
  unexplained_qty: number | null;
  recipes: { name: string; produced_qty: number; prep_unit: string; quantity_per_unit: number }[];
}

export interface KitchenPrepSummary {
  prep_item_id: number;
  name: string;
  unit: string;
  target_qty: number | null;
  produced_qty: number;
  waste_qty: number;
  remaining_qty: number;
}

export interface KitchenSummary {
  stocks: KitchenStockSummary[];
  preparations: KitchenPrepSummary[];
  unmapped_sales: number;
}

/** Loads a day's complete movement-based review, distinct from physical counts. */
export async function getKitchenSummary(restaurantId: number, reportId: number): Promise<KitchenSummary> {
  const res = await apiFetch<{ summary: KitchenSummary }>(`/api/v1/stock/daily-reports/${reportId}/kitchen-summary`, restaurantId);
  return res.summary;
}

/** Saves a chef-confirmed production objective for one preparation and day. */
export async function setProductionTarget(restaurantId: number, reportId: number, prepItemId: number, quantity: number): Promise<void> {
  await apiFetch(`/api/v1/stock/daily-reports/${reportId}/production-target`, restaurantId, {
    method: 'PUT', body: JSON.stringify({ prep_item_id: prepItemId, quantity }),
  });
}

export interface DailySalesEntry {
  id: number;
  report_id: number;
  menu_item_id: number | null;
  menu_item_name: string;
  source_name: string;
  source_name_key: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  source: 'manual' | 'pos' | 'aviv';
}

export interface AvivSalesImportRow {
  source_name_key: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  suggested_menu_item_id?: number;
  match_type: 'saved' | 'exact_name' | 'unmatched';
}

export interface AvivSalesImportPreview {
  provider: 'aviv';
  report_from: string;
  report_to: string;
  report_date: string;
  date_mismatch: boolean;
  total_quantity: number;
  total_revenue: number;
  matched_count: number;
  unmatched_count: number;
  rows: AvivSalesImportRow[];
}

export interface IngredientBreakdown {
  stock_item_id: number;
  item_name: string;
  unit: string;
  contributions: IngredientContribution[];
}

type IngredientBreakdownResponse = Omit<IngredientBreakdown, 'contributions'> & {
  contributions?: IngredientContribution[] | null;
};

/** Convert legacy nullable contribution payloads to the stable array contract used by the UI. */
export function normalizeIngredientBreakdown(breakdown: IngredientBreakdownResponse): IngredientBreakdown {
  return {
    ...breakdown,
    contributions: breakdown.contributions ?? [],
  };
}

export interface IngredientContribution {
  menu_item_id: number;
  menu_item_name: string;
  menu_item_price: number;
  qty_sold: number;
  recipe_qty: number;
  recipe_unit: string;
  total_usage: number;
  total_usage_converted: number;
}

export interface FoodCostSummary {
  period: string;
  from: string;
  to: string;
  total_revenue: number;
  total_actual_cost: number;
  total_variance: number;
  avg_food_cost_percent: number;
  daily_breakdown: DailySummaryRow[];
  top_variance_items: TopVarianceItem[];
}

export interface DailySummaryRow {
  date: string;
  revenue: number;
  actual_cost: number;
  theoretical_cost: number;
  variance: number;
  food_cost_percent: number;
  status: string;
}

export interface TopVarianceItem {
  stock_item_id: number;
  item_name: string;
  unit: string;
  total_variance: number;
  variance_cost: number;
}

export async function getTodayFoodCostReport(restaurantId: number): Promise<DailyFoodCostReport> {
  const res = await apiFetch<{ report: DailyFoodCostReport }>('/api/v1/stock/daily-reports/today', restaurantId);
  return res.report;
}

export async function createFoodCostReport(restaurantId: number, reportDate: string, salesSource?: string): Promise<DailyFoodCostReport> {
  const res = await apiFetch<{ report: DailyFoodCostReport }>('/api/v1/stock/daily-reports', restaurantId, {
    method: 'POST',
    body: JSON.stringify({ report_date: reportDate, sales_source: salesSource || 'manual' }),
  });
  return res.report;
}

export async function listFoodCostReports(restaurantId: number, from?: string, to?: string): Promise<DailyFoodCostReport[]> {
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const qs = params.toString();
  const res = await apiFetch<{ reports: DailyFoodCostReport[] }>(`/api/v1/stock/daily-reports${qs ? '?' + qs : ''}`, restaurantId);
  return res.reports;
}

export async function getFoodCostReport(restaurantId: number, id: number): Promise<DailyFoodCostReport> {
  const res = await apiFetch<{ report: DailyFoodCostReport }>(`/api/v1/stock/daily-reports/${id}`, restaurantId);
  return res.report;
}

export async function upsertSalesEntries(restaurantId: number, reportId: number, entries: { menu_item_id: number; quantity: number }[]): Promise<void> {
  await apiFetch<{ ok: boolean }>(`/api/v1/stock/daily-reports/${reportId}/sales`, restaurantId, {
    method: 'POST',
    body: JSON.stringify({ entries }),
  });
}

async function avivSalesImportRequest<T>(
  restaurantId: number,
  reportId: number,
  suffix: string,
  formData: FormData,
): Promise<T> {
  const token = getToken();
  const res = await portalRequest(API_URL, `${API_URL}/api/v1/stock/daily-reports/${reportId}/sales/import/aviv${suffix}`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Restaurant-ID': String(restaurantId),
    },
    body: formData,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(body.error || body.message || `Import failed (${res.status})`, res.status, body.details);
  }
  return res.json();
}

export async function previewAvivSalesImport(
  restaurantId: number,
  reportId: number,
  file: File,
): Promise<AvivSalesImportPreview> {
  const formData = new FormData();
  formData.append('file', file);
  const res = await avivSalesImportRequest<{ preview: AvivSalesImportPreview }>(restaurantId, reportId, '/preview', formData);
  return res.preview;
}

export async function importAvivSales(
  restaurantId: number,
  reportId: number,
  file: File,
  mappings: { source_name_key: string; menu_item_id: number | null }[],
  allowDateMismatch: boolean,
): Promise<DailyFoodCostReport> {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('mappings', JSON.stringify(mappings));
  formData.append('allow_date_mismatch', String(allowDateMismatch));
  const res = await avivSalesImportRequest<{ report: DailyFoodCostReport }>(restaurantId, reportId, '', formData);
  return res.report;
}

export async function syncFoodyPOSSales(restaurantId: number, reportId: number): Promise<DailyFoodCostReport> {
  const res = await apiFetch<{ report: DailyFoodCostReport }>(
    `/api/v1/stock/daily-reports/${reportId}/sales/import/foody`,
    restaurantId,
    { method: 'POST' },
  );
  return res.report;
}

export async function updateClosingStock(restaurantId: number, reportId: number, items: { stock_item_id?: number; prep_item_id?: number; quantity: number }[]): Promise<void> {
  await apiFetch<{ ok: boolean }>(`/api/v1/stock/daily-reports/${reportId}/closing-stock`, restaurantId, {
    method: 'PUT',
    body: JSON.stringify({ items }),
  });
}

export async function computeFoodCostReport(restaurantId: number, reportId: number): Promise<DailyFoodCostReport> {
  const res = await apiFetch<{ report: DailyFoodCostReport }>(`/api/v1/stock/daily-reports/${reportId}/compute`, restaurantId, {
    method: 'POST',
  });
  return res.report;
}

export async function updateRetrospective(restaurantId: number, reportId: number, input: { went_well: string; went_wrong: string; to_improve: string }): Promise<void> {
  await apiFetch<{ ok: boolean }>(`/api/v1/stock/daily-reports/${reportId}/retrospective`, restaurantId, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export async function closeFoodCostReport(restaurantId: number, reportId: number): Promise<void> {
  await apiFetch<{ ok: boolean }>(`/api/v1/stock/daily-reports/${reportId}/close`, restaurantId, {
    method: 'POST',
  });
}

export async function reopenFoodCostReport(restaurantId: number, reportId: number): Promise<void> {
  await apiFetch<{ ok: boolean }>(`/api/v1/stock/daily-reports/${reportId}/reopen`, restaurantId, {
    method: 'POST',
  });
}

export async function getFoodCostBreakdown(restaurantId: number, reportId: number, stockItemId: number): Promise<IngredientBreakdown> {
  const res = await apiFetch<{ breakdown: IngredientBreakdownResponse }>(`/api/v1/stock/daily-reports/${reportId}/breakdown?stock_item_id=${stockItemId}`, restaurantId);
  return normalizeIngredientBreakdown(res.breakdown);
}

export async function getFoodCostSummary(restaurantId: number, period: string = 'week'): Promise<FoodCostSummary> {
  const res = await apiFetch<{ summary: FoodCostSummary }>(`/api/v1/stock/food-cost-summary?period=${period}`, restaurantId);
  return res.summary;
}

export async function deleteSalesEntries(restaurantId: number, reportId: number, ids: number[]): Promise<void> {
  await apiFetch<{ ok: boolean }>(`/api/v1/stock/daily-reports/${reportId}/sales`, restaurantId, {
    method: 'DELETE',
    body: JSON.stringify({ ids }),
  });
}

export async function deleteCostItems(restaurantId: number, reportId: number, ids: number[]): Promise<void> {
  await apiFetch<{ ok: boolean }>(`/api/v1/stock/daily-reports/${reportId}/items`, restaurantId, {
    method: 'DELETE',
    body: JSON.stringify({ ids }),
  });
}

export async function deleteStockTransaction(restaurantId: number, txId: number): Promise<void> {
  await apiFetch<{ ok: boolean }>(`/api/v1/stock/transactions/${txId}`, restaurantId, {
    method: 'DELETE',
  });
}

export async function deleteStockTransactions(restaurantId: number, ids: number[]): Promise<void> {
  await apiFetch<{ ok: boolean }>('/api/v1/stock/transactions', restaurantId, {
    method: 'DELETE',
    body: JSON.stringify({ ids }),
  });
}

// ─── Global Search ──────────────────────────────────────────────────────────

export type SearchGroupType = 'item' | 'order' | 'customer' | 'stock';

export interface SearchResult {
  id: string;
  title: string;
  subtitle: string;
  url: string;
  image?: string;
}

export interface SearchGroup {
  type: SearchGroupType;
  label: string;
  items: SearchResult[];
}

export interface SearchResponse {
  query: string;
  groups: SearchGroup[];
}

/**
 * Global search across Articles, Commandes, Clients, Stock for a restaurant.
 * Server returns empty groups for queries shorter than 2 chars; clients should
 * skip the call in that case to avoid round trips.
 */
export async function searchGlobal(
  restaurantId: number,
  q: string,
  signal?: AbortSignal,
): Promise<SearchResponse> {
  const token = getToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    'X-Restaurant-ID': String(restaurantId),
  };
  const url = `${API_URL}/api/v1/restaurants/${restaurantId}/search?q=${encodeURIComponent(q)}&limit=5`;
  const res = await portalRequest(API_URL, url, { headers, signal });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || body.message || `Search failed (${res.status})`);
  }
  return res.json();
}

// ─── CSV Import (stock + library items) ──────────────────────────────────────

export type CsvImportCategoryInput = {
  name: string;
  items: string[];
};

export type CsvImportLibraryItemInput = {
  name: string;
  price?: number;
  image_url?: string;
};

export type CsvImportLibraryCategoryInput = {
  name: string;
  items: CsvImportLibraryItemInput[];
};

export type CsvImportStockInput = {
  default_unit?: StockUnit;
  categories: CsvImportCategoryInput[];
};

export type CsvImportLibraryInput = {
  categories: CsvImportLibraryCategoryInput[];
  /** Optional localized name for the automatically created carte. */
  carte_name?: string;
};

export type CsvImportSkipped = {
  name: string;
  category: string;
  reason: string;
};

export type CsvImportStockCreated = {
  id: number;
  name: string;
  category: string;
};

export type CsvImportStockResult = {
  created: CsvImportStockCreated[];
  skipped: CsvImportSkipped[];
};

export type CsvImportLibraryCreated = {
  id: number;
  name: string;
  category_id: number;
  price: number;
  image_url?: string;
};

export type CsvImportImageFailure = {
  item_id: number;
  name: string;
  source_url: string;
  reason: string;
};

export type CsvImportLibraryCategory = {
  id: number;
  name: string;
};

export type CsvImportLibraryResult = {
  created: CsvImportLibraryCreated[];
  skipped: CsvImportSkipped[];
  categories_created: CsvImportLibraryCategory[];
  image_failures: CsvImportImageFailure[];
  /** Created carte whose groups mirror the imported CSV categories. */
  carte_id?: number;
};

export async function importStockCsv(
  restaurantId: number, payload: CsvImportStockInput
): Promise<CsvImportStockResult> {
  return apiFetch<CsvImportStockResult>(
    `/api/v1/stock/import/csv?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(payload) }
  );
}

export async function importMenuItemsCsv(
  restaurantId: number, payload: CsvImportLibraryInput
): Promise<CsvImportLibraryResult> {
  return apiFetch<CsvImportLibraryResult>(
    `/api/v1/menu/import/csv?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(payload) }
  );
}

// ─── Recipe Lab ───────────────────────────────────────────────────────────────

/** Generate one or more recipe drafts by dish name or existing menu item IDs. */
export async function labGenerateDrafts(
  restaurantId: number,
  body: { dish_names?: string[]; menu_item_ids?: string[]; locale?: string; brief?: RecipeBrief }
): Promise<{ drafts: Draft[] }> {
  return apiFetch<{ drafts: Draft[] }>(
    `/api/v1/lab/drafts/generate?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(body) }
  );
}

/** Open an existing menu item as a ready manual recipe draft. No AI is called. */
export async function labCreateManualDraft(
  restaurantId: number,
  body: { menu_item_id: number; locale?: string },
): Promise<Draft> {
  return apiFetch<Draft>(
    `/api/v1/lab/drafts/manual?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(body) },
  );
}

/** Parse chef-authored text against the restaurant library without calling AI. */
export async function labImportManualRecipeText(
  restaurantId: number,
  id: number,
  body: { text: string; locale?: string },
): Promise<ManualRecipeImportResult> {
  return apiFetch<ManualRecipeImportResult>(
    `/api/v1/lab/drafts/${id}/import-text?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(body) },
  );
}

/** Recalculate all unit conversions, costs, margins and guidance without saving. */
export async function labSimulateDraft(
  restaurantId: number,
  id: number,
  payload: DraftPayload,
): Promise<DraftPayload> {
  return apiFetch<DraftPayload>(
    `/api/v1/lab/drafts/${id}/simulate?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(payload) },
  );
}

export async function labGenerateImage(
  restaurantId: number,
  id: number,
  body: { kind: 'commercial' | 'plating'; style: string; angle: string; additional_notes?: string },
): Promise<DraftImageResult> {
  return apiFetch<DraftImageResult>(
    `/api/v1/lab/drafts/${id}/images/generate?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(body) },
  );
}

export async function labConfirmImage(
  restaurantId: number,
  id: number,
  body: { generation_id: number; image_b64: string },
): Promise<{ image_url: string; recipe_revision: number }> {
  return apiFetch(
    `/api/v1/lab/drafts/${id}/images/confirm?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(body) },
  );
}

export async function labListRecipeVersions(restaurantId: number, menuItemId: number): Promise<RecipeVersion[]> {
  const res = await apiFetch<{ versions: RecipeVersion[] }>(
    `/api/v1/lab/menu-items/${menuItemId}/versions?restaurant_id=${restaurantId}`, restaurantId,
  );
  return res.versions ?? [];
}

export async function labRestoreRecipeVersion(
  restaurantId: number,
  menuItemId: number,
  versionId: number,
): Promise<DraftPayload> {
  return apiFetch<DraftPayload>(
    `/api/v1/lab/menu-items/${menuItemId}/versions/${versionId}/restore?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'POST' },
  );
}

/** List recipe drafts, optionally filtered by status. */
export async function labListDrafts(
  restaurantId: number,
  params?: { status?: DraftStatus[] }
): Promise<Draft[]> {
  const qs = new URLSearchParams({ restaurant_id: String(restaurantId) });
  if (params?.status?.length) {
    qs.set('status', params.status.join(','));
  }
  return apiFetch<Draft[]>(`/api/v1/lab/drafts?${qs.toString()}`, restaurantId);
}

/** Fetch a single recipe draft by ID. */
export async function labGetDraft(
  restaurantId: number,
  id: number
): Promise<Draft> {
  return apiFetch<Draft>(
    `/api/v1/lab/drafts/${id}?restaurant_id=${restaurantId}`, restaurantId
  );
}

/** Save an edited draft and return server-canonical costs and guidance. */
export async function labPatchDraft(
  restaurantId: number,
  id: number,
  payload: DraftPayload
): Promise<DraftPayload> {
  return apiFetch<DraftPayload>(
    `/api/v1/lab/drafts/${id}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PATCH', body: JSON.stringify(payload) }
  );
}

/** Send a chat message to refine a draft; returns the assistant reply and diff patches. */
export async function labRefineDraft(
  restaurantId: number,
  id: number,
  userMessage: string
): Promise<{ assistant_message: string; patches: LabChatPatch[] }> {
  return apiFetch<{ assistant_message: string; patches: LabChatPatch[] }>(
    `/api/v1/lab/drafts/${id}/refine?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify({ user_message: userMessage }) }
  );
}

/** Commit a draft: create/link stock & prep items and create the menu item. */
export async function labCommitDraft(
  restaurantId: number,
  id: number,
  payload: DraftPayload
): Promise<CommitResult> {
  return apiFetch<CommitResult>(
    `/api/v1/lab/drafts/${id}/commit?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(payload) }
  );
}

/** Discard a draft. Returns 204. */
export async function labDiscardDraft(
  restaurantId: number,
  id: number
): Promise<void> {
  await apiFetch<void>(
    `/api/v1/lab/drafts/${id}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'DELETE' }
  );
}

/** Get the restaurant's food cost target fraction (0–1). */
export async function getFoodCostTarget(
  restaurantId: number
): Promise<{ food_cost_target_pct: number }> {
  return apiFetch<{ food_cost_target_pct: number }>(
    `/api/v1/restaurants/settings/food-cost-target?restaurant_id=${restaurantId}`, restaurantId
  );
}

/** Set the restaurant's food cost target fraction (0–1). */
export async function setFoodCostTarget(
  restaurantId: number,
  pct: number
): Promise<{ food_cost_target_pct: number }> {
  return apiFetch<{ food_cost_target_pct: number }>(
    `/api/v1/restaurants/settings/food-cost-target?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify({ food_cost_target_pct: pct }) }
  );
}

// ─── Recipe-aware Availability ──────────────────────────────────────────────

export type AvailabilityOverride = 'auto' | 'force_available' | 'force_sold_out';
export type AvailabilityState = 'available' | 'low' | 'sold_out' | 'hidden';
export type ImmediateSaleMode = '' | 'surplus' | 'standalone';
export type OutOfStockBehavior = 'sold_out' | 'hide';

/** A reusable availability rule in the restaurant's rule library. */
export interface AvailabilityRule {
  id: number;
  restaurant_id: number;
  name: string;
  track: boolean;
  low_stock_threshold: number;
  out_of_stock_behavior: OutOfStockBehavior;
  show_count: boolean;
  is_default: boolean;
  sort_order: number;
}

export type AvailabilityRuleInput = Omit<AvailabilityRule, 'id' | 'restaurant_id'>;

/** Live availability of one dish, for the per-dish editor panel. */
export interface AvailabilityPreviewIngredient {
  name: string;
  kind: 'stock' | 'preparation';
  required_per_sale: number;
  required_unit: string;
  available: number;
  available_unit: string;
  capacity: number;
  limiting: boolean;
}

export interface AvailabilityPreview {
  buildable: number;
  unlimited: boolean;
  bottleneck: string;
  state: AvailabilityState;
  count: number | null;
  basis: 'recipe' | 'predefined_stock' | 'unlimited';
  ingredients?: AvailabilityPreviewIngredient[];
}

/** List the rule library (seeds starter rules on first access). */
export async function listAvailabilityRules(restaurantId: number): Promise<AvailabilityRule[]> {
  const data = await apiFetch<{ rules: AvailabilityRule[] }>(`/api/v1/availability/rules`, restaurantId);
  return data.rules ?? [];
}

export async function createAvailabilityRule(restaurantId: number, input: AvailabilityRuleInput): Promise<AvailabilityRule> {
  const data = await apiFetch<{ rule: AvailabilityRule }>(`/api/v1/availability/rules`, restaurantId, {
    method: 'POST', body: JSON.stringify(input),
  });
  return data.rule;
}

export async function updateAvailabilityRule(restaurantId: number, id: number, input: AvailabilityRuleInput): Promise<AvailabilityRule> {
  const data = await apiFetch<{ rule: AvailabilityRule }>(`/api/v1/availability/rules/${id}`, restaurantId, {
    method: 'PUT', body: JSON.stringify(input),
  });
  return data.rule;
}

export async function deleteAvailabilityRule(restaurantId: number, id: number): Promise<void> {
  await apiFetch(`/api/v1/availability/rules/${id}`, restaurantId, { method: 'DELETE' });
}

/** Live buildable count + bottleneck + resolved state for a single dish. */
export async function previewItemAvailability(restaurantId: number, itemId: number, seriesKey = ''): Promise<AvailabilityPreview> {
  return apiFetch<AvailabilityPreview>(`/api/v1/availability/items/${itemId}/preview${seriesKey ? `?serie_date=${encodeURIComponent(seriesKey)}` : ''}`, restaurantId);
}

// ─── WhatsApp Embedded Signup (ISV / Tech Provider) ────────────────────────────

export interface WhatsAppSender {
  id: number;
  restaurant_id: number;
  waba_id: string;
  phone_number_id: string;
  sender_sid: string;
  sender_number: string;
  display_name: string;
  status: string; // CREATING | ONLINE | OFFLINE | PENDING_VERIFICATION | ...
  connection_mode?: 'foody' | 'personal';
  status_refresh_failed?: boolean;
  twilio_account_sid?: string;
  twilio_api_key_sid?: string;
  content_sid_order_confirmed?: string | null;
  content_sid_scheduled_confirmed?: string | null;
  content_sid_order_ready?: string | null;
  content_sid_receipt?: string | null;
  content_sid_delivery_eta?: string | null;
  content_sid_order_recap?: string | null;
  content_sid_delivery_reminder?: string | null;
}

/** Write-only credentials and notification templates for a restaurant-owned Twilio account. */
export interface PersonalWhatsAppInput {
  account_sid: string;
  api_key_sid: string;
  secret: string;
  sender_sid: string;
  waba_id: string;
  phone_number_id: string;
  phone_number: string;
  content_sid_order_confirmed: string;
  content_sid_scheduled_confirmed: string;
  content_sid_order_ready: string;
  content_sid_receipt: string;
  content_sid_delivery_eta: string;
  content_sid_order_recap: string;
  content_sid_delivery_reminder: string;
}

/** Verifies an existing personal sender and saves encrypted credentials without sending a message. */
export async function connectPersonalWhatsApp(restaurantId: number, input: PersonalWhatsAppInput): Promise<WhatsAppSender> {
  return apiFetch<WhatsAppSender>(`/api/v1/restaurants/${restaurantId}/whatsapp/personal`, restaurantId, {
    method: 'PUT', body: JSON.stringify(input),
  });
}

/** Returns the restaurant's connected WhatsApp sender (with live-refreshed status), or null. */
export async function getWhatsAppSender(restaurantId: number): Promise<WhatsAppSender | null> {
  const res = await apiFetch<{ sender: WhatsAppSender | null }>(
    `/api/v1/restaurants/${restaurantId}/whatsapp/sender`,
    restaurantId,
  );
  return res.sender;
}

/** Registers the restaurant's WhatsApp sender after Embedded Signup completes. */
export async function connectWhatsApp(
  restaurantId: number,
  input: { waba_id: string; phone_number_id: string; phone_number: string; display_name: string },
): Promise<WhatsAppSender> {
  return apiFetch<WhatsAppSender>(
    `/api/v1/restaurants/${restaurantId}/whatsapp/connect`,
    restaurantId,
    { method: 'POST', body: JSON.stringify(input) },
  );
}

/** Disconnects the restaurant's WhatsApp sender (deletes the local record). */
export async function disconnectWhatsApp(restaurantId: number): Promise<void> {
  return apiFetch<void>(
    `/api/v1/restaurants/${restaurantId}/whatsapp/sender`,
    restaurantId,
    { method: 'DELETE' },
  );
}

/** Direct Meta coexistence pilot. Credentials remain exclusively on the API. */
export interface MetaWhatsAppConnection {
 message_attachments?: Partial<Record<MetaTemplateKind,WhatsAppAttachment>>;
  waba_id: string;
  phone_number_id: string;
  phone_number: string;
  status: 'onboarding' | 'syncing' | 'ready' | 'action_required' | 'reconnect_required';
  subscribed: boolean;
  contacts_sync: string;
  history_sync: string;
  history_progress: number;
  last_error: string;
  token_expires_at: string | null;
  notifications_enabled?: boolean;
  order_recap_name?: string;
  order_recap_language?: string;
  delivery_reminder_name?: string;
  delivery_reminder_language?: string;
  order_status_name?: string;
  order_status_language?: string;
  receipt_name?: string;
  receipt_language?: string;
  satisfaction_name?: string;
  satisfaction_language?: string;
  satisfaction_mode?: MetaSatisfactionSettings['mode'];
  satisfaction_delay_hours?: number;
  satisfaction_sunday_time?: string;
  satisfaction_since?: string | null;
}
export interface MetaWhatsAppStatus {
  configured: boolean;
  app_id: string;
  config_id: string;
  graph_version: string;
  notifications_active: boolean;
  outbound_enabled?: boolean;
  connection: MetaWhatsAppConnection | null;
}
/** Read the active restaurant's pilot status and public SDK configuration. */
export function getMetaWhatsAppStatus(restaurantId: number): Promise<MetaWhatsAppStatus> {
  return apiFetch(`/api/v1/restaurants/${restaurantId}/whatsapp/meta`, restaurantId);
}
/** Prepare a short-lived attempt for the owner-confirmed existing Business App number. */
export function beginMetaWhatsAppSignup(restaurantId: number, phone: string): Promise<{ state: string; expires_at: string }> {
  return apiFetch(`/api/v1/restaurants/${restaurantId}/whatsapp/meta/signup`, restaurantId, { method: 'POST', body: JSON.stringify({ phone_number: phone }) });
}
/** Exchange a code server-side and verify the selected number before requesting synchronization. */
export function completeMetaWhatsAppSignup(restaurantId: number, input: { state: string; code: string; waba_id?: string; phone_number_id?: string }): Promise<MetaWhatsAppStatus> {
  return apiFetch(`/api/v1/restaurants/${restaurantId}/whatsapp/meta/connect`, restaurantId, { method: 'POST', body: JSON.stringify(input) });
}
/** Resume persisted setup without replaying an uncertain one-shot synchronization. */
export function resumeMetaWhatsAppSignup(restaurantId: number): Promise<MetaWhatsAppStatus> {
  return apiFetch(`/api/v1/restaurants/${restaurantId}/whatsapp/meta/resume`, restaurantId, { method: 'POST' });
}

export type MetaTemplateKind = 'order_recap' | 'delivery_reminder' | 'order_status' | 'receipt' | 'satisfaction';
export interface WhatsAppAttachment { source: '' | 'none' | 'fixed' | 'receipt' | 'meta'; asset_id: string }
export interface MetaTemplateRef { name: string; language: string; attachment?: WhatsAppAttachment }
export interface MetaWhatsAppTemplate extends MetaTemplateRef {
  id: string; status: string; category: string; parameter_format?: string; image_available?: boolean;
  components: { type: string; text?: string; format?: string }[];
}
/** Lists the restaurant's native Meta templates, including pending and rejected entries. */
export function getMetaWhatsAppTemplates(restaurantId: number): Promise<{ templates: MetaWhatsAppTemplate[] }> {
  return apiFetch(`/api/v1/restaurants/${restaurantId}/whatsapp/meta/templates`, restaurantId);
}
/** Submits the staff-reviewed Utility template; the API supplies synthetic variable examples. */
export function createMetaWhatsAppTemplate(restaurantId: number, input: MetaTemplateRef & { kind: MetaTemplateKind; body: string }): Promise<Omit<MetaWhatsAppTemplate, 'components'>> {
  return apiFetch(`/api/v1/restaurants/${restaurantId}/whatsapp/meta/templates`, restaurantId, { method: 'POST', body: JSON.stringify(input) });
}
/** Explicitly selects Meta notifications after live template checks, or restores existing Twilio routing. */
export function configureMetaWhatsAppNotifications(restaurantId: number, input: { enabled: boolean; templates?: Record<Exclude<MetaTemplateKind, 'satisfaction'>, MetaTemplateRef> }): Promise<MetaWhatsAppStatus> {
  return apiFetch(`/api/v1/restaurants/${restaurantId}/whatsapp/meta/notifications`, restaurantId, { method: 'PUT', body: JSON.stringify(input) });
}

export interface MetaSatisfactionSettings {
  mode: 'disabled' | 'manual' | 'sunday' | 'delay';
  template: MetaTemplateRef;
  delay_hours: number;
  sunday_time: string;
}
/** Saves the restaurant's reviewed post-fulfillment policy without activating the provider. */
export function configureMetaSatisfaction(restaurantId: number, input: MetaSatisfactionSettings): Promise<MetaWhatsAppStatus> {
  return apiFetch(`/api/v1/restaurants/${restaurantId}/whatsapp/meta/satisfaction`, restaurantId, { method: 'PUT', body: JSON.stringify(input) });
}
/** Deletes one unused native Meta language variant after user confirmation. */
export function deleteMetaWhatsAppTemplate(restaurantId: number, templateId: string): Promise<{ deleted: boolean }> {
  return apiFetch(`/api/v1/restaurants/${restaurantId}/whatsapp/meta/templates/${encodeURIComponent(templateId)}`, restaurantId, { method: 'DELETE' });
}

/** A private, immutable file belonging to the active restaurant. */
export interface WhatsAppMedia { id: string; filename: string; mime_type: string; format: 'IMAGE' | 'DOCUMENT'; size: number; created_at: string }
/** List attachment metadata without public file URLs. */
export function getWhatsAppMedia(rid: number): Promise<{ media: WhatsAppMedia[] }> {
 return apiFetch(`/api/v1/restaurants/${rid}/whatsapp/meta/media`,rid);
}
/** Remove only a file unused by saved notifications and pending sends. */
export function deleteWhatsAppMedia(rid: number,id: string): Promise<{deleted: boolean}> {
 return apiFetch(`/api/v1/restaurants/${rid}/whatsapp/meta/media/${encodeURIComponent(id)}`,rid,{method:'DELETE'});
}
async function privateMetaFileRequest(rid: number,path: string,options?: RequestInit,retried=false): Promise<Response> {
 const token=getToken();
 const response=await portalRequest(API_URL, `${API_URL}/api/v1/restaurants/${rid}/whatsapp/meta/${path}`,{...options,cache:'no-store',headers:{...(token?{Authorization:`Bearer ${token}`} : {}),'X-Restaurant-ID':String(rid)}});
 if(response.status===401 && typeof window!=='undefined') {
  if(!retried && await refreshToken())return privateMetaFileRequest(rid,path,options,true);
  logout();window.location.href='/login';return new Promise<never>(()=>{});
 }
 if(!response.ok){const error=await response.json().catch(()=>({}));throw new ApiError(error.error || 'wa_meta_media_invalid',response.status);}
 return response;
}
/** Store an image/PDF privately; no WhatsApp message is sent. */
export async function uploadWhatsAppMedia(rid: number,file: File): Promise<WhatsAppMedia> {
 const body=new FormData();body.append('file',file);
 return (await privateMetaFileRequest(rid,'media',{method:'POST',body})).json();
}
/** Read one private file as a short-lived browser blob, without credentials in URLs. */
export async function getWhatsAppMediaFile(rid: number,id: string): Promise<Blob> {
 return (await privateMetaFileRequest(rid,`media/${encodeURIComponent(id)}`)).blob();
}
/** Read the approved image from the active restaurant's Meta template through the authenticated API. */
export async function getMetaWhatsAppTemplateImage(rid: number,id: string): Promise<Blob> {
 return (await privateMetaFileRequest(rid,`templates/${encodeURIComponent(id)}/image`)).blob();
}
/** Preview the current order's PDF without sending it to WhatsApp. */
export async function getWhatsAppReceiptFile(rid: number,orderId: number,language: string): Promise<Blob> {
 return (await privateMetaFileRequest(rid,`orders/${orderId}/receipt.pdf?language=${encodeURIComponent(language)}`)).blob();
}

// ─── Social reels (Instagram/TikTok Stories page) ────────────────────────────

export type SocialProvider = 'instagram' | 'tiktok';

export interface SocialConnection {
  connected: boolean;
  server_configured?: boolean;
  provider?: string;
  handle?: string;
  enabled?: boolean;
  last_synced_at?: string | null;
  last_sync_error?: string;
  token_expires_at?: string | null;
  /** Present on the connect response: how many reels the initial sync pulled. */
  synced?: number;
  sync_error?: string;
}

export interface Reel {
  id: number;
  restaurant_id: number;
  provider: string;
  external_id: string;
  media_url: string;
  embed_url: string;
  thumbnail_url: string;
  caption: string;
  permalink: string;
  sort_order: number;
  is_visible: boolean;
  published_at?: string | null;
}

/** Returns the connection status for a social provider (Instagram/TikTok). */
export async function getSocialConnection(
  restaurantId: number,
  provider: SocialProvider,
): Promise<SocialConnection> {
  return apiFetch<SocialConnection>(
    `/api/v1/restaurants/${restaurantId}/social/${provider}`,
    restaurantId,
  );
}

/** Stores a social connection from an FB.login user access token (or an OAuth code). */
export async function connectSocial(
  restaurantId: number,
  provider: SocialProvider,
  input: { access_token?: string; code?: string; redirect_uri?: string },
): Promise<SocialConnection> {
  return apiFetch<SocialConnection>(
    `/api/v1/restaurants/${restaurantId}/social/${provider}/connect`,
    restaurantId,
    { method: 'POST', body: JSON.stringify(input) },
  );
}

/** Disconnects a social provider and removes its synced reels. */
export async function disconnectSocial(
  restaurantId: number,
  provider: SocialProvider,
): Promise<void> {
  return apiFetch<void>(
    `/api/v1/restaurants/${restaurantId}/social/${provider}`,
    restaurantId,
    { method: 'DELETE' },
  );
}

/** Triggers an immediate reel sync from the connected provider. Returns the count. */
export async function syncSocial(
  restaurantId: number,
  provider: SocialProvider,
): Promise<{ synced: number }> {
  return apiFetch<{ synced: number }>(
    `/api/v1/restaurants/${restaurantId}/social/${provider}/sync`,
    restaurantId,
    { method: 'POST' },
  );
}

/** Lists all reels (visible or hidden) for the reels manager. */
export async function listReels(restaurantId: number): Promise<Reel[]> {
  const res = await apiFetch<{ reels: Reel[] }>(
    `/api/v1/restaurants/${restaurantId}/reels`,
    restaurantId,
  );
  return res.reels ?? [];
}

/** Toggles visibility / sort order for a single reel. */
export async function updateReel(
  restaurantId: number,
  reelId: number,
  input: { is_visible?: boolean; sort_order?: number },
): Promise<Reel> {
  return apiFetch<Reel>(
    `/api/v1/restaurants/${restaurantId}/reels/${reelId}`,
    restaurantId,
    { method: 'PATCH', body: JSON.stringify(input) },
  );
}

/** Persists a new reel ordering. */
export async function reorderReels(restaurantId: number, ids: number[]): Promise<void> {
  return apiFetch<void>(
    `/api/v1/restaurants/${restaurantId}/reels-reorder`,
    restaurantId,
    { method: 'PUT', body: JSON.stringify({ ids }) },
  );
}

/** Removes a single reel. */
export async function deleteReel(restaurantId: number, reelId: number): Promise<void> {
  return apiFetch<void>(
    `/api/v1/restaurants/${restaurantId}/reels/${reelId}`,
    restaurantId,
    { method: 'DELETE' },
  );
}

// ─── Menu Item AI Image Generator ───────────────────────────────────────────
// Per-restaurant prompt templates + on-demand text-to-image and image-to-image
// generation with the configured OpenAI account. Templates can include {{item_name}},
// {{item_description}}, {{category}} placeholders rendered server-side.

export interface MenuImagePrompt {
  id: number;
  restaurant_id: number;
  name: string;
  prompt: string;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export interface MenuImageGenerationResult {
  generation_id: number;
  image_b64: string;
  rendered_prompt: string;
}

export interface MenuImageConfirmResult {
  image_url: string;
  item: MenuItem;
}

export async function listMenuImagePrompts(restaurantId: number): Promise<MenuImagePrompt[]> {
  const data = await apiFetch<{ prompts: MenuImagePrompt[] }>(
    `/api/v1/menu/image-prompts?restaurant_id=${restaurantId}`,
    restaurantId,
  );
  return data.prompts ?? [];
}

export async function createMenuImagePrompt(
  restaurantId: number,
  input: { name: string; prompt: string; is_default?: boolean },
): Promise<MenuImagePrompt> {
  return apiFetch<MenuImagePrompt>(
    `/api/v1/menu/image-prompts?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'POST', body: JSON.stringify(input) },
  );
}

export async function updateMenuImagePrompt(
  restaurantId: number,
  id: number,
  input: Partial<{ name: string; prompt: string; is_default: boolean }>,
): Promise<MenuImagePrompt> {
  return apiFetch<MenuImagePrompt>(
    `/api/v1/menu/image-prompts/${id}?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'PUT', body: JSON.stringify(input) },
  );
}

export async function deleteMenuImagePrompt(restaurantId: number, id: number): Promise<void> {
  await apiFetch(
    `/api/v1/menu/image-prompts/${id}?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'DELETE' },
  );
}

export async function generateMenuItemImage(
  restaurantId: number,
  itemId: number,
  input: { prompt_id?: number; prompt_override?: string },
): Promise<MenuImageGenerationResult> {
  return apiFetch<MenuImageGenerationResult>(
    `/api/v1/menu/items/${itemId}/ai-image/generate?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'POST', body: JSON.stringify(input) },
  );
}

/** Sends a reference image + prompt to /v1/images/edits. Bypasses apiFetch
 *  because the body is multipart, not JSON. */
export async function editMenuItemImage(
  restaurantId: number,
  itemId: number,
  reference: File,
  input: { prompt_id?: number; prompt_override?: string },
): Promise<MenuImageGenerationResult> {
  const form = new FormData();
  form.append('image', reference);
  if (input.prompt_id != null) form.append('prompt_id', String(input.prompt_id));
  if (input.prompt_override) form.append('prompt_override', input.prompt_override);
  const token = getToken();
  const res = await portalRequest(API_URL,
    `${API_URL}/api/v1/menu/items/${itemId}/ai-image/edit?restaurant_id=${restaurantId}`,
    {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    },
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Edit failed' }));
    throw new Error(err.detail || err.error || 'Edit failed');
  }
  return res.json();
}

export async function confirmMenuItemImage(
  restaurantId: number,
  itemId: number,
  input: { generation_id: number; image_b64: string },
): Promise<MenuImageConfirmResult> {
  return apiFetch<MenuImageConfirmResult>(
    `/api/v1/menu/items/${itemId}/ai-image/confirm?restaurant_id=${restaurantId}`,
    restaurantId,
    { method: 'POST', body: JSON.stringify(input) },
  );
}

// --- Delivery Zones ---

export type DeliveryZoneType = 'polygon' | 'radius' | 'cities' | 'departments' | 'postal_codes';

export interface DeliveryZoneSameDay {
  days: number[];
  transit_minutes: number;
  time_mode: 'inherit' | 'restaurant';
}

export interface OrderingDeadline { days: number[]; days_before: number; time: string }
export interface DeliverySchedule {
  order_deadlines?: OrderingDeadline[];
  same_day?: DeliveryZoneSameDay;
  mode: 'customer' | 'automatic' | 'restaurant';
  days?: number[];
  /** Legacy policies retain their weekdays; restaurant settings supply slot hours. */
  windows?: { days: number[]; start: string; end: string }[];
  offer_pickup: boolean;
}

export interface DeliveryZone {
  updated_at?: string;
  departments?: string[];
  postal_codes?: string[];
  schedule?: DeliverySchedule | null;
  id: number;
  restaurant_id: number;
  name: string;
  type: DeliveryZoneType;
  is_active: boolean;
  polygon?: [number, number][]; // [lng, lat] pairs
  center_lat?: number;
  center_lng?: number;
  radius_m?: number;
  cities?: string[];
  /** Flat delivery fee charged for this zone. null/undefined = free delivery. */
  delivery_fee?: number | null;
  /** Minimum cart subtotal to deliver here. null/undefined = use the global minimum_order_delivery. */
  min_order?: number | null;
  /** Historical sales-zone marker returned by older API versions. */
  tour_only?: boolean;
  created_at: string;
}

export interface DeliveryZoneInput {
  expected_updated_at?: string;
  departments?: string[];
  postal_codes?: string[];
  schedule?: DeliverySchedule | null;
  name: string;
  type: DeliveryZoneType;
  is_active?: boolean;
  polygon?: [number, number][];
  center_lat?: number;
  center_lng?: number;
  radius_m?: number;
  cities?: string[];
  delivery_fee?: number | null;
  min_order?: number | null;
}

/** Load the restaurant delivery-zone inventory without masking invalid responses. */
export async function getDeliveryZones(restaurantId: number): Promise<DeliveryZone[]> {
  return (await getDeliveryZoneWorkspace(restaurantId)).zones;
}

/** Reads zone capabilities from the same scoped response as the inventory. */
export async function getDeliveryZoneWorkspace(restaurantId: number): Promise<{ zones: DeliveryZone[]; order_deadlines_supported?: boolean; zone_same_day_supported?: boolean; legacy_same_day_active?: boolean }> {
  const data = await apiFetch<{ zones: DeliveryZone[] | null; order_deadlines_supported?: boolean; zone_same_day_supported?: boolean; legacy_same_day_active?: boolean }>(
    `/api/v1/delivery/zones?restaurant_id=${restaurantId}`, restaurantId
  );
  if (!data || !(Array.isArray(data.zones) || data.zones === null)) throw new Error('Invalid delivery zone response');
  return { ...data, zones: data.zones ?? [] };
}

export async function createDeliveryZone(restaurantId: number, input: DeliveryZoneInput): Promise<DeliveryZone> {
  return apiFetch<DeliveryZone>(
    `/api/v1/delivery/zones?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'POST', body: JSON.stringify(input) }
  );
}

export async function updateDeliveryZone(restaurantId: number, id: number, input: DeliveryZoneInput): Promise<DeliveryZone> {
  return apiFetch<DeliveryZone>(
    `/api/v1/delivery/zones/${id}?restaurant_id=${restaurantId}`, restaurantId,
    { method: 'PUT', body: JSON.stringify(input) }
  );
}

export async function deleteDeliveryZone(restaurantId: number, id: number, expectedUpdatedAt?: string): Promise<void> {
  await apiFetch<void>(
    `/api/v1/delivery/zones/${id}?restaurant_id=${restaurantId}${expectedUpdatedAt ? `&expected_updated_at=${encodeURIComponent(expectedUpdatedAt)}` : ''}`, restaurantId,
    { method: 'DELETE' }
  );
}

// --- Discounts ---

export interface Discount {
  id: number;
  restaurant_id: number;
  code: string;
  name: string;
  description: string;
  type: 'fixed' | 'percent' | 'free_delivery';
  value: number;
  scope: 'whole_sale' | 'category' | 'specific_item';
  scope_ids: number[];
  min_purchase: number;
  starts_at: string | null;
  ends_at: string | null;
  total_cap: number | null;
  per_customer_cap: number | null;
  is_active: boolean;
  redemption_count: number;
  created_at: string;
}

export type DiscountInput = Omit<Discount, 'id' | 'restaurant_id' | 'redemption_count' | 'created_at'>;

export interface DiscountValidation {
  valid: boolean;
  reason?: string;
  discount?: { code: string; name: string; type: string; value: number; scope: string; amount: number; new_total: number };
}

export interface ManualDiscountInput { type: 'fixed' | 'percent'; value: number; reason: string }

export interface ValidateDiscountRequest {
  code: string;
  items: { item_id: number; category_id: number; line_total: number; quantity: number }[];
  delivery_fee: number;
  phone?: string;
}

/** List scoped discounts, distinguishing a valid empty collection from an incomplete response. */
export async function listDiscounts(restaurantId: number, opts: { active?: boolean } = {}): Promise<Discount[]> {
  const qs = new URLSearchParams({ restaurant_id: String(restaurantId) });
  if (opts.active !== undefined) qs.set('active', String(opts.active));
  const data = await apiFetch<{ discounts: Discount[] }>(`/api/v1/discounts?${qs.toString()}`, restaurantId);
  if (!data || !Object.prototype.hasOwnProperty.call(data, 'discounts') || (data.discounts !== null && !Array.isArray(data.discounts))) throw new Error('Incomplete discounts response');
  return data.discounts ?? [];
}

export async function getDiscount(restaurantId: number, id: number): Promise<Discount> {
  const data = await apiFetch<{ discount: Discount }>(`/api/v1/discounts/${id}?restaurant_id=${restaurantId}`, restaurantId);
  return data.discount;
}

export async function createDiscount(restaurantId: number, input: DiscountInput): Promise<Discount> {
  const data = await apiFetch<{ discount: Discount }>(`/api/v1/discounts?restaurant_id=${restaurantId}`, restaurantId, { method: 'POST', body: JSON.stringify(input) });
  return data.discount;
}

export async function updateDiscount(restaurantId: number, id: number, input: Partial<DiscountInput>): Promise<Discount> {
  const data = await apiFetch<{ discount: Discount }>(`/api/v1/discounts/${id}?restaurant_id=${restaurantId}`, restaurantId, { method: 'PUT', body: JSON.stringify(input) });
  return data.discount;
}

export async function deleteDiscount(restaurantId: number, id: number): Promise<void> {
  await apiFetch<void>(`/api/v1/discounts/${id}?restaurant_id=${restaurantId}`, restaurantId, { method: 'DELETE' });
}

export async function validateDiscount(restaurantId: number, req: ValidateDiscountRequest): Promise<DiscountValidation> {
  return apiFetch<DiscountValidation>(`/api/v1/discounts/validate?restaurant_id=${restaurantId}`, restaurantId, { method: 'POST', body: JSON.stringify(req) });
}

/**
 * Geocode an address or city name through the configured server provider.
 * Distinguishes a genuine no-result from a temporary provider/network failure
 * so address editors do not tell staff to rewrite a valid address during an outage.
 */
export async function geocodeAddress(
  restaurantId: number,
  address: string,
  city?: string,
): Promise<{ found: boolean; lat?: number; lng?: number; provider?: 'google'; unavailable?: boolean }> {
  const q = new URLSearchParams({ address, restaurant_id: String(restaurantId) });
  if (city) q.set('city', city);
  try {
    const res = await portalRequest(API_URL, `${API_URL}/api/v1/public/geocode?${q.toString()}`);
    if (!res.ok) return { found: false, unavailable: res.status >= 500 };
    return res.json();
  } catch {
    return { found: false, unavailable: true };
  }
}

/**
 * Resolve a delivery address against the restaurant's delivery zones and return
 * the matched zone's fee. Wraps the public `GET /public/delivery/check`. Used to
 * prefill the delivery fee on the manual-order screen (staff can still edit it).
 * A resolved suggestion can supply coordinates for geometry-based zones.
 * Returns `{ deliverable: false }` when the check fails.
 */
export async function checkDeliverable(
  restaurantId: number,
  address: string,
  city?: string,
  position?: { lat: number; lng: number },
): Promise<{ deliverable: boolean; resolved?: boolean; delivery_fee?: number }> {
  const q = new URLSearchParams({ restaurant_id: String(restaurantId), address });
  if (city) q.set('city', city);
  if (position) {
    q.set('lat', String(position.lat));
    q.set('lng', String(position.lng));
  }
  try {
    const res = await portalRequest(API_URL, `${API_URL}/api/v1/public/delivery/check?${q.toString()}`);
    if (!res.ok) return { deliverable: false };
    return res.json();
  } catch {
    return { deliverable: false };
  }
}

// ---- Catering ----
export type CateringPricingModel = 'per_unit' | 'per_person' | 'custom_quote' | 'mixed';
export type CateringDateSelectionTiming = 'before_catalog' | 'checkout';

export type CateringFlowStepKind = 'guest_count' | 'schedule' | 'single_choice' | 'multi_choice' | 'quantity';
export type CateringFlowPriceMode = 'fixed' | 'per_guest' | 'per_session' | 'per_guest_session' | 'per_unit';
export type CateringFlowPriceEffect = 'add' | 'replace_catalog_per_guest';

export interface CateringFlowOption {
  id: string;
  label: string;
  description?: string;
  price?: number;
  price_mode?: CateringFlowPriceMode;
  price_effect?: CateringFlowPriceEffect;
  translations?: Record<string, Record<string, string>>;
}

export interface CateringScheduleSlot {
  id: string;
  label: string;
  description?: string;
  day_offset: number;
  start_time?: string;
  end_time?: string;
  catalog_per_guest_rate?: number;
  translations?: Record<string, Record<string, string>>;
}

export interface CateringSessionPricingRule {
  id: string;
  label: string;
  /** JavaScript/Go weekday: Sunday = 0, Saturday = 6. Omitted means every day. */
  weekday?: number;
  start_time_from?: string;
  start_time_until?: string;
  catalog_per_guest_rate: number;
}

export type CateringPricingFactor = 'guest_count' | 'session_id' | 'weekday' | 'start_time' | 'service_mode' | `answer:${string}`;
export type CateringPricingOperator = 'equals' | 'one_of' | 'between';

export interface CateringPricingCondition {
  factor: CateringPricingFactor;
  operator: CateringPricingOperator;
  value?: string;
  values?: string[];
  min_value?: string;
  max_value?: string;
}

export interface CateringPricingRule {
  id: string;
  label: string;
  catalog_item_id: number;
  conditions?: CateringPricingCondition[];
  catalog_per_guest_rate: number;
}

export interface CateringFlowStep {
  id: string;
  kind: CateringFlowStepKind;
  scope?: 'booking' | 'session';
  title: string;
  description?: string;
  required: boolean;
  condition?: { step_id: string; operator: 'equals' | 'contains'; option_id: string };
  options?: CateringFlowOption[];
  schedule?: {
    mode: 'single' | 'custom' | 'predefined';
    min_sessions: number;
    max_sessions: number;
    allow_same_day: boolean;
    slots?: CateringScheduleSlot[];
    pricing_rules?: CateringSessionPricingRule[];
  };
  translations?: Record<string, Record<string, string>>;
}

export interface CateringFlowConfig {
  version: 1 | 2 | 3;
  enabled: boolean;
  catalog_pricing_per_session?: boolean;
  steps: CateringFlowStep[];
  pricing?: { rules?: CateringPricingRule[] };
}

export interface CateringService {
  id: number;
  restaurant_id: number;
  name: string;
  slug: string;
  description: string;
  pricing_model: CateringPricingModel;
  date_selection_timing?: CateringDateSelectionTiming;
  quote_mode: 'auto' | 'review';
  /** How many articles a customer may pick: 'single', 'multiple', or '' = auto
   *  (per_person → one formula, per_unit → several items). */
  selection_mode?: '' | 'single' | 'multiple';
  allow_extra_sessions: boolean;
  max_sessions: number;
  min_guests: number;
  /** Share of the quote total collected up front, 0-100. 0 disables deposits. */
  deposit_pct: number;
  is_active: boolean;
  display_order: number;
  flow_config?: CateringFlowConfig | Record<string, never>;
}

export interface CateringServiceInput {
  name: string;
  description?: string;
  pricing_model: CateringPricingModel;
  date_selection_timing?: CateringDateSelectionTiming;
  quote_mode?: 'auto' | 'review';
  selection_mode?: '' | 'single' | 'multiple';
  allow_extra_sessions?: boolean;
  max_sessions?: number;
  min_guests?: number;
  deposit_pct?: number;
  is_active?: boolean;
  display_order?: number;
}

export interface CateringOffer {
  id: number;
  restaurant_id: number;
  service_id: number;
  name: string;
  description: string;
  translations?: Record<string, Record<string, string>>;
  pricing_model: Exclude<CateringPricingModel, 'mixed'>;
  date_selection_timing: CateringDateSelectionTiming;
  quote_mode: 'auto' | 'review';
  selection_mode: '' | 'single' | 'multiple';
  allow_extra_sessions: boolean;
  max_sessions: number;
  min_guests: number;
  deposit_pct: number;
  balance_hold_enabled?: boolean;
  flow_config?: CateringFlowConfig | Record<string, never>;
  is_active: boolean;
  sort_order: number;
}

export interface CateringOfferInput {
  name: string;
  description?: string;
  translations?: Record<string, Record<string, string>>;
  pricing_model: Exclude<CateringPricingModel, 'mixed'>;
  date_selection_timing?: CateringDateSelectionTiming;
  quote_mode?: 'auto' | 'review';
  selection_mode?: '' | 'single' | 'multiple';
  allow_extra_sessions?: boolean;
  max_sessions?: number;
  min_guests?: number;
  deposit_pct?: number;
  balance_hold_enabled?: boolean;
  flow_config?: CateringFlowConfig | Record<string, never>;
  is_active?: boolean;
  sort_order?: number;
}

export interface CateringBranch {
  location: {
    id: number;
    name: string;
    address: string;
    is_active: boolean;
    catering_type: 'standard' | 'labo';
    latitude?: number | null;
    longitude?: number | null;
  };
  service_ids: number[];
}

export interface CateringBranchInput {
  catering_type: 'standard' | 'labo';
  latitude?: number | null;
  longitude?: number | null;
  service_ids: number[];
}

/** List all catering services for a restaurant. */
export async function listCateringServices(restaurantId: number): Promise<CateringService[]> {
  const res = await apiFetch<{ services: CateringService[] }>('/api/v1/catering/services', restaurantId);
  return res.services ?? [];
}

/** Create a catering service. */
export async function createCateringService(restaurantId: number, body: CateringServiceInput): Promise<CateringService> {
  return apiFetch<CateringService>('/api/v1/catering/services', restaurantId, { method: 'POST', body: JSON.stringify(body) });
}

/** Update a catering service. */
export async function updateCateringService(restaurantId: number, id: number, body: CateringServiceInput): Promise<CateringService> {
  return apiFetch<CateringService>(`/api/v1/catering/services/${id}`, restaurantId, { method: 'PUT', body: JSON.stringify(body) });
}

/** Validate and publish a service's progressive customer journey. */
export async function updateCateringServiceFlow(restaurantId: number, id: number, flowConfig: CateringFlowConfig): Promise<CateringService> {
  return apiFetch<CateringService>(`/api/v1/catering/services/${id}/flow`, restaurantId, {
    method: 'PUT',
    body: JSON.stringify({ flow_config: flowConfig }),
  });
}

/** Archive (soft-delete) a catering service. */
export async function archiveCateringService(restaurantId: number, id: number): Promise<void> {
  await apiFetch(`/api/v1/catering/services/${id}`, restaurantId, { method: 'DELETE' });
}

/** List the configurable customer offers under a catering service. */
export async function listCateringOffers(restaurantId: number, serviceId: number): Promise<CateringOffer[]> {
  const res = await apiFetch<{ offers: CateringOffer[] }>(`/api/v1/catering/services/${serviceId}/offers`, restaurantId);
  return res.offers ?? [];
}

/** Create a customer offer under a catering service. */
export async function createCateringOffer(restaurantId: number, serviceId: number, body: CateringOfferInput): Promise<CateringOffer> {
  return apiFetch<CateringOffer>(`/api/v1/catering/services/${serviceId}/offers`, restaurantId, { method: 'POST', body: JSON.stringify(body) });
}

/** Update a customer offer. */
export async function updateCateringOffer(restaurantId: number, id: number, body: CateringOfferInput): Promise<CateringOffer> {
  return apiFetch<CateringOffer>(`/api/v1/catering/offers/${id}`, restaurantId, { method: 'PUT', body: JSON.stringify(body) });
}

/** Archive a customer offer while retaining its catalog and quote history. */
export async function archiveCateringOffer(restaurantId: number, id: number): Promise<void> {
  await apiFetch(`/api/v1/catering/offers/${id}`, restaurantId, { method: 'DELETE' });
}

/** List branches with their catering capabilities. */
export async function listCateringBranches(restaurantId: number): Promise<CateringBranch[]> {
  const res = await apiFetch<{ branches: CateringBranch[] }>('/api/v1/catering/branches', restaurantId);
  return res.branches ?? [];
}

/** Set a branch's catering type, coordinates, and service capabilities. */
export async function updateCateringBranch(restaurantId: number, locationId: number, body: CateringBranchInput): Promise<CateringBranch> {
  return apiFetch<CateringBranch>(`/api/v1/catering/branches/${locationId}`, restaurantId, { method: 'PUT', body: JSON.stringify(body) });
}

export interface CateringRoutingRule {
  id: number;
  restaurant_id: number;
  service_id: number;
  name: string;
  cities: string[];
  target_location_id: number;
  priority: number;
  is_fallback: boolean;
  is_active: boolean;
}

export interface CateringRoutingRuleInput {
  service_id: number;
  name: string;
  cities: string[];
  target_location_id: number;
  priority?: number;
  is_fallback?: boolean;
  is_active?: boolean;
}

/** List catering routing rules (priority desc, id asc). */
export async function listCateringRoutingRules(restaurantId: number): Promise<CateringRoutingRule[]> {
  const res = await apiFetch<{ routing_rules: CateringRoutingRule[] }>('/api/v1/catering/routing-rules', restaurantId);
  return res.routing_rules ?? [];
}

/** Create a catering routing rule. */
export async function createCateringRoutingRule(restaurantId: number, body: CateringRoutingRuleInput): Promise<CateringRoutingRule> {
  return apiFetch<CateringRoutingRule>('/api/v1/catering/routing-rules', restaurantId, { method: 'POST', body: JSON.stringify(body) });
}

/** Update a catering routing rule. */
export async function updateCateringRoutingRule(restaurantId: number, id: number, body: CateringRoutingRuleInput): Promise<CateringRoutingRule> {
  return apiFetch<CateringRoutingRule>(`/api/v1/catering/routing-rules/${id}`, restaurantId, { method: 'PUT', body: JSON.stringify(body) });
}

/** Delete (soft) a catering routing rule. */
export async function deleteCateringRoutingRule(restaurantId: number, id: number): Promise<void> {
  await apiFetch(`/api/v1/catering/routing-rules/${id}`, restaurantId, { method: 'DELETE' });
}

// ---- Catering events (deposit-paid, routed to a branch) ----

export interface CateringEvent {
  id: number;
  quote_id: number;
  service_id: number;
  assigned_location_id: number | null;
  event_date: string | null;
  event_type: string;
  event_city: string;
  deposit_amount: number;
  status: string;
  created_at: string;
  customer_name: string;
  customer_phone: string;
  service_name: string;
  assigned_location_name: string;
  balance_hold_enabled?: boolean;
}

/** Financial state of the balance; a hold is not a collected payment. */
export interface CateringBalanceHold {
  enabled: boolean;
  status: string;
  total: number;
  deposit_paid: number;
  balance_due: number;
  held_amount: number;
  captured: number;
  can_create: boolean;
  checkout_url?: string;
  last_checked_at?: string;
}

/** Read an event's tenant-scoped balance guarantee without contacting the gateway. */
export function getCateringBalanceHold(restaurantId: number, eventId: number): Promise<CateringBalanceHold> {
  return apiFetch(`/api/v1/catering/events/${eventId}/balance-hold`, restaurantId);
}

/** Explicitly create the client authorization link; this does not capture money. */
export function createCateringBalanceHold(restaurantId: number, eventId: number): Promise<CateringBalanceHold> {
  return apiFetch(`/api/v1/catering/events/${eventId}/balance-hold`, restaurantId, { method: 'POST', body: JSON.stringify({ confirm: true }) });
}

/** Manually verify, collect or release an existing guarantee. */
export function actOnCateringBalanceHold(restaurantId: number, eventId: number, action: 'refresh' | 'capture' | 'release'): Promise<CateringBalanceHold> {
  return apiFetch(`/api/v1/catering/events/${eventId}/balance-hold/${action}`, restaurantId, { method: 'POST', body: JSON.stringify({ confirm: true }) });
}

/** List catering events (deposit paid, routed), optionally filtered by status. */
export async function listCateringEvents(restaurantId: number, status?: string): Promise<CateringEvent[]> {
  const qs = status ? `?status=${status}` : '';
  const res = await apiFetch<{ events: CateringEvent[] }>(`/api/v1/catering/events${qs}`, restaurantId);
  return res.events ?? [];
}

export type CateringQuoteStatus = 'auto_approved' | 'pending_human_review' | 'approved' | 'rejected';

export type CateringDepositStatus = 'none' | 'pending' | 'paid' | 'refunding' | 'refunded';

export interface CateringQuote {
  id: number;
  restaurant_id: number;
  service_id: number;
  public_token: string;
  customer_name: string;
  customer_phone: string;
  customer_email: string;
  guests: number;
  event_date: string | null;
  event_city: string;
  event_type: string;
  config: unknown;
  total: number;
  status: CateringQuoteStatus;
  review_note: string;
  deposit_status: CateringDepositStatus;
  deposit_amount: number;
  balance_hold_enabled?: boolean;
  /** Non-empty when a second successful charge landed on an already-paid quote (customer charged twice) and needs refunding. */
  deposit_overcharge_txn_uid: string;
  deposit_refund_txn_uid: string;
  /** True when the refund was made in the provider's console and only recorded
   *  here, so deposit_refund_txn_uid holds a reference Foody never issued. */
  deposit_refund_external: boolean;
  deposit_refunded_amount: number;
  deposit_refunded_at: string | null;
  overcharge_refund_txn_uid: string;
  created_at: string;
}

export interface CateringQuoteReviewInput { total?: number; note?: string }

/** Which charge a refund targets: the primary deposit, or a recorded duplicate charge. */
export type CateringRefundTarget = 'deposit' | 'overcharge';

export interface CateringDepositRefundInput {
  amount: number;
  target: CateringRefundTarget;
  /** True when staff already refunded in the provider's own console and are only
   *  recording it here. Foody then calls no payment provider. */
  external?: boolean;
  /** Provider-side evidence of an external refund. Required when `external`. */
  reference?: string;
}

/** List catering quotes, optionally filtered by status. */
export async function listCateringQuotes(restaurantId: number, status?: CateringQuoteStatus): Promise<CateringQuote[]> {
  const qs = status ? `?status=${status}` : '';
  const res = await apiFetch<{ quotes: CateringQuote[] }>(`/api/v1/catering/quotes${qs}`, restaurantId);
  return res.quotes ?? [];
}

/** Get one catering quote. */
export async function getCateringQuote(restaurantId: number, id: number): Promise<CateringQuote> {
  return apiFetch<CateringQuote>(`/api/v1/catering/quotes/${id}`, restaurantId);
}

/** Approve (optionally adjust total) a catering quote. */
export async function approveCateringQuote(restaurantId: number, id: number, body: CateringQuoteReviewInput): Promise<CateringQuote> {
  return apiFetch<CateringQuote>(`/api/v1/catering/quotes/${id}/approve`, restaurantId, { method: 'POST', body: JSON.stringify(body) });
}

/** Reject a catering quote. */
export async function rejectCateringQuote(restaurantId: number, id: number, body: CateringQuoteReviewInput): Promise<CateringQuote> {
  return apiFetch<CateringQuote>(`/api/v1/catering/quotes/${id}/reject`, restaurantId, { method: 'POST', body: JSON.stringify(body) });
}

/** Refund a catering quote's deposit (or a recorded duplicate charge) via PayPlus, at staff discretion. */
export async function refundCateringDeposit(restaurantId: number, id: number, body: CateringDepositRefundInput): Promise<CateringQuote> {
  return apiFetch<CateringQuote>(`/api/v1/catering/quotes/${id}/refund`, restaurantId, { method: 'POST', body: JSON.stringify(body) });
}

// ---- Catering catalog (Phase 2) ----
/** A per-person price break: from `min_guests` guests, the rate is `price`/person. */
export interface CateringPriceTier { min_guests: number; price: number }

export interface CateringChoiceItem {
  id: number;
  choice_group_id: number;
  menu_item_id?: number;
  name: string;
  description: string;
  price_delta: number;
  default_quantity: number;
  sort_order: number;
  menu_item?: MenuItem;
}

export interface CateringChoiceGroup {
  id: number;
  restaurant_id: number;
  catalog_item_id: number;
  name: string;
  description: string;
  translations?: Record<string, Record<string, string>>;
  min_selections: number;
  max_selections: number;
  max_per_item: number;
  sort_order: number;
  items: CateringChoiceItem[];
}

export interface CateringChoiceItemInput {
  menu_item_id?: number;
  name?: string;
  description?: string;
  price_delta: number;
  default_quantity: number;
}

export interface CateringChoiceGroupInput {
  name: string;
  description?: string;
  translations?: Record<string, Record<string, string>>;
  min_selections: number;
  max_selections: number;
  max_per_item: number;
  items: CateringChoiceItemInput[];
}

export interface CateringIncludedItem {
  id: number;
  restaurant_id: number;
  catalog_item_id: number;
  section_id?: number;
  menu_item_id?: number;
  name: string;
  description: string;
  sort_order: number;
  menu_item?: MenuItem;
}

export interface CateringIncludedItemInput {
  menu_item_id?: number;
  name?: string;
  description?: string;
}

export interface CateringIncludedSection {
  id: number;
  restaurant_id: number;
  catalog_item_id: number;
  name: string;
  description: string;
  translations?: Record<string, Record<string, string>>;
  sort_order: number;
  items: CateringIncludedItem[];
}

export interface CateringIncludedSectionInput {
  name: string;
  description?: string;
  translations?: Record<string, Record<string, string>>;
  items: CateringIncludedItemInput[];
}

export interface CateringCatalogItemImage {
  id: number;
  restaurant_id: number;
  catalog_item_id: number;
  image_url: string;
  alt_text: string;
  translations?: Record<string, Record<string, string>>;
  sort_order: number;
}

export interface CateringCatalogItemImageInput {
  image_url: string;
  alt_text?: string;
  translations?: Record<string, Record<string, string>>;
}

export interface CateringOfferServiceMode {
  id: string;
  name: string;
  description?: string;
  /** When omitted, the offer's base price applies. Zero remains valid. */
  price?: number;
  translations?: Record<string, Record<string, string>>;
}

export interface CateringLibraryItem {
  id: number;
  category_id: number;
  category_name: string;
  name: string;
  description: string;
  portion: string;
  image_url: string;
  price: number;
  is_active: boolean;
  translations?: TranslationMap;
}

export interface CateringCatalogItem {
  id: number;
  restaurant_id: number;
  service_id: number;
  offer_id?: number;
  group_id?: number;
  menu_item_id?: number;
  menu_item?: CateringLibraryItem;
  name: string;
  slug: string;
  /** Short marketing intro shown under the title (1-2 sentences), distinct from
   *  the itemized `description`. Translatable via the translations map. */
  overview: string;
  description: string;
  portion: string;
  image_url: string;
  base_price: number;
  service_modes?: CateringOfferServiceMode[];
  /** Sunday=0 … Saturday=6. Empty means every day. */
  available_weekdays?: number[];
  price_tiers?: CateringPriceTier[] | null;
  translations?: Record<string, Record<string, string>>;
  min_quantity: number;
  min_guests: number;
  event_type: string;
  lead_time_days: number;
  is_active: boolean;
  sort_order: number;
  choice_groups?: CateringChoiceGroup[];
  gallery_images?: CateringCatalogItemImage[];
  included_sections?: CateringIncludedSection[];
  included_items?: CateringIncludedItem[];
  options?: CateringOption[];
}

export interface CateringCatalogItemInput {
  name: string;
  offer_id?: number;
  group_id?: number;
  menu_item_id?: number;
  overview?: string;
  description?: string;
  portion?: string;
  image_url?: string;
  base_price: number;
  service_modes?: CateringOfferServiceMode[];
  available_weekdays?: number[];
  price_tiers?: CateringPriceTier[];
  translations?: Record<string, Record<string, string>>;
  min_quantity?: number;
  min_guests?: number;
  is_active?: boolean;
  sort_order?: number;
  choice_groups?: CateringChoiceGroupInput[];
  gallery_images?: CateringCatalogItemImageInput[];
  included_sections?: CateringIncludedSectionInput[];
  included_items?: CateringIncludedItemInput[];
  options?: CateringOptionInput[];
}

export interface CateringCatalogGroup {
  id: number;
  restaurant_id: number;
  service_id: number;
  offer_id?: number;
  name: string;
  translations?: Record<string, Record<string, string>>;
  is_active: boolean;
  sort_order: number;
}

export interface CateringCatalogGroupInput {
  name: string;
  offer_id?: number;
  translations?: Record<string, Record<string, string>>;
  is_active?: boolean;
  sort_order?: number;
}

/** List customer-facing groups for a catering service. */
export async function listCateringGroups(restaurantId: number, serviceId: number): Promise<CateringCatalogGroup[]> {
  const res = await apiFetch<{ groups: CateringCatalogGroup[] }>(`/api/v1/catering/services/${serviceId}/groups`, restaurantId);
  return res.groups ?? [];
}

/** Create a customer-facing group under a catering service. */
export async function createCateringGroup(restaurantId: number, serviceId: number, body: CateringCatalogGroupInput): Promise<CateringCatalogGroup> {
  return apiFetch<CateringCatalogGroup>(`/api/v1/catering/services/${serviceId}/groups`, restaurantId, { method: 'POST', body: JSON.stringify(body) });
}

/** Update a customer-facing catering group. */
export async function updateCateringGroup(restaurantId: number, id: number, body: CateringCatalogGroupInput): Promise<CateringCatalogGroup> {
  return apiFetch<CateringCatalogGroup>(`/api/v1/catering/groups/${id}`, restaurantId, { method: 'PUT', body: JSON.stringify(body) });
}

/** Archive a catering group. Its articles become ungrouped. */
export async function archiveCateringGroup(restaurantId: number, id: number): Promise<void> {
  await apiFetch(`/api/v1/catering/groups/${id}`, restaurantId, { method: 'DELETE' });
}

export type CateringOptionPriceMode = 'fixed' | 'per_person' | 'per_unit';

export interface CateringOption {
  id: number;
  restaurant_id: number;
  service_id: number;
  catalog_item_id?: number;
  name: string;
  description: string;
  price: number;
  price_mode: CateringOptionPriceMode;
  is_active: boolean;
  sort_order: number;
}

export interface CateringOptionInput {
  name: string;
  description?: string;
  price: number;
  price_mode: CateringOptionPriceMode;
  catalog_item_id?: number;
  is_active?: boolean;
  sort_order?: number;
}

/** List catalog items for a catering service. */
export async function listCateringItems(restaurantId: number, serviceId: number): Promise<CateringCatalogItem[]> {
  const res = await apiFetch<{ items: CateringCatalogItem[] }>(`/api/v1/catering/services/${serviceId}/items`, restaurantId);
  return res.items ?? [];
}

/** Restaurant-global article library projected for the catering formula composer. */
export async function listCateringArticleLibrary(restaurantId: number): Promise<CateringLibraryItem[]> {
  const fromItemCategories = async (): Promise<CateringLibraryItem[]> => {
    const categories = await getAllCategories(restaurantId);
    return categories.flatMap((category) => (category.items ?? []).map((item) => ({
      id: item.id,
      category_id: category.id,
      category_name: category.name,
      name: item.name,
      description: item.description,
      portion: item.portion ?? '',
      image_url: item.image_url,
      price: item.price,
      is_active: item.is_active,
      translations: item.translations,
    })));
  };

  try {
    const res = await apiFetch<{ items: CateringLibraryItem[] }>('/api/v1/catering/article-library', restaurantId);
    const items = res.items ?? [];
    // The category endpoint is the long-standing source used by the article
    // library screen. Falling back on an unexpected empty projection keeps the
    // composer usable during rolling API deployments and legacy-data upgrades.
    return items.length > 0 ? items : fromItemCategories();
  } catch (error) {
    // The catering-scoped projection was introduced after the existing menu
    // library endpoints. During a rolling deploy Admin can reach the new UI
    // before that route exists on the API, so use the established category
    // endpoint until the server catches up. Other errors stay visible.
    if (error instanceof ApiError && error.status === 404) {
      return fromItemCategories();
    }
    throw error;
  }
}

/** Create a catalog item under a service. */
export async function createCateringItem(restaurantId: number, serviceId: number, body: CateringCatalogItemInput): Promise<CateringCatalogItem> {
  return apiFetch<CateringCatalogItem>(`/api/v1/catering/services/${serviceId}/items`, restaurantId, { method: 'POST', body: JSON.stringify(body) });
}

/** Update a catalog item. */
export async function updateCateringItem(restaurantId: number, id: number, body: CateringCatalogItemInput): Promise<CateringCatalogItem> {
  return apiFetch<CateringCatalogItem>(`/api/v1/catering/items/${id}`, restaurantId, { method: 'PUT', body: JSON.stringify(body) });
}

/** Replace only a formula's ordered detail gallery. This endpoint is safe for
 * autosave because it never commits the other draft fields in the edit modal. */
export async function updateCateringItemGallery(
  restaurantId: number,
  id: number,
  galleryImages: CateringCatalogItemImageInput[],
): Promise<CateringCatalogItem> {
  return apiFetch<CateringCatalogItem>(`/api/v1/catering/items/${id}/gallery`, restaurantId, {
    method: 'PUT',
    body: JSON.stringify({ gallery_images: galleryImages }),
  });
}

/** Archive (soft-delete) a catalog item. */
export async function archiveCateringItem(restaurantId: number, id: number): Promise<void> {
  await apiFetch(`/api/v1/catering/items/${id}`, restaurantId, { method: 'DELETE' });
}

/** Reorder items within a service. `itemIds` is the full ordered set; the first
 *  gets sort_order=0, the next 1, and so on. */
export async function reorderCateringItems(restaurantId: number, serviceId: number, itemIds: number[]): Promise<void> {
  await apiFetch(`/api/v1/catering/services/${serviceId}/items/reorder`, restaurantId, {
    method: 'PUT',
    body: JSON.stringify({ item_ids: itemIds }),
  });
}

/** List add-on options for a catering service. */
export async function listCateringOptions(restaurantId: number, serviceId: number): Promise<CateringOption[]> {
  const res = await apiFetch<{ options: CateringOption[] }>(`/api/v1/catering/services/${serviceId}/options`, restaurantId);
  return res.options ?? [];
}

/** Create an option under a service. */
export async function createCateringOption(restaurantId: number, serviceId: number, body: CateringOptionInput): Promise<CateringOption> {
  return apiFetch<CateringOption>(`/api/v1/catering/services/${serviceId}/options`, restaurantId, { method: 'POST', body: JSON.stringify(body) });
}

/** Update an option. */
export async function updateCateringOption(restaurantId: number, id: number, body: CateringOptionInput): Promise<CateringOption> {
  return apiFetch<CateringOption>(`/api/v1/catering/options/${id}`, restaurantId, { method: 'PUT', body: JSON.stringify(body) });
}

/** Archive (soft-delete) an option. */
export async function archiveCateringOption(restaurantId: number, id: number): Promise<void> {
  await apiFetch(`/api/v1/catering/options/${id}`, restaurantId, { method: 'DELETE' });
}

// ─── Templates de messages ───────────────────────────────────────────────────

/** Une personnalisation de message, pour un restaurant, une clé et une langue.
 *  Les textes par défaut ne viennent PAS du serveur : ils vivent dans le
 *  registre de l'admin, pour ne pas exister en double dans deux langages. */
export interface MessageTemplate {
  id: number;
  restaurant_id: number;
  key: string;
  locale: string;
  body: string;
  is_auto_translated: boolean;
  updated_by_id?: number;
  created_at: string;
  updated_at: string;
}

export interface SaveTemplateResult {
  translated_locales: string[];
  /** Présent quand le texte a bien été enregistré mais que les autres langues
   *  n'ont pas pu être générées. Ce n'est pas un échec de l'enregistrement. */
  translation_error?: string;
}

export async function listMessageTemplates(restaurantId: number): Promise<MessageTemplate[]> {
  const data = await apiFetch<{ templates: MessageTemplate[] }>(
    `/api/v1/restaurants/${restaurantId}/message-templates`,
    restaurantId
  );
  return data.templates ?? [];
}

export async function saveMessageTemplate(
  restaurantId: number,
  key: string,
  locale: string,
  body: string
): Promise<SaveTemplateResult> {
  return apiFetch<SaveTemplateResult>(
    `/api/v1/restaurants/${restaurantId}/message-templates/${encodeURIComponent(key)}/${encodeURIComponent(locale)}`,
    restaurantId,
    { method: 'PUT', body: JSON.stringify({ body }) }
  );
}

export async function resetMessageTemplate(
  restaurantId: number,
  key: string,
  locale: string
): Promise<void> {
  await apiFetch<void>(
    `/api/v1/restaurants/${restaurantId}/message-templates/${encodeURIComponent(key)}/${encodeURIComponent(locale)}`,
    restaurantId,
    { method: 'DELETE' }
  );
}

export interface SalesLibraryItem {
  id: number;
  name: string;
  image_url: string;
  category: string;
  translations: Record<string, Record<string, string>>;
  has_recipe: boolean;
}
export interface SalesLinkStatus {
  sale_id: number;
  menu_item_id: number | null;
  menu_item_name: string;
  source_name: string;
  has_recipe: boolean;
  can_link: boolean;
}
export interface SalesLinkContext {
  items: SalesLibraryItem[];
  sales: SalesLinkStatus[];
  report_closed: boolean;
}

/** Loads the restaurant's complete article library and imported-sale associations. */
export async function getSalesLinks(restaurantId: number, reportId: number): Promise<SalesLinkContext> {
  return apiFetch(`/api/v1/stock/daily-reports/${reportId}/sales-links`, restaurantId);
}

/** Remembers a confirmed library association without changing sold quantities. */
export async function linkSaleToLibrary(restaurantId: number, reportId: number, saleId: number, itemId: number): Promise<void> {
  await apiFetch(`/api/v1/stock/daily-reports/${reportId}/sales/${saleId}/link`, restaurantId, {
    method: 'PUT', body: JSON.stringify({ menu_item_id: itemId }),
  });
}

// ─── Reviewed kitchen data workspace ─────────────────────────────────────────
export interface KitchenDataRow { date: string; kind: string; name: string; source: string; item_id: number; quantity: number; unit: string; line_total: number }
export interface KitchenDataQuantity { kind: 'stock' | 'prep'; item_id: number; name: string; unit: string; before: number; after: number }
export interface KitchenDataPlan {
  kind: 'history' | 'simulation' | 'reset' | 'opening'; name: string; from: string; to: string; rows: KitchenDataRow[];
  all_dates?: boolean; replace_dates: string[]; operation_id?: string; reset_reports: boolean; reset_movements: boolean;
  default_stock: number | null; default_prep: number | null; unit_defaults: Record<string, number>;
  overrides: { kind: 'stock' | 'prep'; item_id: number; quantity: number }[];
  volume: 'quiet' | 'normal' | 'busy'; seed: number; closed_weekdays: number[];
}
export interface KitchenDataDay { date: string; status: string; rows: number; sales: number; unlinked: number; receipts: number; production: number; waste: number; stockouts: number; forecast: number; samples: number }
export interface KitchenDataReview { days: KitchenDataDay[]; quantities: KitchenDataQuantity[]; reports: number; sales: number; movements: number; preserved_movements: number; unlinked: number; warnings: string[]; simulation_rows?: KitchenDataRow[] }
export interface KitchenDataOperation { id: string; kind: KitchenDataPlan['kind']; name: string; status: 'draft' | 'applied' | 'restored' | 'archived'; created_at: string; applied_at?: string }
export interface KitchenDataDetail extends KitchenDataOperation { plan: KitchenDataPlan; review: KitchenDataReview }
export interface KitchenDataCatalog { items: SalesLibraryItem[]; stocks: KitchenDataQuantity[]; preps: KitchenDataQuantity[]; operations: KitchenDataOperation[] }
const kitchenDataPath = '/api/v1/stock/data-workspace';
/** Returns owned library items and the recent audit journal. */
export function getKitchenData(rid: number) { return apiFetch<KitchenDataCatalog>(kitchenDataPath, rid); }
/** Saves a validated plan for a separate explicit apply step. */
export function previewKitchenData(rid: number, plan: KitchenDataPlan) { return apiFetch<KitchenDataDetail>(`${kitchenDataPath}/preview`, rid, { method: 'POST', body: JSON.stringify(plan) }); }
/** Retrieves a previously reviewed operation without exposing its backup. */
export function getKitchenDataOperation(rid: number, id: string) { return apiFetch<KitchenDataDetail>(`${kitchenDataPath}/operations/${encodeURIComponent(id)}`, rid); }
/** Applies, restores or archives an immutable reviewed operation. */
export function actOnKitchenData(rid: number, id: string, action: 'apply' | 'restore' | 'archive') { return apiFetch<KitchenDataDetail>(`${kitchenDataPath}/operations/${encodeURIComponent(id)}/${action}`, rid, { method: 'POST', body: JSON.stringify({ confirm: true }) }); }
/** Downloads a restaurant-scoped recovery snapshot for an applied operation. */
export function getKitchenDataBackup(rid: number, id: string) { return apiFetch<unknown>(`${kitchenDataPath}/operations/${encodeURIComponent(id)}/backup`, rid); }
/** Parses dated files without applying their sales or inventory facts. */
export async function parseKitchenData(rid: number, files: File[], retried = false): Promise<{ rows: KitchenDataRow[]; skipped_files: number }> {
  const body = new FormData(); files.forEach(file => body.append('files', file));
  const token = getToken();
  const res = await portalRequest(API_URL, `${API_URL}${kitchenDataPath}/parse`, { method: 'POST', body, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'X-Restaurant-ID': String(rid) } });
  if (res.status === 401 && !retried && await refreshToken()) return parseKitchenData(rid, files, true);
  const result = await res.json();
  if (!res.ok) throw new ApiError(result.error || result.message || 'data_workspace_failed', res.status);
  return result;
}

/** Responses to a published website form, scoped to the active restaurant. */
export function listWebsiteFormResponses(restaurantId: number, sectionId: number, before?: number) {
  return apiFetch<Array<{ id: number; created_at: string; values: Record<string, string> }>>(`/api/v1/restaurants/${restaurantId}/website-forms/${sectionId}/submissions${before ? `?before=${before}` : ""}`, restaurantId);
}

/** An exception flips the default applied to future kitchen routing choices. */
export interface KitchenSelection<T> {
  include_future: boolean;
  exceptions: T[];
}

/** Kitchen profile owned by a registered device, shared by Admin and POS. */
export interface KitchenStationSettings {
  register_filter?: KitchenSelection<string>;
  dining_filter?: KitchenSelection<string>;
  category_filter?: KitchenSelection<number>;
  modifier_order?: number[];
  appearance?: {compact: boolean; monochrome: boolean; colors?: Record<string,string>; modifier_color?: string};
  layout?: 'auto'|'flex'|'tiles'|'one'|'two'|'three'; sound_on_arrival?: boolean; sound_volume?: number;
  register_ids?: string[]; online_timing?: 'fired'|'placed'|'pickup'; pickup_lead_minutes?: number;
  role: 'prep'|'expo'; completion_scope: 'all'|'device'; columns: number;
  text_size: 'small'|'medium'|'large'; yellow_minutes: number; red_minutes: number;
  show_held: boolean; separate_held_counts: boolean; sort_items: 'entry'|'seat'|'alpha'|'category'|'custom_category'; show_drafts?: boolean; stagger_prep?: boolean; category_order?: number[];
  order_types: string[]; category_ids: number[]; show_pos: boolean; show_online: boolean;
}
export interface KitchenStation { device_id: string; restaurant_id: number; name?: string; settings: KitchenStationSettings }
export const defaultKitchenSettings: KitchenStationSettings = {
  role:'expo',layout:'tiles',completion_scope:'all',columns:5,text_size:'medium',yellow_minutes:10,red_minutes:15,
  show_held:false,separate_held_counts:false,sort_items:'entry',order_types:['dine_in','pickup','delivery'],category_ids:[],show_pos:true,show_online:true,
};
/** Lists only configured, non-forgotten kitchen devices in the active restaurant. */
export async function listKitchenStations(rid:number):Promise<KitchenStation[]> {
  const data=await apiFetch<{stations:KitchenStation[]}>('/api/v1/orders/kds/stations',rid);
  if(!Array.isArray(data?.stations)) throw new Error('Incomplete kitchen station list');
  return data.stations;
}
/** Saves the profile only after server ownership and settings validation. */
export async function saveKitchenStation(rid:number,id:string,settings:KitchenStationSettings):Promise<KitchenStation> {
  const data=await apiFetch<{station:KitchenStation}>(`/api/v1/orders/kds/stations/${encodeURIComponent(id)}`,rid,{method:'PUT',body:JSON.stringify(settings)});
  if(!data?.station?.settings) throw new Error('Incomplete kitchen settings response');
  return data.station;
}

/** Reports Google Places availability for the restaurant's delivery form. */
export function getAddressAutocompleteConfig(restaurantId: number) {
  return apiFetch<{ available: boolean; enabled: boolean; provider: 'google' }>(
    `/api/v1/public/address-autocomplete/config?restaurant_id=${restaurantId}`,
    restaurantId,
  );
}

/** Exact approved, server-derived order message reviewed before a Twilio dispatch. */
export interface OrderWhatsAppPreview {
  send_blocked_reason?: 'not_due' | 'already_attempted';
  previous_status?: OrderWhatsAppPreview['status'];
 attachment?: { source: 'fixed' | 'receipt' | 'meta'; asset_id?: string; template_id?: string; filename: string; mime_type: string; format: 'IMAGE' | 'DOCUMENT' };
  id: string;
  kind: 'order_recap' | 'delivery_reminder' | 'satisfaction';
  status: 'ready' | 'sending' | 'accepted' | 'unknown' | 'sent' | 'delivered' | 'read' | 'failed';
  language: string;
  provider?: 'twilio' | 'meta';
  message: string;
  recipient: string;
  from: string;
}

/** Prepares a message using the active restaurant's saved order and configured template. */
export async function previewOrderWhatsApp(restaurantId: number, orderId: number, kind: OrderWhatsAppPreview['kind'], signal?: AbortSignal): Promise<OrderWhatsAppPreview> {
  return apiFetch<OrderWhatsAppPreview>(`/api/v1/restaurants/${restaurantId}/whatsapp/orders/${orderId}/preview`, restaurantId, {
    method: 'POST', body: JSON.stringify({ kind }), signal,
  });
}

export type OrderWhatsAppPreviewResult =
  | { order_id: number; preview: OrderWhatsAppPreview; error?: never }
  | { order_id: number; error: 'whatsapp_recipient_invalid' | 'whatsapp_preview_unavailable'; preview?: never };

export interface OrderWhatsAppBatchImage {
  templateId: string;
  file: Blob;
}

/** Prepares all selected orders and decodes the verified Meta header image once for the review. */
export async function previewOrderWhatsAppBatch(restaurantId: number, orderIds: number[], kind: OrderWhatsAppPreview['kind'], signal?: AbortSignal) {
  const { results, template_image: image } = await apiFetch<{
    results: OrderWhatsAppPreviewResult[];
    template_image?: { template_id: string; mime: string; data: string };
  }>(`/api/v1/restaurants/${restaurantId}/whatsapp/orders/preview`, restaurantId, {
    method: 'POST', body: JSON.stringify({ kind, order_ids: orderIds }), signal,
  });
  let templateImage: OrderWhatsAppBatchImage | undefined;
  if (image) {
    if (!['image/jpeg', 'image/png'].includes(image.mime) || !image.data || image.data.length > 4 * Math.ceil(5 * 1024 * 1024 / 3)) {
      throw new Error('Invalid WhatsApp template image');
    }
    const binary = atob(image.data);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < bytes.length; index++) bytes[index] = binary.charCodeAt(index);
    templateImage = { templateId: image.template_id, file: new Blob([bytes], { type: image.mime }) };
  }
  return { results, templateImage };
}

/** Confirms a reviewed dispatch; repeated requests with the same preview never resend it. */
export async function sendOrderWhatsApp(restaurantId: number, orderId: number, previewId: string): Promise<{ status: OrderWhatsAppPreview['status'] }> {
  return apiFetch(`/api/v1/restaurants/${restaurantId}/whatsapp/orders/${orderId}/send`, restaurantId, {
    method: 'POST', body: JSON.stringify({ preview_id: previewId }),
  });
}

/** Reads delivery evidence for an existing scoped dispatch without resending or rebuilding its preview. */
export function getOrderWhatsAppStatus(restaurantId: number, orderId: number, messageId: string): Promise<{ id: string; status: OrderWhatsAppPreview['status']; provider: 'twilio' | 'meta'; failure_code?: number; updated_at: string }> {
  return apiFetch(`/api/v1/restaurants/${restaurantId}/whatsapp/orders/${orderId}/messages/${encodeURIComponent(messageId)}`, restaurantId);
}

/** Recorded dispatch evidence. No historical message body or send time is inferred from the current order. */
export interface OrderWhatsAppHistoryEntry {
 attachment_source?: string; attachment_format?: string; attachment_filename?: string;
  id: string;
  kind: string;
  provider: 'twilio' | 'meta';
  status: Exclude<OrderWhatsAppPreview['status'], 'ready'>;
  failure_code?: number;
  updated_at: string;
  status_at?: string;
}

/** Stage notification stopped before contacting WhatsApp. It has no provider delivery evidence. */
export interface BlockedOrderWhatsAppAutomation {
  id: number;
  kind: string;
  template_name: string;
  updated_at: string;
}

/** Reads one page of tracked attempts without contacting the provider or sending a message. */
export async function getOrderWhatsAppHistory(restaurantId: number, orderId: number, before?: string): Promise<{ messages: OrderWhatsAppHistoryEntry[]; next_cursor: string; blocked_automations: BlockedOrderWhatsAppAutomation[]; blocked_automations_total: number }> {
  const data = await apiFetch<{ messages: OrderWhatsAppHistoryEntry[]; next_cursor: string; blocked_automations?: BlockedOrderWhatsAppAutomation[]; blocked_automations_total?: number }>(`/api/v1/restaurants/${restaurantId}/whatsapp/orders/${orderId}/messages${before ? `?before=${encodeURIComponent(before)}` : ''}`, restaurantId);
  if (!Array.isArray(data?.messages) || typeof data.next_cursor !== 'string') throw new Error('Incomplete message history');
  if (data.blocked_automations !== undefined && !Array.isArray(data.blocked_automations)) throw new Error('Incomplete blocked automation history');
  if (data.blocked_automations_total !== undefined && (!Number.isSafeInteger(data.blocked_automations_total) || data.blocked_automations_total < 0)) throw new Error('Incomplete blocked automation count');
  // Older APIs omit the additive blocked snapshot during a rolling release.
  return { ...data, blocked_automations: data.blocked_automations ?? [], blocked_automations_total: data.blocked_automations_total ?? data.blocked_automations?.length ?? 0 };
}


/** A private agenda entry; closure dates include both their first and last day. */
export interface RestaurantCalendarEvent {
  id: string;
  title: string;
  kind: 'catering' | 'closure' | 'other';
  start_date: string;
  end_date: string;
  all_day: boolean;
  start_time: string;
  end_time: string;
  location: string;
  notes: string;
  closed_services: ('pickup' | 'delivery' | 'dine_in')[];
  updated_at?: string;
}

export interface CalendarConflicts { orders: number; catering: number }

/** Loads the restaurant's private calendar in its effective timezone. */
export async function getRestaurantCalendar(restaurantId: number): Promise<{ events: RestaurantCalendarEvent[]; timezone: string; week_start_day?: number }> {
  return apiFetch(`/api/v1/restaurants/${restaurantId}/calendar`, restaurantId);
}

/** Saves one event; updates carry its last acknowledged version. */
export async function saveRestaurantCalendarEvent(restaurantId: number, event: RestaurantCalendarEvent): Promise<RestaurantCalendarEvent> {
  const editing = !!event.updated_at;
  const result = await apiFetch<{ event: RestaurantCalendarEvent }>(`/api/v1/restaurants/${restaurantId}/calendar${editing ? `/${encodeURIComponent(event.id)}` : ''}`, restaurantId, { method: editing ? 'PUT' : 'POST', body: JSON.stringify(event) });
  return result.event;
}

/** Removes the matching version without cancelling any orders or catering events. */
export async function deleteRestaurantCalendarEvent(restaurantId: number, event: RestaurantCalendarEvent): Promise<void> {
  await apiFetch(`/api/v1/restaurants/${restaurantId}/calendar/${encodeURIComponent(event.id)}`, restaurantId, { method: 'DELETE', body: JSON.stringify({ updated_at: event.updated_at }) });
}

/** Counts commitments overlapping a proposed full-day closure. */
export async function getCalendarConflicts(restaurantId: number, event: RestaurantCalendarEvent): Promise<CalendarConflicts> {
  return apiFetch(`/api/v1/restaurants/${restaurantId}/calendar/conflicts`, restaurantId, { method: 'POST', body: JSON.stringify(event) });
}

/** Fetch mandatory Google attribution for the visible map bounds. */
export function getDeliveryMapAttribution(restaurantId: number, bounds: { north: number; south: number; east: number; west: number; zoom: number }): Promise<{ copyright: string }> {
  const query = new URLSearchParams({ restaurant_id: String(restaurantId), ...Object.fromEntries(Object.entries(bounds).map(([key, value]) => [key, String(value)])) });
  return apiFetch(`/api/v1/public/delivery/map-viewport?${query}`, restaurantId);
}

/** Staff-selected reductions, separate from customer coupon codes. */
export interface POSDiscountDefinition {
  id: string; name: string; type: 'fixed' | 'percent'; variable: boolean;
  value: number; active: boolean; version: number;
}
/** Frozen check reduction displayed on saved kitchen batches. */
export interface POSDiscountSelection {
  id: string; name: string; type: 'fixed' | 'percent'; value: number; version: number;
}
/** Lists only the active restaurant's staff reduction catalogue. */
export async function listPOSDiscounts(rid: number): Promise<POSDiscountDefinition[]> {
  const result = await apiFetch<{ discounts: POSDiscountDefinition[] }>(`/api/v1/orders/pos-discounts?restaurant_id=${rid}`, rid);
  return result.discounts;
}
/** Creates or edits a revision; identical uncertain retries do not duplicate it. */
export async function savePOSDiscount(rid: number, value: POSDiscountDefinition): Promise<POSDiscountDefinition> {
  const { id, ...input } = value;
  const result = await apiFetch<{ discount: POSDiscountDefinition }>(`/api/v1/orders/pos-discounts/${encodeURIComponent(id)}?restaurant_id=${rid}`, rid, { method: 'PUT', body: JSON.stringify(input) });
  const saved = result.discount;
  if (saved.id !== id || saved.name !== value.name.trim() || saved.type !== value.type || saved.variable !== value.variable || saved.value !== value.value || saved.active !== value.active || saved.version < value.version) throw new Error('Unconfirmed staff discount');
  return saved;
}

// Carte drafts are private, revisioned and scoped to a canonical batch date.
export interface SaleStockLimit {
 menu_item_id: number; mode: '' | 'count' | 'measure' | 'per_variant'; unit: string;
 override: AvailabilityOverride; quantity: number | null; options?: Record<number, number | null>;
 expected_revision: number; reason?: string;
}
export interface SaleStockCounter { id: number; option_id: number; initial_quantity: number | null; committed: number }
export interface SaleStockSeries { id: number; menu_item_id: number; series_key: string; mode: SaleStockLimit['mode']; stock_from_recipe?: boolean; unit: string; override: AvailabilityOverride; revision: number; counters: SaleStockCounter[] }
export interface SaleStockRow { recipe_configured?: boolean; stored_mode?: SaleStockLimit['mode']; stored_unit?: string; item: MenuItem; managed: boolean; config: SaleStockSeries | null; previous: SaleStockSeries | null; sizes: OptionSetOption[]; availability: {availability_state: string; buildable_count: number | null} }
export interface SaleStockOverview {series_key: string; rows: SaleStockRow[]}
export interface SaleStockEvent {id: number; menu_item_id: number; item_name: string; option_name: string; series_key: string; kind: string; before_quantity: number | null; after_quantity: number | null; delta: number; actor_id: number; actor_name: string; order_id?: number; reason: string; created_at: string; previous_mode?: string; mode?: string; previous_override?: string; override?: string}
export interface CarteDraftGroup {
 key: string; id: number; parent_key?: string; name: string; image_url: string;
 pos_enabled: boolean; web_enabled: boolean; is_hidden: boolean; follows_menu_hours: boolean;
 hours: GroupAvailabilityHour[]; translations?: TranslationMap;
 banner_focal_x: number; banner_focal_y: number; banner_design?: BannerDesign | null; item_ids: number[];
}
export interface CarteDocument { name: string; description: string; pos_enabled: boolean; web_enabled: boolean; follows_restaurant_hours: boolean; hours: MenuAvailabilityHour[]; groups: CarteDraftGroup[]; stocks: SaleStockLimit[] }
export interface CarteDraftState {menu_id: number; series_key: string; revision: number; base_revision: number; base_fingerprint: string; published_revision: number; has_draft: boolean; updated_at?: string; published_at?: string; updated_by_id: number; is_weekly_rotating: boolean; payload: CarteDocument}
export interface CarteDraftInput {revision: number; base_revision: number; base_fingerprint: string; payload: CarteDocument}
const cartePath = (id: number, date: string, suffix: string) => `/api/v1/menu/menus/${id}/${suffix}?serie_date=${encodeURIComponent(date)}`;
export const getCarteDraft = (rid: number,id: number,date: string) => apiFetch<CarteDraftState>(cartePath(id,date,'draft'),rid);
export const saveCarteDraft = (rid: number,id: number,date: string,input: CarteDraftInput) => apiFetch<CarteDraftState>(cartePath(id,date,'draft'),rid,{method:'PUT',body:JSON.stringify(input)});
export const publishCarteDraft = (rid: number,id: number,date: string,revision: number) => apiFetch<CarteDraftState>(cartePath(id,date,'publish'),rid,{method:'POST',body:JSON.stringify({revision})});
export const discardCarteDraft = (rid: number,id: number,date: string,revision: number) => apiFetch<CarteDraftState>(cartePath(id,date,'draft/discard'),rid,{method:'POST',body:JSON.stringify({revision})});
export const previewCarteDraft = (rid: number,id: number,date: string,payload: CarteDocument) => apiFetch<{menu: Menu; private_preview: true}>(cartePath(id,date,'draft/preview'),rid,{method:'POST',body:JSON.stringify(payload)});
export const getSalesStock = (rid: number,date = '',itemId?: number) => apiFetch<SaleStockOverview>(`/api/v1/menu/sales-stock?serie_date=${encodeURIComponent(date)}${itemId ? `&item_id=${itemId}` : ''}`,rid);
export const getSalesStockHistory = (rid: number,filter: {itemId?: number; date?: string; before?: number; kind?: string}) => {
 const query = new URLSearchParams();if(filter.itemId)query.set('item_id',String(filter.itemId));if(filter.date)query.set('serie_date',filter.date);if(filter.before)query.set('before_id',String(filter.before));if(filter.kind)query.set('kind',filter.kind);
 return apiFetch<{events: SaleStockEvent[];next_cursor: number}>(`/api/v1/menu/sales-stock/history?${query}`,rid);
};
export const setSalesStock = (rid: number,date: string,input: SaleStockLimit) => apiFetch<SaleStockSeries>(`/api/v1/menu/items/${input.menu_item_id}/sales-stock?serie_date=${encodeURIComponent(date)}`,rid,{method:'PUT',body:JSON.stringify(input)});
/** Saves an operational override and/or product rule in one stock-locked transaction. */
export const setSalesStockAvailability = (rid: number,date: string,itemId: number,override: AvailabilityOverride | undefined,ruleId?: number) => apiFetch<void>(`/api/v1/menu/items/${itemId}/sales-stock/availability?serie_date=${encodeURIComponent(date)}`,rid,{method:'POST',body:JSON.stringify({override,availability_rule_id:ruleId})});

/** Saves remaining stock (empty mode selects recipe) and an optional profile atomically. */
export const restockSalesStock = (rid: number,date: string,input: SaleStockLimit & { availability_rule_id?: number }) => apiFetch<{revision: number}>(`/api/v1/menu/items/${input.menu_item_id}/sales-stock/restock?serie_date=${encodeURIComponent(date)}`,rid,{method:'POST',body:JSON.stringify({...input,...(input.mode===''?{stock_source:'recipe'}:{})})});


/** Personal actor snapshot for lifecycle requests; the token is memory-only. */
export interface LifecycleActorContext { actor_id: number; restaurant_id: number; api_origin: string; token: string }
/** Reject a mismatched stored profile instead of binding a new intent to another principal. */
export function captureLifecycleActor(restaurantId: number, expectedUserId?: number): LifecycleActorContext {
  const token = getToken(), user = getStoredUser(), claims = token ? parseJwtClaims(token) : null;
  if (!token || !user || !claims || claims.sub !== 'user-auth' || !Number.isSafeInteger(claims.user_id) || (claims.user_id as number) <= 0 || claims.user_id !== user.id || expectedUserId !== undefined && expectedUserId !== user.id || !Number.isSafeInteger(restaurantId) || restaurantId <= 0) throw new Error('lifecycleContextChanged');
  return { actor_id: user.id, restaurant_id: restaurantId, api_origin: API_URL, token };
}
/** Token rotation or actor replacement requires a fresh review, never an automatic replay. */
export function lifecycleActorCurrent(context: LifecycleActorContext): boolean {
  try { const current = captureLifecycleActor(context.restaurant_id, context.actor_id); return current.token === context.token && current.api_origin === context.api_origin; } catch { return false; }
}
/** Only explicit server refusal codes certify that this request did not commit. */
export class LifecycleOperationApiError extends Error {
  constructor(public status: number, public code: string) { super('lifecycleOperationFailed'); this.name = 'LifecycleOperationApiError'; }
}
async function lifecycleScopedFetch(context: LifecycleActorContext, path: string, input?: unknown, signal?: AbortSignal): Promise<unknown> {
  if (!lifecycleActorCurrent(context)) throw new Error('lifecycleContextChanged');
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, 20_000);
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) controller.abort();
  try {
    const response = await portalRequest(API_URL, `${API_URL}/api/v1/orders/lifecycle-v2${path}`, {
      method: input === undefined ? 'GET' : 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${context.token}`, 'X-Restaurant-ID': String(context.restaurant_id) },
      ...(input === undefined ? {} : { body: JSON.stringify(input) }),
    });
    if (!lifecycleActorCurrent(context)) throw new Error('lifecycleContextChanged');
    const body = await response.json().catch(() => null);
    if (!lifecycleActorCurrent(context)) throw new Error('lifecycleContextChanged');
    if (!response.ok) throw new LifecycleOperationApiError(response.status, body && typeof body.details?.code === 'string' ? body.details.code : 'lifecycle_operation_unconfirmed');
    return body;
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}
/** Read the exact order/bill/session reviewed by the operator without changing it. */
export function getLifecycleV2(context: LifecycleActorContext, scope: import('./orders/lifecycle-v2').LifecycleV2Scope, signal?: AbortSignal): Promise<unknown> {
  return lifecycleScopedFetch(context, `?${new URLSearchParams({ scope: scope.kind, id: scope.id })}`, undefined, signal);
}
/** Dispatch once; callers persist the immutable command before invoking this function. */
export function submitLifecycleV2(context: LifecycleActorContext, command: import('./orders/lifecycle-operations').LifecycleCommand): Promise<unknown> {
  const input = command.action === 'close_check' ? { request_id: command.request_id, scope: command.scope, expected_revision: command.expected_revision } : command;
  return lifecycleScopedFetch(context, command.action === 'close_check' ? '/close' : '/handoff', input);
}
/** Verify the same request after an uncertain response; this never replays it. */
export function verifyLifecycleV2(context: LifecycleActorContext, command: import('./orders/lifecycle-operations').LifecycleCommand): Promise<unknown> {
  return lifecycleScopedFetch(context, `/operations/${encodeURIComponent(command.request_id)}?${new URLSearchParams({ scope: command.scope.kind, id: command.scope.id })}`);
}

/** Reads the active restaurant's Sumit-only internal checkout capability. */
export function getInternalCheckoutCapabilities(restaurantId: number): Promise<{ enabled: boolean; hold_enabled?: boolean }> {
  return apiFetch(`/api/v1/public/internal-checkout-capabilities?restaurant_id=${restaurantId}`, restaurantId);
}

/** Opens or resumes the one hosted Sumit page bound to a prepared order. */
export async function payInternalCheckout(restaurantId: number, orderId: number, receiptToken: string, expectedEventRevision?: number, holdConsent?: {authorize_hold:boolean;expected_hold_amount_minor:number}): Promise<{ payment_url: string; completed?: boolean }> {
  const provider = 'sumit';
  const { data, telemetry } = await commerceRequest<{ payment_url: string; completed?: boolean }>(
    `/api/v1/public/orders/${orderId}/internal-checkout?restaurant_id=${restaurantId}`, restaurantId, {
    method: 'POST', headers: { 'X-Receipt-Token': receiptToken }, body: JSON.stringify({expected_event_revision:expectedEventRevision,...holdConsent}),
  }, { event: 'payment_link.create_failed', provider });
  reportCommercePaymentLink(data?.payment_url, { ...telemetry, provider }, data?.completed !== true);
  return data;
}

/** Capture a cash guarantee only on explicit staff confirmation, or verify its state. */
export function cashGuaranteeAction(restaurantId: number, orderId: number, action: 'capture' | 'refresh'): Promise<{ order: Order }> {
  return apiFetch(`/api/v1/orders/${orderId}/cash-guarantee/${action}`, restaurantId, { method: 'POST', body: JSON.stringify(action === 'capture' ? { confirm: true } : {}) });
}

/** The server calendar used by the read-only ordering simulation. */
export interface AvailabilitySimulationCalendar {
  enabled: boolean;
  prepared_stock_applied?: boolean;
  evaluated_at?: string;
  timezone?: string;
  delivery_mode?: DeliverySchedule['mode'];
  slots_by_date: Record<string, { start: string; end: string }[]>;
  lead_time_minutes: number;
  constrained_by?: { menu_item_id: number; name: string; lead_time_minutes: number };
  delivery_day_policies?: Record<string, { mode: DeliverySchedule['mode']; estimated_windows?: { start: string; end: string }[]; unavailable_reason?: string }>;
}

/** Current server clock in the effective restaurant timezone for simulations. */
export interface OrderingSimulationClock { ordered_at: string; timezone: string }
/** Loads a fresh server reference without changing restaurant settings. */
export async function getOrderingSimulationClock(restaurantId: number): Promise<OrderingSimulationClock> {
  const clock = await apiFetch<OrderingSimulationClock>('/api/v1/delivery/ordering-simulation', restaurantId, { cache: 'no-store' });
  if (!clock?.timezone || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:/.test(clock.ordered_at) || !Number.isFinite(Date.parse(clock.ordered_at))) throw new Error('Incomplete simulation clock');
  new Intl.DateTimeFormat('en', { timeZone: clock.timezone });
  return clock;
}

/** Computes saved calendars at a restaurant-local ordering minute without creating an order. */
export async function simulateOrderingAvailability(restaurantId: number, input: { service: 'pickup' | 'delivery'; address: string; date: string; orderedAt: string; items: { id: number; quantity: number }[] }): Promise<{ calendar?: AvailabilitySimulationCalendar; deliverable: boolean; resolved: boolean; zone_id?: number; delivery_fee?: number; reason?: string }> {
  const result = await apiFetch<{ schedule?: AvailabilitySimulationCalendar; deliverable: boolean; resolved: boolean; zone_id?: number; delivery_fee?: number; reason?: string }>('/api/v1/delivery/ordering-simulation', restaurantId, {
    method: 'POST', body: JSON.stringify({ service: input.service, address: input.address.trim(), ordered_at: input.orderedAt, items: input.items }),
  });
  if (!result || typeof result.deliverable !== 'boolean' || typeof result.resolved !== 'boolean') throw new Error('Incomplete ordering simulation');
  return { ...result, calendar: result.schedule };
}

/** Saves the internal carte classification independently from publication. */
export function setMenuEventUsage(restaurantId: number, menuId: number, isCatering: boolean): Promise<{ is_catering: boolean }> {
 return apiFetch(`/api/v1/menu/menus/${menuId}/event-usage?restaurant_id=${restaurantId}`,restaurantId,{method:'PUT',body:JSON.stringify({is_catering:isCatering})});
}

/** Reconciles an existing event transaction without creating a new payment. */
export function reconcileEventPayment(restaurantId:number,orderId:number,transactionId:string):Promise<{payment_status:PaymentStatus}>{return apiFetch(`/api/v1/orders/${orderId}/event-payment/reconcile?restaurant_id=${restaurantId}`,restaurantId,{method:'POST',body:JSON.stringify({transaction_id:transactionId})});}

/** Saves one restaurant-owned event editor delta atomically against its reviewed version. */
export async function editEventOrder(restaurantId:number,orderId:number,input:{expected_updated_at:string;event_config?:OrderEventConfig;add:CreateOrderItemInput[];update:{id:number;input:CreateOrderItemInput}[];remove:number[];combos:{group:string;input:Parameters<typeof replaceOrderCombo>[3]}[];fulfillment?:Parameters<typeof updateOrderFulfillment>[2];discount?:{remove?:boolean;type?:'fixed'|'percent';value?:number;reason?:string}}):Promise<Order>{
 const result=await apiFetch<{order:Order}>(`/api/v1/orders/${orderId}/event`,restaurantId,{method:'PUT',body:JSON.stringify(input)});return result.order;
}

/** Rechecks the event's existing bank authorization without reserving or debiting again. */
export async function reconcileEventHold(restaurantId: number, orderId: number): Promise<{ hold: NonNullable<OrderEventConfig['hold']> }> {
  const provider = 'sumit';
  const { data } = await commerceRequest<{ hold: NonNullable<OrderEventConfig['hold']> }>(
    `/api/v1/orders/${orderId}/event-hold/reconcile`, restaurantId, { method: 'POST', body: '{}' },
    { event: 'payment.failed', provider },
  );
  return data;
}

/** Optional weekly sales window for a single, non-replenishing prepared pool. */
export interface PreparedStockPlan {
  group_name: string;
  weekdays: number[];
  pickup: boolean;
  delivery: boolean;
  mode: 'same_day' | 'advance';
  days_before: number;
  opens_at: string;
  closes_at: string;
}

/** Independent remaining shelf stock; null disables the opt-in pool. */
export interface PreparedStock { plan?: PreparedStockPlan | null; today?: string; plan_supported?: boolean; available_until: string; quantity: number | null; revision: number }
/** Read the selected restaurant's current shelf quantity before editing. */
export async function getPreparedStock(rid: number, itemId: number): Promise<PreparedStock> {
  return apiFetch<PreparedStock>(`/api/v1/menu/items/${itemId}/prepared-stock`, rid);
}
/** Save a reviewed remaining quantity, rejecting concurrent reservation changes. */
export async function setPreparedStock(rid: number, itemId: number, quantity: number | null, revision: number, availableUntil: string, plan?: PreparedStockPlan | null): Promise<PreparedStock> {
  return apiFetch<PreparedStock>(`/api/v1/menu/items/${itemId}/prepared-stock`, rid, { method: 'PUT', body: JSON.stringify({quantity, expected_revision: revision, available_until: availableUntil, plan}) });
}

// ─── Private Foody software offer (sandbox) ──────────────────────────────────

export type FoodyBillingCycle = 'monthly' | 'annual';
export type FoodyBillingPrice = { net_minor: number; vat_minor: number; total_minor: number };
export type FoodyBillingOffer = {
  owner_selected?: boolean;
  commercial_source?: { kind: string; valid_until?: string };
  id: number; version: number; title: string; includes: string; terms: string; start_date: string;
 scope?: {modules:FoodyModule[];capabilities:string[];seats:FoodySeatLimits};
  previous_offer_id?: number; upgrade_minor?: number; upgrade_period_end?: string; upgrade_cycle?: FoodyBillingCycle;
  monthly: FoodyBillingPrice; annual: FoodyBillingPrice;
};
export type FoodyModule = 'restaurant' | 'ordering' | 'kitchen';
export type FoodySeatLimits = { pos_users_unlimited?: boolean; pos: number; chef: number; kds: number; employees?: number | null; pos_devices?: number | null };
export type FoodyModuleAccess = {
  plan_id?: string;
  plan_name?: Record<'en' | 'fr' | 'he', string>;
 enforced?: boolean;
 capabilities?: string[];
 feature_paths?: Record<string, string>;
 feature_names?: Record<string, Record<'en' | 'fr' | 'he', string>>;
 available_offers?: { id: string; name: Record<'en' | 'fr' | 'he', string>; capabilities: string[]; monthly_minor: number }[];
  status: 'pending' | 'trial' | 'active' | 'expired';
  modules: FoodyModule[];
  seats: FoodySeatLimits;
  trial_ends_at?: string;
};
export type FoodyBillingOnboarding = {
  inherited_access?: boolean;
  mode: 'public' | 'private';
  trial_days: number;
  trial_allowed: FoodyModule[];
  selection: FoodyModule[];
  licences: FoodySeatLimits;
  access: FoodyModuleAccess;
  catalog: FoodyCommercialCatalog;
};
export type FoodyBillingView = {
  environment?: 'sandbox' | 'production';
  plan_catalog?: FoodyCommercialCatalog;
  lifecycle?: {state: 'available'|'paid'|'trial'|'expired'; trial_end?: string};
  offer: FoodyBillingOffer | null;
  onboarding?: FoodyBillingOnboarding;
  accepted_offer: FoodyBillingOffer | null;
  agreement: { offer_id: number; cycle: FoodyBillingCycle; period_end: string; renews: boolean; card_last_four?: string } | null;
  payment: { id: number; offer_id: number; cycle: FoodyBillingCycle; accept_renewal?: boolean; recurring_sale?: boolean; status: 'creating' | 'pending' | 'review' | 'paid' | 'failed' | 'cancelled'; amount_minor: number; reference: string } | null;
  checkout_enabled: boolean;
  monthly_enabled: boolean;
  annual_renewal_enabled?: boolean;
  due: boolean;
  can_resume: boolean;
  registration_minor?: number;
  recurring_sale_enabled?: boolean;
  standing_order_signup_minor?: number;
  monthly_first_charge_on_signup?: boolean;
  scheduled_charge_at?: string;
  can_pay_registered_card?: boolean;
};

export type FoodyBillingUsage = {
  month: string;
  observed: Record<string, number>; complete: boolean;
};

function foodyBillingPath(restaurantId: number) {
  return '/api/v1/restaurants/' + restaurantId + '/foody-billing';
}

export type FoodyDocumentState = 'external' | 'pending' | 'ready' | 'review' | 'legacy';
export interface FoodySubscriptionDocument {
  payment_id: number; title: string; cycle: FoodyBillingCycle; kind: 'checkout' | 'upgrade' | 'renewal';
  paid_at: string; period_start: string; period_end?: string;
  price: { net_minor: number; vat_minor: number; total_minor: number };
  issue_state: FoodyDocumentState; mail_state: 'off' | 'pending' | 'sending' | 'sent' | 'review'; number?: number;
  verifone_invoice?: boolean; resend_available?: boolean;
}
export interface FoodyDocumentPage {
  documents: FoodySubscriptionDocument[]; has_more: boolean; environment: 'sandbox' | 'production';
  issuer_configured: boolean; email_available: boolean; email_enabled: boolean;
  native_invoices?: boolean; archive_connected?: boolean;
}

/** List the owner's subscription documents and the delivery options for this pilot. */
export function getFoodyDocuments(rid: number, query: URLSearchParams, signal?: AbortSignal): Promise<FoodyDocumentPage> {
  return apiFetch(foodyBillingPath(rid) + '/documents?' + query.toString(), rid, { signal, cache: 'no-store' });
}

/** Retrieve the bytes of a previously issued Invoice4U document or a monthly archive. */
export async function downloadFoodyDocuments(rid: number, selection: { payment: number } | { month: string }, signal?: AbortSignal): Promise<Blob> {
  const single = 'payment' in selection;
  const path = single ? '/' + selection.payment + '/pdf' : '/archive?month=' + encodeURIComponent(selection.month);
  const response = await apiResponse(foodyBillingPath(rid) + '/documents' + path, rid, { cache: 'no-store', signal });
  if (response.headers.get('content-type') !== (single ? 'application/pdf' : 'application/zip')) throw new ApiError('foody_document_invalid', 502);
  return response.blob();
}

/** Record the owner's consent to send confirmations and documents to the QA mailbox. */
export function setFoodyDocumentDelivery(rid: number, enabled: boolean): Promise<void> {
  return apiFetch(foodyBillingPath(rid) + '/document-delivery', rid, { method: 'PUT', body: JSON.stringify({ enabled }) });
}

/** Queue a new delivery of the same archived PDF. */
export function resendFoodyDocument(rid: number, payment: number): Promise<void> {
  return apiFetch(foodyBillingPath(rid) + '/documents/' + payment + '/resend', rid, { method: 'POST' });
}

/** Return the authenticated owner's private offer, if available. */
export function getFoodyBilling(rid: number, signal?: AbortSignal): Promise<FoodyBillingView> {
  return apiFetch(foodyBillingPath(rid), rid, { cache: 'no-store', signal });
}

/** Confirms the public selection or starts the private trial for the signed-in owner. */
export function selectFoodyOnboarding(rid: number, input: { modules?: FoodyModule[]; plan_id?: string; extra_pos_licences?: number; extra_licences?: Record<string, number> }): Promise<FoodyBillingView> {
  return apiFetch(foodyBillingPath(rid) + '/onboarding', rid, { method: 'POST', body: JSON.stringify(input) });
}

/** Save the owner's public catalogue choice for a separate checkout. */
export function selectFoodyPublicPlan(rid: number, input: {
  modules: FoodyModule[]; plan_id: string; extra_pos_licences: number; extra_licences: Record<string, number>;
  catalog_version: string; expected_offer_id: number;
}): Promise<FoodyBillingView> {
  return apiFetch(foodyBillingPath(rid) + '/select-plan', rid, { method: 'POST', body: JSON.stringify(input) });
}

/** Authorize a specific offer version and ask for the hosted checkout URL. */
export function startFoodyBillingCheckout(rid: number, input: {
  offer_id: number; cycle: FoodyBillingCycle; accept_terms: true; accept_renewal: boolean; accept_standing_order?: true;
  accept_first_charge_on_signup?: true; accept_recurring_sale?: true; accept_live_payment?: true; locale: string;
}): Promise<{ checkout_url: string }> {
  return apiFetch(foodyBillingPath(rid) + '/checkout', rid, { method: 'POST', body: JSON.stringify(input) });
}

/** Read back an existing attempt without initiating a payment. */
export function reconcileFoodyBilling(rid: number, signal?: AbortSignal): Promise<FoodyBillingView> {
  return apiFetch(foodyBillingPath(rid) + '/reconcile', rid, { method: 'POST', signal });
}

/** Pay the accepted amount with the card verified for this specific attempt. */
export function payFoodyBillingRegisteredCard(rid: number, paymentId: number): Promise<FoodyBillingView> {
  return apiFetch(foodyBillingPath(rid) + '/pay-registered-card', rid, {
    method: 'POST', body: JSON.stringify({ payment_id: paymentId }),
  });
}

/** Stop subsequent monthly debits while keeping the paid period. */
export function stopFoodyBillingRenewal(rid: number): Promise<FoodyBillingView> {
  return apiFetch(foodyBillingPath(rid) + '/stop-renewal', rid, { method: 'POST' });
}

/** Read observed usage without any billable amount. */
export function getFoodyBillingUsage(rid: number, signal?: AbortSignal): Promise<FoodyBillingUsage> {
  return apiFetch(foodyBillingPath(rid) + '/usage', rid, { cache: 'no-store', signal });
}

export type FoodyCommercialCatalog = {
 capabilities?: {key:string;category:string}[];
 version: string; currency: 'ILS'; revision: number; minimum_trial_days: number; extra_pos_minor: number;
 products: {id: FoodyModule;name:Record<'en'|'fr'|'he',string>;monthly_minor:number;included:FoodySeatLimits;capabilities?:string[]}[];
 plans?: {id:string;name:Record<'en'|'fr'|'he',string>;modules:FoodyModule[];monthly_minor:number;included:FoodySeatLimits;capabilities?:string[];published:boolean;automatic?:boolean;recommended?:boolean}[];
 tariffs?: {id:string;name:Record<'en'|'fr'|'he',string>;amount_minor:number|null;unit:string}[];
};
/** Loads the current public catalogue for a possible addition, without changing the accepted offer. */
export function getFoodyCommercialCatalog(rid:number,signal?:AbortSignal):Promise<FoodyCommercialCatalog>{return apiFetch(foodyBillingPath(rid)+'/catalog',rid,{signal,cache:'no-store'});}
/** Prepares an incremental offer for review. It grants no additional access before confirmed payment. */
export function prepareFoodyUpgrade(rid:number,input:{catalog_version:string;modules?:FoodyModule[];plan_id?:string;extra_licences:Record<string,number>}):Promise<FoodyBillingView>{return apiFetch(foodyBillingPath(rid)+'/upgrade',rid,{method:'POST',body:JSON.stringify(input)});}
/** Reads the same tenant-scoped counters used to check employee and POS-device limits. */
export function getFoodyLicences(rid:number,signal?:AbortSignal):Promise<{used:FoodyLicenceUsage;limits:FoodySeatLimits}|null>{return apiFetch('/api/v1/restaurants/'+rid+'/licences',rid,{signal,cache:'no-store'});}
export type FoodyLicenceUsage={employees:number;pos:number;chef:number;pos_devices:number;kds:number};
/** Completes a second-factor challenge before the normal session persistence. */
async function resolveMFASignIn(reply: MFAReply, prompt?: MFAPrompt, baseURL = API_URL): Promise<MFAResponse> {
  if (!isMFAChallenge(reply)) return requireCompleteAuth(reply);
  if (!prompt || !reply.challenge) throw new Error('Second-factor sign-in required');
  let current = reply;
  return prompt(reply, async (code) => {
    const response = await portalRequest(API_URL, `${baseURL}/api/v1/auth/mfa/verify`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challenge: current.challenge, code }),
      credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error('Second-factor verification failed');
    const next = await response.json() as MFAReply;
    if (isMFAChallenge(next) && next.challenge) { current = next; return next; }
    return requireCompleteAuth(next);
  });
}

/** Returns the current activation and MFA state without secrets. */
export function getAuthSecurityStatus(): Promise<{ enabled: boolean; mfa_verified: boolean; email_verified_session?: boolean; app_configured?: boolean; can_add_email?: boolean }> {
  return apiFetch('/api/v1/auth/security');
}

/** Rotates the emailed code for this pending sign-in proof. */
export async function resendEmailMFA(challenge: string, locale: string): Promise<void> {
  const response = await portalRequest(API_URL, `${API_URL}/api/v1/auth/mfa/email/resend`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ challenge, locale }),
    credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new ApiError('email_resend_failed', response.status);
}
/** Confirms the current user's additional or replacement factor before persisting the new session. */
export async function configureSecondFactor(method: 'email' | 'app', password: string, prompt: MFAPrompt, locale: string): Promise<void> {
  const remember = typeof window !== 'undefined' && localStorage.getItem(SESSION_KEY) !== null;
  const route = method === 'email' ? '/api/v1/auth/mfa/email/enroll' : '/api/v1/auth/mfa/replace';
  const reply = await apiFetch<MFAReply>(route, undefined, { method: 'POST', body: JSON.stringify({ password, locale }) });
  const data = await resolveMFASignIn(reply, prompt);
  if (method === 'email') return;
  const ids = (parseJwtClaims(data.token)?.restaurant_ids as number[]) ?? [];
  const session = await bindPortalSession(API_URL, data.token, remember);
  persistSession(session, data.user, ids, remember);
}

// ── Kitchen traceability register ──────────────────────────────────────────
export type FoodLotKind = 'receipt' | 'prep' | 'product' | 'dispatch';

export interface FoodLot {
  id: number;
  kind: FoodLotKind;
  product_id: number;
  code: string;
  name: string;
  unit: string;
  quantity: number;
  remaining: number;
  occurred_at: string;
  expires_at: string;
  timezone: string;
  operator: string;
  recorded_by: number;
  recorded_at: string;
  supplier?: string;
  supplier_lot?: string;
  label_expiry?: string;
  receipt_id?: number;
  prep_transaction_id?: number;
  disposition?: string;
  temperature?: number;
  supplier_approved?: boolean;
  condition_ok?: boolean;
  allergens?: string;
  destination?: string;
  document?: string;
  notes?: string;
  targets?: TraceComponent[];
}

export interface TraceComponent {
  kind: 'receipt' | 'prep';
  product_id: number;
  name: string;
  unit: string;
  per_unit: number;
}

export interface TraceRecipe {
  name: string;
  unit: string;
  shelf_life_hours: number;
  components: TraceComponent[];
  variants: {id: number; name: string}[];
}

export interface FoodLotEntry {
  request_key: string;
  kind: FoodLotKind;
  product_id?: number;
  option_id?: number;
  quantity: number;
  occurred_at: string;
  expires_at?: string;
  supplier?: string;
  supplier_lot?: string;
  receipt_id?: number;
  prep_transaction_id?: number;
  disposition?: string;
  temperature?: number;
  supplier_approved?: boolean;
  condition_ok?: boolean;
  allergens?: string;
  destination?: string;
  document?: string;
  notes?: string;
  inputs?: {id: number; quantity: number}[];
}

export interface KitchenTraceMovement {
  id: number;
  kind: 'receipt' | 'prep';
  product_id: number;
  name: string;
  unit: string;
  quantity: number;
  occurred_at: string;
  supplier?: string;
}

export interface FoodLotReport {
  day?: string;
  timezone: string;
  root_id: number;
  generated_at: string;
  site: string;
  lots: FoodLot[];
  pending?: KitchenTraceMovement[];
  uses: {output_id: number; source_id: number; quantity: number}[];
}

/** Lists registered lots or the lots eligible at a site-local production time. */
export function listFoodLots(rid: number, filters: {search?: string; available_at?: string; kind?: FoodLotKind; before?: string} = {}) {
  return apiFetch<FoodLot[]>(`/api/v1/kitchen/traceability/lots?${new URLSearchParams(filters)}`, rid);
}

/** Loads the registered ingredient targets for a prep or menu recipe. */
export function getTraceRecipe(rid: number, kind: 'prep' | 'product', id: number, option: number) {
  return apiFetch<TraceRecipe>(`/api/v1/kitchen/traceability/recipes/${kind}/${id}?option_id=${option}`, rid);
}

/** Saves an observed event and its actual lot allocations atomically. */
export function recordFoodLot(rid: number, entry: FoodLotEntry) {
  return apiFetch<FoodLot>('/api/v1/kitchen/traceability/lots', rid, {method: 'POST', body: JSON.stringify(entry)});
}

/** Reads the immutable relationships behind an inspection sheet. */
export function getFoodLotReport(rid: number, id: number) {
  return apiFetch<FoodLotReport>(`/api/v1/kitchen/traceability/lots/${id}/report`, rid, { cache: 'no-store' });
}

/** Opens one local day of register entries and all their upstream evidence. */
export function getDailyFoodReport(rid: number, day: string) {
  return apiFetch<FoodLotReport>(`/api/v1/kitchen/traceability/daily?date=${encodeURIComponent(day)}`, rid, { cache: 'no-store' });
}

/** Masked account configuration for AI usage. */
export interface AIProviderStatus {
  provider: '' | 'openai' | 'anthropic';
  demo_enabled: boolean;
  openai_configured: boolean;
  anthropic_configured: boolean;
  source: 'foody' | 'restaurant' | 'none';
  effective_provider: '' | 'openai' | 'anthropic';
}

/** Load the restaurant's AI billing account and key-presence flags. */
export function getAIProvider(id: number, signal?: AbortSignal) {
  return apiFetch<AIProviderStatus>(`/api/v1/restaurants/${id}/ai-provider`, id, { signal, cache: 'no-store' });
}

/** Change the restaurant's selected account or its write-only keys. */
export function saveAIProvider(id: number, input: { provider: AIProviderStatus['provider']; openai_key?: string; anthropic_key?: string }) {
  return apiFetch<AIProviderStatus>(`/api/v1/restaurants/${id}/ai-provider`, id, { method: 'PUT', body: JSON.stringify(input) });
}

/** Summary linked through orders at one restaurant, with no global account identifier. */
export interface CustomerLoyalty {
  member_id?: string;
  manual?: number;
  account: 'unlinked' | 'linked' | 'multiple';
  membership?: 'active' | 'closed' | 'none';
  joined_at?: string;
  last_earned_at?: string;
  unit?: 'points' | 'visits';
  balance: number;
  earned: number;
  threshold?: number;
  available: number;
  redeemed: number;
}

/** Read the visible customers in batches without putting phone numbers in the URL. */
export async function getCustomerLoyalty(restaurantId: number, phones: string[], signal: AbortSignal) {
  const byPhone = new Map<string, CustomerLoyalty>();
  const contacts = Array.from(new Set(phones.filter(p => /\d/.test(p) && new TextEncoder().encode(p).length <= 80)));
  for (let i = 0; i < contacts.length; i += 100) {
    const batch = contacts.slice(i, i + 100);
    const data = await apiFetch<{ customers: CustomerLoyalty[] }>('/api/v1/loyalty/customer-summaries', restaurantId, {
      method: 'POST', cache: 'no-store', signal, body: JSON.stringify({ phones: batch }),
    });
    if (!Array.isArray(data.customers) || data.customers.length !== batch.length) throw new Error('invalid_loyalty_summary');
    data.customers.forEach((item, index) => {
      if (!item || !['linked','multiple','unlinked'].includes(item.account) ||
          (item.account === 'linked' && !['none','active','closed'].includes(item.membership ?? '')) ||
          (item.membership && item.membership !== 'none' && (!item.joined_at || !Number.isFinite(Date.parse(item.joined_at)) ||
            (item.last_earned_at && !Number.isFinite(Date.parse(item.last_earned_at))) ||
            !['points','visits'].includes(item.unit ?? '') || ![item.balance,item.earned,item.threshold,item.available,item.redeemed].every(Number.isSafeInteger)))) {
        throw new Error('invalid_loyalty_summary');
      }
      byPhone.set(batch[index], item);
    });
  }
  return byPhone;
}

/** Restaurant-scoped correction journal. Private reasons never reach the customer. */
export type LoyaltyAdjustmentPanel = {
  member_id:string;
  program_version_id:string;
  revision:number;
  unit:'points'|'visits';
  threshold:number;
  balance:number;
  adjustments: Array<{created_at:string;delta:number;balance:number;actor:string;reason:string;order_id?:number}>;
};

export type LoyaltyAdjustment = {
  request_id:string;
  program_version_id:string;
  expected_revision:number;
  order_id?:number;
  delta:number;
  reason:string;
};

const adjustmentPath=(member:string)=>'/api/v1/loyalty/members/'+encodeURIComponent(member)+'/adjustments';

/** Read the current card revision before writing a signed correction. */
export async function getLoyaltyAdjustments(rid:number,member:string,signal:AbortSignal) {
  const data=await apiFetch<LoyaltyAdjustmentPanel>(adjustmentPath(member),rid,{signal,cache:'no-store'});
  if (data.member_id !== member || !data.program_version_id || !Number.isSafeInteger(data.revision) || data.revision < 1 ||
    !Number.isSafeInteger(data.balance) || !Number.isSafeInteger(data.threshold) || data.threshold<1 ||
    !['points','visits'].includes(data.unit) || !Array.isArray(data.adjustments) ||
    data.adjustments.some(r=>!Number.isSafeInteger(r.delta) || !Number.isSafeInteger(r.balance) || typeof r.reason!=='string' ||
      typeof r.actor!=='string' || !Number.isFinite(Date.parse(r.created_at)))) throw new Error('invalid_adjustment_panel');
  return data;
}

/** Submit one journal entry. Reuse the same request ID if the response is lost. */
export async function postLoyaltyAdjustment(rid:number,member:string,body:LoyaltyAdjustment){
  const result=await apiFetch<{balance:number;revision:number;issued:number;revoked:number}>(adjustmentPath(member),rid,{
    method:'POST',cache:'no-store',body:JSON.stringify(body)
  });
  if(result.revision!==body.expected_revision+1||![result.balance,result.issued,result.revoked].every(Number.isSafeInteger))throw new Error('invalid_adjustment_response');
  return result;
}

/** Bind mail administration to the same restaurant in both the URL and the session header. */
export function restaurantEmailAPI(restaurantId: number) {
  return function emailRequest<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    return apiFetch<T>(`/api/v1/restaurants/${restaurantId}/emails${path}`, restaurantId, {
      method, cache: 'no-store', body: body === undefined ? undefined : JSON.stringify(body),
    });
  };
}

/** One monthly provider aggregate. Input tokens include cached reads and writes. */
export interface AIUsageRow {
  restaurant_id: number
  restaurant_name?: string
  month: string
  feature: string
  provider: string
  payer: 'foody' | 'restaurant'
  model: string
  rate_version: string
  calls: number
  failed_calls: number
  unpriced_calls: number
  input_tokens: number
  cached_tokens: number
  cache_write_tokens: number
  output_tokens: number
  image_input_tokens: number
  images: number
  audio_millis: number
  searches: number
  characters: number
  pages: number
  cost_nano_usd: number
  foody_tokens?: number
}

/** Only excess Foody tokens have a price, expressed in agorot before VAT. */
export interface AISimulation {
  restaurant_id: number
  revision: number
  included: number
  used: number
  remaining: number
  overage_tokens: number
  extra_token_minor: number
  overage_minor: number
  unpriced_calls: number
  lines: Record<string, {
    calls: number
    unpriced_calls: number
    cost_nano_usd: number
    credits: number
    free: boolean
  }>
}

/** Measured provider usage with an optional estimate for the current UTC month. */
export interface AIUsageReport {
  simulation?: AISimulation
  simulation_unavailable?: boolean
  month: string
  currency: 'USD'
  rows: AIUsageRow[]
}

/** Read the signed-in owner's usage for this restaurant and UTC month. */
export async function getAIUsage(id: number, month: string, signal: AbortSignal) {
  const report = await apiFetch<AIUsageReport>(`/api/v1/restaurants/${id}/ai-usage?month=${encodeURIComponent(month)}`, id, { signal, cache: 'no-store' })
  if (report.month !== month || report.currency !== 'USD' || !Array.isArray(report.rows) ||
      (report.simulation && report.simulation.restaurant_id !== id) ||
      report.rows.some(row => row.restaurant_id !== id || row.month !== month)) {
    throw new Error('Unexpected AI usage scope')
  }
  if (report.simulation && !Number.isFinite(report.simulation.unpriced_calls)) {
    return { ...report, simulation: undefined, simulation_unavailable: true }
  }
  return report
}
