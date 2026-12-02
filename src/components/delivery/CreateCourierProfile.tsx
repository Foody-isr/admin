'use client';

import { useId, useState, type FormEvent } from 'react';
import { Button, Input } from '@/components/ds';
import { createDeliveryCourier, type StaffMember } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { RouteAddressField } from './RouteAddressField';

/** Add a courier who opens routes through shared links. */
export function CreateCourierProfile({ rid, disabled, onCreated, onPendingChange }: {
  rid: number;
  disabled: boolean;
  onCreated: (member: StaffMember) => void;
  onPendingChange: (pending: boolean) => void;
}) {
  const { locale, t } = useI18n();
  const phoneHintId = useId();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [destination, setDestination] = useState('');
  const [resolvingAddress, setResolvingAddress] = useState(false);
  const [resolvingDestination, setResolvingDestination] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<'error' | 'success' | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (disabled || busy || resolvingAddress || resolvingDestination || !name.trim()) return;
    setMessage(null);
    setBusy(true);
    onPendingChange(true);
    try {
      onCreated(await createDeliveryCourier(rid, {
        name: name.trim(),
        phone: phone.trim(),
        address: address.trim(),
        courier_final_address: destination.trim(),
      }));
      setName('');
      setPhone('');
      setAddress('');
      setDestination('');
      setExpanded(false);
      setMessage('success');
    } catch {
      setMessage('error');
    } finally {
      setBusy(false);
      onPendingChange(false);
    }
  };

  return <div>
    <details open={expanded} onToggle={event => setExpanded(event.currentTarget.open)} className="rounded-r-md border border-[var(--line-strong)] bg-[var(--surface)]">
      <summary className="cursor-pointer rounded-r-md px-3 py-2.5 text-fs-sm font-semibold">{t('deliveryShareAddCourier')}</summary>
      <form className="px-3 pb-3" onSubmit={event => void submit(event)}>
        <fieldset disabled={disabled || busy} className="grid min-w-0 gap-2 sm:grid-cols-2">
          <label className="grid min-w-0 gap-1 text-fs-xs">{t('fullName')}
            <Input required maxLength={120} value={name} onChange={event => setName(event.target.value)} />
          </label>
          <label className="grid min-w-0 gap-1 text-fs-xs">{t('phone')} ({t('optional')})
            <Input type="tel" dir="ltr" maxLength={40} value={phone} onChange={event => setPhone(event.target.value)} aria-describedby={phoneHintId} />
          </label>
          <p id={phoneHintId} className="text-fs-xs text-[var(--fg-muted)] sm:col-span-2">{t('deliveryCourierPhoneHint')}</p>
          <div className="grid min-w-0 gap-2 sm:col-span-2">
            <RouteAddressField restaurantId={rid} locale={locale} label={t('deliveryCourierContactAddress')} value={address} onChange={setAddress} onResolvingChange={setResolvingAddress} disabled={disabled || busy} t={t} />
            <RouteAddressField restaurantId={rid} locale={locale} label={t('deliveryCourierDefaultDestination')} value={destination} onChange={setDestination} onResolvingChange={setResolvingDestination} disabled={disabled || busy} t={t} />
          </div>
          <Button type="submit" size="sm" variant="secondary" className="sm:col-span-2" disabled={!name.trim() || resolvingAddress || resolvingDestination}>{t('deliveryShareAddCourier')}</Button>
        </fieldset>
        {message === 'error' && <p role="alert" className="mt-2 text-fs-xs text-[var(--danger-500)]">{t('deliveryShareProfileError')}</p>}
      </form>
    </details>
    {message === 'success' && <span role="status" className="sr-only">{t('deliveryShareProfileCreated')}</span>}
  </div>;
}
