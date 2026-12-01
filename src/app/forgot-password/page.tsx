'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import AccessShell from '@/components/brand/AccessShell';
import FoodyAdminBrand from '@/components/brand/FoodyAdminBrand';
import { requestStaffPasswordReset } from '@/lib/api';
import { useI18n } from '@/lib/i18n';

/** Requests a password-reset link for a restaurant staff account. */
export default function ForgotPasswordPage() {
  const { t } = useI18n();
  const [state, setState] = useState<'form' | 'sending' | 'sent' | 'error'>('form');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state === 'sending' || state === 'sent') return;
    const email = new FormData(event.currentTarget).get('email');
    if (typeof email !== 'string') return;
    setState('sending');
    try {
      await requestStaffPasswordReset(email.trim());
      setState('sent');
    } catch {
      setState('error');
    }
  }

  return (
    <AccessShell>
      <div className="w-full max-w-[400px]">
        <div className="mb-8 flex justify-center"><FoodyAdminBrand subtitle={t('restaurantPortal')} /></div>
        <section className="card" aria-labelledby="forgot-heading">
          <h1 id="forgot-heading" className="mb-2 text-2xl font-semibold">{t('forgotStaffPassword')}</h1>
          {state === 'sent'
            ? <p role="status" className="text-sm text-fg-secondary">{t('staffPasswordLinkRequested')}</p>
            : <form className="space-y-5" onSubmit={submit} aria-busy={state === 'sending'}>
              <p className="text-sm text-fg-secondary">{t('staffPasswordLinkPrompt')}</p>
              {state === 'error' && <p role="alert" className="text-sm text-[var(--danger-500)]">{t('staffPasswordLinkUnavailable')}</p>}
              <div>
                <label htmlFor="recovery-email" className="mb-1 block text-sm font-medium">{t('email')}</label>
                <input id="recovery-email" className="input" name="email" type="email" dir="ltr" autoComplete="email"
                  maxLength={254} required disabled={state === 'sending'} />
              </div>
              <button className="btn-primary w-full justify-center disabled:opacity-50" type="submit" disabled={state === 'sending'}>
                {t(state === 'sending' ? 'loading' : 'requestStaffPasswordLink')}
              </button>
            </form>}
          <div className="mt-5 text-center">
            <Link href="/login" className="inline-flex min-h-11 items-center text-sm font-medium hover:underline">{t('backToLogin')}</Link>
          </div>
        </section>
      </div>
    </AccessShell>
  );
}
