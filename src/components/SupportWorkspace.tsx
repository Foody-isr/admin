'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Headset } from 'lucide-react';
import { currentSupportVisit, endSupportVisit, type SupportVisit } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { setWorkspaceVisit } from '@/lib/portal-session';

/** Mounts the regular merchant workspace only after verifying the operator's active visit. */
export function SupportWorkspace({ restaurantId, children }: { restaurantId: number; children: ReactNode }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [visit, setVisit] = useState<SupportVisit | null>(null);
  const [failed, setFailed] = useState(false);
  const [restricted, setRestricted] = useState(false);
  const [closing, setClosing] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let mounted = true;
    let checking = false;
    let timer: ReturnType<typeof setTimeout>;
    let id: string | undefined;
    function leave() {
      if (!mounted) return;
      mounted = false;
      setWorkspaceVisit(null);
      setVisit(null);
      router.replace('/select-restaurant');
    }
    async function check() {
      if (checking || !mounted) return;
      checking = true;
      try {
        const active = await currentSupportVisit();
        if (!mounted) return;
        const remaining = active ? Date.parse(active.session.expires_at) - Date.now() : 0;
        if (!active || active.session.restaurant_id !== restaurantId || !(remaining > 0) || (id && active.session.id !== id)) {
          leave();
          return;
        }
        id = active.session.id;
        setWorkspaceVisit(active.session);
        setVisit(active);
        setFailed(false);
        clearTimeout(timer);
        timer = setTimeout(leave, remaining);
      } catch {
        if (mounted) { setWorkspaceVisit(null); setVisit(null); setFailed(true); }
      } finally { checking = false; }
    }
    function visible() { if (document.visibilityState === 'visible') void check(); }
    function status(event: Event) {
      const { id: reported, code } = (event as CustomEvent).detail;
      if (reported !== id) return;
      if (code === 'support_session_ended') leave();
      if (code === 'support_action_restricted') setRestricted(true);
    }
    void check();
    const poll = setInterval(visible, 30_000);
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('pageshow', visible);
    window.addEventListener('foody-support-status', status);
    return () => {
      mounted = false;
      setWorkspaceVisit(null);
      clearTimeout(timer);
      clearInterval(poll);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('pageshow', visible);
      window.removeEventListener('foody-support-status', status);
    };
  }, [restaurantId, router, attempt]);

  async function close() {
    if (!visit || closing) return;
    setClosing(true);
    try {
      await endSupportVisit(visit.session.id);
      setWorkspaceVisit(null);
      setVisit(null);
      router.replace('/select-restaurant');
    } catch { setFailed(true); setClosing(false); }
  }

  if (!visit) return <main className="grid min-h-dvh place-content-center gap-3 text-center" aria-live="polite">
    {failed ? <><p>{t('supportLoadError')}</p><button className="underline" onClick={() => setAttempt(n => n + 1)}>{t('retry')}</button></> : t('loading')}
  </main>;
  return <div className="flex h-dvh flex-col">
    <aside aria-label={t('supportWorkspace')} className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-[var(--line)] bg-[var(--surface-2)] px-4 py-2 text-sm">
      <strong className="flex items-center gap-2"><Headset size={16} aria-hidden />{t('supportWorkspace')} · {visit.restaurant.name}</strong>
      <span><bdi>{visit.session.ticket}</bdi> · {t('supportUntil')} {new Date(visit.session.expires_at).toLocaleTimeString(locale, {hour:'2-digit', minute:'2-digit'})}</span>
      <Link className="ms-auto underline" href={`/${restaurantId}/support`}>{t('supportDiagnostics')}</Link>
      <button disabled={closing} className="font-semibold underline" onClick={() => void close()}>{t('supportEnd')}</button>
      {failed && <p role="alert">{t('supportLoadError')}</p>}
      {restricted && <div role="alert" className="basis-full">{t('supportRestricted')} <button className="underline" onClick={() => setRestricted(false)}>{t('close')}</button></div>}
    </aside>
    <div className="relative min-h-0 flex-1 overflow-auto [transform:translateZ(0)] [&_.h-dvh]:h-full [&_.min-h-dvh]:min-h-full">{children}</div>
  </div>;
}
