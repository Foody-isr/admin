'use client';

import { useState } from 'react';
import { Button, Drawer, Select } from '@/components/ds';
import { Checkbox } from '@/components/ui/checkbox';
import { type StaffMember } from '@/lib/api';
import { changeRouteCourier, estimateCourierHandoff, type CourierHandoffEstimate, type DeliveryRoute, type RouteCourierInput } from '@/lib/delivery';
import { deliveryRoutingError, formatDeliveryDuration, isPendingDeliveryStop } from '@/lib/delivery-planning';
import { useI18n } from '@/lib/i18n';
import { CreateCourierProfile } from './CreateCourierProfile';
import { RouteAddressField } from './RouteAddressField';

function routeVersion(route: DeliveryRoute | undefined) {
  if (!route) return null;
  return [route.id, route.status, route.courier_id, route.calculation_revision, route.planned_departure_at,
    route.start_address, route.end_address, route.stops.map(stop => [stop.id, stop.status, stop.sequence, stop.navigation_started_at])];
}

/** Reassign remaining stops to a courier or review their insertion into an existing tour. */
export function ChangeRouteCourierDialog({ rid, route, currentCourier, couriers, dayRoutes, onClose, onCreated, onSaved, onRefresh }: {
  rid: number;
  route: DeliveryRoute;
  currentCourier: string;
  couriers: StaffMember[];
  dayRoutes: DeliveryRoute[];
  onClose: () => void;
  onCreated: (courier: StaffMember) => void;
  onSaved: (route: DeliveryRoute, merged: boolean) => void;
  onRefresh: () => void;
}) {
  const { locale, t } = useI18n();
  const [courierId, setCourierId] = useState<number>();
  const [targetId, setTargetId] = useState<number>();
  const [destination, setDestination] = useState('');
  const [origin, setOrigin] = useState('');
  const [optimize, setOptimize] = useState(false);
  const [creating, setCreating] = useState(false);
  const [action, setAction] = useState<'estimate' | 'save'>();
  const [resolvingEnd, setResolvingEnd] = useState(false);
  const [resolvingOrigin, setResolvingOrigin] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ key: string; estimate: CourierHandoffEstimate }>();
  const targetRoutes = dayRoutes.filter(item => item.courier_id === courierId && item.id !== route.id);
  const target = targetRoutes.find(item => item.id === targetId);
  const showOrigin = !target && (route.status === 'active' || optimize);
  const resumeAddress = showOrigin ? origin.trim() : '';
  const needsEstimate = Boolean(target || optimize || resumeAddress);
  const missingOrigin = route.status === 'active' && optimize && !target && !origin.trim();
  const working = Boolean(action) || creating;
  const blocked = working || resolvingEnd || (showOrigin && resolvingOrigin) ||
    !courierId || courierId === route.courier_id || (targetId !== undefined || targetRoutes.length > 0) && !target || missingOrigin;
  const input: RouteCourierInput = {
    courier_id: courierId ?? 0,
    expected_courier_id: route.courier_id,
    end_address: destination.trim(),
    ...(target && { target_route_id: target.id }),
    ...(optimize && { optimize_remaining: true }),
    ...(resumeAddress && { resume_address: resumeAddress }),
  };
  const key = JSON.stringify([input, routeVersion(route), routeVersion(target)]);
  const estimate = preview?.key === key ? preview.estimate : undefined;

  const chooseTarget = (candidate: DeliveryRoute) => {
    setTargetId(candidate.id);
    setDestination(candidate.end_address ?? '');
    setError(null);
  };

  const chooseCourier = (courier: StaffMember | undefined) => {
    const existing = dayRoutes.find(candidate => candidate.courier_id === courier?.id && candidate.id !== route.id);
    setCourierId(courier?.id);
    setTargetId(existing?.id);
    setOrigin('');
    setDestination(existing ? existing.end_address ?? '' : courier?.courier_default_end_address ?? '');
    setError(null);
  };

  const submit = async () => {
    if (blocked) return;
    setError(null);
    if (needsEstimate && !estimate) {
      setAction('estimate');
      try {
        setPreview({ key, estimate: await estimateCourierHandoff(rid, route.id, input) });
      } catch (cause) {
        setError(deliveryRoutingError(cause, t) ?? t('deliveryHandoffEstimateFailed'));
        if (cause instanceof Error && cause.message === 'planned route or delivery changed') onRefresh();
      } finally {
        setAction(undefined);
      }
      return;
    }
    setAction('save');
    try {
      const updated = await changeRouteCourier(rid, route.id, { ...input, ...(estimate && { preview_version: estimate.version }) });
      onSaved(updated, Boolean(target));
    } catch (cause) {
      setPreview(undefined);
      setError(deliveryRoutingError(cause, t) ?? t('deliveryPlanCourierChangeFailed'));
      if (cause instanceof Error && cause.message === 'planned route or delivery changed') onRefresh();
    } finally {
      setAction(undefined);
    }
  };

  const button = needsEstimate && !estimate ? t('deliveryHandoffEstimate') :
    target ? t('deliveryHandoffConfirmMerge') : t('deliveryPlanConfirmCourierChange');

  return <Drawer open onOpenChange={open => { if (!open) onClose(); }} closeDisabled={working}
    title={t('deliveryPlanChangeCourier')} subtitle={currentCourier} width={620}
    footer={<Button className="w-full" disabled={blocked} onClick={() => void submit()}>{action ? t('loading') : button}</Button>}
  >
    <div className="space-y-4">
      <p className="text-fs-sm text-[var(--fg-muted)]">{t(target ? 'deliveryHandoffMergeHint' : 'deliveryPlanCourierChangeHint')}</p>
      <label className="grid gap-1 text-fs-sm font-medium">
        {t('deliveryPlanReuseCourier')}
        <Select value={courierId ?? ''} disabled={working} onChange={event => chooseCourier(couriers.find(courier => courier.id === Number(event.target.value)))}>
          <option value="">{t('selectCourier')}</option>
          {couriers.filter(courier => courier.id !== route.courier_id).map(courier => (
            <option key={courier.id} value={courier.id}>{courier.phone ? `${courier.full_name} · ${courier.phone}` : courier.full_name}</option>
          ))}
        </Select>
      </label>
      <CreateCourierProfile rid={rid} disabled={Boolean(action)} onPendingChange={setCreating} onCreated={courier => { onCreated(courier); chooseCourier(courier); }} />
      {targetRoutes.length > 0 && <label className="grid gap-1 text-fs-sm font-medium">
        {t('deliveryHandoffTarget')}
        <Select value={target?.id ?? ''} disabled={working} onChange={event => {
          const candidate = targetRoutes.find(item => item.id === Number(event.target.value));
          if (candidate) chooseTarget(candidate);
        }}>
          {!target && <option value="">{t('deliveryHandoffTarget')}</option>}
          {targetRoutes.map(item => <option key={item.id} value={item.id}>
            {t('mapsRoute')} {dayRoutes.indexOf(item) + 1} · {t('dispatchStopCount').replace('{count}', String(item.stops.filter(isPendingDeliveryStop).length))}
          </option>)}
        </Select>
      </label>}
      {courierId && <>
        <RouteAddressField restaurantId={rid} locale={locale} label={t('routeSettingsEndAddress')}
          placeholder={t('deliveryPlanFinishAtLastStop')} value={destination} onChange={setDestination} onResolvingChange={setResolvingEnd}
          disabled={working} t={t} />
        <label className="flex items-center gap-3 rounded-r-md border border-[var(--border)] p-3 text-fs-sm font-medium">
          <Checkbox checked={optimize} disabled={working} onCheckedChange={checked => { setOptimize(checked === true); setError(null); }} />
          {t('deliveryHandoffOptimize')}
        </label>
        {showOrigin && <RouteAddressField restaurantId={rid} locale={locale} label={t('deliveryHandoffOrigin')}
          placeholder={route.status === 'draft' ? route.start_address : undefined} value={origin}
          onChange={setOrigin} onResolvingChange={setResolvingOrigin} disabled={working} t={t} />}
      </>}
      {estimate && <section aria-label={t('deliveryHandoffEstimate')} aria-live="polite" className="space-y-2 rounded-r-md bg-[var(--surface-2)] p-4 text-fs-sm">
        <h3 className="font-semibold">{t('deliveryHandoffStops').replace('{count}', String(estimate.moved_stops))}</h3>
        <dl className="flex flex-wrap gap-x-6 gap-y-2">
          {estimate.previous_duration_s !== undefined && <div>
            <dt className="text-[var(--fg-muted)]">{t('deliveryHandoffBefore')}</dt>
            <dd className="font-medium">{formatDeliveryDuration(estimate.previous_duration_s, t)}</dd>
          </div>}
          <div>
            <dt className="text-[var(--fg-muted)]">{t('deliveryHandoffAfter')}</dt>
            <dd className="font-medium">{formatDeliveryDuration(estimate.updated_duration_s, t)}</dd>
          </div>
        </dl>
        {estimate.respect_order_windows && <p className="text-[var(--fg-muted)]">{t('respectOrderWindowsEnabled')}</p>}
      </section>}
      {error && <p role="alert" className="text-fs-sm text-[var(--danger-500)]">{error}</p>}
    </div>
  </Drawer>;
}
