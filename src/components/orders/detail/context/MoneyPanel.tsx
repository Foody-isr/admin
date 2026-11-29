'use client';

// Receipt totals, settlement details and warnings use Foody's existing calculations.
//
// One change on the way over: the pay-link and balance-link state moved in here
// with the JSX that uses it. Both are derived from the order alone and were
// eight useState hooks sitting in a component that never read them, so the
// modal is that much thinner and nothing else can touch them.
//
import { formatLifecycleV2Money, readOrderLifecycleV2 } from '@/lib/orders/lifecycle-v2';
import { LifecycleFacts } from './LifecycleFacts';
import { useState } from 'react';
import {
  AlertTriangleIcon, CheckIcon, CopyIcon, LinkIcon, MessageCircleIcon, RotateCcwIcon,
} from 'lucide-react';
import { Button } from '@/components/ds';
import { Money } from '../primitives/Money';
import styles from '../order-detail.module.css';
import { CashTag } from '@/components/orders/CashTag';
import { CashGuaranteePanel } from '@/components/orders/CashGuaranteePanel';
import { PaymentAdjustments } from '@/components/orders/PaymentAdjustments';
import { initOrderPaymentLink, collectOrderBalance, type Order } from '@/lib/api';
import { commerceProvider } from '@/lib/sentry';
import { formatMoney } from '@/lib/format-money';
import { useCurrency, useI18n } from '@/lib/i18n';
import { usePermissions } from '@/lib/permissions-context';
import {
  displayedPaymentStatus as getDisplayedPaymentStatus,
  lifecycleFinancialStateKnown,
  lifecycleCollectionAllowed,
  manualCollectionAmount,
  localizePaymentStatus,
} from '@/lib/orders/status-presentation';
import { localizePaymentMethod, paymentReference, settledPaymentMethod } from '@/lib/orders/payment';

// Order.external_metadata keys the server writes when a paid order is edited
// after payment. Must stay in sync with foodyserver internal/common/models.go
// (MetaKeyEditedAfterPayment / MetaKeyPaidAmount / MetaKeyStockOversold).
const ORDER_META_EDITED_AFTER_PAYMENT = 'edited_after_payment';
const ORDER_META_PAID_AMOUNT = 'paid_amount';
const ORDER_META_STOCK_OVERSOLD = 'stock_oversold';

