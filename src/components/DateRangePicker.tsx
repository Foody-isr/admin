'use client';

import { useContext, useEffect, useId, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  HistoryIcon,
  SlidersHorizontalIcon,
} from 'lucide-react';
import { clampWeekStartDay, getWeekStart, getWeekEnd, isoDate, restaurantCalendarDay, type WeekStartDay } from '@/lib/weeks';
import { RestaurantTimezone, RestaurantWeekStart } from '@/lib/restaurant-timezone-context';
import { useI18n } from '@/lib/i18n';
import {
  getDisplayPreferences,
  updateDisplayPreferences,
  type DateBasis,
  type DisplayPreferencePatch,
  type DisplayPreferences,
  type FulfillmentSeries,
} from '@/lib/api';
import { SeriesDayEditor } from '@/components/orders/SeriesDayEditor';
import Modal from '@/components/Modal';
import { rangeForSeries } from '@/lib/series';
import { Button, buttonVariants } from '@/components/ds';
import { cn } from '@/lib/utils';

// ─── Types ─────────────────────────────────────────────────────────────────

export interface DateRange {
  from: Date;
  to: Date;
  seriesKey?: string;
  serviceDay?: string;
  followCurrent?: boolean;
}

export interface DateRangeChangeOptions {
  /** Store this as fixed dates even when it happens to match a rolling preset. */
  literal?: boolean;
}

interface DateRangePickerProps {
  /** Optional compact trigger for embedded dashboard filters. */
  triggerContent?: React.ReactNode;
  triggerClassName?: string;
  triggerPrefix?: string;
  value: DateRange;
  onChange: (range: DateRange, options?: DateRangeChangeOptions) => void;
  /** First day of the week (0=Sun … 6=Sat). Drives "This/Last week" presets
   *  and the calendar-grid column order. Defaults to Sunday. */
  weekStartDay?: number;
  /** Weekday numbers (0=Sun … 6=Sat) the restaurant operates on. Cells whose
   *  day-of-week is not in this list are visually muted (still selectable).
   *  Omit to keep every cell at full opacity. */
  workdays?: number[];
  /** Enables per-member shortcut visibility preferences for this restaurant. */
  restaurantId?: number;
  /** Preferred dropdown edge before viewport collision handling, mirrored in RTL. */
  align?: 'left' | 'right';
  /** Optional date-field selector. When supplied, it is rendered in this same
   *  popover so callers expose one coherent date filter instead of two menus. */
  basis?: DateBasis;
  onBasisChange?: (basis: DateBasis) => void;
  /** Which page has a personal default, and how to apply the saved basis. */
  defaultBasisPreference?: { page: 'orders' | 'dashboard'; onSaved: (basis: DateBasis) => void };
  /** Fulfilment dates shown in Series mode. Dates must be ISO YYYY-MM-DD. */
  series?: FulfillmentSeries[];
  seriesStatus?: 'loading' | 'ready' | 'error';
  onSeriesUpdated?: () => void;
  /** Start on the operational batch and follow rollover while it stays selected. */
  defaultToCurrentSerie?: boolean;
}

// ─── Helpers ───────────────────────────────────────────────────────────────

