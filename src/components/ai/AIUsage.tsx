'use client'

import { useEffect, useState } from 'react'
import { getAIUsage, type AIUsageRow, type AIUsageReport } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { Button, Input } from '@/components/ds'

const labels = {
  fr: {
    title: 'Consommation IA',
    estimate: 'Jetons Foody · simulation',
    basis: 'Les jetons Foody suivent le coût des appels pris en charge par Foody. Le modèle, le volume d’entrée, le cache et les réponses influencent ce coût. Les fractions se cumulent. La simulation applique le tarif actuel au mois UTC en cours, sans débit ni blocage.',
    extra: 'Jetons supplémentaires', credits: 'Jetons Foody', free: 'Sans décompte', partial: 'Estimation partielle. Les appels sans coût connu sont exclus.',
    included: 'Inclus', used: 'Utilisés', remaining: 'Restants', overage: 'Dépassement simulé HT',
    unavailable: 'Simulation indisponible. Actualisez la page pour réessayer.',
    note: 'Coûts estimés en USD à partir des quantités mesurées et des tarifs publics, hors remises et quotas gratuits. Foody ne facture aucun supplément. Le relevé du fournisseur fait foi.',
    month: 'Mois (UTC)',
    empty: 'Aucun appel enregistré ce mois-ci.',
    refresh: 'Actualiser',
    restaurant: 'Compte du restaurant',
    foody: 'Pris en charge par Foody',
    calls: 'Appels aux fournisseurs',
    tokens: 'Jetons fournisseurs',
    input: 'Entrée',
    output: 'Sortie',
    cached: 'Lecture du cache',
    written: 'Écriture en cache',
    imageInput: 'Jetons image en entrée',
    images: 'Images',
    searches: 'Recherches',
    audio: 'Audio (s)',
    characters: 'Caractères',
    pages: 'Pages',
    failed: 'Appels en échec',
    missing: 'Appels sans coût connu, exclus des montants',
    detail: 'Détail par fonctionnalité',
    price: 'Tarif du',
    multi: 'Une action peut nécessiter plusieurs appels.',
  },
  en: {
    title: 'AI usage',
    estimate: 'Foody tokens · simulation',
    basis: 'Foody tokens reflect the cost of calls covered by Foody. Model, input, cache use and output affect cost. Fractions add up. Current rates apply to the entire UTC month with no charge or usage block.',
    extra: 'Additional tokens', credits: 'Foody tokens', free: 'Exempt', partial: 'Partial estimate. Calls with unknown costs are excluded.',
    included: 'Included', used: 'Used', remaining: 'Remaining', overage: 'Estimated overage before VAT',
    unavailable: 'Token estimate unavailable. Refresh to retry.',
    note: 'Estimated USD costs use measured quantities and list prices before discounts and free allowances. Foody adds no charge. Check your provider statement for final costs.',
    month: 'Month (UTC)',
    empty: 'No calls recorded this month.',
    refresh: 'Refresh',
    restaurant: 'Restaurant account',
    foody: 'Covered by Foody',
    calls: 'Provider calls',
    tokens: 'Provider tokens',
    input: 'Input',
    output: 'Output',
    cached: 'Cache reads',
    written: 'Cache writes',
    imageInput: 'Image input tokens',
    images: 'Images',
    searches: 'Searches',
    audio: 'Audio (s)',
    characters: 'Characters',
    pages: 'Pages',
    failed: 'Failed calls',
    missing: 'Calls with unknown cost, excluded from amounts',
    detail: 'Usage by feature',
    price: 'Rates dated',
    multi: 'One action can use several provider calls.',
  },
  he: {
    title: 'שימוש ב־AI',
    estimate: 'אסימוני Foody · הדמיה',
    basis: 'אסימוני Foody מחושבים לפי עלות הפניות במימון Foody. העלות תלויה במודל, בקלט, בשימוש במטמון ובפלט. גם חלקי אסימונים מצטברים. התעריפים הנוכחיים חלים על החודש כולו לפי UTC ללא חיוב או חסימה.',
    extra: 'אסימונים נוספים', credits: 'אסימוני Foody', free: 'ללא ניכוי', partial: 'הערכה חלקית. פניות שעלותן אינה ידועה אינן נכללות.',
    included: 'כלולים', used: 'נוצלו', remaining: 'נותרו', overage: 'חריגה משוערת לפני מע״מ',
    unavailable: 'ההדמיה אינה זמינה. יש לרענן ולנסות שוב.',
    note: 'העלויות בדולר מבוססות על השימוש שנמדד ועל מחירי המחירון, לפני הנחות ומכסות חינם. אין חיוב נוסף מצד Foody. העלות הסופית מופיעה בדוח הספק.',
    month: 'חודש (UTC)',
    empty: 'לא נרשמו פניות לספק בחודש זה.',
    refresh: 'רענון',
    restaurant: 'חשבון המסעדה',
    foody: 'במימון Foody',
    calls: 'פניות לספקים',
    tokens: 'אסימוני ספקים',
    input: 'קלט',
    output: 'פלט',
    cached: 'קריאה מהמטמון',
    written: 'כתיבה למטמון',
    imageInput: 'אסימוני תמונה בקלט',
    images: 'תמונות',
    searches: 'חיפושים',
    audio: 'שמע (שניות)',
    characters: 'תווים',
    pages: 'עמודים',
    failed: 'פניות שנכשלו',
    missing: 'פניות ללא עלות ידועה שאינן כלולות בסכומים',
    detail: 'פירוט לפי פעולה',
    price: 'תעריף מתאריך',
    multi: 'פעולה אחת יכולה לכלול כמה פניות לספק.',
  },
}

