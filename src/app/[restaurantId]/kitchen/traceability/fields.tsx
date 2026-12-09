'use client';

import {
  Children,
  cloneElement,
  isValidElement,
  useId,
  type ReactNode,
} from 'react';

export const control =
  'w-full min-w-0 rounded-r-md border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-ink)]';

/** Keeps the visible label and native control together on touch screens. */
export function Field({
  name,
  children,
}: {
  name: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {name}
      </label>
      {Children.map(children, (child) =>
        isValidElement<{ id?: string }>(child) &&
        ['input', 'select', 'textarea'].some((tag) => tag === child.type)
          ? cloneElement(child, { id })
          : child,
      )}
    </div>
  );
}

/** HTML datetime-local expects the civil time at the site, including when the operator travels. */
export function siteMinute(date: Date, timeZone: string) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(date)
    .replace(' ', 'T');
}

/** Maps the API's stable operator errors to the active UI language. */
export function traceError(error: unknown, t: (key: string) => string) {
  const key = error instanceof Error ? error.message : '';
  if (key.startsWith('trace_') && t(key) !== key) return t(key);
  return t('trace_error');
}

const metricUnits: Record<string, string> = {
  kg: 'kilogram',
  g: 'gram',
  l: 'liter',
  ml: 'milliliter',
};

/** Localizes the displayed quantity while keeping the recorded base unit intact. */
export function quantityLabel(
  value: number,
  unit: string,
  locale: string,
  t: (key: string) => string,
) {
  const metric = metricUnits[unit];
  if (metric)
    return new Intl.NumberFormat(locale, {
      style: 'unit',
      unit: metric,
      unitDisplay: 'short',
      maximumFractionDigits: 6,
    }).format(value);
  const number = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 6,
  }).format(value);
  return number + ' ' + (unit === 'unit' ? t('tracePieces') : unit);
}