/** Locale-independent DD/MM/YYYY — matches the FR/HE audience (07/05 = 7 May). */
function fmt(d: Date): string {
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function startOfDay(d: Date): Date {
  const r = new Date(d);
  r.setHours(0, 0, 0, 0);
  return r;
}

function endOfDay(d: Date): Date {
  const r = new Date(d);
  r.setHours(23, 59, 59, 999);
  return r;
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function inRange(d: Date, from: Date, to: Date): boolean {
  const t = d.getTime();
  return t >= startOfDay(from).getTime() && t <= endOfDay(to).getTime();
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

/** Calendar column for the 1st of a month, given the configured first day of the week. */
function firstColumn(year: number, month: number, weekStartDay: WeekStartDay): number {
  return (new Date(year, month, 1).getDay() - weekStartDay + 7) % 7;
}

/** i18n key for a weekday's short label (0=Sun … 6=Sat). */
const SHORT_DAY_KEYS = [
  'sundayShort', 'mondayShort', 'tuesdayShort', 'wednesdayShort',
  'thursdayShort', 'fridayShort', 'saturdayShort',
] as const;

/** Weekday numbers rotated so the configured first-of-week sits in column 0. */
function rotatedWeekdays(weekStartDay: WeekStartDay): number[] {
  const base = [0, 1, 2, 3, 4, 5, 6];
  return [...base.slice(weekStartDay), ...base.slice(0, weekStartDay)];
}

// ─── Presets ───────────────────────────────────────────────────────────────

// A selectable entry in the left rail. `id` is the preset's i18n key, used for
// active-state matching; `label` is the resolved display string.
interface Entry {
  id: DateRangePresetKey;
  label: string;
  range: DateRange;
}

export const DATE_PRESET_KEYS = [
  'series',
  'drToday',
  'drYesterday',
  'drLast7Days',
  'drLast30Days',
  'drThisWeek',
  'drLastWeek',
  'drThisMonth',
  'drLastMonth',
  'drThisYear',
  'drLastYear',
  'drAllTime',
  'custom',
] as const;

export type DatePresetKey = (typeof DATE_PRESET_KEYS)[number];
type DateRangePresetKey = Exclude<DatePresetKey, 'series' | 'custom'>;

export const DEFAULT_DATE_PRESET_KEYS: DatePresetKey[] = [...DATE_PRESET_KEYS];

/** Filters unknown server values and restores canonical shortcut ordering. */
export function normalizeDatePresetKeys(values: string[] | undefined): DatePresetKey[] {
  if (!values) return [...DEFAULT_DATE_PRESET_KEYS];
  const selected = new Set(values);
  const normalized = DATE_PRESET_KEYS.filter((key) => selected.has(key));
  return normalized.length > 0 ? normalized : [...DEFAULT_DATE_PRESET_KEYS];
}

/** Returns the id of the entry whose window equals `value`, else null. */
function matchEntry(value: DateRange, entries: Entry[]): string | null {
  for (const e of entries) {
    if (sameDay(e.range.from, value.from) && sameDay(e.range.to, value.to)) return e.id;
  }
  return null;
}

// Built-in presets, each keyed by its i18n string. Rolling windows mirror the
// dashboard's "Last 7 / 30 days" (today included) so the surfaces compare cleanly.
function builtinPresets(weekStartDay: WeekStartDay, now: Date): { key: DateRangePresetKey; range: DateRange }[] {
  const today = startOfDay(now);

  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);

  const last7Start = new Date(today);
  last7Start.setDate(last7Start.getDate() - 6);

  const last30Start = new Date(today);
  last30Start.setDate(last30Start.getDate() - 29);

  const weekStart = getWeekStart(today, weekStartDay);

  const lastWeekStart = new Date(weekStart);
  lastWeekStart.setDate(lastWeekStart.getDate() - 7);
  const lastWeekEnd = new Date(weekStart);
  lastWeekEnd.setDate(lastWeekEnd.getDate() - 1);

  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);

  const lastMonthStart = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  const lastMonthEnd = new Date(today.getFullYear(), today.getMonth(), 0);

  const yearStart = new Date(today.getFullYear(), 0, 1);

  const lastYearStart = new Date(today.getFullYear() - 1, 0, 1);
  const lastYearEnd = new Date(today.getFullYear() - 1, 11, 31);

  // "All time": a fixed early start that predates any real data, so one click
  // spans the full history (e.g. imported past orders across several years).
  const allTimeStart = new Date(2020, 0, 1);

  return [
    { key: 'drToday', range: { from: today, to: endOfDay(now) } },
    { key: 'drYesterday', range: { from: yesterday, to: endOfDay(yesterday) } },
    { key: 'drLast7Days', range: { from: last7Start, to: endOfDay(now) } },
    { key: 'drLast30Days', range: { from: last30Start, to: endOfDay(now) } },
    { key: 'drThisWeek', range: { from: weekStart, to: endOfDay(getWeekEnd(weekStart)) } },
    { key: 'drLastWeek', range: { from: lastWeekStart, to: endOfDay(lastWeekEnd) } },
    { key: 'drThisMonth', range: { from: monthStart, to: endOfDay(now) } },
    { key: 'drLastMonth', range: { from: lastMonthStart, to: endOfDay(lastMonthEnd) } },
    { key: 'drThisYear', range: { from: yearStart, to: endOfDay(now) } },
    { key: 'drLastYear', range: { from: lastYearStart, to: endOfDay(lastYearEnd) } },
    { key: 'drAllTime', range: { from: allTimeStart, to: endOfDay(now) } },
  ];
}

// ─── Component ─────────────────────────────────────────────────────────────

export default function DateRangePicker({
  value,
  onChange,
  weekStartDay,
  workdays,
  restaurantId,
  align = 'left',
  triggerContent,
  triggerClassName,
  triggerPrefix,
  basis,
  onBasisChange,
  defaultBasisPreference,
  series = [],
  seriesStatus = 'ready',
  onSeriesUpdated,
  defaultToCurrentSerie = false,
}: DateRangePickerProps) {
  const { t, locale, direction } = useI18n();
  const timeZone = useContext(RestaurantTimezone);
  const defaultWeekStart = useContext(RestaurantWeekStart);
  const wsd = clampWeekStartDay(weekStartDay ?? defaultWeekStart);
  const weekdayCols = rotatedWeekdays(wsd);
  // `null` workdays (rather than a 7-day default) lets the picker skip the
  // muted-cell branch entirely when the caller doesn't care about workdays,
  // keeping the rendered output identical to the pre-workday version.
  const workdaySet = workdays && workdays.length > 0 ? new Set(workdays) : null;
  const [open, setOpen] = useState(false);
  const [editingSeries, setEditingSeries] = useState(false);
  const [showPreviousSeries, setShowPreviousSeries] = useState(false);
  const [customizingPresets, setCustomizingPresets] = useState(false);
  const [preferenceState, setPreferenceState] = useState<{ restaurantId: number; value?: DisplayPreferences; failed?: boolean }>();
  const [preferenceReload, setPreferenceReload] = useState(0);
  const [draftPresets, setDraftPresets] = useState<DatePresetKey[]>();
  const [draftDefaultBasis, setDraftDefaultBasis] = useState<DateBasis | ''>();
  const [presetPreferenceSaving, setPresetPreferenceSaving] = useState(false);
  const [presetPreferenceFailed, setPresetPreferenceFailed] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const previousSeriesId = useId();

  // Calendar state
  const [viewMonth, setViewMonth] = useState(value.to.getMonth());
  const [viewYear, setViewYear] = useState(value.to.getFullYear());

  // Selection state (picking start then end)
  const [picking, setPicking] = useState<'idle' | 'start' | 'end'>('idle');
  const [tempFrom, setTempFrom] = useState<Date>(value.from);
  const [tempTo, setTempTo] = useState<Date>(value.to);

  useEffect(() => {
    if (!restaurantId) return;
    let active = true;
    setPreferenceState({ restaurantId });
    getDisplayPreferences(restaurantId)
      .then((value) => { if (active) setPreferenceState({ restaurantId, value }); })
      .catch(() => {
        if (active) setPreferenceState({ restaurantId, failed: true });
      });
    return () => { active = false; };
  }, [restaurantId, preferenceReload]);

  // Sync temp values when value prop changes
  useEffect(() => {
    setTempFrom(value.from);
    setTempTo(value.to);
  }, [value]);

  const now = restaurantCalendarDay(timeZone);
  const today = isoDate(now);
  const monthLabel = new Intl.DateTimeFormat(localeTag(locale), { month: 'long', year: 'numeric' })
    .format(new Date(viewYear, viewMonth, 1));

  const builtinEntries: Entry[] = builtinPresets(wsd, now).map((p) => ({ id: p.key, label: t(p.key), range: p.range }));
  const hasBasisControl = basis !== undefined && onBasisChange !== undefined;
  const scopedPreferences = preferenceState?.restaurantId === restaurantId ? preferenceState : undefined;
  const preferences = scopedPreferences?.value;
  const visiblePresetKeys = normalizeDatePresetKeys(preferences?.date_preset_keys);
  const draftPresetKeys = draftPresets ?? visiblePresetKeys;
  const defaultBasisPage = defaultBasisPreference?.page;
  const defaultBasisOverride = (defaultBasisPage === 'orders'
    ? preferences?.orders_date_basis_override
    : preferences?.dashboard_date_basis_override) ?? '';
  const restaurantDefaultBasis = defaultBasisPage === 'orders'
    ? preferences?.orders_restaurant_default
    : preferences?.dashboard_restaurant_default;
  const basisLabels = {
    created: t('dateBasisCreatedOption'),
    fulfillment: t('dateBasisFulfillmentOption'),
    serie: t('dashboardSeries'),
  };
  const draftBasis = draftDefaultBasis ?? defaultBasisOverride;
  const presetsChanged = draftPresetKeys.length !== visiblePresetKeys.length
    || draftPresetKeys.some((key, index) => key !== visiblePresetKeys[index]);
  const basisChanged = defaultBasisPage !== undefined && draftBasis !== defaultBasisOverride;
  const visiblePresetSet = new Set(visiblePresetKeys);
  const visibleEntries = builtinEntries.filter((entry) => visiblePresetSet.has(entry.id));
  const seriesShortcutVisible = hasBasisControl && (basis === 'serie' || (series.length > 0 && visiblePresetSet.has('series')));
  const customShortcutVisible = visiblePresetSet.has('custom');
  const activeId = matchEntry(value, builtinEntries);
  const activeEntry = builtinEntries.find((e) => e.id === activeId) ?? null;
  const isCustomActive = activeId === null;
  const rangeLabel = activeEntry
    ? activeEntry.label
    : sameDay(value.from, value.to)
      ? fmt(value.from)
      : `${fmt(value.from)} – ${fmt(value.to)}`;
  const serieMode = basis === 'serie';
  const isFulfillment = basis === 'fulfillment';
  const triggerLabel = hasBasisControl
    ? `${t(serieMode ? 'dateBasisSerieShort' : isFulfillment ? 'dateBasisFulfillmentOption' : 'dateBasisCreatedShort')} · ${rangeLabel}`
    : [triggerPrefix, rangeLabel].filter(Boolean).join(' · ');
  const currentSerie = series.find(item => item.is_current);
  const selectedSerie = series.find(item => item.key === value.seriesKey);
  const upcomingLots: { lot: FulfillmentSeries; date: string }[] = [];
  const previousLots: { lot: FulfillmentSeries; date: string }[] = [];
  for (const lot of series) {
    if (lot.key === currentSerie?.key) continue;
    const nextService = lot.days.find(day => day.date >= today);
    if (nextService) upcomingLots.push({ lot, date: nextService.date });
    else previousLots.push({ lot, date: lot.days.at(-1)?.date ?? lot.key });
  }
  const upcomingSeries = upcomingLots.sort((a, b) => a.date.localeCompare(b.date)).map(({ lot }) => lot);
  const previousSeries = previousLots.sort((a, b) => b.date.localeCompare(a.date)).map(({ lot }) => lot);
  const labelOf = (lot: FulfillmentSeries) => {
    const dateLabel = (day: string) => new Intl.DateTimeFormat(localeTag(locale), {
      day: 'numeric', month: 'short', year: 'numeric',
    }).format(new Date(day + 'T00:00:00'));
    return t('dateSeriesNamed').replace('{dates}', lot.days.map(day => dateLabel(day.date)).join(', '));
  };
  const selectedSerieLabel = selectedSerie
    ? labelOf(selectedSerie) + (value.serviceDay ? ' · ' + fmt(value.from) : '')
    : seriesStatus === 'error' || (seriesStatus === 'ready' && value.seriesKey) ? t('couldNotLoad') : triggerLabel;
  const seriesTime = (value: string, timezone: string) => new Intl.DateTimeFormat(localeTag(locale), {
    timeZone: timezone, dateStyle: 'medium', timeStyle: 'short',
  }).format(new Date(value));

  useEffect(() => {
    if (!serieMode || !defaultToCurrentSerie || seriesStatus !== 'ready') return;
    if (!currentSerie && !value.seriesKey) {
      onBasisChange?.('fulfillment');
      return;
    }
    const following = value.followCurrent ?? !value.seriesKey;
    const lot = following ? currentSerie : selectedSerie;
    if (!lot || value.serviceDay) return;
    const next = rangeForSeries(lot);
    if (next.seriesKey === value.seriesKey && sameDay(next.from, value.from) && sameDay(next.to, value.to)) return;
    onChange({ ...next, followCurrent: following }, { literal: true });
  }, [currentSerie, selectedSerie, defaultToCurrentSerie, onBasisChange, onChange, serieMode, seriesStatus, value]);

  const days = daysInMonth(viewYear, viewMonth);
  const firstDay = firstColumn(viewYear, viewMonth, wsd);

  const prevMonth = () => {
    if (viewMonth === 0) { setViewMonth(11); setViewYear(viewYear - 1); }
    else setViewMonth(viewMonth - 1);
  };

  const nextMonth = () => {
    if (viewMonth === 11) { setViewMonth(0); setViewYear(viewYear + 1); }
    else setViewMonth(viewMonth + 1);
  };

  const applyRange = (range: DateRange) => {
    setTempFrom(range.from);
    setTempTo(range.to);
    onChange(range);
    setOpen(false);
  };

  const chooseSeries = (lot: FulfillmentSeries, day?: string, followCurrent = false) => {
    onBasisChange?.('serie');
    onChange({ ...rangeForSeries(lot, day), followCurrent }, { literal: true });
  };

  const activateSeries = () => {
    if (serieMode) return;
    const defaultSerie = currentSerie ?? upcomingSeries[0] ?? previousSeries[0];
    if (!defaultSerie) return;
    setShowPreviousSeries(!currentSerie && upcomingSeries.length === 0);
    chooseSeries(defaultSerie, undefined, defaultSerie.is_current);
  };

  const activateCustom = () => setPicking('idle');

  const selectCalendarBasis = (next: DateBasis) => {
    if (serieMode) onChange({ from: value.from, to: value.to });
    onBasisChange?.(next);
    setPicking('idle');
    setEditingSeries(false);
  };

  const changeOpen = (next: boolean) => {
    if (next) {
      setViewMonth(value.to.getMonth());
      setViewYear(value.to.getFullYear());
      setTempFrom(value.from);
      setTempTo(value.to);
      setPicking('idle');
      setEditingSeries(false);
      setShowPreviousSeries(previousSeries.some(lot => lot.key === value.seriesKey));
    }
    setOpen(next);
  };

  const openPresetCustomization = () => {
    setDraftPresets(undefined);
    setDraftDefaultBasis(undefined);
    setPresetPreferenceFailed(false);
    triggerRef.current?.focus({ preventScroll: true });
    setOpen(false);
    setCustomizingPresets(true);
  };

  const togglePreset = (key: DatePresetKey, checked: boolean) => {
    const selected = new Set(draftPresetKeys);
    if (checked) selected.add(key);
    else selected.delete(key);
    if (selected.size > 0) setDraftPresets(DATE_PRESET_KEYS.filter(candidate => selected.has(candidate)));
  };

  const savePresetCustomization = async () => {
    if (!restaurantId || !preferences || presetPreferenceSaving || (!presetsChanged && !basisChanged)) return;
    const patch: DisplayPreferencePatch = presetsChanged ? { date_preset_keys: draftPresetKeys } : {};
    if (basisChanged) {
      if (defaultBasisPage === 'orders') {
        if (draftBasis) patch.orders_date_basis = draftBasis;
        else patch.reset_orders_date_basis = true;
      } else if (draftBasis) {
        patch.dashboard_date_basis = draftBasis;
      } else {
        patch.reset_dashboard_date_basis = true;
      }
    }
    setPresetPreferenceSaving(true);
    setPresetPreferenceFailed(false);
    try {
      const updated = await updateDisplayPreferences(restaurantId, patch);
      setPreferenceState({ restaurantId, value: updated });
      if (basisChanged) {
        defaultBasisPreference?.onSaved(defaultBasisPage === 'orders' ? updated.orders_date_basis : updated.dashboard_date_basis);
      }
      setCustomizingPresets(false);
    } catch {
      setPresetPreferenceFailed(true);
    } finally {
      setPresetPreferenceSaving(false);
    }
  };

  const handleDayClick = (day: number) => {
    const clicked = new Date(viewYear, viewMonth, day);

    if (picking === 'idle' || picking === 'end') {
      // Start new selection
      setTempFrom(startOfDay(clicked));
      setTempTo(endOfDay(clicked));
      setPicking('start');
    } else {
      // Finish selection
      if (clicked < tempFrom) {
        setTempFrom(startOfDay(clicked));
        setTempTo(endOfDay(tempFrom));
        onChange({ from: startOfDay(clicked), to: endOfDay(tempFrom) });
      } else {
        setTempTo(endOfDay(clicked));
        onChange({ from: tempFrom, to: endOfDay(clicked) });
      }
      setPicking('idle');
      setOpen(false);
    }
  };

  // Build calendar grid
  const calendarCells: (number | null)[] = [];
  for (let i = 0; i < firstDay; i++) calendarCells.push(null);
  for (let d = 1; d <= days; d++) calendarCells.push(d);

  const presetButton = (entry: Entry) => {
    const isActive = !serieMode && activeId === entry.id;
    return (
      <button
        key={entry.id}
        type="button"
        onClick={() => applyRange(entry.range)}
        className={`block w-auto shrink-0 whitespace-nowrap px-3 py-2 text-start text-sm transition-colors hover:bg-[var(--surface-subtle)] sm:w-full sm:px-4 ${
          isActive ? 'font-semibold text-fg-primary' : 'text-fg-secondary hover:text-fg-primary'
        }`}
        style={isActive ? { background: 'var(--surface-subtle)' } : undefined}
      >
        {entry.label}
      </button>
    );
  };

  const seriesButton = (lot: FulfillmentSeries) => {
    const selected = lot.key === value.seriesKey;
    return (
      <button key={lot.key} type="button" aria-pressed={selected}
        className={cn(
          'flex min-h-10 w-full items-center gap-2 rounded-standard px-3 py-2 text-start text-sm hover:bg-[var(--surface-subtle)]',
          'focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2',
          selected && 'bg-[var(--surface-subtle)] font-semibold',
          lot.is_current && 'border border-[var(--line)]',
        )}
        onClick={() => {
          chooseSeries(lot, undefined, lot.is_current);
          if (lot.days.length === 1) setOpen(false);
        }}>
        <span className="min-w-0 flex-1">{labelOf(lot)}</span>
        {lot.is_current && <span className="shrink-0 text-xs font-medium text-fg-secondary">{t('dateSeriesCurrent')}</span>}
        {selected && <CheckIcon aria-hidden="true" className="size-4 shrink-0" />}
      </button>
    );
  };

  return (
    <div>
      <Popover.Root open={open} onOpenChange={changeOpen}>
      <Popover.Trigger asChild>
      <button
        ref={triggerRef}
        type="button"
        className={triggerClassName ?? (hasBasisControl
          ? cn(buttonVariants({ variant: 'secondary', size: 'md' }), 'max-w-[310px]')
          : 'flex items-center gap-2 px-3 py-2 rounded-standard text-sm text-fg-secondary hover:text-fg-primary transition-colors')}
        style={hasBasisControl ? undefined : { border: '1px solid var(--divider)' }}
      >
        {triggerContent ?? (hasBasisControl ? (
          <>
            <span className="min-w-0 truncate">{serieMode ? selectedSerieLabel : triggerLabel}</span>
            <ChevronDownIcon className="h-3.5 w-3.5 shrink-0 text-[var(--fg-muted)]" />
          </>
        ) : triggerLabel)}
      </button>
      </Popover.Trigger>

      <Popover.Portal>
          <Popover.Content
            aria-label={hasBasisControl ? t('dashboardDateFilter') : t('dateBasisAria')}
            dir={direction}
            align={align === 'right' ? 'end' : 'start'}
            sideOffset={4}
            collisionPadding={12}
            onCloseAutoFocus={event => { if (customizingPresets) event.preventDefault(); }}
            className="z-50 max-h-[var(--radix-popover-content-available-height)] w-[500px] max-w-[var(--radix-popover-content-available-width)] overflow-y-auto overscroll-contain rounded-card border border-[var(--divider)] bg-[var(--surface)] text-fg-primary shadow-xl"
          >
            <div className="flex flex-col sm:flex-row">
              {/* Left: presets */}
              <div className="flex w-full flex-shrink-0 border-b border-[var(--divider)] sm:block sm:max-h-[380px] sm:w-40 sm:border-b-0 sm:border-e">
              <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto py-3 sm:block sm:max-h-[330px] sm:overflow-y-auto">
              {hasBasisControl && (['created', 'fulfillment'] as const).map((field) => (
                <button
                  key={field}
                  type="button"
                  aria-pressed={basis === field}
                  onClick={() => selectCalendarBasis(field)}
                  className={cn(
                    'block shrink-0 whitespace-nowrap px-3 py-2 text-start text-sm hover:bg-[var(--surface-subtle)] sm:w-full',
                    basis === field ? 'bg-[var(--surface-subtle)] font-semibold text-fg-primary' : 'text-fg-secondary',
                  )}
                >
                  {t(field === 'created' ? 'dateBasisCreatedOption' : 'dateBasisFulfillmentOption')}
                </button>
              ))}
              {seriesShortcutVisible && (
                <button
                  type="button"
                  onClick={activateSeries}
                  aria-pressed={serieMode}
                  disabled={series.length === 0}
                  className={`block w-auto shrink-0 whitespace-nowrap px-3 py-2 text-start text-sm transition-colors sm:w-full sm:px-4 ${
                    serieMode
                      ? 'bg-[var(--brand-50)] font-semibold text-[var(--brand-700)]'
                      : series.length === 0
                      ? 'cursor-not-allowed text-fg-secondary opacity-40'
                      : 'text-fg-secondary hover:bg-[var(--surface-subtle)] hover:text-fg-primary'
                  }`}
                >
                  {t('dashboardSeries')}
                </button>
              )}
              {!serieMode && <div className={hasBasisControl ? 'contents sm:block sm:border-t sm:border-[var(--divider)] sm:pt-1' : 'contents'}>{visibleEntries.map(presetButton)}</div>}

              {/* Custom (fallback) — highlights when the range matches no preset.
                  Pick a custom window by clicking two days on the calendar. */}
              {customShortcutVisible && !serieMode && (
                <button
                  type="button"
                  onClick={activateCustom}
                  className={`block w-auto shrink-0 whitespace-nowrap px-3 py-2 text-start text-sm transition-colors hover:bg-[var(--surface-subtle)] sm:w-full sm:px-4 ${
                    !serieMode && isCustomActive ? 'font-semibold text-fg-primary' : 'font-medium text-fg-primary'
                  }`}
                  style={!serieMode && isCustomActive ? { background: 'var(--surface-subtle)' } : undefined}
                >
                  {t('drCustom')}
                </button>
              )}
              </div>
              {restaurantId && (
                <button
                  type="button"
                  onClick={openPresetCustomization}
                  aria-haspopup="dialog"
                  className="flex w-12 shrink-0 items-center justify-center gap-2 border-s border-[var(--divider)] px-3 text-start text-sm text-fg-secondary hover:bg-[var(--surface-subtle)] hover:text-fg-primary focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 sm:w-full sm:justify-start sm:border-s-0 sm:border-t sm:px-4 sm:py-2"
                >
                  <SlidersHorizontalIcon aria-hidden="true" className="size-3.5 shrink-0" />
                  <span className="sr-only sm:not-sr-only">{t('datePresetCustomize')}</span>
                </button>
              )}
              </div>

              {/* Right: calendar */}
              {editingSeries && restaurantId && selectedSerie ? (
                <SeriesDayEditor restaurantId={restaurantId} series={selectedSerie}
                  today={today} onCancel={() => setEditingSeries(false)}
                  onSaved={() => {
                    chooseSeries(selectedSerie, undefined, value.followCurrent);
                    onSeriesUpdated?.();
                    setOpen(false);
                  }} />
              ) : serieMode ? (
                <div className="flex w-full min-w-0 flex-col gap-3 p-3 sm:w-[338px] sm:p-4">
                  {seriesStatus === 'error' && <p role="status" className="text-sm text-[var(--danger-600)]">{t('couldNotLoad')}</p>}
                  {seriesStatus === 'loading' && <p role="status" className="text-sm text-fg-muted">{t('loading')}</p>}
                  {seriesStatus === 'ready' && series.length === 0 && <p className="text-sm text-fg-muted">{t('dateSeriesEmpty')}</p>}
                  {currentSerie && seriesButton(currentSerie)}
                  {!showPreviousSeries && upcomingSeries.length > 0 && (
                    <div className="grid max-h-40 gap-0.5 overflow-y-auto overscroll-contain">
                      {upcomingSeries.map(seriesButton)}
                    </div>
                  )}
                  {!showPreviousSeries && !currentSerie && upcomingSeries.length === 0 && previousSeries.length > 0 && (
                    <p className="px-3 text-sm text-fg-secondary">{t('dateSeriesNoUpcoming')}</p>
                  )}
                  {previousSeries.length > 0 && (
                    <div className="border-t border-[var(--divider)] pt-1">
                      <button type="button" aria-expanded={showPreviousSeries} aria-controls={previousSeriesId}
                        onClick={() => setShowPreviousSeries(!showPreviousSeries)}
                        className="flex min-h-10 w-full items-center gap-2 rounded-standard px-3 text-start text-sm font-medium text-fg-secondary hover:bg-[var(--surface-subtle)] hover:text-fg-primary focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2">
                        <HistoryIcon aria-hidden="true" className="size-4 shrink-0" />
                        <span className="flex-1">{t('dateSeriesPrevious')}</span>
                        <ChevronDownIcon aria-hidden="true" className={cn('size-4 shrink-0', showPreviousSeries && 'rotate-180')} />
                      </button>
                      <div id={previousSeriesId} hidden={!showPreviousSeries}>
                        {showPreviousSeries && (
                          <div className="grid max-h-40 gap-0.5 overflow-y-auto overscroll-contain">
                            {previousSeries.map(seriesButton)}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                  {selectedSerie && selectedSerie.days.length > 1 && (
                    <label className="flex items-center justify-between gap-2 border-t border-[var(--divider)] pt-3 text-sm">
                      {t('dateBasisFulfillmentOption')}
                      <select value={value.serviceDay ?? ''} className="rounded-standard border border-[var(--divider)] bg-[var(--surface)] p-2"
                        onChange={event => {
                          chooseSeries(selectedSerie, event.target.value || undefined, !event.target.value && selectedSerie.is_current);
                          setOpen(false);
                        }}>
                        <option value="">{t('dateSeriesAllDays')}</option>
                        {selectedSerie.days.map(day => <option key={day.date} value={day.date}>
                          {new Intl.DateTimeFormat(localeTag(locale), { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(day.date + 'T00:00:00'))}
                        </option>)}
                      </select>
                    </label>
                  )}
                  {selectedSerie?.open_at && selectedSerie.cutoff_at && (
                    <dl className="grid gap-1 border-t border-[var(--divider)] pt-3 text-xs text-fg-muted">
                      <div className="flex flex-wrap justify-between gap-x-2">
                        <dt>{t('dateSeriesIntakeStart')}</dt><dd>{seriesTime(selectedSerie.open_at, selectedSerie.timezone)}</dd>
                      </div>
                      <div className="flex flex-wrap justify-between gap-x-2">
                        <dt>{t('dateSeriesIntakeEnd')}</dt><dd>{seriesTime(selectedSerie.cutoff_at, selectedSerie.timezone)}</dd>
                      </div>
                    </dl>
                  )}
                  {onSeriesUpdated && selectedSerie?.days.some(day => day.date >= today) && (
                    <button type="button" className={buttonVariants({ variant: 'ghost', size: 'sm' })}
                      onClick={() => setEditingSeries(true)}>
                      {t('dateSeriesMove')}
                    </button>
                  )}
                </div>
              ) : (
              <div className="mx-auto w-full max-w-[320px] p-3 sm:p-4">
            {/* Month/year nav */}
            <div className="flex items-center justify-between mb-4">
              <button
                type="button"
                onClick={prevMonth}
                className="w-8 h-8 rounded-full flex items-center justify-center text-fg-secondary hover:text-fg-primary transition-colors"
              >
                <ChevronLeftIcon className="w-4 h-4" />
              </button>
              <span className="text-base font-bold text-fg-primary capitalize">
                {monthLabel}
              </span>
              <button
                type="button"
                onClick={nextMonth}
                className="w-8 h-8 rounded-full flex items-center justify-center text-fg-secondary hover:text-fg-primary transition-colors"
              >
                <ChevronRightIcon className="w-4 h-4" />
              </button>
            </div>

            {/* Day labels */}
            <div className="grid grid-cols-7 mb-1">
              {weekdayCols.map((dow) => (
                <div key={dow} className="text-center text-[11px] font-medium text-fg-secondary py-1">
                  {t(SHORT_DAY_KEYS[dow])}
                </div>
              ))}
            </div>

            {/* Calendar grid */}
            <div className="grid grid-cols-7">
              {calendarCells.map((day, i) => {
                if (day === null) return <div key={`empty-${i}`} />;

                const date = new Date(viewYear, viewMonth, day);
                const isToday = sameDay(date, now);
                const isSelected = sameDay(date, tempFrom) || sameDay(date, tempTo);
                const isInRange = inRange(date, tempFrom, tempTo);
                const isOffDay = workdaySet !== null && !workdaySet.has(date.getDay());

                return (
                  <button
                    key={day}
                    type="button"
                    onClick={() => handleDayClick(day)}
                    className={`relative mx-auto flex h-9 w-9 items-center justify-center rounded-full text-sm transition-colors sm:h-10 sm:w-10 ${
                      isSelected
                        ? 'bg-fg-primary text-[var(--surface)] font-bold'
                        : isInRange
                        ? 'bg-[var(--surface-subtle)] text-fg-primary'
                        : isToday
                        ? 'font-bold text-fg-primary'
                        : 'text-fg-secondary hover:bg-[var(--surface-subtle)]'
                    } ${isOffDay && !isSelected && !isInRange ? 'opacity-40' : ''}`}
                    style={isToday && !isSelected ? { boxShadow: 'inset 0 0 0 1.5px var(--text-primary)' } : undefined}
                  >
                    {day}

                  </button>
                );
              })}
            </div>

            {/* Start / End date display */}
            <div className="grid grid-cols-2 gap-3 mt-4">
              <div className="px-3 py-2 rounded-standard" style={{ border: '1px solid var(--divider)' }}>
                <div className="text-[10px] font-medium text-fg-secondary uppercase tracking-wider">{t('drStartDate')}</div>
                <div className="text-sm text-fg-primary mt-0.5">{fmt(tempFrom)}</div>
              </div>
              <div className="px-3 py-2 rounded-standard" style={{ border: '1px solid var(--divider)' }}>
                <div className="text-[10px] font-medium text-fg-secondary uppercase tracking-wider">{t('drEndDate')}</div>
                <div className="text-sm text-fg-primary mt-0.5">{fmt(tempTo)}</div>
              </div>
            </div>
              </div>
              )}
            </div>
          </Popover.Content>
      </Popover.Portal>
      </Popover.Root>

      {customizingPresets && (
        <Modal title={t('datePresetCustomizeTitle')} icon={<SlidersHorizontalIcon />} size="xl"
          onClose={() => setCustomizingPresets(false)}
          closeDisabled={presetPreferenceSaving}
          footer={(
            <div className="space-y-3">
              {presetPreferenceFailed && <p role="alert" className="text-sm text-[var(--danger-600)]">{t('datePresetSaveFailed')}</p>}
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="secondary" disabled={presetPreferenceSaving} onClick={() => setCustomizingPresets(false)}>
                  {t('cancel')}
                </Button>
                <Button type="button" disabled={!preferences || presetPreferenceSaving || (!presetsChanged && !basisChanged)}
                  onClick={() => void savePresetCustomization()}>
                  {t(presetPreferenceSaving ? 'saving' : 'save')}
                </Button>
              </div>
            </div>
          )}>
          {preferences ? (
            <div className="space-y-5">
              {defaultBasisPage && (
                <label className="block text-sm font-semibold text-fg-primary">
                  {t('dateBasisDefaultLabel')}
                  <select
                    className="input mt-2 w-full"
                    value={draftBasis}
                    disabled={presetPreferenceSaving}
                    onChange={event => setDraftDefaultBasis(event.target.value as DateBasis | '')}>
                    <option value="">
                      {t('dateBasisResetDefault')}{restaurantDefaultBasis && ` (${basisLabels[restaurantDefaultBasis]})`}
                    </option>
                    <option value="created">{basisLabels.created}</option>
                    <option value="fulfillment">{basisLabels.fulfillment}</option>
                    {(series.length > 0 || defaultBasisOverride === 'serie') && (
                      <option value="serie">{basisLabels.serie}</option>
                    )}
                  </select>
                </label>
              )}
              <fieldset disabled={presetPreferenceSaving} className="min-w-0">
                <legend className="text-sm font-semibold text-fg-primary">{t('datePresetShortcuts')}</legend>
                <p className="mt-1 text-sm text-fg-secondary">{t('datePresetCustomizeDesc')}</p>
                <div className="mt-3 grid gap-x-3 gap-y-1 min-[360px]:grid-cols-2 sm:grid-cols-3">
                  {DATE_PRESET_KEYS.map(key => {
                    const checked = draftPresetKeys.includes(key);
                    return (
                      <label key={key} className="flex min-h-11 min-w-0 cursor-pointer items-center gap-2 rounded-standard px-2 py-1.5 text-start text-sm hover:bg-[var(--surface-subtle)] sm:min-h-9">
                        <input type="checkbox" checked={checked} disabled={checked && draftPresetKeys.length === 1}
                          onChange={event => togglePreset(key, event.target.checked)}
                          className="size-4 shrink-0 accent-[var(--action)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2" />
                        <span>{t(key === 'series' ? 'dashboardSeries' : key === 'custom' ? 'drCustom' : key)}</span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            </div>
          ) : scopedPreferences?.failed ? (
            <div className="space-y-3">
              <p role="alert" className="text-sm text-[var(--danger-600)]">{t('displayPreferenceSaveFailed')}</p>
              <Button type="button" variant="secondary" onClick={() => setPreferenceReload(revision => revision + 1)}>
                {t('retry')}
              </Button>
            </div>
          ) : <p role="status" className="text-sm text-fg-secondary">{t('loading')}</p>}
        </Modal>
      )}
    </div>
  );
}

/** Maps our app locale to a BCP-47 tag for Intl month formatting. */
function localeTag(locale: string): string {
  if (locale === 'he') return 'he';
  if (locale === 'fr') return 'fr';
  return 'en';
}
