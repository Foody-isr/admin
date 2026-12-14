'use client';
import { FormEvent, useState } from 'react';
import { Call, Language, Settings, label } from './catalog';
import ui from './email.module.css';

interface Props {
  call: Call;
  data: Settings;
  locale: Language;
  onRefresh: () => Promise<void>;
}
/** Connects a restaurant mailbox, keeping credentials out of persistent browser state. */
export default function Sender({ call, data, locale, onRefresh }: Props) {
  const mailText = (k: string) => label(locale, k);
  const [busy, wait] = useState(false);
  const [message, say] = useState('');
  const [name, setName] = useState(data.sender?.name || data.restaurant || '');
  const providers = [
    ...(data.smtp_hosts.length ? ['smtp'] : []),
    ...(data.google ? ['google'] : []),
    ...(data.microsoft ? ['microsoft'] : []),
  ];
  const [selected, pick] = useState(providers[0]);
  async function submit(e: FormEvent<HTMLFormElement>, action: string) {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget,
      input = new FormData(form);
    wait(true);
    say('');
    try {
      if (action === 'connect' && selected !== 'smtp') {
        const result = await call<{ url: string }>('/sender/connect', 'POST', { name, provider: selected });
        const state = new URL(result.url).searchParams.get('state');
        sessionStorage.setItem('foody.email.connect', JSON.stringify({ state, path: window.location.pathname }));
        window.location.assign(result.url);
        return;
      }
      if (action === 'connect') {
        const password = String(input.get('password') || '');
        const secret = form.elements.namedItem('password') as HTMLInputElement;
        secret.value = '';
        await call('/sender/smtp?locale=' + locale, 'POST', {
          name,
          password,
          address: input.get('address'),
          host: input.get('host'),
          port: input.get('port'),
        });
        say(mailText('verifyHint'));
      } else if (action === 'verify') {
        await call('/sender/verify', 'POST', { code: input.get('code') });
        say(mailText('connected'));
      } else {
        await call('/sender', 'DELETE');
        say(mailText('system'));
      }
      await onRefresh();
    } catch (err) {
      say(mailText(String(err).includes('mail_unconfirmed') ? 'failure' : 'fail'));
    } finally {
      wait(false);
    }
  }
  const active = data.sender;
  return (
    <div className={ui.connect}>
      <h2>{mailText('sender')}</h2>
      <div className={ui.account}>
        <strong>{active ? active.name : mailText('system')}</strong>
        <div>{active?.address}</div>
        <small>{active?.host || active?.provider}</small>
        {data.can_connect && (active || data.pending) && (
          <form onSubmit={(e) => submit(e, 'disconnect')}>
            <button disabled={busy}>{mailText('disconnect')}</button>
          </form>
        )}
      </div>
      <p>{mailText('secure')}</p>
      {message && <p role="status">{message}</p>}
      {!data.can_connect ? (
        <p>{mailText('ownerOnly')}</p>
      ) : (
        <>
          {data.pending && (
            <form onSubmit={(e) => submit(e, 'verify')}>
              <b dir="ltr">{data.pending}</b>
              <label>
                {mailText('six')}
                <input
                  dir="ltr"
                  autoComplete="one-time-code"
                  name="code"
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  required
                  maxLength={6}
                />
              </label>
              <button className={ui.primary} disabled={busy}>
                {mailText('activate')}
              </button>
            </form>
          )}
          {!providers.length ? (
            <p>{mailText('config')}</p>
          ) : (
            <form onSubmit={(e) => submit(e, 'connect')}>
              <h3>{mailText('choose')}</h3>
              <div className={ui.row}>
                {providers.map((p) => (
                  <button disabled={busy} data-on={selected === p} type="button" key={p} onClick={() => pick(p)}>
                    {p === 'smtp' ? 'SMTP' : p === 'google' ? 'Google / Gmail' : 'Microsoft 365'}
                  </button>
                ))}
              </div>
              <label>
                {mailText('from')}
                <input required value={name} onChange={(e) => setName(e.target.value)} maxLength={70} />
              </label>
              {selected === 'smtp' && (
                <>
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
              )}
              <button disabled={busy} className={ui.primary}>
                {selected === 'smtp' ? mailText('verify') : mailText('choose')}
              </button>
            </form>
          )}
        </>
      )}
    </div>
  );
}