export function MoneyPanel({
  order,
  isCancelled,
  subtotal,
  discountAmount,
  deliveryFee,
  totalsLine,
  t,
}: {
  order: Order;
  /** Dead orders keep their financial record, but expose no new collection action. */
  isCancelled: boolean;
  subtotal: number;
  discountAmount: number;
  deliveryFee: number;
  totalsLine: number;
  t: (k: string) => string;
}) {
  const { symbol, code: currencyCode } = useCurrency();
  const { locale } = useI18n();
  const { hasPermission } = usePermissions();
  const v2 = readOrderLifecycleV2(order.lifecycle_v2, order.id);
  const financialKnown = lifecycleFinancialStateKnown(order);
  const collectionAllowed = !isCancelled && hasPermission('payments.manage') && lifecycleCollectionAllowed(order);

  // Payment link, for orders awaiting online payment. Regenerated on demand
  // rather than stored, so staff can re-share it any time.
  const [payLink, setPayLink] = useState<string | null>(null);
  const [payLinkLoading, setPayLinkLoading] = useState(false);
  const [payLinkError, setPayLinkError] = useState<string | null>(null);
  const [payLinkCopied, setPayLinkCopied] = useState(false);

  // A supplement link collects the outstanding balance recorded for this order.
  const [balanceLink, setBalanceLink] = useState<string | null>(null);
  const [balanceLinkLoading, setBalanceLinkLoading] = useState(false);
  const [balanceLinkError, setBalanceLinkError] = useState<string | null>(null);
  const [balanceLinkCopied, setBalanceLinkCopied] = useState(false);

  const fetchPayLink = async () => {
    if (!collectionAllowed) return;
    setPayLinkLoading(true);
    setPayLinkError(null);
    try {
      const res = await initOrderPaymentLink(order.restaurant_id, order.id, commerceProvider(order.payment_method));
      if (res.payment_url) setPayLink(res.payment_url);
      else setPayLinkError(t('noPaymentUrl') || 'No payment link available');
    } catch (err) {
      setPayLinkError(err instanceof Error ? err.message : String(err));
    } finally {
      setPayLinkLoading(false);
    }
  };

  const copyPayLink = async () => {
    if (!payLink) return;
    try {
      await navigator.clipboard.writeText(payLink);
      setPayLinkCopied(true);
      setTimeout(() => setPayLinkCopied(false), 2000);
    } catch {
      /* clipboard unavailable — link stays visible for manual copy */
    }
  };

  const generateBalanceLink = async () => {
    if (!collectionAllowed) return;
    setBalanceLinkLoading(true);
    setBalanceLinkError(null);
    try {
      const res = await collectOrderBalance(order.restaurant_id, order.id, commerceProvider(order.payment_method));
      if (res.payment_url) setBalanceLink(res.payment_url);
      else setBalanceLinkError(t('noPaymentUrl') || 'No payment link available');
    } catch (err) {
      setBalanceLinkError(err instanceof Error ? err.message : String(err));
    } finally {
      setBalanceLinkLoading(false);
    }
  };

  const copyBalanceLink = async () => {
    if (!balanceLink) return;
    try {
      await navigator.clipboard.writeText(balanceLink);
      setBalanceLinkCopied(true);
      setTimeout(() => setBalanceLinkCopied(false), 2000);
    } catch {
      /* clipboard unavailable */
    }
  };

  const digits = (order.customer_whatsapp_phone ?? order.customer_phone ?? '').replace(/\D/g, '');
  const payLinkWhatsApp = payLink
    ? `https://wa.me/${digits}?text=${encodeURIComponent(`${t('paymentLinkHint')} ${payLink}`)}`
    : '';
  const balanceLinkWhatsApp = balanceLink
    ? `https://wa.me/${digits}?text=${encodeURIComponent(`${t('paymentLinkHint')} ${balanceLink}`)}`
    : '';

  // The server flags an order whose items changed after the customer had
  // already paid, snapshotting the amount actually charged. Surface the
  // uncollected — or over-collected — difference; there is no automatic
  // re-charge.
  const meta = (order.external_metadata ?? {}) as Record<string, unknown>;
  const editedAfterPayment = meta[ORDER_META_EDITED_AFTER_PAYMENT] === true;
  const stockOversold = meta[ORDER_META_STOCK_OVERSOLD] === true;
  const chargedAmount = Number(meta[ORDER_META_PAID_AMOUNT]);
  const hasChargedAmount = v2.kind === 'legacy' && editedAfterPayment && Number.isFinite(chargedAmount);
  const hasPartialPaidAmount = v2.kind === 'legacy' && order.payment_status === 'partially_paid' && Number.isFinite(chargedAmount);
  const paymentDrift = hasChargedAmount ? totalsLine - chargedAmount : 0;
  const displayedPaymentStatus = getDisplayedPaymentStatus(order, isCancelled);
  let balanceLabel: string | undefined;
  if (v2.kind === 'available') {
    const amounts = v2.value.payment.amounts;
    // CollectBalance accepts amounts greater than 0.01 in the recorded currency.
    if (amounts.balance_due_minor !== null && amounts.minor_unit_exponent !== null &&
        amounts.balance_due_minor / 10 ** amounts.minor_unit_exponent > 0.01) {
      balanceLabel = formatLifecycleV2Money(amounts, 'balance_due_minor', locale);
    }
  } else if (v2.kind === 'legacy' && order.balance_due != null && order.balance_due > 0.01) {
    balanceLabel = formatMoney(order.balance_due, { currency: symbol });
  }
  const hasBalanceDue = balanceLabel !== undefined;
  const partialBalance = !order.event_config && displayedPaymentStatus === 'partially_paid' && hasBalanceDue;
  const unpaidCount = (order.items ?? []).filter((item) => item.billed_at == null).length;

  return (
    <section
      aria-labelledby={`order-${order.id}-payment-summary`}
      className={styles.money}
    >

      <div className="order-detail-money-body flex flex-col gap-4 text-fs-sm">
        <CashGuaranteePanel key={`${order.restaurant_id}:${order.id}`} order={order} />
          {/*
            The ledger. A two-column baseline grid rather than a stack of
            flex rows, so every figure lands on one axis and the decimal
            points line up down the column.
          */}
          <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-[var(--s-3)] gap-y-[var(--s-2)] items-baseline">
            <span className="text-[var(--fg-subtle)]">{t('subtotal') || 'Sous-total'}</span>
            <Money value={subtotal} className="text-end" />

            {discountAmount > 0 && (
              <>
                <span className="text-[var(--fg-subtle)]">
                  {t('discountLine')}
                  {order.discount?.code
                    ? ` (${order.discount.code})`
                    : order.discount?.reason
                      ? ` · ${order.discount.reason}`
                      : ` ${t('manualDiscount')}`}
                </span>
                <Money value={-discountAmount} className="text-end" />
              </>
            )}

            {deliveryFee > 0 && (
              <>
                <span className="text-[var(--fg-subtle)]">
                  {t('delivery_fee') || 'Frais de livraison'}
                </span>
                <Money value={deliveryFee} className="text-end" />
              </>
            )}

            {/* By-weight settlement. Both figures ride on every held order and
                neither was rendered anywhere, so an order totalling ₪187.40
                against a ₪220 authorisation said nothing about the gap. */}
            {(order.hold_amount ?? 0) > 0 && (
              <>
                <span className="text-[var(--fg-subtle)]">{t('holdAmount')}</span>
                <Money value={order.hold_amount} className="text-end text-[var(--fg-muted)]" />
              </>
            )}
            {v2.kind === 'legacy' && (order.captured_amount ?? 0) > 0 && (
              <>
                <span className="text-[var(--fg-subtle)]">{t('capturedAmount')}</span>
                <Money value={order.captured_amount} className="text-end text-[var(--fg-muted)]" />
              </>
            )}

            {hasPartialPaidAmount && (
              <>
                <span className="font-medium text-[var(--fg)]">{t('amountAlreadyPaid')}</span>
                <Money value={chargedAmount} className="text-end font-medium text-[var(--success-500)]" />
                <span className="font-semibold text-[var(--warning-700)]">{t('balanceDue')}</span>
                <Money value={order.balance_due} className="text-end font-semibold text-[var(--warning-700)]" />
              </>
            )}

            <span className="border-t border-[var(--line)] pt-4 font-semibold">{t('total')}</span>
            <Money value={totalsLine} className="border-t border-[var(--line)] pt-4 text-end" />

          </div>

          {v2.kind === 'available' && <LifecycleFacts value={v2.value} showProgress={false} />}
          {v2.kind === 'available' && lifecycleCollectionAllowed(order) && manualCollectionAmount(order, currencyCode) === undefined && <p role="status" className="text-fs-sm">{t('lifecycleManualCurrencyUnsupported')}</p>}
          <h3 id={`order-${order.id}-payment-summary`}>{t('permDomain_payments')}</h3>
          {financialKnown && <PaymentAdjustments key={`${order.restaurant_id}:${order.id}`} order={order} />}
          <div className={styles.paymentHead}>
            <div className={styles.paymentMethod}>
              {settledPaymentMethod(order).toLowerCase() === 'cash' ? (
                <CashTag order={order} variant="full" className={styles.cashMethod} />
              ) : localizePaymentMethod(settledPaymentMethod(order) === 'card' ? 'credit_card' : settledPaymentMethod(order), t)}
            </div>
            <div className={styles.paymentAmount}>
              {v2.kind === 'legacy' && <Money value={totalsLine} />}
              <span>{localizePaymentStatus(displayedPaymentStatus, t)}</span>
            </div>
          </div>

          {/* Reference for a payment taken outside Foody (card slip, provider
              invoice number). Shown as recorded, verbatim: it is the only
              handle staff have to reconcile the order against the
              provider's own books.
              Hidden once the provider confirmed it and it became the order's
              document_number — the Invoice card below then states it, with a
              PDF next to it, and repeating the bare number here would read as
              a second, lesser copy. */}
          {paymentReference(order)
            && paymentReference(order) !== String(order.external_metadata?.document_number ?? '') && (
            <div className="flex items-center justify-between gap-2 mt-[var(--s-2)] text-fs-xs">
              <span className="text-[var(--fg-subtle)]">{t('paymentReference')}</span>
              <span className="font-mono truncate">{paymentReference(order)}</span>
            </div>
          )}

          {/* Stock oversell warning — a late payment revived this order after
              its predefined stock was already taken, or a staff edit drew past
              the count. The sale is honored; staff must reconcile the physical
              stock. */}
          {stockOversold && (
            <div
              className="mt-[var(--s-2)] flex items-start gap-[var(--s-3)] rounded-md p-[var(--s-3)]"
              style={{
                background: 'color-mix(in oklab, var(--warning-500) 10%, var(--surface))',
                border: '1px solid color-mix(in oklab, var(--warning-500) 30%, var(--line))',
              }}
            >
              <AlertTriangleIcon
                className="size-4 shrink-0 mt-0.5"
                style={{ color: 'var(--warning-500)' }}
              />
              <div className="flex-1 min-w-0 flex flex-col gap-[var(--s-2)]">
                <span className="text-fs-sm font-semibold text-[var(--fg)]">
                  {t('stockOversoldTitle')}
                </span>
                <span className="text-fs-xs text-[var(--fg-muted)]">
                  {t('stockOversoldDesc')}
                </span>
              </div>
            </div>
          )}

          {/* Include edit details only when the server recorded an edit. */}
          {(editedAfterPayment || partialBalance) && (
            <div
              className="mt-[var(--s-2)] flex items-start gap-[var(--s-2)] rounded-md p-[var(--s-2)]"
              style={{
                background: 'color-mix(in oklab, var(--warning-500) 10%, var(--surface))',
                border: '1px solid color-mix(in oklab, var(--warning-500) 30%, var(--line))',
              }}
            >
              <AlertTriangleIcon
                className="size-4 shrink-0 mt-0.5"
                style={{ color: 'var(--warning-500)' }}
              />
              <div className="flex-1 min-w-0 flex flex-col gap-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="min-w-0 text-fs-sm font-semibold text-[var(--fg)]">
                    {hasBalanceDue ? t('balancePaymentRequiredTitle') : t('editedAfterPaymentTitle')}
                  </span>
                  {hasBalanceDue && (
                    <span dir="ltr" className="shrink-0 font-mono text-fs-sm font-semibold tabular-nums text-[var(--warning-700)]">
                      {balanceLabel}
                    </span>
                  )}
                </div>
                {hasBalanceDue && editedAfterPayment && (
                  <div className="flex items-baseline justify-between gap-2 text-fs-micro leading-4 text-[var(--fg-muted)]">
                    <span className="min-w-0 truncate">
                      {unpaidCount > 0
                        ? t('balanceItemsUnpaid').replace('{n}', String(unpaidCount))
                        : t('editedAfterPaymentTitle')}
                    </span>
                    {hasChargedAmount && (
                      <span className="shrink-0">
                        {t('editedAfterPaymentCharged')}{' '}
                        <span className="font-mono tabular-nums text-[var(--fg)]">
                          {formatMoney(chargedAmount, { currency: symbol })}
                        </span>
                      </span>
                    )}
                  </div>
                )}
                {!hasBalanceDue && (
                  <span className="text-fs-xs text-[var(--fg-muted)]">
                    {t('editedAfterPaymentDesc')}
                  </span>
                )}
                {hasChargedAmount && !hasBalanceDue && (
                  <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-fs-xs">
                    <div className="contents">
                      <span className="text-[var(--fg-subtle)]">
                        {t('editedAfterPaymentCharged')}
                      </span>
                      <span className="font-mono tabular-nums">{formatMoney(chargedAmount, { currency: symbol })}</span>
                    </div>
                    {paymentDrift < -0.005 && (
                      <div className="contents font-semibold" style={{ color: 'var(--warning-500)' }}>
                        <span>{t('editedAfterPaymentToRefund')}</span>
                        <span className="font-mono tabular-nums">
                          {formatMoney(Math.abs(paymentDrift), { currency: symbol })}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* Keep the supplement controls on one compact receipt row.
                    The URL remains available to copy/share without adding a
                    nested card that can overflow the fixed context column. */}
                {collectionAllowed && hasBalanceDue && (
                  <div className="mt-1 border-t border-[color-mix(in_oklab,var(--warning-500)_24%,var(--line))] pt-1.5">
                    {balanceLink ? (
                      <div className="flex items-center justify-between gap-2" aria-live="polite">
                        <span className="min-w-0 text-fs-xs font-medium text-[var(--warning-700)]">
                          {t('balanceLinkReady')}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            variant="secondary"
                            size="sm"
                            icon
                            onClick={copyBalanceLink}
                            aria-label={balanceLinkCopied ? t('copied') : t('copyLink')}
                            title={balanceLinkCopied ? t('copied') : t('copyLink')}
                          >
                            {balanceLinkCopied ? <CheckIcon /> : <CopyIcon />}
                          </Button>
                          {digits && (
                            <Button asChild variant="secondary" size="sm" icon>
                              <a
                                href={balanceLinkWhatsApp}
                                target="_blank"
                                rel="noreferrer"
                                aria-label={t('shareWhatsApp')}
                                title={t('shareWhatsApp')}
                              >
                                <MessageCircleIcon />
                              </a>
                            </Button>
                          )}
                          <Button
                            variant="secondary"
                            size="sm"
                            icon
                            onClick={generateBalanceLink}
                            disabled={balanceLinkLoading}
                            aria-label={t('regenerateBalanceLink')}
                            title={t('regenerateBalanceLink')}
                          >
                            <RotateCcwIcon />
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <Button
                        variant="secondary"
                        size="sm"
                        className="w-full justify-center"
                        onClick={generateBalanceLink}
                        disabled={balanceLinkLoading}
                        style={{
                          borderColor: 'color-mix(in oklab, var(--warning-500) 40%, var(--line-strong))',
                          color: 'var(--warning-700)',
                        }}
                      >
                        <LinkIcon />
                        {balanceLinkLoading ? `${t('loading')}…` : t('generateBalanceLink')}
                      </Button>
                    )}
                    {balanceLinkError && (
                      <span
                        className="mt-1 block truncate text-fs-xs text-[var(--danger-500)]"
                        title={balanceLinkError}
                      >
                        {balanceLinkError}
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Payment link — for orders awaiting online payment. Lets staff
              re-fetch and re-share the link any time. */}
          {collectionAllowed && displayedPaymentStatus === 'pending' && (
            <div className="mt-[var(--s-2)] flex flex-col gap-[var(--s-2)] border-t border-[var(--line)] pt-[var(--s-3)]">
              <span className="flex items-center gap-1.5 text-fs-xs font-medium uppercase tracking-[.06em] text-[var(--fg-muted)]">
                <LinkIcon className="size-3.5" /> {t('paymentLink')}
              </span>
              {payLink ? (
                <>
                  <div className="flex items-center gap-2 rounded-md border border-[var(--line-strong)] bg-[var(--surface)] p-[var(--s-2)]">
                    <span className="flex-1 truncate font-mono text-fs-xs">{payLink}</span>
                    <Button variant="secondary" size="sm" onClick={copyPayLink}>
                      {payLinkCopied ? <CheckIcon /> : <CopyIcon />}
                      {payLinkCopied ? t('copied') : t('copyLink')}
                    </Button>
                  </div>
                  {(order.customer_phone || '').replace(/\D/g, '') && (
                    <a
                      href={payLinkWhatsApp}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-8 items-center justify-center gap-1.5 rounded-r-md border border-[var(--line-strong)] bg-[var(--surface)] px-[var(--s-3)] text-fs-xs font-medium text-[var(--fg)] hover:bg-[var(--surface-2)]"
                    >
                      <MessageCircleIcon className="size-3.5" /> {t('shareWhatsApp')}
                    </a>
                  )}
                </>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={fetchPayLink}
                  disabled={payLinkLoading}
                  className="w-full justify-center"
                >
                  <LinkIcon />
                  {payLinkLoading ? `${t('loading')}…` : t('getPaymentLink')}
                </Button>
              )}
              {payLinkError && <span className="text-fs-xs text-[var(--danger-500)]">{payLinkError}</span>}
            </div>
          )}
        </div>
    </section>
  );
}
