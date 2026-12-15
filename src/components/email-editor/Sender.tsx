'use client';
import { type FormEvent, useState } from 'react';
import { type Call, type Language, type Settings, label } from './catalog';
import { Dialog, Icon } from './MailUI';
import { availableProviders, ProviderLogo, providerNames, type Provider } from './Provider';
import ui from './email.module.css';

const googleCopy: Record<Language, { hint: string; privacy: string; disconnect: string; access: string }> = {
  fr: {
    hint: 'Foody Mail vérifie votre adresse et conserve une autorisation chiffrée pour envoyer les e-mails du restaurant depuis Gmail, même en votre absence. Foody ne peut pas lire votre boîte de réception.',
    privacy: 'Utilisation des données Gmail',
    disconnect: 'Foody supprimera la connexion de ce restaurant. Vous pouvez aussi retirer l’accès de Foody Mail dans votre compte Google. Cette action peut affecter les autres restaurants utilisant le même compte.',
    access: 'Gérer les accès Google',
  },
  en: {
    hint: 'Foody Mail verifies your address and stores an encrypted authorization to send restaurant emails from Gmail, even while you are signed out. Foody cannot read your inbox.',
    privacy: 'How Foody uses Gmail data',
    disconnect: 'Foody will remove this restaurant’s connection. You can also revoke Foody Mail access in your Google Account. Revoking access may affect other restaurants using the same account.',
    access: 'Manage Google access',
  },
  he: {
    hint: 'Foody Mail מאמתת את כתובת הדוא״ל ושומרת הרשאה מוצפנת לשליחת הודעות של המסעדה דרך Gmail גם לאחר היציאה מהמערכת. ל־Foody אין גישה לקריאת תיבת הדואר הנכנס.',
    privacy: 'השימוש בנתוני Gmail',
    disconnect: 'החיבור של המסעדה יוסר מ־Foody. אפשר גם לבטל את הגישה של Foody Mail בחשבון Google. ביטול הגישה עלול להשפיע על מסעדות נוספות שמשתמשות באותו חשבון.',
    access: 'ניהול הגישה בחשבון Google',
  },
};

interface Props {
  call: Call;
  data: Settings;
  locale: Language;
  onRefresh: () => Promise<void>;
}

