'use client';

import { useContext, useRef, useState } from 'react';
import { CopyIcon, Link2Icon, MessageCircleIcon } from 'lucide-react';
import { Button, Drawer } from '@/components/ds';
import { prepareRouteShare, revokeRouteShare, type RouteShareLink } from '@/lib/delivery';
import { useI18n } from '@/lib/i18n';
import { RestaurantTimezone } from '@/lib/restaurant-timezone-context';

/** Creates and manages the reusable link for one planned route. */
export function RouteShareDialog({ rid, routeId, courier, date }: { rid: number; routeId: number; courier: string; date: string }) {
  const { t, locale } = useI18n();
  const timeZone = useContext(RestaurantTimezone);
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState<RouteShareLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<'copied' | 'revoked' | null>(null);
  const [failed, setFailed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // Keep both the display slug and the credential in the client-side fragment.
  const slug = courier.normalize('NFKD').toLowerCase().replace(new RegExp('\\p{M}', 'gu'), '')
    .match(new RegExp('[\\p{L}\\p{N}]+', 'gu'))?.join('-') ?? '';
  const url = link ? new URL(`/courier-route?lang=${locale}#${slug ? encodeURIComponent(slug) + '/' : ''}${link.token}`, window.location.origin).href : '';
  const day = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${date.slice(0, 10)}T12:00:00Z`));
  const message = `${t('dispatchRouteFor').replace('{courier}', courier)} · ${day}\n${url}`;

  const handleShare = async (action: 'prepare' | 'replace' | 'revoke') => {
    setFailed(false);
    setFeedback(null);
    setBusy(true);
    try {
      if (action === 'revoke') {
        await revokeRouteShare(rid, routeId);
        setLink(null);
        setFeedback('revoked');
      } else {
        setLink(await prepareRouteShare(rid, routeId, action === 'replace'));
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const onOpenChange = (next: boolean) => {
    if (busy) return;
    setOpen(next);
    setLink(null);
    if (next) void handleShare('prepare');
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setFeedback('copied');
    } catch {
      input.current?.focus();
      input.current?.select();
    }
  };

  return <>
    <Button type="button" size="sm" variant="secondary" onClick={() => onOpenChange(true)} aria-label={t('deliveryShareRoute')}>
      <Link2Icon aria-hidden />{t('deliveryShareAction')}
    </Button>
    <Drawer open={open} onOpenChange={onOpenChange} title={t('deliveryShareRoute')} subtitle={`${courier} · ${day}`} closeDisabled={busy}>
      <div className="space-y-4">
        <p className="text-sm text-[var(--fg-muted)]">{t('deliveryShareHelp')}</p>
        {busy && <p role="status">{t('loading')}</p>}
        {failed && <p role="alert" className="text-[var(--danger-500)]">{t('deliveryShareError')}</p>}
        {link && <>
          <label htmlFor={`share-url-${routeId}`} className="block text-sm font-semibold">{t('deliveryShareLink')}</label>
          <input ref={input} id={`share-url-${routeId}`} dir="ltr" readOnly value={url} className="w-full rounded-md border border-[var(--line)] bg-[var(--surface)] p-2 text-sm" />
          <p className="text-sm text-[var(--fg-muted)]">{t('deliveryShareExpiry').replace('{date}',
            new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(link.expires_at)))}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy} onClick={() => void copy()}><CopyIcon aria-hidden />{t('deliveryShareCopy')}</Button>
            {!busy && <Button variant="secondary" asChild><a href={`https://wa.me/?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer">
              <MessageCircleIcon aria-hidden />{t('deliveryShareWhatsApp')}
            </a></Button>}
          </div>
          <div className="flex flex-wrap gap-2 border-t border-[var(--line)] pt-3">
            <Button type="button" variant="ghost" disabled={busy} onClick={() => void handleShare('replace')}>{t('deliveryShareReplace')}</Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => void handleShare('revoke')}>{t('deliveryShareRevoke')}</Button>
          </div>
        </>}
        {!link && !busy && <Button type="button" onClick={() => void handleShare('prepare')}>{t('deliveryShareCreate')}</Button>}
        {feedback && <p role="status">{t(feedback === 'copied' ? 'deliveryShareCopied' : 'deliveryShareRevoked')}</p>}
      </div>
    </Drawer>
  </>;
}
