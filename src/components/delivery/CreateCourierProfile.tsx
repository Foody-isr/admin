'use client';

import { useState, type FormEvent } from 'react';
import { Button, Input } from '@/components/ds';
import { createDeliveryCourier, type StaffMember } from '@/lib/api';
import { useI18n } from '@/lib/i18n';

/** Add a courier who opens routes through shared links. */
export function CreateCourierProfile({ rid, onCreated }: { rid: number; onCreated: (member: StaffMember) => void }) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<'error' | 'success' | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || !name.trim()) return;
    setMessage(null);
    setBusy(true);
    try {
      onCreated(await createDeliveryCourier(rid, name.trim(), phone.trim()));
      setName('');
      setPhone('');
      setMessage('success');
    } catch {
      setMessage('error');
    } finally {
      setBusy(false);
    }
  };

  return <details className="mb-4 rounded-md border border-[var(--line)] px-3 py-2">
    <summary className="cursor-pointer text-sm font-semibold">{t('deliveryShareAddCourier')}</summary>
    <form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={event => void submit(event)}>
      <label className="grid gap-1">{t('fullName')}
        <Input required maxLength={120} value={name} onChange={event => setName(event.target.value)} />
      </label>
      <label className="grid gap-1">{t('phone')}
        <Input type="tel" dir="ltr" maxLength={40} value={phone} onChange={event => setPhone(event.target.value)} />
      </label>
      <Button type="submit" size="sm" variant="secondary" disabled={busy || !name.trim()}>{t('deliveryShareAddCourier')}</Button>
      {message && <p role={message === 'error' ? 'alert' : 'status'}>{t(message === 'error' ? 'deliveryShareProfileError' : 'deliveryShareProfileCreated')}</p>}
    </form>
  </details>;
}
