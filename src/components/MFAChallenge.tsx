'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { isMFAChallenge, type MFAChallenge, type MFAPrompt, type MFAReply, type MFAResponse } from '@/lib/mfa';
import { useI18n } from '@/lib/i18n';
import { ApiError, resendEmailMFA } from '@/lib/api';

type Pending = { challenge: MFAChallenge; verify: (code: string) => Promise<MFAReply>; resolve: (value: MFAResponse) => void; reject: (error: Error) => void };

/** Keeps challenge material and unacknowledged recovery codes out of storage. */
export function useMFA() {
  const { t, locale } = useI18n();
  const [pending, setPending] = useState<Pending | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [delivery, setDelivery] = useState<'sent' | 'wait' | 'failed' | null>(null);
  const [selectedEmail, setSelectedEmail] = useState(false);
  const [result, setResult] = useState<MFAResponse | null>(null);
  const [saved, setSaved] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const prompt = useCallback<MFAPrompt>((challenge, verify) => new Promise((resolve, reject) => {
    pendingRef.current?.reject(new Error('Sign-in cancelled'));
    const request = { challenge, verify, resolve, reject };
    setSelectedEmail(false);
    pendingRef.current = request; setPending(request); setCode(''); setError(false); setDelivery(null); setResult(null); setSaved(false); setBusy(false);
  }), []);
  useEffect(() => { if (pending) dialog.current?.showModal(); }, [pending]);
  useEffect(() => () => { pendingRef.current?.reject(new Error('Sign-in cancelled')); pendingRef.current = null; }, []);
  const finish = (value?: MFAResponse) => {
    const request = pendingRef.current;
    pendingRef.current = null; dialog.current?.close(); setPending(null); setCode(''); setResult(null); setSaved(false); setBusy(false);
    if (value) request?.resolve(value); else request?.reject(new Error('Sign-in cancelled'));
  };
  const resendCode = async () => {
    const request = pendingRef.current;
    if (busy || !request?.challenge.challenge) return;
    setBusy(true); setError(false); setDelivery(null);
    try {
      await resendEmailMFA(request.challenge.challenge, locale);
      if (pendingRef.current === request) { setSelectedEmail(true); setDelivery('sent'); setCode(''); }
    } catch (reason) {
      if (pendingRef.current === request) setDelivery(reason instanceof ApiError && reason.status === 429 ? 'wait' : 'failed');
    } finally {
      if (pendingRef.current === request) setBusy(false);
    }
  };
  const byEmail = selectedEmail || pending?.challenge.factor === 'email';
  const submit = async (event: FormEvent) => {
    event.preventDefault(); if (!pending || busy) return;
    if (result) { if (saved) finish(result); return; }
    setBusy(true); setError(false);
    const request = pending;
    try {
      const completed = await request.verify(code.trim());
      if (pendingRef.current !== request) return;
      setCode('');
      if (isMFAChallenge(completed)) {
        const next = { ...request, challenge: completed };
        pendingRef.current = next; setPending(next); setSelectedEmail(false); setDelivery(null); setBusy(false);
      } else if (completed.recovery_codes?.length || completed.recovery_used) setResult(completed);
      else finish(completed);
    } catch { if (pendingRef.current === request) setError(true); }
    finally { if (pendingRef.current === request) setBusy(false); }
  };
  const setupKey = !byEmail && !result && pending?.challenge.enrollment_required ? pending.challenge.secret : undefined;
  const setupUri = setupKey && pending?.challenge.otpauth_uri?.startsWith('otpauth://totp/') ? pending.challenge.otpauth_uri : undefined;
  const view = pending ? (
    <dialog ref={dialog} onCancel={event => { event.preventDefault(); finish(); }} aria-labelledby="mfa-heading" className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-2xl p-5 shadow-xl backdrop:bg-black/50 sm:p-6" data-sentry-block data-sentry-mask data-private dir={locale === 'he' ? 'rtl' : 'ltr'}>
      <form onSubmit={submit} className="space-y-4">
        <h2 id="mfa-heading" className="text-xl font-semibold">{t(result?.recovery_codes?.length ? 'mfaRecoveryTitle' : setupKey ? 'mfaSetupTitle' : 'mfaTitle')}</h2>
        {result ? <>
          <p>{t(result.recovery_codes?.length ? 'mfaRecoveryHint' : 'mfaRecoveryUsed')}</p>
          {result.recovery_codes?.length ? <pre className="overflow-auto rounded bg-gray-100 p-3 text-sm select-all" dir="ltr">{result.recovery_codes.join('\n')}</pre> : null}
          <label className="flex items-center gap-2"><input type="checkbox" checked={saved} onChange={e => setSaved(e.target.checked)} />{t(result.recovery_codes?.length ? 'mfaSaved' : 'mfaRead')}</label>
        </> : !byEmail && pending.challenge.enrollment_required && !pending.challenge.secret ? <p>{t('mfaPinEnroll')}</p> : <>
          {setupKey && (setupUri ? <>
            <p>{t('mfaScanHint')}</p>
            <QRCodeSVG value={setupUri} size={192} marginSize={4} level="M" role="img" aria-label={t('mfaQrLabel')} className="mx-auto block max-w-full" />
            <details>
              <summary className="cursor-pointer text-sm underline">{t('mfaManualKey')}</summary>
              <code className="mt-2 block break-all rounded bg-gray-100 p-3 select-all" dir="ltr">{setupKey}</code>
            </details>
          </> : <>
            <p>{t('mfaEnroll')}</p>
            <code className="block break-all rounded bg-gray-100 p-3 select-all" dir="ltr">{setupKey}</code>
          </>)}
          {byEmail && <p>{t('mfaEmailHint')}</p>}
          <label className="block" htmlFor="mfa-code">{t(byEmail ? 'mfaEmailCode' : setupKey ? 'mfaSetupCode' : 'mfaCode')}</label>
          <input id="mfa-code" autoFocus={!setupKey} autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} inputMode={setupKey || byEmail ? 'numeric' : 'text'} maxLength={setupKey || byEmail ? 6 : 64} pattern={byEmail ? '[0-9]{6}' : undefined} required value={code} onChange={e => setCode(e.target.value)} className="w-full rounded border p-3" dir="ltr" />
          {byEmail && <button type="button" className="text-sm underline" disabled={busy} onClick={resendCode}>{t('mfaEmailResend')}</button>}
          {!byEmail && pending.challenge.email_available && <button type="button" className="text-sm underline" disabled={busy} onClick={resendCode}>{t('mfaUseEmail')}</button>}
          {delivery && <p role="status">{t(delivery === 'sent' ? 'mfaEmailSent' : delivery === 'wait' ? 'mfaEmailWait' : 'mfaEmailFailed')}</p>}
        </>}
        {error ? <p role="alert" className="text-red-700">{t('mfaFailed')}</p> : null}
        <div className="flex gap-3">
          <button type="button" onClick={() => finish()} className="rounded border px-4 py-2">{t('mfaCancel')}</button>
          {(!pending.challenge.enrollment_required || pending.challenge.secret || result) ? <button type="submit" disabled={busy || (result ? !saved : !code.trim())} className="rounded bg-gray-900 px-4 py-2 text-white disabled:opacity-50">{t(busy ? 'mfaWorking' : 'mfaContinue')}</button> : null}
        </div>
      </form>
    </dialog>
  ) : null;
  return { prompt, view };
}