/** Keep the active identity visible during replacement. Only mount credential inputs on demand. */
export default function Sender({ call, data, locale, onRefresh }: Props) {
  const mailText = (k: string) => label(locale, k);
  const active = data.sender;
  const provider = active?.provider as Provider | undefined;
  const providers = availableProviders(data);
  const [busy, wait] = useState(false);
  const [error, setError] = useState('');
  const [changing, change] = useState(false);
  const [confirming, confirm] = useState(false);
  const [name, setName] = useState(active?.name || data.restaurant || '');
  const [preferred, pick] = useState<Provider>();
  const selected = preferred && providers.includes(preferred) ? preferred : providers[0];
  const connecting = data.can_connect && !!selected && (changing || (!active && !data.pending));

  function toggleForm(open: boolean) {
    setError('');
    setName(active?.name || data.restaurant || '');
    pick(provider && providers.includes(provider) ? provider : undefined);
    change(open);
  }
  async function submit(e: FormEvent<HTMLFormElement>, action: 'connect' | 'verify' | 'disconnect') {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget;
    const input = new FormData(form);
    wait(true);
    setError('');
    try {
      if (action === 'connect' && selected !== 'smtp') {
        const result = await call<{ url: string }>('/sender/connect', 'POST', {
          name: name.trim(),
          provider: selected,
        });
        const state = new URL(result.url).searchParams.get('state');
        sessionStorage.setItem(
          'foody.email.connect',
          JSON.stringify({ state, path: window.location.pathname }),
        );
        window.location.assign(result.url);
        return;
      }
      if (action === 'connect') {
        const password = String(input.get('password') || '');
        const secret = form.elements.namedItem('password') as HTMLInputElement;
        secret.value = '';
        await call('/sender/smtp?locale=' + locale, 'POST', {
          name: name.trim(),
          password,
          address: input.get('address'),
          host: input.get('host'),
          port: input.get('port'),
        });
      } else if (action === 'verify') {
        await call('/sender/verify', 'POST', { code: input.get('code') });
      } else {
        await call('/sender', 'DELETE');
      }
      await onRefresh();
      if (action === 'disconnect') setName(data.restaurant || '');
      pick(undefined);
      change(false);
    } catch (err) {
      setError(String(err).includes('mail_unconfirmed') ? 'failure' : 'fail');
    } finally {
      confirm(false);
      wait(false);
    }
  }
  return (
    <div className={ui.connect}>
      <section className={ui.identity}>
        <div className={ui.line}>
          <h2>{mailText('sendingAccount')}</h2>
          {active ? (
            <span className={ui.live}>
              <Icon name="check" size={14} />
              {mailText('linked')}
            </span>
          ) : (
            <span className={ui.tag}>{mailText(data.system_available ? 'byDefault' : 'unavailable')}</span>
          )}
        </div>
        <div className={ui.profile}>
          <span className={ui.mark}>
            <ProviderLogo provider={provider || 'foody'} size={36} />
          </span>
          <div>
            <strong dir="auto">{active?.name || mailText('system')}</strong>
            {active && (
              <div>
                <bdi dir="ltr">{active.address}</bdi>
              </div>
            )}
            {active && (
              <small>
                {providerNames[provider || 'foody'] || 'SMTP'}
                {active?.host && (
                  <>
                    {' '}
                    · <bdi dir="ltr">{active.host}</bdi>
                  </>
                )}
              </small>
            )}
          </div>
        </div>
        {data.can_connect && (active || data.pending) && !connecting && (
          <div className={ui.accountActions}>
            {!!selected && (
              <button disabled={busy} onClick={() => toggleForm(true)}>
                <Icon name="swap" />
                {mailText('changeAccount')}
              </button>
            )}
            <button disabled={busy} className={ui.quiet} onClick={() => confirm(true)}>
              {mailText(active ? 'disconnect' : 'cancelVerification')}
            </button>
          </div>
        )}
        {!data.can_connect && <p>{mailText('ownerOnly')}</p>}
        {data.can_connect && !selected && !active && !data.pending && <p>{mailText('config')}</p>}
      </section>
      {data.can_connect && data.pending && !connecting && (
        <form className={ui.setup} onSubmit={(e) => submit(e, 'verify')}>
          <h2>{mailText('verifyAddress')}</h2>
          <div>
            <bdi dir="ltr">{data.pending}</bdi>
            <p>{mailText('verifyHint')}</p>
          </div>
          <label>
            {mailText('six')}
            <input
              dir="ltr"
              className={ui.code}
              autoComplete="one-time-code"
              name="code"
              inputMode="numeric"
              pattern="[0-9]{6}"
              required
              maxLength={6}
            />
          </label>
          <div className={ui.row}>
            <button className={ui.primary} disabled={busy}>
              {mailText('activate')}
            </button>
          </div>
        </form>
      )}
      {connecting && (
        <form className={ui.setup} onSubmit={(e) => submit(e, 'connect')}>
          <div className={ui.line}>
            <h2>{mailText(active ? 'changeAccount' : 'choose')}</h2>
            {changing && (
              <button type="button" className={ui.quiet} disabled={busy} onClick={() => toggleForm(false)}>
                {mailText('cancel')}
              </button>
            )}
          </div>
          <div className={ui.providers} role="group" aria-label={mailText('provider')}>
            {providers.map((p) => (
              <button
                key={p}
                disabled={busy}
                type="button"
                aria-pressed={selected === p}
                onClick={() => {
                  pick(p);
                  setError('');
                }}
              >
                <ProviderLogo provider={p} size={23} />
                {providerNames[p]}
                {p === selected && <Icon name="check" size={15} />}
              </button>
            ))}
          </div>
          <label>
            {mailText('from')}
            <input dir="auto" required value={name} onChange={(e) => setName(e.target.value)} maxLength={70} />
          </label>
          {selected === 'smtp' ? (
            <>
              <div className={ui.smtpFields}>
                <label>
                  {mailText('server')}
                  <select name="host" dir="ltr">
                    {data.smtp_hosts.map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                </label>
                <label>
                  TLS
                  <select name="port" dir="ltr">
                    <option value="465">465 · TLS</option>
                    <option value="587">587 · STARTTLS</option>
                  </select>
                </label>
              </div>
              <label>
                {mailText('address')}
                <input dir="ltr" autoComplete="off" type="email" required name="address" />
              </label>
              <label>
                {mailText('secret')}
                <input
                  type="password"
                  dir="ltr"
                  autoComplete="new-password"
                  name="password"
                  maxLength={1024}
                  required
                />
              </label>
              <p>{mailText('verifyHint')}</p>
            </>
          ) : selected === 'google' ? (
            <p>
              {googleCopy[locale].hint}{' '}
              {active && <>{mailText('oauthHint')}{' '}</>}
              <a
                href={`${(process.env.NEXT_PUBLIC_LANDING_URL || 'https://foody-pos.co.il').replace(/\/+$/, '')}/${locale}/privacy#gmail`}
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
              >
                {googleCopy[locale].privacy}
              </a>
            </p>
          ) : (
            <p>{mailText('oauthHint')}</p>
          )}
          <div className={ui.row}>
            <button className={ui.primary} disabled={busy || !name.trim()}>
              {mailText(
                selected === 'smtp' ? 'verify' : selected === 'google' ? 'continueGoogle' : 'continueMicrosoft',
              )}
              <Icon name="next" size={15} />
            </button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className={ui.notice}>
          {mailText(error)}
        </p>
      )}
      <div className={ui.routes}>
        <div>
          <Icon name="send" size={19} />
          <div>
            <h3>{mailText('operations')}</h3>
            <p>{mailText('restaurantSends')}</p>
          </div>
        </div>
        <div>
          <Icon name="shield" size={19} />
          <div>
            <h3>{mailText('system')}</h3>
            <p>{mailText('secure')}</p>
          </div>
        </div>
      </div>
      {confirming && (
        <Dialog
          title={mailText(active ? 'disconnect' : 'cancelVerification')}
          locale={locale}
          busy={busy}
          onClose={() => confirm(false)}
        >
          <form onSubmit={(e) => submit(e, 'disconnect')}>
            {active && (
              <p>
                {mailText('disconnectHint')} <bdi dir="ltr">{active.address}</bdi>
              </p>
            )}
            {provider === 'google' && (
              <p>
                {googleCopy[locale].disconnect}{' '}
                <a href="https://myaccount.google.com/connections" rel="noopener noreferrer" target="_blank" className="underline">
                  {googleCopy[locale].access}
                </a>
              </p>
            )}
            {data.pending && (
              <p>
                {mailText('cancelPending')} <bdi dir="ltr">{data.pending}</bdi>
              </p>
            )}
            <footer>
              <button type="button" disabled={busy} onClick={() => confirm(false)}>
                {mailText('cancel')}
              </button>
              <button className={ui.primary} disabled={busy}>
                {mailText(active ? 'disconnect' : 'cancelVerification')}
              </button>
            </footer>
          </form>
        </Dialog>
      )}
    </div>
  );
}
