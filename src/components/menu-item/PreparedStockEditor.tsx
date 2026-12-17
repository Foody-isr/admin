'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getPreparedStock, setPreparedStock, type PreparedStock, type PreparedStockPlan } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { usePermissions } from '@/lib/permissions-context';

const field = 'mt-1 block w-full min-w-0 rounded-md border border-[var(--line)] bg-[var(--bg)] p-2';
const defaultPlan: PreparedStockPlan = {
  group_name: '',
  weekdays: [],
  pickup: true,
  delivery: true,
  mode: 'same_day',
  days_before: 0,
  opens_at: '00:00',
  closes_at: '',
};

function planKey(plan?: PreparedStockPlan | null) {
  return plan ? JSON.stringify({ ...defaultPlan, ...plan, group_name: plan.group_name.trim() }) : '';
}

function coversDay(plan: PreparedStockPlan, start: string, until: string) {
  const today = new Date(start + 'T00:00:00Z');
  return plan.weekdays.some((day) => {
    const next = new Date(today);
    next.setUTCDate(today.getUTCDate() + ((day - today.getUTCDay() + 7) % 7));
    return next.toISOString().slice(0, 10) <= until;
  });
}

/** Edits the independent shelf counter immediately, using its current revision. */
export function PreparedStockEditor({ rid, itemId }: { rid: number; itemId: number }) {
  const { t } = useI18n();
  const { hasAnyPermission } = usePermissions();
  const [saved, setSaved] = useState<PreparedStock | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [quantity, setQuantity] = useState('0');
  const [until, setUntil] = useState('');
  const [plan, setPlan] = useState<PreparedStockPlan | null>(null);
  const changePlan = (changes: Partial<PreparedStockPlan>) => {
    setPlan((previous) => ({ ...(previous ?? defaultPlan), ...changes }));
    setConfirmed(false);
  };
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [confirmed, setConfirmed] = useState(false);
  const generation = useRef(0);
  const invalidateGeneration = useCallback(() => {
    generation.current++;
  }, []);
  useEffect(() => {
    const current = ++generation.current;
    setSaved(null);
    setFailed(false);
    setBusy(true);
    getPreparedStock(rid, itemId)
      .then((value) => {
        if (generation.current !== current) return;
        if (
          !/^\d{4}-\d{2}-\d{2}$/.test(value.available_until) ||
          !Number.isSafeInteger(value.revision) ||
          value.revision < 0 ||
          (value.quantity !== null && (!Number.isSafeInteger(value.quantity) || value.quantity < 0))
        )
          throw new Error('Invalid prepared stock');
        setSaved(value);
        setPlan(value.plan ?? null);
        setUntil(value.available_until);
        setEnabled(value.quantity !== null);
        setQuantity(String(value.quantity ?? 0));
      })
      .catch(() => {
        if (generation.current === current) setFailed(true);
      })
      .finally(() => {
        if (generation.current === current) setBusy(false);
      });
    return invalidateGeneration;
  }, [rid, itemId, attempt, invalidateGeneration]);
  const next = enabled ? Number(quantity) : null;
  const disabled = busy || !hasAnyPermission('menu.edit');
  const incomplete =
    plan &&
    (!plan.group_name.trim() ||
      !plan.weekdays.length ||
      (!plan.pickup && !plan.delivery) ||
      !plan.opens_at ||
      (plan.mode === 'same_day' && !!plan.closes_at && plan.closes_at <= plan.opens_at));
  const noDate = plan && !incomplete && saved?.today && !coversDay(plan, saved.today, until);
  const valid =
    !enabled ||
    (!incomplete &&
      !noDate &&
      /^\d{4}-\d{2}-\d{2}$/.test(until) &&
      quantity.trim() !== '' &&
      Number.isSafeInteger(next) &&
      next! >= 0 &&
      next! <= 1000000);
  const dirty =
    !!saved &&
    (next !== saved.quantity ||
      (enabled && (until !== saved.available_until || planKey(plan) !== planKey(saved.plan))));
  const save = async () => {
    if (!saved || busy || !valid || !dirty) return;
    const current = generation.current;
    setBusy(true);
    setFailed(false);
    setConfirmed(false);
    try {
      const submitted =
        enabled && plan ? { ...plan, group_name: plan.group_name.trim() } : saved.plan ? null : undefined;
      const value = await setPreparedStock(rid, itemId, next, saved.revision, until, submitted);
      if (generation.current !== current) return;
      if (
        planKey(value.plan) !== planKey(submitted) ||
        (enabled && value.available_until !== until) ||
        value.quantity !== next ||
        !Number.isSafeInteger(value.revision) ||
        value.revision <= saved.revision
      )
        throw new Error('Prepared stock save not confirmed');
      setSaved(value);
      setPlan(value.plan ?? null);
      setConfirmed(true);
    } catch {
      if (generation.current === current) setFailed(true);
    } finally {
      if (generation.current === current) setBusy(false);
    }
  };
  return (
    <section className="item-prepared-stock-section space-y-3" aria-label={t('preparedStockTitle')}>
      <h3>{t('preparedStockTitle')}</h3>
      <p className="text-sm text-[var(--fg-muted)]">{t('preparedStockHint')}</p>
      {saved && (
        <>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={enabled}
              disabled={disabled}
              onChange={(event) => {
                setEnabled(event.target.checked);
                setConfirmed(false);
              }}
            />
            {t('preparedStockEnable')}
          </label>
          {enabled && (
            <label className="block text-sm">
              {t('preparedStockQuantity')}
              <input
                className="mt-1 block rounded-md border border-[var(--line)] bg-[var(--bg)] p-2"
                type="number"
                min="0"
                max="1000000"
                step="1"
                dir="ltr"
                value={quantity}
                disabled={disabled}
                onChange={(event) => {
                  setQuantity(event.target.value);
                  setConfirmed(false);
                }}
              />
            </label>
          )}
          {enabled && (
            <label className="block text-sm">
              {t('preparedStockUntil')}
              <input
                className="mt-1 block rounded-md border border-[var(--line)] bg-[var(--bg)] p-2"
                type="date"
                min={saved.today}
                value={until}
                disabled={disabled}
                onChange={(event) => {
                  setUntil(event.target.value);
                  setConfirmed(false);
                }}
              />
            </label>
          )}
          {enabled && saved.plan_supported === false && (
            <p className="text-sm text-[var(--fg-muted)]">{t('preparedPlanUnsupported')}</p>
          )}
          {enabled && saved.plan_supported && (
            <fieldset
              className="min-w-0 space-y-3 border-t border-[var(--line)] pt-3 text-sm"
              disabled={disabled}
            >
              <label className="flex items-center gap-2 font-medium">
                <input
                  type="checkbox"
                  checked={!!plan}
                  onChange={(e) => {
                    setPlan(e.target.checked ? defaultPlan : null);
                    setConfirmed(false);
                  }}
                />
                {t('preparedPlanGroup')}
              </label>
              {plan && (
                <>
                  <label className="block">
                    {t('preparedPlanName')}
                    <input
                      className={field}
                      maxLength={80}
                      placeholder={t('preparedPlanExample')}
                      value={plan.group_name}
                      onChange={(e) => changePlan({ group_name: e.target.value })}
                    />
                  </label>
                  <p className="text-[var(--fg-muted)]">{t('preparedPlanInfo')}</p>
                  <fieldset>
                    <legend>{t('preparedPlanDays')}</legend>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {[1, 2, 3, 4, 5, 6, 0].map((day) => {
                        const checked = plan.weekdays.includes(day);
                        return (
                          <label
                            className="flex cursor-pointer items-center gap-2 rounded-md border border-[var(--line)] px-3 py-2 has-[:checked]:border-current"
                            key={day}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                changePlan({
                                  weekdays: checked
                                    ? plan.weekdays.filter((d) => d !== day)
                                    : [...plan.weekdays, day].sort(),
                                })
                              }
                            />
                            {t(`weekday_${day}`)}
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>
                  <fieldset>
                    <legend>{t('preparedPlanServices')}</legend>
                    <div className="mt-1 flex flex-wrap gap-4">
                      {(['pickup', 'delivery'] as const).map((service) => (
                        <label className="flex items-center gap-2" key={service}>
                          <input
                            type="checkbox"
                            checked={plan[service]}
                            onChange={(e) => changePlan({ [service]: e.target.checked })}
                          />
                          {t(service)}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  <label className="block">
                    {t('preparedPlanMode')}
                    <select
                      className={field}
                      value={plan.mode}
                      onChange={(e) =>
                        changePlan(
                          e.target.value === 'advance'
                            ? { mode: 'advance', days_before: 1 }
                            : { mode: 'same_day', days_before: 0 },
                        )
                      }
                    >
                      <option value="same_day">{t('preparedPlanSameDay')}</option>
                      <option value="advance">{t('preparedPlanAdvance')}</option>
                    </select>
                  </label>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {plan.mode === 'advance' && (
                      <label>
                        {t('preparedPlanBefore')}
                        <select
                          className={field}
                          value={plan.days_before}
                          onChange={(e) => changePlan({ days_before: Number(e.target.value) })}
                        >
                          {[1, 2, 3, 4, 5, 6, 7].map((n) => (
                            <option key={n}>{n}</option>
                          ))}
                        </select>
                      </label>
                    )}
                    <label>
                      {t('preparedPlanOpens')}
                      <input
                        className={field}
                        type="time"
                        value={plan.opens_at}
                        onChange={(e) => changePlan({ opens_at: e.target.value })}
                      />
                    </label>
                    <label>
                      {t('preparedPlanCloses')}
                      <input
                        className={field}
                        type="time"
                        value={plan.closes_at}
                        onChange={(e) => changePlan({ closes_at: e.target.value })}
                      />
                    </label>
                  </div>
                  <p className="text-[var(--fg-muted)]">{t('preparedPlanLocal')}</p>
                  {(incomplete || noDate) && (
                    <p role="note" className="text-sm">
                      {t(noDate ? 'preparedPlanExpiry' : 'preparedPlanInvalid')}
                    </p>
                  )}
                </>
              )}
            </fieldset>
          )}
          <button
            type="button"
            className="item-settings-link"
            disabled={busy || !valid || !dirty || failed || !hasAnyPermission('menu.edit')}
            onClick={() => void save()}
          >
            {t('apply')}
          </button>
        </>
      )}
      {busy && <p role="status">{t('loading')}</p>}
      {confirmed && <p role="status">{t('preparedStockSaved')}</p>}
      {failed && (
        <div role="alert">
          <p>{t('preparedStockError')}</p>
          <button
            type="button"
            className="item-settings-link"
            disabled={busy}
            onClick={() => setAttempt((value) => value + 1)}
          >
            {t('preparedStockReload')}
          </button>
        </div>
      )}
    </section>
  );
}
