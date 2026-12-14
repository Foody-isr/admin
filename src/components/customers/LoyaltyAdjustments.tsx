'use client';

import { useEffect, useRef, useState } from 'react';
import { Button, Field, Input } from '@/components/ds';
import {
  ApiError,
  getLoyaltyAdjustments,
  postLoyaltyAdjustment,
  type LoyaltyAdjustment,
  type LoyaltyAdjustmentPanel,
} from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { usePermissions } from '@/lib/permissions-context';

const cardNumber = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

/** Open corrections for one CRM card or a member who has not yet placed an order. */
export function LoyaltyAdjustments({
  rid,
  memberId,
}: {
  rid: number;
  memberId?: string;
}) {
  const { t } = useI18n();
  const { hasAnyPermission } = usePermissions();
  const [open, setOpen] = useState(false);
  const [number, setNumber] = useState('');
  const [picked, setPicked] = useState('');
  if (
    !hasAnyPermission('customers.manage') ||
    !hasAnyPermission('orders.discount')
  )
    return null;
  const id = memberId ?? picked;
  return (
    <div
      className="mt-3 min-w-0 border-t border-[var(--line)] pt-3 text-sm"
      data-adjustments
    >
      <button
        type="button"
        aria-expanded={open}
        className="min-h-10 text-start font-semibold underline underline-offset-4"
        onClick={() => setOpen((v) => !v)}
      >
        {t(memberId ? 'adjEdit' : 'adjByCard')}
      </button>
      {open && (
        <div className="space-y-3">
          {!memberId && (
            <form
              className="max-w-xl space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (cardNumber.test(number.trim()))
                  setPicked(number.trim().toLowerCase());
              }}
            >
              <p className="leading-5 text-[var(--fg-muted)]">
                {t('adjCardHint')}
              </p>
              <Field label={t('adjNumber')}>
                <Input
                  dir="ltr"
                  type="text"
                  autoComplete="off"
                  maxLength={40}
                  value={number}
                  onChange={(e) => {
                    setNumber(e.target.value);
                    setPicked('');
                  }}
                />
              </Field>
              <Button
                type="submit"
                variant="secondary"
                disabled={!cardNumber.test(number.trim())}
              >
                {t('adjFind')}
              </Button>
            </form>
          )}
          {id && <AdjustmentForm key={rid + ':' + id} rid={rid} member={id} />}
        </div>
      )}
    </div>
  );
}

