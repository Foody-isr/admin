'use client';

import { useId, useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { XIcon, CheckIcon } from 'lucide-react';
import { Button } from '@/components/ds';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { ApiError, type Order, type OrderStatus } from '@/lib/api';
import { correctionSteps } from '@/lib/orders/status-correction';

interface OverrideStatusDialogProps {
  order: Order;
  refreshing: boolean;
  refreshFailed: boolean;
  onRefresh: () => void;
  onClose: () => void;
  onConfirm: (status: OrderStatus, note: string) => Promise<void>;
}

/** Lets a manager review and submit a correction for the currently open order. */
export function OverrideStatusDialog({
  order,
  refreshing,
  refreshFailed,
  onRefresh,
  onClose,
  onConfirm,
}: OverrideStatusDialogProps) {
  const { t } = useI18n();
  const noteId = useId();
  const steps = useMemo(() => correctionSteps(order), [order]);
  const [status, setStatus] = useState<OrderStatus | null>(null);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const canConfirm = !refreshing && !refreshFailed && steps.some(step => step.status === status && !step.current && !step.block);

  const close = () => {
    if (submitting) return;
    onClose();
  };

  const confirm = async () => {
    if (!canConfirm || status === null || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      await onConfirm(status, note.trim());
      onClose();
    } catch (failure) {
      setStatus(null);
      setError(failure instanceof ApiError && failure.detailCode === 'lifecycle_handoff_required'
        ? 'correctStatusReviewHandoff' : 'correctStatusUnconfirmed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog.Root open onOpenChange={(v) => { if (!v) close(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[4px] data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0" />
        <Dialog.Content className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-50 w-[min(440px,calc(100vw-32px))] bg-[var(--bg)] text-[var(--fg)] border border-[var(--line)] rounded-r-lg shadow-3 focus:outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95">
          <div className="p-[var(--s-5)] max-h-[calc(100dvh-64px-var(--safe-top)-var(--safe-bottom))] overflow-y-auto">
            <div className="flex items-start gap-[var(--s-3)] mb-[var(--s-4)]">
              <div className="flex-1 min-w-0">
                <Dialog.Title className="text-fs-lg font-semibold text-[var(--fg)]">
                  {t('correctStatus')}
                </Dialog.Title>
                <Dialog.Description className="text-fs-sm text-[var(--fg-muted)] mt-0.5">
                  {t('correctStatusPrompt')}
                </Dialog.Description>
              </div>
              <button
                type="button"
                onClick={close}
                aria-label={t('close')}
                className="text-[var(--fg-muted)] hover:text-[var(--fg)] p-1 rounded transition-colors"
              >
                <XIcon className="w-5 h-5" />
              </button>
            </div>

            <div className="flex flex-col gap-[var(--s-2)]">
              {steps.map((step) => {
                const selected = status === step.status;
                const isCurrent = step.current;
                const reason = !isCurrent && step.block;
                return (
                  <div key={step.status}>
                    <button
                      type="button"
                      aria-pressed={selected}
                      aria-describedby={reason ? `${noteId}-${step.status}` : undefined}
                      disabled={isCurrent || !!reason || submitting || refreshing || refreshFailed}
                      onClick={() => { setStatus(step.status); setError(''); }}
                      className={cn(
                        'flex w-full items-center justify-between gap-[var(--s-3)] rounded-r-md px-[var(--s-4)] py-[var(--s-3)] text-fs-md text-start border transition-colors disabled:opacity-60',
                        selected
                          ? 'border-[var(--brand-500)] bg-[var(--brand-50)] text-[var(--fg)]'
                          : 'border-[var(--line)] text-[var(--fg)] hover:bg-[var(--surface)]',
                      )}
                    >
                      <span className="flex items-center gap-[var(--s-2)]">
                        {t(step.labelKey)}
                        {isCurrent && (
                          <span className="text-fs-xs text-[var(--fg-muted)]">· {t('current')}</span>
                        )}
                      </span>
                      {selected && <CheckIcon className="w-4 h-4 text-[var(--brand-500)] shrink-0" />}
                    </button>
                    {reason && <p id={`${noteId}-${step.status}`} className="mt-1 text-fs-sm text-[var(--fg-muted)]">{t(reason)}</p>}
                  </div>
                );
              })}
            </div>

            <div className="mt-[var(--s-4)]">
              <label htmlFor={noteId} className="block text-fs-sm text-[var(--fg-muted)] mb-[var(--s-2)]">
                {t('correctStatusNote')}
              </label>
              <textarea
                id={noteId}
                disabled={submitting}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={2}
                className="w-full rounded-r-md border border-[var(--line)] bg-[var(--bg)] text-[var(--fg)] text-fs-sm px-[var(--s-3)] py-[var(--s-2)] focus:outline-none focus:border-[var(--brand-500)]"
              />
            </div>

            {error && <p role="alert" className="mt-[var(--s-3)] text-fs-sm">{t(error)}</p>}
            {refreshFailed && <Button variant="secondary" disabled={submitting || refreshing} onClick={onRefresh}>{t('lifecycleReadAgain')}</Button>}

            <div className="flex items-center gap-[var(--s-3)] mt-[var(--s-5)]">
              <Button variant="ghost" className="flex-1" onClick={close} disabled={submitting}>
                {t('back')}
              </Button>
              <Button
                variant="primary"
                className="flex-1"
                onClick={confirm}
                disabled={!canConfirm || submitting}
              >
                {t('correctStatus')}
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
