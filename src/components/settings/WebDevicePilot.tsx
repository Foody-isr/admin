'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, ConfirmDialog, Field, Input, Section } from '@/components/ds';
import {
  ApiError, addWindowsDevice, getWebDevicePilot, issueWebDeviceCode, listDevices,
  revokeWebDevice, setWebDevicePilot, type RestaurantDevice,
} from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { usePermissions } from '@/lib/permissions-context';

/** Manage Windows device enrollment within the current restaurant inventory. */
export function WebDevicePilot({ rid, onUpdate }: {
  rid: number;
  onUpdate?: () => void;
}) {
  const { locale, t } = useI18n();
  const { isOwner, roleName, hasPermission } = usePermissions();
  const allowed = (isOwner || roleName === 'Manager') && hasPermission('settings.edit');
  const [pilot, setPilot] = useState<Awaited<ReturnType<typeof getWebDevicePilot>> | null>(null);
  const [devices, setDevices] = useState<RestaurantDevice[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [name, setName] = useState('');
  const [canAct, setCanAct] = useState(true);
  const [code, setCode] = useState<{ code: string; expires_at: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [confirmation, setConfirmation] = useState<{ id: string; action: 'issue' | 'revoke' } | null>(null);
  const saving = useRef(false);
  const generation = useRef(0);

  const reload = useCallback(async () => {
    const request = generation.current + 1;
    generation.current = request;
    try {
      const result = await getWebDevicePilot(rid);
      const inventory = await listDevices(rid);
      if (generation.current !== request) return;
      setPilot(result);
      setDevices(inventory.filter((device) => device.restaurant_id === rid && ['computer', 'display'].includes(device.kind)));
      setError(false);
    } catch (failure) {
      if (generation.current !== request) return;
      if (failure instanceof ApiError && [403, 404].includes(failure.status)) {
        setPilot(null);
        setCode(null);
        return;
      }
      setError(true);
    }
  }, [rid]);

  useEffect(() => {
    if (!allowed) return;
    void reload();
    const timer = window.setInterval(() => { if (!saving.current && document.visibilityState === 'visible') void reload(); }, 20_000);
    return () => { generation.current += 1; window.clearInterval(timer); };
  }, [allowed, reload]);

  useEffect(() => {
    if (!code) return;
    const timer = window.setTimeout(() => setCode(null), Math.max(0, Date.parse(code.expires_at) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [code]);

  async function mutate(operation: () => Promise<void>) {
    if (saving.current || !allowed) return;
    saving.current = true;
    setBusy(true);
    setError(false);
    setCode(null);
    try {
      await operation();
      await reload();
    } catch {
      setError(true);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  function add(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    void mutate(async () => {
      const added = await addWindowsDevice(rid, name.trim());
      setDeviceId(added.device_id);
      setName('');
      onUpdate?.();
    });
  }

  function issue(id: string) {
    void mutate(async () => setCode(await issueWebDeviceCode(rid, id, canAct)));
  }

  if (!allowed || (!pilot && !error)) return null;
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' });
  const fieldClass = 'w-full min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3';
  const selected = pilot?.devices.find((binding) => binding.device_id === deviceId);

  return <Section title={t('webDeviceKds')}>
    <div className="space-y-4">
      {error && <div role="alert" className="space-y-2"><p>{t('webDeviceError')}</p><Button onClick={() => void reload()} disabled={busy}>{t('refresh')}</Button></div>}
      {pilot && <Button disabled={busy} onClick={() => void mutate(() => setWebDevicePilot(rid, !pilot.enabled))}>
        {t(pilot.enabled ? 'webDeviceDisable' : 'webDeviceEnable')}
      </Button>}
      {pilot?.enabled && <>
        <form className="flex flex-wrap items-end gap-2" onSubmit={add}>
          <Field label={t('webDeviceName')}><Input value={name} maxLength={120} onChange={(event) => setName(event.target.value)} /></Field>
          <Button type="submit" disabled={busy || !name.trim()}>{t('webDeviceAdd')}</Button>
        </form>
        <p className="text-[var(--fg-muted)]">{t('webDeviceProfile')}</p>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label={t('webDeviceChoose')}><select className={fieldClass} value={deviceId} disabled={busy} onChange={(event) => {
            const value = event.target.value;
            const binding = pilot.devices.find((item) => item.device_id === value);
            setCode(null); setDeviceId(value); setCanAct(binding?.can_act ?? true);
          }}>
            <option value="">—</option>
            {devices.map((device) => <option value={device.id} key={device.id}>{device.display_name || device.system_name}</option>)}
          </select></Field>
        </div>
        <label className="flex items-center gap-2"><input type="checkbox" checked={canAct} disabled={busy} onChange={(event) => setCanAct(event.target.checked)} />
          {t('webDeviceCanAct')}</label>
        <Button disabled={busy || !deviceId} onClick={() => selected?.paired_at && !selected.revoked_at ?
          setConfirmation({ id: deviceId, action: 'issue' }) : issue(deviceId)}>{t('webDeviceIssue')}</Button>
        {code && <div className="rounded-lg border border-[var(--line)] p-3" role="status">
          <p>{t('webDeviceEnter')}</p>
          <strong dir="ltr" className="block font-mono text-2xl tracking-widest">{code.code}</strong>
          <span>{t('webDeviceExpires')} <bdi>{date.format(new Date(code.expires_at))}</bdi></span>
        </div>}
      </>}
      {pilot?.devices.length ? <ul className="divide-y divide-[var(--line)]">
        {pilot.devices.map((binding) => {
          const device = devices.find((row) => row.id === binding.device_id);
          if (!device) return null;
          return <li key={binding.device_id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div><strong><bdi>{device.display_name || device.system_name}</bdi></strong>
              <p>{t(binding.revoked_at ? 'webDeviceRevoked' : binding.paired_at ? 'webDevicePaired' : 'webDeviceWaiting')}</p>
              <small>{t('webDeviceLastSeen')} <bdi>{binding.last_seen_at ? date.format(new Date(binding.last_seen_at)) : t('never')}</bdi></small>
            </div>
            {!binding.revoked_at && <Button disabled={busy} onClick={() => setConfirmation({ id: binding.device_id, action: 'revoke' })}>{t('webDeviceRevoke')}</Button>}
          </li>;
        })}
      </ul> : null}
    </div>
    <ConfirmDialog open={confirmation !== null} onOpenChange={(open) => { if (!open) setConfirmation(null); }}
      title={t(confirmation?.action === 'issue' ? 'webDeviceReplace' : 'webDeviceRevokeConfirm')}
      confirmLabel={t(confirmation?.action === 'issue' ? 'webDeviceIssue' : 'webDeviceRevoke')} cancelLabel={t('cancel')}
      onConfirm={() => { const target = confirmation; setConfirmation(null); if (!target) return;
        if (target.action === 'issue') issue(target.id); else void mutate(() => revokeWebDevice(rid, target.id));
      }} />
  </Section>;
}
