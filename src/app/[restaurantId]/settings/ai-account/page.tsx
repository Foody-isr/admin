'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { usePermissions } from '@/lib/permissions-context';
import { Button, Field, Input, PageHead, Select } from '@/components/ds';
import { getAIProvider, saveAIProvider, type AIProviderStatus } from '@/lib/api';
import AIUsage from '@/components/ai/AIUsage';
import { useI18n } from '@/lib/i18n';

const labels = {
  fr: { title: 'Compte IA et facturation', intro: 'Ce compte paie les assistants, les imports de cartes et de stock, ainsi que Recipe Lab.', provider: 'Fournisseur du restaurant', none: 'Aucune clé du restaurant', media: 'Clé OpenAI pour les photos et l’audio (facultatif)', key: 'Clé API', savedKey: 'Clé enregistrée. Laissez le champ vide pour la conserver.', newKey: 'Saisissez une clé du compte API de votre restaurant.', disconnect: 'En enregistrant, vous retirez les clés du restaurant.', restaurant: 'Facturation au restaurant', foody: 'Démo prise en charge par Foody', inactive: 'Aucun compte IA actif', owner: 'Le propriétaire du restaurant peut modifier les clés.', save: 'Enregistrer le compte IA', saved: 'Compte IA enregistré.', failed: 'Enregistrement impossible. Vérifiez la clé et le fournisseur sélectionné.' },
  en: { title: 'AI account and billing', intro: 'Use this account for ordering, management, menu and stock imports, and Recipe Lab.', provider: 'Restaurant provider', none: 'No restaurant key', media: 'OpenAI key for photos and audio (optional)', key: 'API key', savedKey: 'A key is saved. Leave the field empty to keep it.', newKey: 'Enter a key from your restaurant’s API account.', disconnect: 'Saving removes the restaurant’s keys.', restaurant: 'Billed to the restaurant', foody: 'Demo paid for by Foody', inactive: 'No active AI account', owner: 'The restaurant owner can manage the keys.', save: 'Save AI account', saved: 'AI account saved.', failed: 'Could not save the account. Check the key and the selected provider.' },
  he: { title: 'חשבון AI וחיוב', intro: 'חשבון זה משמש לעוזרים, לייבוא תפריטים ומלאי ולמעבדת המתכונים.', provider: 'הספק של המסעדה', none: 'ללא מפתח של המסעדה', media: 'מפתח OpenAI לתמונות ולשמע (אופציונלי)', key: 'מפתח API', savedKey: 'כבר שמור מפתח. אפשר להשאיר את השדה ריק כדי לשמור אותו.', newKey: 'הזינו מפתח מחשבון ה־API של המסעדה.', disconnect: 'השמירה תסיר את המפתחות של המסעדה.', restaurant: 'המסעדה משלמת', foody: 'הדגמה במימון Foody', inactive: 'אין חשבון AI פעיל', owner: 'רק בעלי המסעדה יכולים לערוך את המפתחות.', save: 'שמירת חשבון AI', saved: 'חשבון ה־AI נשמר.', failed: 'לא ניתן לשמור. בדקו את המפתח ואת הספק שנבחר.' },
};

type Provider = AIProviderStatus['provider'];

/** Lets the restaurant owner choose the billing account without displaying saved credentials. */
export default function AIAccountPage() {
  const rid = Number(useParams().restaurantId);
  const { isOwner: owner } = usePermissions();
  return <AccountForm key={rid} rid={rid} owner={owner} />;
}

