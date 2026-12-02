'use client';

import { useState } from 'react';
import { Button, Drawer, Select } from '@/components/ds';
import { type StaffMember } from '@/lib/api';
import { changeRouteCourier, type DeliveryRoute } from '@/lib/delivery';
import { deliveryRoutingError } from '@/lib/delivery-planning';
import { useI18n } from '@/lib/i18n';
import { CreateCourierProfile } from './CreateCourierProfile';
import { RouteAddressField } from './RouteAddressField';

/** Reassign the selected route to a contact, with an optional route destination. */
export function ChangeRouteCourierDialog({ rid, route, currentCourier, couriers, unavailable, onClose, onCreated, onSaved }: {
  rid: number;
  route: DeliveryRoute;
  currentCourier: string;
  couriers: StaffMember[];
  unavailable: ReadonlySet<number>;
  onClose: () => void;
  onCreated: (courier: StaffMember) => void;
  onSaved: (route: DeliveryRoute) => void;
}) {
  const { locale, t } = useI18n();
  const [courierId, setCourierId] = useState<number>();
  const [destination, setDestination] = useState('');
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const blocked = saving || creating || resolving || !courierId || unavailable.has(courierId);

  const choose = (courier: StaffMember | undefined) => {
    setCourierId(courier?.id);
    setDestination(courier?.courier_default_end_address ?? '');
    setError(null);
  };

  const save = async () => {
    if (blocked || !courierId) return;
    setSaving(true);
    setError(null);
    try {
      onSaved(await changeRouteCourier(rid, route.id, {
        courier_id: courierId,
        expected_courier_id: route.courier_id,
        end_address: destination.trim(),
      }));
    } catch (cause) {
      setError(deliveryRoutingError(cause, t) ?? t('deliveryPlanCourierChangeFailed'));
    } finally {
      setSaving(false);
    }
  };

  return <Drawer open onOpenChange={open => { if (!open) onClose(); }} closeDisabled={saving || creating}
    title={t('deliveryPlanChangeCourier')} subtitle={currentCourier} width={620}
    footer={<Button className="w-full" disabled={blocked} onClick={() => void save()}>{t('deliveryPlanConfirmCourierChange')}</Button>}
  >
    <div className="space-y-4">
      <p className="text-fs-sm text-[var(--fg-muted)]">{t('deliveryPlanCourierChangeHint')}</p>
      <label className="grid gap-1 text-fs-sm font-medium">
        {t('deliveryPlanReuseCourier')}
        <Select value={courierId ?? ''} disabled={saving || creating} onChange={event => choose(couriers.find(courier => courier.id === Number(event.target.value)))}>
          <option value="">{t('selectCourier')}</option>
          {couriers.filter(courier => !unavailable.has(courier.id)).map(courier => (
            <option key={courier.id} value={courier.id}>{courier.phone ? `${courier.full_name} · ${courier.phone}` : courier.full_name}</option>
          ))}
        </Select>
      </label>
      <CreateCourierProfile rid={rid} disabled={saving} onPendingChange={setCreating} onCreated={courier => { onCreated(courier); choose(courier); }} />
      {courierId && unavailable.has(courierId) && <p role="alert" className="text-fs-sm text-[var(--danger-500)]">{t('deliveryPlanCourierUnavailable')}</p>}
      {courierId && !unavailable.has(courierId) && <RouteAddressField restaurantId={rid} locale={locale} label={t('routeSettingsEndAddress')}
        placeholder={t('deliveryPlanFinishAtLastStop')} value={destination} onChange={setDestination} onResolvingChange={setResolving}
        disabled={saving || creating} t={t} />}
      {error && <p role="alert" className="text-fs-sm text-[var(--danger-500)]">{error}</p>}
    </div>
  </Drawer>;
}
