'use client';

import { useEffect, useState } from 'react';
import { Headset } from 'lucide-react';
import { getSupportDeadline } from '@/lib/api';
import { useI18n } from '@/lib/i18n';

/** Lets the restaurant see a live Foody support visit in its own workspace. */
export function SupportPresence({ restaurantId }: { restaurantId: number }) {
  const { t } = useI18n();
  const [active, setActive] = useState(false);
  useEffect(() => {
    let disposed = false;
    let expire: ReturnType<typeof setTimeout>;
    let inFlight = false;
    async function check() {
      if (inFlight || document.visibilityState !== 'visible') return;
      inFlight = true;
      try {
        const deadline = await getSupportDeadline(restaurantId);
        if (disposed) return;
        clearTimeout(expire);
        const remaining = deadline ? Date.parse(deadline) - Date.now() : 0;
        setActive(remaining > 0);
        if (remaining > 0) expire = setTimeout(() => setActive(false), remaining);
      } catch {
        // A known visit remains visible until its authoritative expiry during a disconnect.
      } finally { inFlight = false; }
    }
    void check();
    const poll = setInterval(check, 30_000);
    document.addEventListener('visibilitychange', check);
    return () => {
      disposed = true;
      clearInterval(poll);
      clearTimeout(expire);
      document.removeEventListener('visibilitychange', check);
    };
  }, [restaurantId]);
  return active ? <p role="status" className="flex items-center gap-2 rounded-r-md bg-[var(--surface-2)] px-3 py-2 font-medium">
    <Headset className="size-4" aria-hidden />{t('supportMerchantActive')}
  </p> : null;
}
