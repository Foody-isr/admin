'use client';

import { BooleanInput } from '@/components/ds/Selection';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { BookOpen, MessagesSquare, Utensils } from 'lucide-react';
import { getRestaurantSettings, updateRestaurantSettings, type RestaurantSettings } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { usePermissions } from '@/lib/permissions-context';
import { Badge, Button, ConfirmDialog, Field, NumberField, PageHead, Section, Select, Tab, Tabs, TabsContent, TabsList, Textarea } from '@/components/ds';
import { AssistantCatalogEditor } from './AssistantCatalogEditor';
import { AssistantPreview } from './AssistantPreview';
import { assistantSettingsCopy } from './copy';
import Link from 'next/link';

type Draft = Required<Pick<RestaurantSettings, 'ai_assistant_enabled' | 'ai_assistant_upsell' | 'ai_assistant_auto_order' | 'ai_assistant_guidance' | 'ai_assistant_aliases' | 'ai_assistant_pairings' | 'ai_assistant_faq' | 'ai_assistant_trigger' | 'ai_assistant_trigger_delay' | 'ai_assistant_catalog'>>;
const TEXT_FIELDS = [
  { key: 'ai_assistant_guidance', label: 'aiGuidance', hint: 'aiGuidanceHint', placeholder: 'aiGuidancePlaceholder', max: 1000, rows: 4 },
  { key: 'ai_assistant_aliases', label: 'aiAliases', hint: 'aiAliasesHint', placeholder: 'aiAliasesPlaceholder', max: 4000, rows: 4 },
  { key: 'ai_assistant_pairings', label: 'aiPairings', hint: 'aiPairingsHint', placeholder: 'aiPairingsPlaceholder', max: 4000, rows: 4 },
  { key: 'ai_assistant_faq', label: 'aiFaq', hint: 'aiFaqHint', placeholder: 'aiFaqPlaceholder', max: 6000, rows: 5 },
] as const;
function toDraft(settings: RestaurantSettings): Draft {
  const trigger = settings.ai_assistant_trigger ?? 'manual';
  if (!['manual', 'immediate', 'delay'].includes(trigger)) throw new Error('Unsupported assistant trigger');
  return {
    ai_assistant_enabled: settings.ai_assistant_enabled ?? false,
    ai_assistant_upsell: settings.ai_assistant_upsell ?? true,
    ai_assistant_auto_order: settings.ai_assistant_auto_order ?? true,
    ai_assistant_guidance: settings.ai_assistant_guidance ?? '',
    ai_assistant_aliases: settings.ai_assistant_aliases ?? '',
    ai_assistant_pairings: settings.ai_assistant_pairings ?? '',
    ai_assistant_faq: settings.ai_assistant_faq ?? '',
    ai_assistant_trigger: trigger,
    ai_assistant_trigger_delay: settings.ai_assistant_trigger_delay || 45,
    ai_assistant_catalog: {
      discovery: settings.ai_assistant_catalog?.discovery ?? [],
      pairings: settings.ai_assistant_catalog?.pairings ?? [],
      media: settings.ai_assistant_catalog?.media ?? [],
    },
  };
}

