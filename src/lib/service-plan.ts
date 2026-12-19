import type { ServiceNeed } from './api';

// A service date is a calendar day in the venue, independent of the viewer’s offset.
export function serviceFormat(locale: string, label: (key: string) => string, day?: string) {
  const num = (v: number) => v.toLocaleString(locale, { maximumFractionDigits: 6 });

  function qty(v: number, u: string, prep = false) {
    if (v > 0 && v < 1 && (u === 'kg' || u === 'l')) {
      v *= 1000;
      u = u === 'kg' ? 'g' : 'ml';
    }
    if (v >= 1000 && (u === 'g' || u === 'ml')) {
      v /= 1000;
      u = u === 'g' ? 'kg' : 'l';
    }
    if (u === 'unit' || u === 'units')
      u = label(prep ? (v > 1 ? 'portions' : 'portion') : v > 1 ? 'pieces' : 'piece');
    else if (['pack', 'box', 'bag', 'dose'].includes(u))
      u = label(
        ({ pack: 'boxes', box: 'unitBox', bag: 'unitBag', dose: 'dose' } as Record<string, string>)[u],
      );
    return num(v) + ' ' + u;
  }
  const date = day
    ? new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: 'UTC' }).format(
        new Date(day + 'T00:00:00Z'),
      )
    : label('plan');
  const heading = date[0].toLocaleUpperCase(locale) + date.slice(1);
  return { qty, num, heading };
}

export const purchaseQuantity = (s: ServiceNeed) =>
  s.packs && s.pack_size ? s.packs * s.pack_size : s.missing;