function AccountForm({ rid, owner }: { rid: number; owner: boolean }) {
  const { locale, t } = useI18n();
  const copy = labels[locale as keyof typeof labels] ?? labels.en;
  const [mediaKey, setMediaKey] = useState('');
  const [status, setStatus] = useState<AIProviderStatus>();
  const [attempt, setAttempt] = useState(0);
  const [provider, setProvider] = useState<Provider>('');
  const [key, setKey] = useState('');
  const [loadingFailed, setLoadingFailed] = useState(false);
  const [notice, setNotice] = useState<'' | 'saved' | 'failed'>('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (status) return;
    const controller = new AbortController();
    setLoadingFailed(false);
    getAIProvider(rid, controller.signal).then(value => {
      if (!controller.signal.aborted) { setStatus(value); setProvider(value.provider); }
    }).catch(() => { if (!controller.signal.aborted) setLoadingFailed(true); });
    return () => controller.abort();
  }, [rid, status, attempt]);

  const existing = provider === 'openai' ? status?.openai_configured : status?.anthropic_configured;
  const missingKey = Boolean(provider && !existing && !key.trim());
  const changed = provider !== status?.provider || Boolean(key.trim() || mediaKey.trim());
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!owner || !status || busy) return;
    setBusy(true); setNotice('');
    try {
      const patch = !provider ? { openai_key: '', anthropic_key: '' } : key.trim() ? { [provider + '_key']: key.trim() } : {};
      const saved = await saveAIProvider(rid, { provider, ...patch, ...(provider === 'anthropic' && mediaKey.trim() ? {openai_key: mediaKey.trim()} : {}) });
      setStatus(saved); setProvider(saved.provider); setKey(''); setMediaKey(''); setNotice('saved');
    } catch { setNotice('failed'); } finally { setBusy(false); }
  }
  return <section className="mx-auto w-full max-w-3xl space-y-5">
    <PageHead title={copy.title} desc={copy.intro} />
    {loadingFailed ? <div role="alert"><p>{t('loadFailed')}</p><Button type="button" onClick={() => setAttempt(v => v + 1)}>{t('retry')}</Button></div>
      : !status ? <p role="status">{t('loading')}</p> : <div className="space-y-5 rounded-2xl border border-[var(--line)] bg-[var(--surface-1)] p-4 sm:p-6">
        <p className="font-semibold">{status.source === 'foody' ? copy.foody : status.source === 'restaurant' ? copy.restaurant : copy.inactive}{status.effective_provider && ' · ' + (status.effective_provider === 'openai' ? 'OpenAI' : 'Claude (Anthropic)')}</p>
        {owner ? <form onSubmit={save} className="space-y-4">
          <Field label={copy.provider}><Select disabled={busy} value={provider} onChange={e => { setProvider(e.target.value as Provider); setKey(''); setMediaKey(''); setNotice(''); }}>
            <option value="">{copy.none}</option><option value="openai">OpenAI</option><option value="anthropic">Claude (Anthropic)</option>
          </Select></Field>
          {provider ? <Field label={copy.key + ' · ' + (provider === 'openai' ? 'OpenAI' : 'Anthropic')} hint={existing ? copy.savedKey : copy.newKey}>
            <Input dir="ltr" type="password" autoComplete="new-password" spellCheck={false} maxLength={512} value={key} disabled={busy} required={!existing} onChange={e => { setKey(e.target.value); setNotice(''); }} />
          </Field> : status.provider && <p className="text-sm">{copy.disconnect}</p>}
          {provider === 'anthropic' && <Field label={copy.media} hint={status.openai_configured ? copy.savedKey : copy.newKey}>
            <Input dir="ltr" type="password" autoComplete="new-password" spellCheck={false} maxLength={512} value={mediaKey} disabled={busy} onChange={event => { setMediaKey(event.target.value); setNotice(''); }} />
          </Field>}
          {notice && <p role={notice === 'failed' ? 'alert' : 'status'} className="text-sm">{copy[notice]}</p>}
          <Button type="submit" disabled={busy || missingKey || !changed}>{busy ? t('saving') : copy.save}</Button>
        </form> : <p className="text-sm">{copy.owner}</p>}
      </div>}
    {owner && <AIUsage restaurantId={rid} />}
  </section>;
}