/** Configure the guest assistant without invoking a model or changing the current draft on failure. */
export default function AIAssistantSettingsPage() {
  const { restaurantId } = useParams();
  return <AssistantWorkspace key={String(restaurantId)} rid={Number(restaurantId)} />;
}
function AssistantWorkspace({ rid }: { rid: number }) {
  const { t, locale, direction } = useI18n();
  const copy = assistantSettingsCopy(locale);
  const router = useRouter();
  const { hasAnyPermission } = usePermissions();
  const canEdit = hasAnyPermission('settings.edit');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [baseline, setBaseline] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [saved, setSaved] = useState(false);
  const [section, setSection] = useState('service');
  const [incomplete, setIncomplete] = useState(false);
  const [leaving, setLeaving] = useState<string | null>(null);
  const lock = useRef(false);
  const lifetime = useRef({ generation: 0, sequence: 0 });
  const previewDraft = useMemo(() => draft && ({
    catalog: draft.ai_assistant_catalog, upsell: draft.ai_assistant_upsell, auto_order: draft.ai_assistant_auto_order, guidance: draft.ai_assistant_guidance,
    aliases: draft.ai_assistant_aliases, pairings: draft.ai_assistant_pairings, faq: draft.ai_assistant_faq,
  }), [draft]);
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(baseline);
  const load = useCallback(async () => {
    const generation = lifetime.current.generation, sequence = ++lifetime.current.sequence;
    const current = () => generation === lifetime.current.generation && sequence === lifetime.current.sequence;
    setLoading(true); setLoadError(false);
    try { const value = toDraft(await getRestaurantSettings(rid)); if (current()) { setDraft(value); setBaseline(value); } }
    catch { if (current()) setLoadError(true); }
    finally { if (current()) setLoading(false); }
  }, [rid]);
  useEffect(() => { const current = lifetime.current; void load(); return () => { current.generation += 1; }; }, [load]);
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => { if (dirty || lock.current) { event.preventDefault(); event.returnValue = ''; } };
    const navigate = (event: MouseEvent) => {
      if ((!dirty && !lock.current) || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element).closest?.('a[href]');
      if (!(link instanceof HTMLAnchorElement) || link.target === '_blank' || link.hasAttribute('download') || link.origin !== location.origin || link.href === location.href) return;
      event.preventDefault(); event.stopPropagation();
      if (!lock.current) setLeaving(link.pathname + link.search + link.hash);
    };
    window.addEventListener('beforeunload', guard); document.addEventListener('click', navigate, true);
    return () => { window.removeEventListener('beforeunload', guard); document.removeEventListener('click', navigate, true); };
  }, [dirty]);
  const patch = (value: Partial<Draft>) => { if (canEdit && !lock.current) { setDraft(current => current ? { ...current, ...value } : null); setSaved(false); setSaveError(false); setIncomplete(false); } };
  const save = async (event: React.FormEvent) => {
    event.preventDefault(); if (!canEdit || !draft || !dirty || lock.current || loadError || loading) return;
    const catalogChanged = JSON.stringify(draft.ai_assistant_catalog) !== JSON.stringify(baseline?.ai_assistant_catalog);
    const hasText = (value: Record<string, string>) => Object.values(value).some(text => text.trim());
    if (catalogChanged && draft.ai_assistant_catalog.pairings.some(rule =>
      !rule.source_item_id || (!rule.item_id && !rule.modifier_id) || !hasText(rule.reason) ||
      (rule.alternative_item_id && !hasText(rule.alternative_reason)))) {
      setSection('catalog');
      setIncomplete(true);
      return;
    }
    lock.current = true; setSaving(true); setSaveError(false); setSaved(false);
    const generation = lifetime.current.generation;
    try {
      const changes = Object.fromEntries(Object.entries(draft).filter(([key, value]) =>
        JSON.stringify(value) !== JSON.stringify(baseline?.[key as keyof Draft])));
      const response = await updateRestaurantSettings(rid, changes);
      if (generation !== lifetime.current.generation) return;
      const confirmed = toDraft({ ...draft, ...response });
      setDraft(confirmed); setBaseline(confirmed); setSaved(true);
    } catch { if (generation === lifetime.current.generation) setSaveError(true); }
    finally { if (generation === lifetime.current.generation) { lock.current = false; setSaving(false); } }
  };
  const toggle = (key: 'ai_assistant_enabled' | 'ai_assistant_upsell' | 'ai_assistant_auto_order', title: string, hint: string) => draft && <label className="flex min-h-11 items-start gap-4 py-2">
    <span className="min-w-0 flex-1"><span className="block text-sm font-semibold">{title}</span><span id={`${key}-hint`} className="mt-1 block text-sm leading-6 text-[var(--fg-muted)]">{hint}</span></span>
    <BooleanInput aria-label={title} aria-describedby={`${key}-hint`} checked={draft[key]} disabled={!canEdit || saving} onChange={event => patch({ [key]: event.target.checked })} />
  </label>;
  const textField = (field: typeof TEXT_FIELDS[number]) => draft && <Field key={field.key} label={t(field.label)} hint={<span id={`${field.key}-hint`}>{field.key === 'ai_assistant_guidance' ? copy.voiceHint : field.key === 'ai_assistant_pairings' ? copy.legacyHint : t(field.hint)}</span>}>
    <Textarea aria-label={t(field.label)} aria-describedby={`${field.key}-hint`} dir="auto" rows={field.rows} readOnly={!canEdit || saving} value={draft[field.key]} maxLength={Math.max(field.max, baseline?.[field.key].length ?? 0)} onChange={event => patch({ [field.key]: event.target.value })} placeholder={field.key === 'ai_assistant_guidance' ? copy.voiceExample : t(field.placeholder)} />
  </Field>;
  return <div className="max-w-4xl space-y-6">
    <PageHead title={t('aiOrderAssistant')} desc={t('aiAssistantDesc')} actions={canEdit && <Button type="submit" form="assistant-settings" disabled={loading || loadError || !dirty || saving}>{t(saving ? 'saving' : 'saveChanges')}</Button>} />
    {loading ? <p role="status" className="py-10 text-sm text-[var(--fg-muted)]">{t('loading')}</p> : loadError ? <div role="alert" className="space-y-3"><p className="text-sm text-[var(--danger-500)]">{t('loadFailed')}</p><Button variant="secondary" onClick={() => void load()}>{t('retry')}</Button></div> : draft && <form id="assistant-settings" onSubmit={save} className="space-y-6">
      {!canEdit && <p className="rounded-r-md bg-[var(--summary-bg)] p-4 text-sm text-[var(--summary-fg)]">{t('pushPreferencesReadOnly')}</p>}
      <Tabs value={section} onValueChange={setSection} dir={direction}>
        <TabsList aria-label={copy.sections} className="grid w-full grid-cols-3 sm:w-fit">
          <Tab value="service" className="justify-center"><Utensils aria-hidden />{copy.service}</Tab>
          <Tab value="catalog" className="justify-center"><BookOpen aria-hidden />{copy.catalogTab}</Tab>
          <Tab value="preview" className="justify-center"><MessagesSquare aria-hidden />{copy.testTab}</Tab>
        </TabsList>
        <TabsContent value="service" className="space-y-4">
          <Section title={copy.welcome} aside={<Badge tone={baseline?.ai_assistant_enabled ? 'success' : 'neutral'}>{t(baseline?.ai_assistant_enabled ? 'aiEnabledSaved' : 'aiDisabledSaved')}</Badge>}>
            {toggle('ai_assistant_enabled', t('aiEnable'), t('aiEnableDesc'))}
            {!draft.ai_assistant_enabled && <p className="mt-2 text-sm text-[var(--fg-muted)]">{copy.offNote}</p>}
            <div className="mt-4 border-t border-[var(--line)] pt-4">
              <div className="grid items-start gap-4 sm:grid-cols-[minmax(0,1fr)_180px]">
                <Field label={copy.whenOpen}><Select value={draft.ai_assistant_trigger} disabled={!canEdit || saving} onChange={event => patch({ ai_assistant_trigger: event.target.value as Draft['ai_assistant_trigger'] })}>
                  <option value="manual">{t('aiTriggerManual')}</option><option value="immediate">{t('aiTriggerImmediate')}</option><option value="delay">{t('aiTriggerDelay')}</option>
                </Select></Field>
                {draft.ai_assistant_trigger === 'delay' && <Field label={t('aiTriggerDelaySeconds')} hint={<span id="ai-delay-hint">{t('aiTriggerDelayHint')}</span>}><NumberField required integer min={1} max={Math.max(600, baseline?.ai_assistant_trigger_delay ?? 0)} format={String} value={draft.ai_assistant_trigger_delay} aria-label={t('aiTriggerDelaySeconds')} aria-describedby="ai-delay-hint" disabled={!canEdit || saving} onChange={value => patch({ ai_assistant_trigger_delay: value })} /></Field>}
              </div>
            </div>
          </Section>
          <Section title={copy.recommendations}>
            <div className="space-y-4">
              {toggle('ai_assistant_auto_order', copy.fromChat, copy.fromChatHint)}
              {toggle('ai_assistant_upsell', copy.extras, copy.extrasHint)}
              {textField(TEXT_FIELDS[0])}
              <p className="text-sm text-[var(--fg-muted)]">{copy.memoryHint}</p>
              <details className="border-t border-[var(--line)] pt-3">
                <summary className="cursor-pointer py-2 text-sm font-semibold">{copy.knowledge}</summary>
                <div className="mt-3 space-y-4">{TEXT_FIELDS.filter(field => field.key === 'ai_assistant_aliases' || field.key === 'ai_assistant_faq').map(textField)}</div>
              </details>
            </div>
          </Section>
        </TabsContent>
        <TabsContent value="catalog" className="space-y-4">
          {!draft.ai_assistant_upsell && <p className="text-sm text-[var(--fg-muted)]">{copy.extrasOff}</p>}
          {incomplete && <p role="alert" className="mb-3 text-sm text-[var(--danger-500)]">{copy.incompleteRule}</p>}
          <AssistantCatalogEditor rid={rid} catalog={draft.ai_assistant_catalog} disabled={!canEdit || saving} showInvalid={incomplete}
            onChange={value => patch({ ai_assistant_catalog: value })} />
          {baseline?.ai_assistant_pairings && <details className="rounded-lg border border-[var(--line)] p-4">
            <summary className="cursor-pointer text-sm font-semibold">{copy.legacyNotes}</summary>
            <div className="mt-3">{textField(TEXT_FIELDS[2])}</div>
          </details>}
        </TabsContent>
        <TabsContent value="preview" forceMount className="data-[state=inactive]:hidden">
          {previewDraft && <AssistantPreview rid={rid} draft={previewDraft} active={section === 'preview'} disabled={!canEdit || saving} />}
        </TabsContent>
      </Tabs>
      {saveError && <p role="alert" className="text-sm text-[var(--danger-500)]">{t('saveFailed')}</p>}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--line)] pt-5"><p role="status" className="text-sm text-[var(--fg-muted)]">{t(saving ? 'saving' : dirty ? 'settingsUnsaved' : saved ? 'saved' : 'settingsUnchanged')}</p>{canEdit && <div className="flex gap-2"><Button type="button" variant="secondary" disabled={!dirty || saving} onClick={() => setLeaving('reset')}>{t('reset')}</Button><Button type="submit" disabled={!dirty || saving}>{t(saving ? 'saving' : 'saveChanges')}</Button></div>}</div>
    </form>}
    {draft && section === 'service' && <Link className="inline-flex min-h-11 items-center text-sm font-semibold text-[var(--fg)] underline" href={`/${rid}/settings/ai-account`}>{t('aiAccountBilling')}</Link>}
    <ConfirmDialog open={leaving !== null} onOpenChange={open => { if (!open) setLeaving(null); }} title={t('discardUnsavedChanges')} confirmLabel={t('discardChanges')} cancelLabel={t('cancel')} onConfirm={() => { const target = leaving; setLeaving(null); setDraft(baseline); setSaveError(false); setSaved(false); if (target && target !== 'reset') router.push(target); }} />
  </div>;
}