function AdjustmentForm({ rid, member }: { rid: number; member: string }) {
  const { t, locale } = useI18n();
  const [panel, setPanel] = useState<LoyaltyAdjustmentPanel>();
  const [mode, setMode] = useState<'add' | 'subtract' | 'order'>('add');
  const [amount, setAmount] = useState(''),
    [reason, setReason] = useState(''),
    [order, setOrder] = useState('');
  const [reload, setReload] = useState(0),
    [failed, setFailed] = useState(false),
    [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<LoyaltyAdjustment>();
  const [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const lock = useRef(false);
  const refresh = () => {
    setPanel(undefined);
    setFailed(false);
    setReload((x) => x + 1);
  };
  useEffect(() => {
    const controller = new AbortController();
    getLoyaltyAdjustments(rid, member, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setPanel(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [member, rid, reload]);
  const units = Number(amount),
    orderId = Number(order);
  const valid =
    /^[1-9]\d*$/.test(amount) &&
    Number.isSafeInteger(units) &&
    !!reason.trim() &&
    (mode !== 'order' || (/^[1-9]\d*$/.test(order) && orderId <= 4294967295));
  const delta = mode === 'subtract' ? -units : units;
  const next = (panel?.balance ?? 0) + delta;
  const vouchers =
    panel && delta > 0 ? Math.max(0, Math.floor(next / panel.threshold)) : 0;
  const format = (n: number) =>
    n.toLocaleString(locale) +
    ' ' +
    t(
      panel?.unit === 'visits'
        ? Math.abs(n) === 1
          ? 'crmOneVisit'
          : 'crmVisits'
        : Math.abs(n) === 1
          ? 'crmOnePoint'
          : 'crmPoints',
    );
  async function submit() {
    if (lock.current || !panel || !valid) return;
    const input = pending ?? {
      request_id: crypto.randomUUID(),
      program_version_id: panel.program_version_id,
      expected_revision: panel.revision,
      delta,
      reason: reason.trim(),
      ...(mode === 'order' ? { order_id: orderId } : {}),
    };
    lock.current = true;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const result = await postLoyaltyAdjustment(rid, member, input);
      setNotice(
        t('adjDone') +
          ' · ' +
          t('crmBalance') +
          ' ' +
          format(result.balance) +
          (result.issued ? ' · ' + t('adjIssued') + ' ' + result.issued : '') +
          (result.revoked
            ? ' · ' + t('adjRevoked') + ' ' + result.revoked
            : ''),
      );
      setPending(undefined);
      setAmount('');
      setOrder('');
      setReason('');
      setMode('add');
      window.dispatchEvent(
        new CustomEvent('foody:loyalty-adjusted', { detail: { rid } }),
      );
      refresh();
    } catch (e) {
      if (
        e instanceof ApiError &&
        [400, 401, 403, 404, 409].includes(e.status)
      ) {
        setPending(undefined);
        setError(t(e.status === 409 ? 'adjConflict' : 'adjRefused'));
        refresh();
      } else {
        setPending(input);
        setError(t('adjUnknown'));
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="max-w-xl space-y-3 py-2">
      {notice && (
        <p className="font-semibold" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="text-[var(--danger-500)]" role="alert">
          {error}
        </p>
      )}
      {failed ? (
        <p role="alert">
          {t('adjUnavailable')}{' '}
          <button type="button" className="underline" onClick={refresh}>
            {t('retry')}
          </button>
        </p>
      ) : !panel ? (
        <p role="status">{t('loading')}</p>
      ) : (
        <>
          <div className="flex flex-wrap justify-between gap-2">
            <b>
              {t('crmBalance')} · {format(panel.balance)}
            </b>
            <span>
              {t('adjThreshold')} · {format(panel.threshold)}
            </span>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <fieldset
              disabled={busy || !!pending}
              className="min-w-0 space-y-3"
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="min-w-0 space-y-1 font-medium">
                  <span>{t('adjAction')}</span>
                  <select
                    value={mode}
                    className="block min-h-10 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-sm"
                    onChange={(e) => {
                      setMode(e.target.value as typeof mode);
                      setOrder('');
                      setError('');
                      setNotice('');
                    }}
                  >
                    <option value="add">{t('adjAdd')}</option>
                    <option value="subtract">{t('adjRemove')}</option>
                    <option value="order">{t('adjRetro')}</option>
                  </select>
                </label>
                <Field
                  label={t(panel.unit === 'visits' ? 'adjVisits' : 'adjPoints')}
                >
                  <Input
                    type="text"
                    dir="ltr"
                    inputMode="numeric"
                    maxLength={16}
                    required
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                  />
                </Field>
              </div>
              {mode === 'order' && (
                <>
                  <Field label={t('adjOrder')}>
                    <Input
                      dir="ltr"
                      inputMode="numeric"
                      required
                      maxLength={10}
                      value={order}
                      onChange={(e) => setOrder(e.target.value)}
                    />
                  </Field>
                  <p className="text-xs leading-5 text-[var(--fg-muted)]">
                    {t('adjOrderHint')}
                  </p>
                </>
              )}
              <Field label={t('adjReason')}>
                <Input
                  dir="auto"
                  maxLength={500}
                  required
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </Field>
              {Number.isSafeInteger(units) && units > 0 && (
                <div
                  className="rounded-lg bg-[var(--surface-2)] p-3"
                  aria-live="polite"
                >
                  {delta < 0 && next < 0 ? (
                    t('adjDebitWarning')
                  ) : (
                    <>
                      {t('adjAfter')}{' '}
                      <strong>
                        {format(next - vouchers * panel.threshold)}
                      </strong>
                      {vouchers > 0 && (
                        <p>
                          {t('adjIssued')} <strong>{vouchers}</strong>
                        </p>
                      )}
                    </>
                  )}
                </div>
              )}
            </fieldset>
            <Button type="submit" className="mt-3" disabled={busy || !valid}>
              {t(pending ? 'adjRetry' : 'adjApply')}
            </Button>
          </form>
          {!!panel.adjustments.length && (
            <section className="space-y-2 border-t border-[var(--line)] pt-3">
              <h4 className="font-semibold">{t('adjHistory')}</h4>
              <ol className="max-h-60 divide-y divide-[var(--line)] overflow-auto">
                {panel.adjustments.map((row, i) => (
                  <li key={i} className="space-y-1 py-2">
                    <div className="flex flex-wrap justify-between gap-1">
                      <bdi className="font-semibold">
                        {row.delta > 0 ? '+' : ''}
                        {format(row.delta)}
                      </bdi>
                      <span>
                        {t('crmBalance')} · {format(row.balance)}
                      </span>
                    </div>
                    <div className="break-words [overflow-wrap:anywhere]">
                      {row.order_id
                        ? t('adjOrder') + ' ' + row.order_id + ' · '
                        : ''}
                      {row.reason}
                    </div>
                    <div className="text-xs text-[var(--fg-muted)]">
                      {new Date(row.created_at).toLocaleString(locale)} ·{' '}
                      {row.actor}
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </>
      )}
    </div>
  );
}
