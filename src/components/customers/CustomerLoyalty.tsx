'use client';

import { useEffect, useMemo, useState } from 'react';
import { LoyaltyAdjustments } from './LoyaltyAdjustments';
import { Badge } from '@/components/ds';
import { getCustomerLoyalty, type CustomerLoyalty } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { usePermissions } from '@/lib/permissions-context';

type Result = {
  rid: number;
  phones: string[];
  rows: Map<string, CustomerLoyalty> | null;
};

/** Isolate search results and keep a failed loyalty read independent of contact editing. */
export function useCustomerLoyalty(
  rid: number,
  phones: string[],
  enabled: boolean,
) {
  const [result, setResult] = useState<Result>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const changed = (event: Event) => {
      if ((event as CustomEvent).detail?.rid === rid) setAttempt((n) => n + 1);
    };
    window.addEventListener('foody:loyalty-adjusted', changed);
    return () => window.removeEventListener('foody:loyalty-adjusted', changed);
  }, [rid]);
  useEffect(() => {
    if (!enabled || !phones.length) {
      setResult(undefined);
      return;
    }
    const controller = new AbortController();
    getCustomerLoyalty(rid, phones, controller.signal)
      .then((rows) => {
        if (!controller.signal.aborted) setResult({ rid, phones, rows });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ rid, phones, rows: null });
      });
    return () => controller.abort();
  }, [rid, phones, enabled, attempt]);
  const rows =
    enabled && result?.rid === rid && result.phones === phones
      ? result.rows
      : undefined;
  return {
    rows,
    retry: () => {
      setResult(undefined);
      setAttempt((n) => n + 1);
    },
  };
}

function unitText(
  row: CustomerLoyalty,
  count: number,
  locale: string,
  t: ReturnType<typeof useI18n>['t'],
) {
  const label =
    row.unit === 'visits'
      ? count === 1
        ? 'crmOneVisit'
        : 'crmVisits'
      : count === 1
        ? 'crmOnePoint'
        : 'crmPoints';
  return count.toLocaleString(locale) + ' ' + t(label);
}

/** Show account and membership separately, including a genuine zero balance. */
export function CustomerLoyaltyLabel({
  row,
  loading = false,
}: {
  row?: CustomerLoyalty;
  loading?: boolean;
}) {
  const { t, locale } = useI18n();
  if (!row)
    return (
      <span className="text-sm text-[var(--fg-muted)]">
        {loading ? t('loading') : t('crmLoyaltyMissing')}
      </span>
    );
  if (row.account !== 'linked')
    return (
      <span className="text-sm text-[var(--fg-muted)]">
        {t(row.account === 'multiple' ? 'crmSeveral' : 'crmUnlinked')}
      </span>
    );
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-sm">
      <Badge tone={row.membership === 'active' ? 'success' : 'neutral'}>
        {t(
          row.membership === 'active'
            ? 'crmMember'
            : row.membership === 'closed'
              ? 'crmClosed'
              : 'crmLinked',
        )}
      </Badge>
      {row.membership === 'none' ? (
        <span className="text-[var(--fg-muted)]">{t('crmNotMember')}</span>
      ) : (
        <bdi className="font-semibold tabular-nums">
          {unitText(row, row.balance, locale, t)}
        </bdi>
      )}
    </div>
  );
}

/** Show current facts and allow authorized corrections without editing the customer. */
export function CustomerLoyaltyPanel({
  restaurantId,
  phone,
}: {
  restaurantId: number;
  phone: string;
}) {
  const { t, locale } = useI18n();
  const { hasAnyPermission } = usePermissions();
  const allowed = hasAnyPermission('customers.manage');
  const phones = useMemo(() => [phone], [phone]);
  const { rows, retry } = useCustomerLoyalty(restaurantId, phones, allowed);
  if (!allowed) return null;
  const row = rows?.get(phone);
  const date = (iso?: string) =>
    iso
      ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(
          new Date(iso),
        )
      : '—';
  const member = row?.account === 'linked' && row.membership !== 'none';
  return (
    <section
      data-customer-loyalty
      aria-labelledby="customer-loyalty-title"
      className="mb-5 rounded-xl border border-[var(--line)] bg-[var(--surface-subtle)] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="customer-loyalty-title" className="font-semibold">
          {t('crmLoyalty')}
        </h3>
        <CustomerLoyaltyLabel row={row} loading={rows === undefined} />
        {rows === null && (
          <button
            type="button"
            className="text-sm font-semibold text-[var(--action)] underline"
            onClick={retry}
          >
            {t('retry')}
          </button>
        )}
      </div>
      {member && row && (
        <>
          <div className="mt-3 flex flex-wrap justify-between gap-2 text-sm">
            <span>
              {t('crmLinked')} · {t('crmJoined')} {date(row.joined_at)}
            </span>
            <span>
              {t('crmBalance')} ·{' '}
              <bdi className="tabular-nums">
                {row.balance.toLocaleString(locale)} /{' '}
                {unitText(row, row.threshold!, locale, t)}
              </bdi>
            </span>
          </div>
          <progress
            className="mt-2 block h-2 w-full overflow-hidden rounded-full border-0 bg-[var(--line)] accent-[var(--action)] [&::-webkit-progress-bar]:bg-[var(--line)] [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-[var(--action)]"
            aria-label={t('crmBalance')}
            max={row.threshold}
            value={Math.max(0, row.balance)}
          />
          <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            {[
              [t('crmEarned'), unitText(row, row.earned, locale, t)],
              [t('crmAvailable'), row.available.toLocaleString(locale)],
              [t('crmRedeemed'), row.redeemed.toLocaleString(locale)],
              [t('crmLastEarned'), date(row.last_earned_at)],
            ].map(([title, value]) => (
              <div key={title}>
                <dt className="text-xs text-[var(--fg-muted)]">{title}</dt>
                <dd className="mt-1 font-semibold tabular-nums">
                  <bdi>{value}</bdi>
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-xs leading-5 text-[var(--fg-muted)]">
            {t('crmEarnedHint')}
          </p>
        </>
      )}
      {member && row && (
        <p className="mt-2 text-sm">
          {t('adjTotal')} ·{' '}
          <bdi className="font-semibold">
            {unitText(row, row.manual ?? 0, locale, t)}
          </bdi>
        </p>
      )}
      {row?.member_id && row.membership === 'active' && (
        <LoyaltyAdjustments
          key={row.member_id}
          rid={restaurantId}
          memberId={row.member_id}
        />
      )}
      {row && !member && (
        <p className="mt-2 text-sm text-[var(--fg-muted)]">
          {t(
            row.account === 'multiple'
              ? 'crmSeveralHint'
              : row.account === 'unlinked'
                ? 'crmUnlinkedHint'
                : 'crmLinkedHint',
          )}
        </p>
      )}
    </section>
  );
}
