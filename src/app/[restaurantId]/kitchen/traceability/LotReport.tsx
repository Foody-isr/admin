'use client';

import { createPortal } from 'react-dom';
import { Button } from '@/components/ds';
import { quantityLabel } from './fields';
import { useI18n } from '@/lib/i18n';
import type { FoodLot, FoodLotReport, KitchenTraceMovement } from '@/lib/api';

/** Renders the same recorded data on screen and on the isolated, printable sheet. */
export default function LotReport({
  report,
  onClose,
  onComplete,
}: {
  report: FoodLotReport;
  onClose: () => void;
  onComplete?: (movement: KitchenTraceMovement) => void;
}) {
  const { t, locale } = useI18n();
  const root = report.lots.find((l) => l.id === report.root_id);
  if (!root && !report.day) return null;
  const byId = new Map(report.lots.map((l) => [l.id, l]));
  const format = (raw: string, zone: string) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: 'short',
      timeStyle: 'short',
      timeZone: zone,
    }).format(new Date(raw));
  const expiry = (lot: FoodLot) =>
    lot.label_expiry ?? format(lot.expires_at, lot.timezone);
  const amount = (n: number, unit: string) => quantityLabel(n, unit, locale, t);
  const name = (lot: FoodLot) => lot.operator || '#' + lot.recorded_by;
  const result = (v: boolean | undefined) =>
    v === undefined ? t('traceUnrecorded') : t(v ? 'yes' : 'no');
  const sheet = (
    <article
      className="trace-sheet space-y-5"
      dir={locale === 'he' ? 'rtl' : 'ltr'}
      lang={locale}
    >
      <header className="border-b-2 border-current pb-3">
        <p className="text-sm font-medium">{report.site} · Foody</p>
        <h2 className="mt-1 text-2xl font-semibold">
          {t(report.day ? 'traceDaily' : 'traceReport')} ·{' '}
          <bdi>{report.day || root?.code}</bdi>
        </h2>
        {root && (
          <p className="mt-1">
            <strong>{root.name}</strong> ·{' '}
            <bdi>{amount(root.quantity, root.unit)}</bdi> ·{' '}
            {t('traceExpiryShort')} <bdi>{expiry(root)}</bdi>
          </p>
        )}
        <p className="mt-2 text-xs">
          {t('traceGenerated')}{' '}
          <bdi>{format(report.generated_at, report.timezone)}</bdi> ·{' '}
          {report.timezone}
        </p>
      </header>
      {report.day && (
        <p className="text-sm">
          {t(
            report.lots.length || report.pending?.length
              ? 'traceDayOrigins'
              : 'traceDayEmpty',
          )}
        </p>
      )}
      {!!report.pending?.length && (
        <section>
          <h3 className="mb-2 font-semibold">{t('traceKitchenPending')}</h3>
          <ul className="space-y-2">
            {report.pending.map((op) => (
              <li key={op.kind + op.id}>
                <strong>{op.name}</strong> · {t('trace_' + op.kind)} ·{' '}
                <bdi>{amount(op.quantity, op.unit)}</bdi> ·{' '}
                <bdi>{format(op.occurred_at, report.timezone)}</bdi>
                {op.supplier && <> · {op.supplier}</>}
                {onComplete && (
                  <button
                    type="button"
                    className="ms-3 text-sm underline print:hidden"
                    onClick={() => onComplete(op)}
                  >
                    {t('traceComplete')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section>
        <h3 className="mb-2 font-semibold">{t('traceEvidence')}</h3>
        <div className="overflow-x-auto">
          <table>
            <thead>
              <tr>
                {[
                  'traceLotCode',
                  'name',
                  'traceWhen',
                  'traceExpiryShort',
                  'quantity',
                  'traceAvailable',
                  'traceRecorded',
                ].map((k) => (
                  <th key={k}>{t(k)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {report.lots.map((l) => (
                <tr key={l.id}>
                  <td>
                    <bdi>{l.code}</bdi>
                    <small>{t('trace_' + l.kind)}</small>
                  </td>
                  <td>
                    <strong>{l.name}</strong>
                    {l.supplier && (
                      <small>
                        {l.supplier} · <bdi>{l.supplier_lot}</bdi>
                      </small>
                    )}
                    {l.destination && <small>{l.destination}</small>}
                    {l.document && (
                      <small>
                        {t('traceDocument')} · <bdi>{l.document}</bdi>
                      </small>
                    )}
                  </td>
                  <td>
                    <bdi>{format(l.occurred_at, l.timezone)}</bdi>
                  </td>
                  <td>
                    <bdi>{expiry(l)}</bdi>
                  </td>
                  <td>
                    <bdi>{amount(l.quantity, l.unit)}</bdi>
                  </td>
                  <td>
                    {l.kind === 'dispatch' ? (
                      '—'
                    ) : (
                      <bdi>{amount(l.remaining, l.unit)}</bdi>
                    )}
                  </td>
                  <td>
                    {name(l)}
                    <small>{format(l.recorded_at, l.timezone)}</small>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section>
        <h3 className="mb-2 font-semibold">{t('traceWeighing')}</h3>
        {report.uses.length ? (
          <div className="overflow-x-auto">
            <table>
              <thead>
                <tr>
                  {['traceSource', 'traceOutput', 'traceActual'].map((k) => (
                    <th key={k}>{t(k)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {report.uses.map((u) => {
                  const source = byId.get(u.source_id)!,
                    output = byId.get(u.output_id)!;
                  return (
                    <tr key={u.output_id + '-' + u.source_id}>
                      <td>
                        {source.name} · <bdi>{source.code}</bdi>
                      </td>
                      <td>
                        {output.name} · <bdi>{output.code}</bdi>
                      </td>
                      <td>
                        <bdi>{amount(u.quantity, source.unit)}</bdi>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p>{t('traceNoUse')}</p>
        )}
      </section>
      <section className="space-y-2">
        <h3 className="font-semibold">{t('traceReceiptChecks')}</h3>
        {report.lots
          .filter((l) => l.kind === 'receipt')
          .map((l) => (
            <p key={l.id} className="text-sm">
              <bdi>{l.code}</bdi> · {t('trace_' + l.disposition)} ·{' '}
              {t('traceTemperature')} {l.temperature ?? t('traceUnrecorded')} ·{' '}
              {t('traceApproval')} {result(l.supplier_approved)} ·{' '}
              {t('traceCondition')} {result(l.condition_ok)}
              {l.receipt_id && (
                <>
                  {' '}
                  · {t('trace_receipt')} #{l.receipt_id}
                </>
              )}
            </p>
          ))}
      </section>
      {report.lots
        .filter((l) => l.targets?.length || l.notes || l.allergens)
        .map((l) => (
          <section
            key={l.id}
            className="space-y-1 border-t border-[var(--line)] pt-2 text-sm"
          >
            <strong>
              {l.name} · <bdi>{l.code}</bdi>
            </strong>
            {!!l.targets?.length && (
              <p>
                {t('traceTarget')} ·{' '}
                {l.targets
                  .map(
                    (c) =>
                      c.name + ' ' + amount(l.quantity * c.per_unit, c.unit),
                  )
                  .join(' / ')}
              </p>
            )}
            {l.allergens && (
              <p>
                {t('traceAllergens')} · {l.allergens}
              </p>
            )}
            {l.notes && (
              <p>
                {t('notes')} · {l.notes}
              </p>
            )}
          </section>
        ))}
    </article>
  );
  return (
    <div className="space-y-4 rounded-r-lg border border-[var(--line)] bg-[var(--surface)] p-4 sm:p-6">
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          {t('close')}
        </Button>
        <Button
          onClick={() => {
            window.print();
          }}
        >
          {t('tracePrint')}
        </Button>
      </div>
      {sheet}
      {typeof document !== 'undefined' &&
        createPortal(<div className="trace-print">{sheet}</div>, document.body)}
      <style jsx global>{`
        .trace-print {
          display: none;
        }
        .trace-sheet table {
          width: 100%;
          border-collapse: collapse;
          text-align: start;
          font-size: 0.85rem;
        }
        .trace-sheet th,
        .trace-sheet td {
          text-align: start;
          vertical-align: top;
          padding: 0.55rem;
          border-bottom: 1px solid #bbb;
        }
        .trace-sheet small {
          display: block;
          font-size: 0.73rem;
        }
        @media print {
          @page {
            size: A4 landscape;
            margin: 12mm;
          }
          html,
          body {
            display: block !important;
            height: auto !important;
            overflow: visible !important;
            background: white !important;
          }
          body > :not(.trace-print) {
            display: none !important;
          }
          .trace-print {
            display: block !important;
            color: #111;
            font:
              10pt Arial,
              sans-serif;
          }
          .trace-print h2 {
            font-size: 17pt;
          }
          .trace-print table {
            font-size: 9pt;
          }
          .trace-print .overflow-x-auto {
            overflow: visible !important;
          }
          .trace-print tr,
          .trace-print p {
            break-inside: avoid;
          }
          .trace-print h3 {
            break-after: avoid;
          }
          .trace-print thead {
            display: table-header-group;
          }
        }
      `}</style>
    </div>
  );
}
