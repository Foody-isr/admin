'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import { Button, PageHead } from '@/components/ds';
import { useI18n } from '@/lib/i18n';
import { usePermissions } from '@/lib/permissions-context';
import {
  getDailyFoodReport,
  getFoodLotReport,
  getRestaurant,
  getSupplyDetail,
  listFoodLots,
  type FoodLot,
  type FoodLotKind,
  type FoodLotReport,
} from '@/lib/api';
import { control, quantityLabel, siteMinute, traceError } from './fields';
import EntryForm, { type LinkedOperation } from './EntryForm';
import LotReport from './LotReport';

/** Kitchen lot register, scoped to the restaurant in the active route. */
export default function TraceabilityPage() {
  const { restaurantId } = useParams();
  const params = useSearchParams();
  return (
    <Register
      key={String(restaurantId) + '-' + params.toString()}
      rid={Number(restaurantId)}
      delivery={params.get('delivery')}
      line={Number(params.get('line'))}
      reportDay={params.get('day')}
    />
  );
}

function Register({
  rid,
  delivery,
  line,
  reportDay,
}: {
  rid: number;
  delivery: string | null;
  line: number;
  reportDay: string | null;
}) {
  const { t, locale } = useI18n();
  const { hasAnyPermission } = usePermissions();
  const manage = hasAnyPermission('kitchen.manage');
  const [mode, setMode] = useState<FoodLotKind | null>(null);
  const [linked, setLinked] = useState<LinkedOperation>();
  const [zone, setZone] = useState('');
  const [day, setDay] = useState('');
  const [term, setTerm] = useState('');
  const [search, setSearch] = useState('');
  const [lots, setLots] = useState<FoodLot[]>([]);
  const [more, setMore] = useState(false);
  const [report, setReport] = useState<FoodLotReport | null>(null);
  const [error, setError] = useState('');
  const [setupError, setSetupError] = useState('');
  const [setupAttempt, setSetupAttempt] = useState(0);
  const [busy, setBusy] = useState(true);
  const [loadingReport, setLoadingReport] = useState(false);
  const registerRequest = useRef(0);
  const reportRequest = useRef(0);
  const reportAnchor = useRef<HTMLDivElement>(null);
  const reload = useCallback(
    async (before?: number) => {
      const generation = ++registerRequest.current;
      setBusy(true);
      setError('');
      try {
        const page = await listFoodLots(rid, {
          search,
          ...(before ? { before: String(before) } : {}),
        });
        if (generation === registerRequest.current) {
          setLots((old) => (before ? [...old, ...page] : page));
          setMore(page.length === 100);
        }
      } catch (e) {
        if (generation === registerRequest.current) setError(traceError(e, t));
      } finally {
        if (generation === registerRequest.current) setBusy(false);
      }
    },
    [rid, search, t],
  );
  useEffect(() => {
    void reload();
  }, [reload]);
  useEffect(() => {
    let active = true;
    async function setup() {
      setSetupError('');
      try {
        const restaurant = await getRestaurant(rid);
        if (!active) return;
        const timezone = restaurant.timezone || 'Asia/Jerusalem';
        setZone(timezone);
        setDay(reportDay || siteMinute(new Date(), timezone).slice(0, 10));
        if (delivery && line) {
          const detail = await getSupplyDetail(rid, delivery);
          if (!active) return;
          const item = detail.find(
            (i) => i.id === line && i.type === 'receive',
          );
          if (!item) throw new Error('trace_not_found');
          setLinked({
            id: item.id,
            kind: 'receipt',
            product_id: item.stock_item_id,
            quantity: item.quantity_delta,
            occurred_at: item.created_at,
            supplier: item.notes?.startsWith('Delivery from ')
              ? item.notes.slice('Delivery from '.length).trim()
              : '',
          });
          setMode('receipt');
        }
      } catch (e) {
        if (active) setSetupError(traceError(e, t));
      }
    }
    void setup();
    return () => {
      active = false;
    };
  }, [rid, delivery, line, reportDay, t, setupAttempt]);
  useEffect(() => {
    if (report) reportAnchor.current?.scrollIntoView({ block: 'start' });
  }, [report]);
  const openReport = useCallback(
    async (id: number, forDay?: string) => {
      const n = ++reportRequest.current;
      setLoadingReport(true);
      setError('');
      setReport(null);
      setMode(null);
      try {
        const result = forDay
          ? await getDailyFoodReport(rid, forDay)
          : await getFoodLotReport(rid, id);
        if (n === reportRequest.current) setReport(result);
      } catch (e) {
        if (n === reportRequest.current) setError(traceError(e, t));
      } finally {
        if (n === reportRequest.current) setLoadingReport(false);
      }
    },
    [rid, t],
  );
  useEffect(() => {
    if (reportDay) void openReport(0, reportDay);
  }, [openReport, reportDay]);
  function start(k: FoodLotKind) {
    reportRequest.current++;
    setReport(null);
    setLoadingReport(false);
    setLinked(undefined);
    setMode(k);
  }
  return (
    <main className="mx-auto w-full max-w-6xl space-y-5 p-4 md:p-7">
      <PageHead title={t('traceTitle')} desc={t('traceAccounting')} />
      {manage && (
        <div className="flex flex-wrap gap-2">
          {(['receipt', 'product', 'dispatch'] as const).map((k, i) => (
            <Button
              key={k}
              disabled={!zone}
              variant={i === 1 ? 'primary' : 'secondary'}
              onClick={() => start(k)}
            >
              {t(
                ['traceNewReceipt', 'traceNewProduction', 'traceNewDispatch'][
                  i
                ],
              )}
            </Button>
          ))}
        </div>
      )}
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void openReport(0, day);
        }}
      >
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t('traceDay')}
          <input
            className={control}
            type="date"
            value={day}
            onChange={(e) => setDay(e.target.value)}
            required
          />
        </label>
        <Button
          variant="secondary"
          type="submit"
          disabled={!day || loadingReport}
        >
          {t('traceDaily')}
        </Button>
      </form>
      {setupError && (
        <div role="alert">
          {setupError}{' '}
          <Button
            variant="secondary"
            onClick={() => setSetupAttempt((x) => x + 1)}
          >
            {t('retry')}
          </Button>
        </div>
      )}
      {mode && manage && zone && (
        <EntryForm
          key={mode + (linked?.id ?? '')}
          initial={mode}
          rid={rid}
          zone={zone}
          linked={linked}
          onCancel={() =>
            linked?.reportDay
              ? void openReport(0, linked.reportDay)
              : setMode(null)
          }
          onSave={(lot) => {
            setLinked(undefined);
            void reload();
            void openReport(lot.id, linked?.reportDay);
          }}
        />
      )}
      {error && (
        <div role="alert" className="text-[var(--danger-600)]">
          {error}{' '}
          <Button variant="secondary" onClick={() => void reload()}>
            {t('retry')}
          </Button>
        </div>
      )}
      {loadingReport && <p role="status">{t('loading')}</p>}
      {report && (
        <div ref={reportAnchor}>
          <LotReport
            report={report}
            onClose={() => setReport(null)}
            onComplete={
              manage
                ? (op) => {
                    setReport(null);
                    setLinked({ ...op, reportDay: report.day });
                    setMode(op.kind);
                  }
                : undefined
            }
          />
        </div>
      )}
      <section className="space-y-4 rounded-r-lg border border-[var(--line)] bg-[var(--surface)] p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">{t('traceRegister')}</h2>
          <form
            className="flex max-w-full gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setSearch(term.trim());
              if (search === term.trim()) void reload();
            }}
          >
            <input
              aria-label={t('traceSearch')}
              className={control}
              type="search"
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              placeholder={t('traceSearch')}
            />
            <Button variant="secondary" type="submit">
              {t('search')}
            </Button>
          </form>
        </div>
        {!busy && !lots.length && (
          <p className="py-6 text-fg-secondary">
            {t(search ? 'traceNoLots' : 'traceStart')}
          </p>
        )}
        <ul className="divide-y divide-[var(--line)]">
          {lots.map((l) => (
            <li key={l.id}>
              <button
                type="button"
                className="flex w-full flex-wrap items-baseline justify-between gap-2 py-3 text-start hover:bg-[var(--surface-2)]"
                onClick={() => void openReport(l.id)}
              >
                <span>
                  <strong>{l.name}</strong> · {t('trace_' + l.kind)}{' '}
                  <bdi className="block text-sm text-fg-secondary">
                    {l.code}
                    {l.supplier ? ' · ' + l.supplier : ''}
                    {l.supplier_lot ? ' · ' + l.supplier_lot : ''}
                  </bdi>
                </span>
                <span className="text-sm">
                  {new Intl.DateTimeFormat(locale, {
                    dateStyle: 'short',
                    timeStyle: 'short',
                    timeZone: l.timezone,
                  }).format(new Date(l.occurred_at))}{' '}
                  · <bdi>{quantityLabel(l.quantity, l.unit, locale, t)}</bdi>
                </span>
              </button>
            </li>
          ))}
        </ul>
        {busy && <p role="status">{t('loading')}</p>}
        {more && (
          <Button
            disabled={busy}
            variant="secondary"
            onClick={() => void reload(lots.at(-1)?.id)}
          >
            {t('traceMore')}
          </Button>
        )}
      </section>
    </main>
  );
}
