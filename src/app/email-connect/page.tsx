'use client';

import { useEffect, useRef, useState } from 'react';
import { label } from '@/components/email-editor/catalog';
import { restaurantEmailAPI } from '@/lib/api';
import { useI18n } from '@/lib/i18n';

/** Finish only the authorization initiated in this tab and scoped to its original restaurant. */
export default function MailAuthorization() {
  const { locale } = useI18n();
  const started = useRef(false);
  const [failed, setFailed] = useState(false);
  const [back, setBack] = useState('/');
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const query = new URLSearchParams(window.location.search);
    window.history.replaceState(null, '', '/email-connect');
    async function complete() {
      const stored = JSON.parse(sessionStorage.getItem('foody.email.connect') || 'null');
      sessionStorage.removeItem('foody.email.connect');
      const rid = /^\/(\d+)\/settings\/emails\/?$/.exec(stored?.path)?.[1];
      if (!rid) throw new Error();
      setBack(stored.path + '#sender');
      const state = query.get('state');
      const code = query.get('code');
      if (!state || !code || stored.state !== state) throw new Error();
      await restaurantEmailAPI(Number(rid))('/sender/exchange', 'POST', { state, code });
      window.location.replace(stored.path + '#sender');
    }
    void complete().catch(() => setFailed(true));
  }, []);
  return (
    <main className="mx-auto my-20 max-w-md text-center">
      <p role="status">{label(locale, failed ? 'fail' : 'loading')}</p>
      {failed && (
        <button className="mt-6 underline" onClick={() => window.location.replace(back)}>
          {label(locale, 'back')}
        </button>
      )}
    </main>
  );
}
