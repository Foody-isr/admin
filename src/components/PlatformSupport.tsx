'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Headset, Search } from 'lucide-react';
import {
  currentSupportVisit, endSupportVisit, listSupportRestaurants, logout,
  renameSupportDevice, startSupportVisit, type SupportRestaurant, type SupportVisit,
} from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { permissionLabel, roleDisplayLabel } from '@/lib/permission-i18n';

const field = 'w-full rounded-r-md border border-[var(--line-strong)] bg-[var(--surface)] px-3 py-2 text-fg-primary';
const action = 'min-h-11 rounded-r-md bg-[var(--brand-ink)] px-4 font-semibold text-[var(--surface)] disabled:opacity-50';
const secondary = 'min-h-11 text-start font-medium underline underline-offset-4 disabled:opacity-50';

/** The scoped workspace used when a Foody operator enters the restaurant portal. */
export default function PlatformSupport({ detailsFor }: { detailsFor?: number }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [restaurants, setRestaurants] = useState<SupportRestaurant[]>([]);
  const [visit, setVisit] = useState<SupportVisit | null>(null);
  const [selected, setSelected] = useState('');
  const [search, setSearch] = useState('');
  const [ticket, setTicket] = useState('');
  const [edit, setEdit] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const [notice, setNotice] = useState('');
  const seq = useRef(0);

  const perform = useCallback(async (operation: (current: () => boolean) => Promise<void>) => {
    const version = ++seq.current;
    const current = () => version === seq.current;
    setBusy(true); setError(false); setNotice('');
    try { await operation(current); }
    catch { if (current()) { setError(true); setEdit(null); setVisit(null); } }
    finally { if (current()) setBusy(false); }
  }, []);

  const reload = useCallback(() => perform(async current => {
    const active = await currentSupportVisit();
    if (!current()) return;
    if (detailsFor) {
      if (active?.session.restaurant_id !== detailsFor) { router.replace('/select-restaurant'); return; }
      setVisit(active); setEdit(null);
    } else if (active && !new URLSearchParams(window.location.search).has('switch')) {
      router.replace(`/${active.restaurant.id}/dashboard`);
    } else {
      const choices = await listSupportRestaurants();
      if (current()) { setRestaurants(choices); setVisit(null); }
    }
  }), [detailsFor, perform, router]);

  useEffect(() => { void reload(); return () => { ++seq.current; }; }, [reload]);
  useEffect(() => {
    if (!visit) return;
    function expire() {
      if (visit && Date.parse(visit.session.expires_at) <= Date.now()) {
        ++seq.current; setVisit(null); setEdit(null); setBusy(false); setNotice('supportEnded');
      }
    }
    const timer = window.setTimeout(expire, Math.max(0, Date.parse(visit.session.expires_at) - Date.now()) + 1);
    function onVisibility() {
      if (document.visibilityState !== 'visible') return;
      if (visit && Date.parse(visit.session.expires_at) > Date.now()) void reload();
      else expire();
    }
    document.addEventListener('visibilitychange', onVisibility);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', onVisibility); };
  }, [visit, reload]);

  const choices = restaurants.filter(r => r.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  const fmt = (v: string | null) => v ? new Date(v).toLocaleString(locale) : t('supportNever');
  function open(e: FormEvent) {
    e.preventDefault();
    if (!selected || !choices.some(r => String(r.id) === selected)) return;
    void perform(async current => {
      const active = await startSupportVisit(Number(selected), ticket.trim());
      if (current()) router.replace(`/${active.restaurant.id}/dashboard`);
    });
  }
  function close(signOut: boolean) {
    void perform(async current => {
      try {
        const active = visit ?? (signOut ? await currentSupportVisit() : null);
        if (active) await endSupportVisit(active.session.id);
      } finally {
        if (signOut && current()) { void logout(); router.replace('/login'); }
      }
      if (current()) {
        setVisit(null); setEdit(null); setSelected('');
        if (!signOut) router.replace('/select-restaurant');
      }
    });
  }
  function save(e: FormEvent) {
    e.preventDefault();
    if (!visit || !edit) return;
    void perform(async current => {
      await renameSupportDevice(visit.session.id, edit.id, edit.name.trim());
      const active = await currentSupportVisit();
      if (current()) { setEdit(null); setVisit(active); setNotice(active ? 'supportSaved' : 'supportEnded'); }
    });
  }

  return <section className="w-full max-w-2xl space-y-5" aria-busy={busy}>
    <header className="flex items-center gap-3">
      <Headset aria-hidden className="size-7 shrink-0" /><h1 className="text-2xl font-semibold">{t('supportWorkspace')}</h1>
    </header>
    {error && <div role="alert"><p>{t('supportLoadError')}</p><button className={secondary} onClick={() => void reload()}>{t('retry')}</button></div>}
    {notice && <p role="status">{t(notice)}</p>}
    {busy && <p role="status" className="text-fg-secondary">{t('loading')}</p>}
    {!error && !detailsFor && !visit && <form className="space-y-4" onSubmit={open}>
      <label className="block"><span className="mb-1 flex items-center gap-2 font-medium"><Search className="size-4" aria-hidden />{t('supportSearch')}</span>
        <input className={field} type="search" value={search} onChange={e => { setSearch(e.target.value); setSelected(''); }} /></label>
      <label className="block"><span className="mb-1 block font-medium">{t('supportChoose')}</span>
        <select className={field} disabled={busy || !choices.length} value={selected} required onChange={e => setSelected(e.target.value)}>
          <option value="">{t(choices.length || busy ? 'supportChoose' : 'supportNoMatch')}</option>
          {choices.map(r => <option key={r.id} value={r.id}>{r.name} · #{r.id}</option>)}
        </select></label>
      <label className="block"><span className="mb-1 block font-medium">{t('supportTicket')}</span>
        <input className={field} value={ticket} onChange={e => setTicket(e.target.value)} maxLength={40} required pattern="[A-Za-z0-9][A-Za-z0-9._\-]{0,39}" placeholder={t('supportTicketHint')} /></label>
      <p className="text-sm text-fg-secondary">{t('supportVisitInfo')}</p>
      <button className={action} disabled={busy || !selected || !/^[a-z\d][a-z\d._-]{0,39}$/i.test(ticket.trim())}>{t('supportStart')}</button>
    </form>}
    {visit && <>
      <section className="rounded-r-md border-s-4 border-[var(--brand-ink)] bg-[var(--surface-2)] p-4">
        <h2 className="text-xl font-semibold">{visit.restaurant.name}</h2>
        <p className="text-sm"><bdi>{visit.session.ticket}</bdi> · {t('supportUntil')} {fmt(visit.session.expires_at)}</p>
      </section>
      <section><h2 className="font-semibold">{t('supportTerminals')}</h2>
        {visit.terminals.length === 0 && <p>{t('supportEmpty')}</p>}
        {visit.terminals.map((d, i) => <div key={i} className="border-b border-[var(--line)] py-2">
          <b>{d.name}</b> · {t(d.authorized ? 'supportAllowed' : 'supportUnavailableTerminal')}
          <p className="text-sm text-fg-secondary">{t('supportLastUse')} · {fmt(d.last_used_at)}</p></div>)}
      </section>
      <section><h2 className="font-semibold">{t('supportDevices')}</h2>
        {visit.devices.length === 0 && <p>{t('supportEmpty')}</p>}
        {visit.devices.map(d => <div key={d.id} className="border-b border-[var(--line)] py-2"><b>{d.name}</b>
          <p className="text-sm text-fg-secondary">{t('supportLastContact')} · {fmt(d.last_seen_at)}</p>
          {edit?.id === d.id ? <form onSubmit={save} className="space-y-1">
            <label>{t('supportDeviceName')}<input className={field} value={edit.name} required maxLength={120} onChange={e => setEdit({id:d.id, name:e.target.value})} /></label>
            <div className="flex gap-4"><button className={secondary} disabled={busy || !edit.name.trim()}>{t('save')}</button>
              <button type="button" className={secondary} onClick={() => setEdit(null)}>{t('cancel')}</button></div></form>
          : <button className={secondary} disabled={busy} onClick={() => setEdit({id:d.id, name:d.name})}>{t('supportRename')}</button>}
        </div>)}
      </section>
      <section><h2 className="font-semibold">{t('supportRoles')}</h2>
        {visit.roles.length === 0 && <p>{t('supportEmpty')}</p>}
        {visit.roles.map(r => <details key={r.name} className="border-b border-[var(--line)] py-2"><summary className="cursor-pointer">{roleDisplayLabel(t,r.name)} ({r.permissions.length})</summary>
          {r.permissions.length ? <ul className="ps-5">{r.permissions.map(key => <li key={key}>{permissionLabel(t,key,key)}</li>)}</ul> : <p>{t('supportRoleEmpty')}</p>}
        </details>)}
      </section>
      <div className="flex flex-wrap items-center gap-4"><button className={action} disabled={busy} onClick={() => close(false)}>{t('supportEnd')}</button>
        <button className={secondary} disabled={busy} onClick={() => void reload()}>{t('refresh')}</button></div>
    </>}
    {!detailsFor && <button className={secondary} disabled={busy} onClick={() => close(true)}>{t('signOut')}</button>}
  </section>;
}