const features: Record<string, Record<string, string>> = {
  fr: {
    assistant: 'Foody AI',
    dashboard: 'Tableaux de bord',
    assistant_guide: 'Guides dans Foody AI',
    web_search: 'Recherche web',
    guest_order: 'Assistant de commande',
    guest_preview: 'Aperçu de l’assistant de commande',
    menu_import: 'Import de carte',
    menu_image: 'Création de photos',
    menu_image_edit: 'Retouche de photos',
    stock_delivery: 'Lecture de bons de livraison',
    stock_ocr: 'Reconnaissance de texte',
    stock_voice: 'Réception vocale',
    stock_hints: 'Apprentissage du format des bons',
    stock_chat: 'Correction de bons',
    recipe_import: 'Import de recettes',
    lab_image: 'Photos de recettes',
    lab_recipe: 'Création de recettes',
    lab_refine: 'Ajustement de recettes',
    translation: 'Traduction automatique',
  },
  en: {
    assistant: 'Foody AI',
    dashboard: 'Dashboard creation',
    assistant_guide: 'Guides in Foody AI',
    web_search: 'Web search',
    guest_order: 'Guest ordering assistant',
    guest_preview: 'Ordering assistant preview',
    menu_import: 'Menu import',
    menu_image: 'Menu image generation',
    menu_image_edit: 'Menu image editing',
    stock_delivery: 'Delivery note import',
    stock_ocr: 'Document text recognition',
    stock_voice: 'Voice delivery import',
    stock_hints: 'Delivery format analysis',
    stock_chat: 'Delivery note corrections',
    recipe_import: 'Recipe import',
    lab_image: 'Recipe images',
    lab_recipe: 'Recipe generation',
    lab_refine: 'Recipe refinement',
    translation: 'Automatic translation',
  },
  he: {
    assistant: 'Foody AI',
    dashboard: 'יצירת לוחות בקרה',
    assistant_guide: 'מדריכים ב־Foody AI',
    web_search: 'חיפוש באינטרנט',
    guest_order: 'עוזר הזמנות ללקוחות',
    guest_preview: 'תצוגה מקדימה של עוזר ההזמנות',
    menu_import: 'ייבוא תפריט',
    menu_image: 'יצירת תמונות לתפריט',
    menu_image_edit: 'עריכת תמונות לתפריט',
    stock_delivery: 'קריאת תעודות משלוח',
    stock_ocr: 'זיהוי טקסט במסמכים',
    stock_voice: 'קליטה קולית של סחורה',
    stock_hints: 'ניתוח מבנה תעודות משלוח',
    stock_chat: 'תיקון תעודות משלוח',
    recipe_import: 'ייבוא מתכונים',
    lab_image: 'תמונות למתכונים',
    lab_recipe: 'יצירת מתכונים',
    lab_refine: 'שיפור מתכונים',
    translation: 'תרגום אוטומטי',
  },
}

