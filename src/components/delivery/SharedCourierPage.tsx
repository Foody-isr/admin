'use client';

import { useEffect, useState } from 'react';
import { ApiError } from '@/lib/api';
import { getSharedCourierRoute } from '@/lib/courier-route-access';
import { useI18n } from '@/lib/i18n';
import { RestaurantTimezone } from '@/lib/restaurant-timezone-context';
import { Button } from '@/components/ds';
import CourierItineraryView from './CourierItineraryView';

/** Resolve a share link before mounting the restaurant's courier itinerary. */
export function SharedCourierPage() {
  const { t } = useI18n();
  const [token, setToken] = useState<string | null>(null);
  const [result, setResult] = useState<{ token: string; restaurantId: number; timezone: string } | null>(null);
  const [error, setError] = useState<'expired' | 'unavailable' | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const read = () => {
      const fragment = window.location.hash.slice(1);
      const separator = fragment.indexOf('/');
      setToken(separator === -1 ? fragment : fragment.slice(separator + 1));
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);

  useEffect(() => {
    setError(null);
    if (!token) return;
    const controller = new AbortController();
    void getSharedCourierRoute(token, controller.signal).then(data => {
      if (!controller.signal.aborted) setResult({ token, restaurantId: data.restaurant_id, timezone: data.timezone });
    }).catch(e => {
      if (!controller.signal.aborted) setError(e instanceof ApiError && e.status === 410 ? 'expired' : 'unavailable');
    });
    return () => controller.abort();
  }, [token, attempt]);

  if (result && token && result.token === token) {
    return <main className="[--courier-height:100dvh]">
      <RestaurantTimezone.Provider value={result.timezone}>
        <CourierItineraryView key={token} rid={result.restaurantId} shareToken={token} />
      </RestaurantTimezone.Provider>
    </main>;
  }
  const expired = token === '' || error === 'expired';
  return <main className="grid min-h-dvh place-content-center gap-4 p-5 text-center">
    <h1 className="text-lg font-semibold">{t('courierMode')}</h1>
    <p role={expired || error ? 'alert' : 'status'}>{t(expired ? 'deliveryShareExpired' : error ? 'couldNotLoad' : 'loading')}</p>
    {error === 'unavailable' && <Button variant="secondary" onClick={() => setAttempt(value => value + 1)}>{t('retry')}</Button>}
  </main>;
}
