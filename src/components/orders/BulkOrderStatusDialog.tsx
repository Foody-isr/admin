'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ds';
import CenteredModalShell from '@/components/common/CenteredModalShell';
import { ApiError, getOrder, overrideOrderStatus, type Order } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { bulkCorrectionChoices, correctionSteps, reviewBulkCorrection } from '@/lib/orders/status-correction';

interface Props {
  restaurantId: number;
  orders: Order[];
  onClose: () => void;
  onApplied: () => void;
}

type Stage = ReturnType<typeof bulkCorrectionChoices>[number]['stage'];

/** Review and apply one status choice to the eligible orders on a selected page. */
export function BulkOrderStatusDialog({ restaurantId, orders, onClose, onApplied }: Props) {
  const { t } = useI18n();
  const inputId = useId();
  const [stage, setStage] = useState<Stage | ''>('');
  const [details, setDetails] = useState<Map<number, Order> | null>(null);
  const [phase, setPhase] = useState<'review' | 'saving' | 'finished'>('review');
  const [outcomes, setOutcomes] = useState<Record<number, string>>({});
  const submitted = useRef(false);
  const lifetime = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const read = async () => {
      const reviewed = new Map<number, Order>();
      // Each detail includes the recorded handoffs. Bound concurrent reads on a full page.
      for (let start = 0; start < orders.length; start += 5) {
        if (controller.signal.aborted) return;
        const group = orders.slice(start, start + 5);
        const results = await Promise.allSettled(group.map(order => getOrder(restaurantId, order.id, controller.signal)));
        results.forEach((result, i) => {
          if (result.status === 'fulfilled' && result.value?.id === group[i].id && result.value.restaurant_id === restaurantId) {
            reviewed.set(result.value.id, result.value);
          }
        });
      }
      if (!controller.signal.aborted) setDetails(reviewed);
    };
    void read();
    return () => controller.abort();
  }, [orders, restaurantId]);

  const choices = bulkCorrectionChoices(orders.map(order => details?.get(order.id) ?? order));
  const rows = orders.map(({ id }) => {
    const order = details?.get(id);
    const review = order && stage ? reviewBulkCorrection(order, stage) : undefined;
    return { id, order, step: review?.step, reason: order ? review?.reason : 'bulkReadFailed' };
  });
  const eligible = rows.filter(row => row.order && row.step && !row.reason);
  const eligibleCount = eligible.length;
  const apply = async () => {
    const controller = lifetime.current;
    if (!controller || controller.signal.aborted || submitted.current || !stage || !eligibleCount) return;
    submitted.current = true;
    setPhase('saving');
    let lostAccess = false;
    for (const { id, order, step } of eligible) {
      if (controller.signal.aborted) return;
      if (!order || !step) continue;
      let outcome = 'bulkNotApplied';
      if (!lostAccess) {
        try {
          const saved = await overrideOrderStatus(restaurantId, id, step.status, '', {
            status: order.status, updated_at: order.updated_at, lifecycle_revision: order.lifecycle_v2?.revision,
          });
          const confirmed = saved?.id === id && saved.restaurant_id === restaurantId &&
            correctionSteps(saved).some(item => item.stage === stage && item.current);
          outcome = confirmed ? 'bulkApplied' : 'correctStatusUnconfirmed';
        } catch (error) {
          outcome = 'correctStatusUnconfirmed';
          if (error instanceof ApiError) {
            if (error.status === 401 || error.status === 403) {
              lostAccess = true;
              outcome = 'bulkNoAccess';
            } else if (error.detailCode === 'lifecycle_handoff_required') outcome = 'correctStatusReviewHandoff';
            else if (error.status === 409) outcome = 'bulkChanged';
            else if (error.status === 400 || error.status === 404) outcome = 'bulkIneligible';
          }
        }
      }
      if (controller.signal.aborted) return;
      setOutcomes(previous => ({ ...previous, [id]: outcome }));
    }
    setPhase('finished');
    onApplied();
  };

  const finished = phase === 'finished';
  const close = () => { if (phase !== 'saving') onClose(); };
  const appliedCount = Object.values(outcomes).filter(outcome => outcome === 'bulkApplied').length;
  return (
    <CenteredModalShell title={t('bulkMarkAs')} onClose={close} maxWidth="max-w-lg">
      <div className="space-y-4 p-4 sm:p-6">
        <label htmlFor={inputId} className="block text-sm font-semibold">{t('status')}</label>
        <select id={inputId} value={stage} onChange={e => setStage(e.target.value as Stage)}
          disabled={phase !== 'review'} className="w-full rounded-r-md border border-[var(--line-strong)] bg-[var(--surface)] px-3 py-2.5">
          <option value="" disabled>{t('bulkChooseStatus')}</option>
          {choices.map(choice => <option key={choice.stage} value={choice.stage}>{t(choice.labelKey)}</option>)}
        </select>
        <p role="status" className="text-sm text-[var(--fg-muted)]">
          {finished ? t('bulkResult').replace('{done}', String(appliedCount)).replace('{total}', String(orders.length))
            : t(!details ? 'loading' : phase === 'saving' ? 'saving' : 'bulkReviewHelp')}
        </p>
        {details && stage && <ul className="divide-y divide-[var(--line)] border-y border-[var(--line)]">
          {rows.map(({ id, step, reason }) => (
            <li key={id} className="flex items-baseline justify-between gap-4 py-2.5 text-sm">
              <span className="shrink-0 font-medium">{t('orderNumber').replace('{id}', String(id))}</span>
              <span className="text-end text-[var(--fg-muted)]">{t(outcomes[id] ?? reason ?? step?.labelKey ?? 'bulkIneligible')}</span>
            </li>
          ))}
        </ul>}
      </div>
      <div className="sticky bottom-0 flex flex-wrap justify-end gap-2 border-t border-[var(--line)] bg-[var(--surface)] px-4 py-3 sm:px-6">
        <Button variant="secondary" onClick={close} disabled={phase === 'saving'}>{t(finished ? 'close' : 'cancel')}</Button>
        {!finished && <Button disabled={!eligibleCount || phase === 'saving'} onClick={() => void apply()}>
          {phase === 'saving' ? t('saving') : t(eligibleCount === 1 ? 'bulkApplyOne' : 'bulkApplyCount').replace('{count}', String(eligibleCount))}
        </Button>}
      </div>
    </CenteredModalShell>
  );
}
