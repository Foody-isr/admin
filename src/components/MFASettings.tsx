'use client';
import { useEffect, useState } from 'react';
import { getAuthSecurityStatus, configureSecondFactor } from '@/lib/api';
import { useMFA } from './MFAChallenge';
import { useI18n } from '@/lib/i18n';

/** Manages the signed-in person's methods after recent verification and a password. */
export function MFASettings() {
  const { t, locale } = useI18n();
  const mfa = useMFA();
  const [status, setStatus] = useState<Awaited<ReturnType<typeof getAuthSecurityStatus>> | null>(null);
  const [method, setMethod] = useState<'app' | 'email'>('app');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let active = true;
    void getAuthSecurityStatus().then(value => { if (active) setStatus(value); }).catch(() => { if (active) setStatus(null); });
    return () => { active = false; };
  }, []);
  const ready = status?.enabled && status.mfa_verified && (!status.email_verified_session || status.app_configured === false);
  return <section className="space-y-4 rounded-xl border p-5">
    {mfa.view}
    <h2 className="text-lg font-semibold">{t('mfaSettingsTitle')}</h2>
    {ready ? <><p>{t(method === 'email' ? 'mfaAddEmailHint' : status.app_configured === false ? 'mfaAddAppHint' : 'mfaSettingsHint')}</p><form className="space-y-3" onSubmit={async event => {
      event.preventDefault(); if (busy) return; setBusy(true); setMessage('');
      try {
        await configureSecondFactor(method, password, mfa.prompt, locale);
        setMessage(t(method === 'email' ? 'mfaEmailAdded' : 'mfaReplaced'));
        setMethod('app'); setStatus(await getAuthSecurityStatus());
      }
      catch { setMessage(t('mfaFailed')); }
      finally { setPassword(''); setBusy(false); }
    }}>
      {status.can_add_email && <label className="block">{t('mfaMethod')} <select className="rounded border p-2" value={method} onChange={e => setMethod(e.target.value === 'email' ? 'email' : 'app')}>
        <option value="app">{t('mfaReplace')}</option><option value="email">{t('mfaAddEmail')}</option>
      </select></label>}
      <label className="block" htmlFor="mfa-current-password">{t('mfaPassword')}</label>
      <input id="mfa-current-password" type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} className="rounded border p-2" />
      <button type="submit" disabled={busy} className="block rounded bg-gray-900 px-4 py-2 text-white disabled:opacity-50">{t(busy ? 'mfaWorking' : method === 'email' ? 'mfaAddEmail' : status.app_configured === false ? 'mfaAddApp' : 'mfaReplace')}</button>
    </form></> : <p>{t('mfaUnavailable')}</p>}
    {message ? <p role="status">{message}</p> : null}
  </section>;
}