/** Owner-only monthly provider usage for the selected restaurant. */
export default function AIUsage({ restaurantId }: { restaurantId: number }) {
  const { locale, t } = useI18n()
  const language = locale === 'fr' || locale === 'he' ? locale : 'en'
  const copy = labels[language]
  const current = new Date().toISOString().slice(0, 7)
  const [month, setMonth] = useState(current)
  const [attempt, setAttempt] = useState(0)
  const [data, setData] = useState<{ request: string, report: AIUsageReport | null }>()
  const request = [restaurantId, month, attempt].join('/')
  const report = data?.request === request ? data.report : undefined
  const rows = report && report.rows
  const simulation = report?.simulation
  useEffect(() => {
    const controller = new AbortController()
    getAIUsage(restaurantId, month, controller.signal).then(result => {
      if (!controller.signal.aborted) setData({ request, report: result })
    }).catch(() => {
      if (!controller.signal.aborted) setData({ request, report: null })
    })
    return () => controller.abort()
  }, [restaurantId, month, request])

  const fmt = new Intl.NumberFormat(language, { maximumFractionDigits: 8 })
  const ils = new Intl.NumberFormat(language, { style: 'currency', currency: 'ILS' })
  const usd = new Intl.NumberFormat(language, { style: 'currency', currency: 'USD', maximumFractionDigits: 7 })
  const total = (field: 'calls' | 'input_tokens' | 'output_tokens' | 'unpriced_calls') =>
    rows?.reduce((sum, row) => sum + row[field], 0) ?? 0
  function amount(lines: AIUsageRow[]) {
    if (lines.length && lines.every(row => row.unpriced_calls === row.calls)) return '—'
    return usd.format(lines.reduce((sum, row) => sum + row.cost_nano_usd, 0) / 1e9)
  }
  const metrics = (row: AIUsageRow) => [
    [copy.input, row.input_tokens], [copy.output, row.output_tokens], [copy.cached, row.cached_tokens],
    [copy.written, row.cache_write_tokens], [copy.imageInput, row.image_input_tokens], [copy.images, row.images],
    [copy.searches, row.searches], [copy.audio, row.audio_millis / 1000], [copy.pages, row.pages],
    [copy.characters, row.characters], [copy.failed, row.failed_calls], [copy.missing, row.unpriced_calls],
  ] as const

  return <section aria-label={copy.title} className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 text-sm tabular-nums sm:p-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-semibold">{copy.title}</h2>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex flex-wrap items-center gap-2 text-xs">{copy.month}
          <span className="min-w-0"><Input type="month" dir="ltr" max={current} value={month}
            onChange={event => { if (event.target.value && event.target.validity.valid) setMonth(event.target.value) }} /></span>
        </label>
        <Button type="button" onClick={() => setAttempt(n => n + 1)}>{rows === null ? t('retry') : copy.refresh}</Button>
      </div>
    </div>
    <p className="mt-3 text-[var(--fg-muted)]">{copy.note}</p>
    {report?.simulation_unavailable && <p className="mt-4" role="alert">{copy.unavailable}</p>}
    {simulation && <div className="mt-4 rounded-xl bg-[var(--surface-2)] p-4">
      <h3 className="font-semibold">{copy.estimate}</h3>
      <dl className="my-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          [copy.included, fmt.format(simulation.included)], [copy.used, fmt.format(simulation.used)],
          [copy.remaining, fmt.format(simulation.remaining)],
          [copy.overage, ils.format(simulation.overage_minor / 100)],
        ].map(([label, amount]) => <div key={label}><dt className="text-xs text-[var(--fg-muted)]">{label}</dt>
          <dd className="break-words text-base font-semibold"><bdi>{amount}</bdi></dd></div>)}
      </dl>
      {simulation.included > 0 && <progress aria-label={copy.used} className="mb-2 h-2 w-full"
        max={simulation.included} value={Math.min(simulation.used, simulation.included)} />}
      <p className="mb-2 text-sm font-medium">{copy.extra} · <bdi dir="ltr">{fmt.format(simulation.overage_tokens)} × {ils.format(simulation.extra_token_minor / 100)} = {ils.format(simulation.overage_minor / 100)}</bdi></p>
      <p className="text-xs text-[var(--fg-muted)]">{copy.basis}</p>
      {simulation.unpriced_calls > 0 && <p className="mt-2 text-xs text-[var(--warning-500)]">{copy.partial} · {fmt.format(simulation.unpriced_calls)}</p>}
      {Object.entries(simulation.lines).map(([name, line]) =>
        <div className="mt-2 flex justify-between gap-2 border-t border-[var(--line)] pt-2 text-xs" key={name}>
          <span className="min-w-0 break-words">{features[language][name] ?? name}
            <span className="mt-1 block text-[var(--fg-muted)]">{copy.calls} · {fmt.format(line.calls)} · <bdi>{line.calls === line.unpriced_calls ? '—' : usd.format(line.cost_nano_usd / 1e9)}</bdi></span>
          </span>
          <bdi className="break-words font-semibold">{line.free ? copy.free : line.calls === line.unpriced_calls ? '—' : fmt.format(line.credits)}</bdi>
        </div>)}
    </div>}
    {rows === undefined ? <p className="mt-4" role="status">{t('loading')}</p>
      : rows === null ? <p className="mt-4" role="alert">{t('loadFailed')}</p>
      : !rows.length ? <p className="mt-4" role="status">{copy.empty}</p>
      : <>
        <dl className="my-5 grid grid-cols-2 gap-4 border-y border-[var(--line)] py-4 sm:grid-cols-4">
          {([
            [copy.restaurant, amount(rows.filter(r => r.payer === 'restaurant'))],
            [copy.foody, amount(rows.filter(r => r.payer === 'foody'))],
            [copy.calls, fmt.format(total('calls'))],
            [copy.tokens, fmt.format(total('input_tokens') + total('output_tokens'))],
          ] as const).map(([label, value]) => <div key={label} className="flex flex-col justify-between gap-1">
            <dt className="text-xs text-[var(--fg-muted)]">{label}</dt>
            <dd className="break-words text-lg font-semibold"><bdi>{value}</bdi></dd>
          </div>)}
        </dl>
        {total('unpriced_calls') > 0 && <p role="status" className="mb-3 text-[var(--warning-500)]">{copy.missing} · {fmt.format(total('unpriced_calls'))}</p>}
        <h3 className="font-semibold">{copy.detail}</h3>
        <p className="mb-2 text-xs text-[var(--fg-muted)]">{copy.multi}</p>
        {rows.map(row => <details key={[row.feature, row.model, row.provider, row.payer, row.rate_version].join('/')}
          className="border-t border-[var(--line)] py-3">
          <summary className="cursor-pointer">
            <span className="float-end ms-2 font-semibold"><bdi>{amount([row])}</bdi></span>
            <span className="font-medium">{features[language][row.feature] ?? row.feature}</span>
            <span className="mt-1 block break-words text-xs text-[var(--fg-muted)]">{copy[row.payer]} · <bdi>{row.model}</bdi> · {copy.calls} {fmt.format(row.calls)}</span>
          </summary>
          <dl className="mt-3 grid gap-2 rounded-lg bg-[var(--surface-2)] p-3 text-xs sm:grid-cols-2">
            {metrics(row).filter(([,count]) => count > 0).map(([name,count]) => <div key={name} className="flex justify-between gap-2">
              <dt>{name}</dt><dd>{fmt.format(count)}</dd>
            </div>)}
            {row.foody_tokens != null && <div className="flex justify-between gap-2">
              <dt>{copy.credits}</dt><dd><bdi>{fmt.format(row.foody_tokens)}</bdi></dd>
            </div>}
            <div className="flex justify-between gap-2"><dt>{copy.price}</dt><dd><bdi>{row.rate_version}</bdi></dd></div>
          </dl>
        </details>)}
      </>}
  </section>
}
