import type { ServiceDelivery, ServiceDish, ServiceNeed, ServicePlan } from './api';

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
    const digits = Math.abs(v) < 0.01 ? 6 : u === 'kg' || u === 'l' ? 3 : 2;
    return v.toLocaleString(locale, { maximumFractionDigits: digits }) + ' ' + u;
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

/** Reject stale previews, including a different variant of the same item. */
export function matchesPortions(plan: ServicePlan, day: string | undefined, requested: ServiceDish[]) {
  return (
    plan.day === day &&
    plan.dishes?.length === requested.length &&
    plan.dishes.every((row, i) => {
      const expected = requested[i];
      return (
        row.item_id === expected.item_id &&
        row.quantity === expected.quantity &&
        (row.option_id ?? 0) === (expected.option_id ?? 0) &&
        (row.variant ?? '') === (expected.variant ?? '')
      );
    })
  );
}

export type ServiceAction =
  | 'resume'
  | 'start'
  | 'buy'
  | 'budget'
  | 'recipe'
  | 'all'
  | 'remaining'
  | 'list'
  | 'explain'
  | 'portion'
  | 'select';
export type ServicePrompt = { action: ServiceAction; target?: number; quantity?: number };

const exactPrompts: Record<string, ServiceAction> = {
  reprendre: 'resume',
  'reprendre la preparation': 'resume',
  'resume prep': 'resume',
  'המשך הכנה': 'resume',
  'mes achats': 'buy',
  'et les achats': 'buy',
  'qu est ce que je dois commander': 'buy',
  'qu est ce qu il reste a faire': 'remaining',
  'combien ca va couter': 'budget',
  'par ou commencer': 'start',
  'quelle preparation commencer en premier': 'start',
  'que preparer en premier': 'start',
  'where do i start': 'start',
  'מאיפה להתחיל': 'start',
  'quels achats': 'buy',
  'que dois je commander': 'buy',
  'que commander': 'buy',
  'quoi commander': 'buy',
  'que faut il acheter': 'buy',
  'what should i buy': 'buy',
  'מה לקנות': 'buy',
  'quel budget achats': 'budget',
  'combien ca va me couter': 'budget',
  'combien ca coute': 'budget',
  'quel budget': 'budget',
  'purchase budget': 'budget',
  'how much will it cost': 'budget',
  'מה תקציב הרכש': 'budget',
  'voir la recette': 'recipe',
  'voir la fiche': 'recipe',
  'show recipe': 'recipe',
  'הצגת מתכון': 'recipe',
  'tous les plats': 'all',
  'tout le service': 'all',
  'voir tous les plats': 'all',
  'all dishes': 'all',
  'כל המנות': 'all',
  'reste a faire': 'remaining',
  'que reste t il a faire': 'remaining',
  'still to do': 'remaining',
  'מה נשאר להכין': 'remaining',
  'retour a la liste': 'list',
  'toute la liste': 'list',
  'back to list': 'list',
  'חזרה לרשימה': 'list',
  'pourquoi cette quantite': 'explain',
  'why this amount': 'explain',
  'למה הכמות הזו': 'explain',
};
function key(value: string) {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’'?!.,·\-×]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/** Only handle unambiguous continuations. Other questions follow normal chat routing. */
export function servicePrompt(text: string, dishes: ServiceDish[]): ServicePrompt | null {
  if (/[-−]\s*\d/.test(text)) return null;
  const q = key(text);
  if (Object.prototype.hasOwnProperty.call(exactPrompts, q)) return { action: exactPrompts[q] };
  const portion =
    /^(?:et pour|pour|et si on passe a|and for|what about|for|ועבור|ומה לגבי) ([1-9]\d{0,5})(?: (.+))?$/.exec(
      q,
    );
  const name = portion?.[2] ?? /^(?:et (?:pour )?(?:le|la|les)|et pour|what about the|et) (.+)$/.exec(q)?.[1];
  if (!name && !portion) return null;
  const quantity = portion ? Number(portion[1]) : undefined;
  if (portion && (!portion[2] || /^(?:portions?|personnes?|servings?|מנות)$/.test(portion[2])))
    return { action: 'portion', quantity };
  const matches = dishes.flatMap((dish, index) => {
    const label = key(dish.name + ' ' + (dish.variant || ''));
    const mini = label.endsWith(' mini') ? 'mini ' + label.slice(0, -5) : undefined;
    return name === label || name === label + 's' || (mini && (name === mini || name === mini + 's'))
      ? [index]
      : [];
  });
  if (matches.length !== 1) return null;
  return { action: portion ? 'portion' : 'select', target: matches[0], quantity };
}

/** Suggestions keep small production runs in fives and larger ones in tens. */
export function nextPortions(n: number) {
  const step = n < 50 ? 5 : 10;
  return (Math.floor(n / step) + 1) * step;
}

/** A plate may share a checked task with a second completed plate. Undo must
 * leave that task intact, while an explicit step change applies to both. */
export function plateKeys(dishes: ServiceDish[], index: number, done: Record<string, boolean>) {
  const work = dishes[index].work ?? [];
  const protectedKeys = new Set<string>();
  if (work.every((w) => done[w.key])) {
    dishes.forEach((dish, i) => {
      if (i !== index && dish.work?.every((w) => done[w.key]))
        dish.work.forEach((w) => protectedKeys.add(w.key));
    });
  }
  return work.filter((w) => !protectedKeys.has(w.key)).map((w) => w.key);
}

/** Validate received amounts in the order unit before submitting a discrepancy. */
export function validReceipt(raw: string, unit: string, expected: number, issue: string) {
  if (!/^\d+(?:[.,]\d+)?$/.test(raw)) return false;
  const n = Number(raw.replace(',', '.'));
  if (n > 1e6 || (['unit', 'units', 'box', 'bag', 'pack', 'dose'].includes(unit) && !Number.isInteger(n)))
    return false;
  return issue === 'ok'
    ? n === expected
    : issue === 'quantity'
      ? n !== expected
      : issue === 'damage' || issue === 'wrong';
}

/** A missing quantity proposes a correction. An ambiguous reference only opens deliveries. */
export function chefPrompt(text: string, dishes: ServiceDish[], lines: ServiceDelivery[]) {
  const q = key(text);
  if (
    [
      'receptions',
      'voir les receptions',
      'livraisons',
      'deliveries',
      'view deliveries',
      'קבלת סחורה',
    ].includes(q)
  )
    return { action: 'deliveries' } as const;
  const finished = /^(?:j ai (?:fini|termine)(?: le| la| les)?|i finished|סיימתי) (.+)$/.exec(q);
  if (finished) {
    const dish = servicePrompt('et ' + finished[1], dishes);
    return dish?.action === 'select' && dish.target !== undefined
      ? ({ action: 'finish', index: dish.target } as const)
      : null;
  }
  const missing =
    /^il manque (un|une|deux|trois|quatre|cinq|[0-9]+) (kg|kilos?|g|grammes?|pieces?|litres?|l|ml) (?:de |d )?(.+)$/.exec(
      q,
    );
  if (!missing || /[.,−-]\d/.test(text)) return null;
  const n =
    Number(missing[1]) ||
    ({ un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5 } as Record<string, number>)[missing[1]];
  const unit = missing[2]
    .replace(/^kilos?$/, 'kg')
    .replace(/^grammes?$/, 'g')
    .replace(/^pieces?$/, 'unit')
    .replace(/^litres?$/, 'l');
  const matches = lines.filter(
    (g) => !g.posted && key(g.name) === missing[3] && g.unit === unit && g.expected >= n,
  );
  if (matches.length !== 1 || !n) return { action: 'deliveries' } as const;
  const line = matches[0];
  return { action: 'shortage', line, quantity: line.expected - n } as const;
}
