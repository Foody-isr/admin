'use client';

import { useEffect, useState } from 'react';
import { MessageCircleIcon } from 'lucide-react';
import { Button, Drawer, Select, Textarea } from '@/components/ds';
import { getOrder } from '@/lib/api';
import { getDeliveryCustomerWindow, type DeliveryRoute } from '@/lib/delivery';
import { isPendingDeliveryStop } from '@/lib/delivery-planning';
import { useI18n } from '@/lib/i18n';
import { buildDeliveryUpdate } from '@/lib/orders/delivery-reminder';
import { whatsappPhone } from '@/lib/orders/whatsapp-composer';
import { resolveRecapLocale } from '@/lib/orders/whatsapp-recap';
import { buildWhatsAppUrl } from '@/lib/receipt-share';

const closedDeliveryStatuses = ['served', 'received', 'picked_up', 'delivered', 'rejected', 'cancelled', 'refunded'];

/** Prepares a current delivery update for an explicit handoff to WhatsApp. */
export function DeliveryUpdateDrawer({ rid, route, orderId, onClose }: {
  rid: number;
  route: DeliveryRoute;
  orderId?: number;
  onClose: () => void;
}) {
  const { locale, t } = useI18n();
  const [selected, setSelected] = useState(orderId);
  const [retry, setRetry] = useState(0);
  const [preview, setPreview] = useState<{ version: string; message?: string; url?: string; direction?: 'ltr' | 'rtl' }>();
  const stops = route.stops.filter(stop => isPendingDeliveryStop(stop) && (!orderId || stop.order_id === orderId));
  const stop = stops.find(candidate => candidate.order_id === selected) ?? stops[0];
  const selectedOrderId = stop?.order_id;
  const blocked = !stop || stop.needs_geocode || route.calculation_pending || route.needs_recalculation;
  const version = [route.id, route.courier_id, route.calculation_revision, route.planned_departure_at, route.eta_reference_at,
    route.customer_window_minutes, stop?.order_id, stop?.eta_seconds, stop?.status, stop?.customer_phone, locale, retry].join(':');
  const current = !blocked && preview?.version === version ? preview : undefined;

  useEffect(() => {
    if (blocked || !selectedOrderId) return;
    const controller = new AbortController();
    const { signal } = controller;
    Promise.all([getOrder(rid, selectedOrderId, signal), getDeliveryCustomerWindow(rid, selectedOrderId, signal)])
      .then(([order, window]) => {
        if (signal.aborted) return;
        const language = resolveRecapLocale(order.customer_locale, locale);
        const message = order.courier_id === route.courier_id && !closedDeliveryStatuses.includes(order.status) &&
          window ? buildDeliveryUpdate(order, window, language) : '';
        const url = message && buildWhatsAppUrl(whatsappPhone(order.customer_whatsapp_phone?.trim() || order.customer_phone), message);
        setPreview(url ? { version, message, url, direction: language === 'he' ? 'rtl' : 'ltr' } : { version });
      })
      .catch(() => { if (!signal.aborted) setPreview({ version }); });
    return () => controller.abort();
  }, [blocked, locale, rid, route.courier_id, selectedOrderId, version]);

  return (
    <Drawer open onOpenChange={open => { if (!open) onClose(); }} title={t('deliveryUpdateAction')}
      subtitle={t('deliveryUpdateHint')}
      footer={current?.url && (
        <Button asChild><a href={current.url} target="_blank" rel="noreferrer"><MessageCircleIcon />{t('deliveryShareWhatsApp')}</a></Button>
      )}>
      <div className="space-y-4">
        {!orderId && stops.length > 0 && <label className="grid gap-1 text-fs-sm font-medium">
          {t('customer')}
          <Select value={stop?.order_id ?? ''} onChange={event => setSelected(Number(event.target.value))}>
            {stops.map(item => <option key={item.id} value={item.order_id}>{item.customer_name} · #{item.order_id}</option>)}
          </Select>
        </label>}
        {(blocked || current && !current.url) && <p role="status" className="text-fs-sm">{t('deliveryUpdateUnavailable')}</p>}
        {!blocked && !current && <p role="status" className="text-fs-sm">{t('loading')}</p>}
        {current?.message && <label className="grid gap-1 text-fs-sm font-medium">
          {t('deliveryWhatsAppPreview')}
          <Textarea readOnly rows={6} dir={current.direction} value={current.message} />
        </label>}
        {current && !current.url && <Button variant="secondary" onClick={() => setRetry(value => value + 1)}>{t('retry')}</Button>}
      </div>
    </Drawer>
  );
}
