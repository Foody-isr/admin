'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  defaultKitchenSettings,
  saveKitchenStation,
  type KitchenSelection,
  type KitchenStation,
  type KitchenStationSettings,
} from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { Button, ConfirmDialog, Field, Section, Tab, Tabs, TabsContent, TabsList } from '@/components/ds';
import { KitchenTablets } from './KitchenTablets';
import { loadKdsConfiguration, type KdsConfiguration } from '@/lib/kds-tablets';
import { BooleanInput } from '@/components/ds/Selection';

const profileTabs = [
  ['general', 'general'],
  ['routing', 'kdsRoutingTab'],
  ['layout', 'kdsLayoutTab'],
  ['tickets', 'kdsTicketsTab'],
  ['timers', 'kdsTimersTab'],
] as const;
const inputClass = 'w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3';
type ChoiceKey = 'layout' | 'role' | 'completion_scope' | 'text_size' | 'sort_items';
type NumericKey = 'columns' | 'yellow_minutes' | 'red_minutes';
type SwitchKey = 'sound_on_arrival' | 'show_drafts' | 'stagger_prep' | 'show_held' | 'separate_held_counts' | 'show_pos' | 'show_online';

function RoutingChoices<T extends string | number>({label, futureLabel, choices, rule, update}: {
  label: string;
  futureLabel: string;
  choices: {id: T; name: string}[];
  rule: KitchenSelection<T>;
  update: (rule: KitchenSelection<T>) => void;
}) {
  const {t} = useI18n();
  const exceptions = rule.exceptions ?? [];
  const includes = (id: T) => rule.include_future !== exceptions.includes(id);
  const known = Array.from(new Set([...choices.map(c => c.id), ...exceptions]));
  function setListed(enabled: boolean) {
    const listed = new Set(choices.map(c => c.id));
    update({...rule, exceptions: known.filter(id => (listed.has(id) ? enabled : includes(id)) !== rule.include_future)});
  }
  return <fieldset className="space-y-3">
    <legend className="font-semibold">{label}</legend>
    <label className="flex items-center justify-between gap-4">{futureLabel}
      <BooleanInput checked={rule.include_future} onChange={e => update({include_future: e.target.checked, exceptions: known.filter(id => includes(id) !== e.target.checked)})}/>
    </label>
    <div className="flex gap-3">
      <Button type="button" onClick={() => setListed(true)}>{t('selectAll')}</Button>
      <Button type="button" onClick={() => setListed(false)}>{t('deselectAll')}</Button>
    </div>
    <div className="grid gap-3 md:grid-cols-2">{choices.map(c => <label key={c.id} className="flex items-center gap-2">
      <input type="checkbox" checked={includes(c.id)} onChange={e => update({...rule, exceptions: [...exceptions.filter(id => id !== c.id), ...(e.target.checked === rule.include_future ? [] : [c.id])]})}/>{c.name}
    </label>)}</div>
  </fieldset>;
}

function KitchenListOrder({label, choices, order, update}:{
  label:string; choices: {id:number;name:string}[]; order:number[]; update:(next:number[])=>void;
}) {
  const {t}=useI18n();
  const names=new Map(choices.map(c=>[c.id,c.name]));
  const ids=Array.from(new Set([...order.filter(id=>names.has(id)),...Array.from(names.keys())]));
  function move(index:number,step:number) {
    const next=[...ids];
    next.splice(index+step,0,next.splice(index,1)[0]);
    update(next);
  }
  return <fieldset className="space-y-2"><legend className="font-semibold">{label}</legend>
    {ids.map((id,i)=><div key={id} className="flex items-center justify-between">
      <span>{names.get(id)}</span><span className="flex gap-2">
        <Button type="button" disabled={i===0} onClick={()=>move(i,-1)} aria-label={t('kdsMoveUp')}>↑</Button>
        <Button type="button" disabled={i+1===ids.length} onClick={()=>move(i,1)} aria-label={t('kdsMoveDown')}>↓</Button>
      </span></div>)}</fieldset>;
}

/** Edits the shared kitchen profile for a registered Foody device. */
export function KitchenStationSettingsEditor({
  rid,
  editable,
  onDirtyChange,
  onBusyChange,
  inventoryRevision,
}: {
  rid: number;
  editable: boolean;
  inventoryRevision?: number;
  onDirtyChange?: (dirty: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { t, direction } = useI18n();
  const [config, setConfig] = useState<KdsConfiguration | null>(null);
  const devices = config?.devices ?? [];
  const categories = config?.categories ?? [];
  const [stations, setStations] = useState<KitchenStation[]>([]);
  const refresh = useCallback(async () => {
    const next = await loadKdsConfiguration(rid);
    setConfig(next);
    setStations(next.stations);
  }, [rid]);
  const [id, setId] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [draft, setDraft] = useState<KitchenStationSettings | null>(null);
  const [base, setBase] = useState<KitchenStationSettings | null>(null);
  const [activeTab, setActiveTab] = useState('general');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  const dirty = JSON.stringify(draft) !== JSON.stringify(base);

  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    onBusyChange?.(saving);
    return () => onBusyChange?.(false);
  }, [saving, onBusyChange]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    loadKdsConfiguration(rid)
      .then((next) => {
        if (!active) return;
        setConfig(next);
        setStations(next.stations);
        setError('');
      })
      .catch(() => { if (active) setError(t('tableSettingsLoadFailed')); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [rid, retry, t, inventoryRevision]);

  useEffect(() => {
    function guard(event: BeforeUnloadEvent) {
      if (!dirty && !saving) return;
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty, saving]);

  function select(value: string) {
    const saved = stations.find((station) => station.device_id === value)?.settings ?? null;
    setId(value);
    setActiveTab('general');
    setError('');
    setDraft(value ? { ...(saved ?? defaultKitchenSettings) } : null);
    setBase(saved);
  }

  function patch<K extends keyof KitchenStationSettings>(key: K, value: KitchenStationSettings[K]) {
    if (editable && !saving) setDraft((current) => current && { ...current, [key]: value });
  }

  async function save() {
    if (!draft || !id || !editable || saving) return;
    const { yellow_minutes: yellow, red_minutes: red, columns, order_types: orderTypes } = draft;
    if (![yellow, red].every(Number.isInteger) || yellow < 1 || red <= yellow || red > 240) {
      setActiveTab('timers');
      setError(t('kdsInvalidTimers'));
      return;
    }
    if (!Number.isInteger(columns) || columns < 4 || columns > 10 || !orderTypes.length) {
      setActiveTab(orderTypes.length ? 'layout' : 'routing');
      setError(t('fullServiceInvalid'));
      return;
    }
    const lead = draft.pickup_lead_minutes ?? 0;
    if (!Number.isInteger(lead) || lead < 0 || lead > 240) {
      setActiveTab('routing');
      setError(t('fullServiceInvalid'));
      return;
    }
    setSaving(true);
    setError('');
    try {
      const saved = await saveKitchenStation(rid, id, draft);
      const device = devices.find((item) => item.id === id);
      const row = { ...saved, name: device?.display_name || device?.system_name };
      setStations((all) => [...all.filter((station) => station.device_id !== id), row]);
      setDraft(row.settings);
      setBase(row.settings);
    } catch {
      setError(t('tableSettingsSaveFailed'));
    } finally {
      setSaving(false);
    }
  }

  function choice<K extends ChoiceKey>(
    key: K,
    label: string,
    options: ReadonlyArray<readonly [KitchenStationSettings[K], string]>,
  ) {
    return (
      <Field label={t(label)}>
        <select className={inputClass} value={draft?.[key] ?? (key === 'layout' ? 'auto' : '')} onChange={(event) => {
          const option = options.find(([value]) => value === event.target.value);
          if (option) patch(key, option[0]);
        }}>
          {options.map(([value, text]) => <option key={value} value={value}>{t(text)}</option>)}
        </select>
      </Field>
    );
  }

  function numberField(key: NumericKey, label: string, min: number, max: number) {
    return (
      <Field label={t(label)}>
        <input className={inputClass} type="number" min={min} max={max} value={draft?.[key]}
          onChange={(event) => patch(key, Number(event.target.value))} />
      </Field>
    );
  }

  function switchField(key: SwitchKey, label: string) {
    return (
      <label className="flex items-center justify-between gap-5 border-b border-[var(--line)] py-3">
        <span>{t(label)}</span>
        <BooleanInput checked={draft?.[key] ?? false} onChange={(event) => patch(key, event.target.checked)} />
      </label>
    );
  }

  const methods = config?.dining_options ?? ['dine_in', 'pickup', 'delivery'].map((id) => ({ id, name: '', order_type: id }));
  const allDining = draft?.order_types.length === 3;
  const diningChoices = methods.map((m) => ({
    id: m.id,
    name: m.name || t(m.id === 'dine_in' ? 'dineIn' : m.id === 'delivery' ? 'delivery' : m.id === 'collect' ? 'kdsCollect' : 'pickup'),
  }));

  return (<>
    <Section title={t('kdsStations')}>
      {loading ? <p role="status">{t('loading')}</p> : (
        <div className="space-y-5">
          <Field label={t('kdsDevice')}>
            <select className={inputClass} value={id} disabled={saving}
              onChange={(event) => dirty ? setPending(event.target.value) : select(event.target.value)}>
              <option value="">{t('kdsChooseStation')}</option>
              {devices.map((device) => <option key={device.id} value={device.id}>{device.display_name || device.system_name}</option>)}
            </select>
          </Field>
          {!devices.length && <p>{t('kdsNoDevices')}</p>}
          {draft && (
            <>
              <Tabs value={activeTab} onValueChange={setActiveTab} dir={direction} variant="underline">
                <TabsList aria-label={t('kdsStations')}>
                  {profileTabs.map(([value, label]) => <Tab value={value} key={value}>{t(label)}</Tab>)}
                </TabsList>
                <TabsContent value="general">
                  <fieldset disabled={!editable || saving} className="grid gap-4 md:grid-cols-2">
                    {choice('role', 'kdsRole', [['prep', 'kdsPrep'], ['expo', 'kdsExpo']])}
                    {choice('completion_scope', 'kdsScope', [['all', 'kdsAllDevices'], ['device', 'kdsThisDevice']])}
                  </fieldset>
                </TabsContent>
                <TabsContent value="routing">
                  <fieldset disabled={!editable || saving} className="min-w-0 space-y-5">
                    <fieldset>
                      <legend className="text-fs-sm font-medium">{t('orderSource')}</legend>
                      {switchField('show_pos', 'kdsPosOrders')}
                      {switchField('show_online', 'kdsOnlineOrders')}
                    </fieldset>
                    {draft.show_pos&&<RoutingChoices label={t('kdsRegisterFilter')} futureLabel={t('kdsFutureRegisters')} choices={devices.filter(d=>['tablet','phone','computer'].includes(d.kind)).map(d=>({id:d.id,name:d.display_name||d.system_name}))} rule={draft.register_filter??{include_future:!draft.register_ids?.length,exceptions:draft.register_ids??[]}} update={rule=>setDraft(d=>d && {...d, register_filter:rule, register_ids:[]})}/>}
                    {draft.show_online&&<Field label={t('kdsOnlineTiming')}><select className={inputClass} value={draft.online_timing||'fired'} onChange={e=>patch('online_timing', e.target.value as KitchenStationSettings['online_timing'])}>{([['fired','kdsWhenFired'],['placed','kdsWhenPlaced'],['pickup','kdsWhenPickup']] as const).map(([v,label])=><option key={v} value={v}>{t(label)}</option>)}</select></Field>}
                    {draft.show_online&&draft.online_timing==='pickup'&&<Field label={t('kdsPickupLead')}><input className={inputClass} type="number" min={0} max={240} value={draft.pickup_lead_minutes??0} onChange={e=>patch('pickup_lead_minutes', Number(e.target.value))}/></Field>}
                    <RoutingChoices label={t('kdsDiningOptions')} futureLabel={t('kdsFutureDining')} choices={diningChoices} rule={draft.dining_filter??{include_future:allDining,exceptions:methods.filter(m=>draft.order_types.includes(m.order_type)!==allDining).map(m=>m.id)}} update={rule=>patch('dining_filter', rule)}/>
                    <RoutingChoices label={t('kdsCategories')} futureLabel={t('kdsFutureCategories')} choices={[...categories,{id:0,name:t('uncategorized')}]} rule={draft.category_filter??{include_future:!draft.category_ids?.length,exceptions:draft.category_ids??[]}} update={rule=>setDraft(d=>d && {...d, category_filter:rule, category_ids:[]})}/>
                  </fieldset>
                </TabsContent>
                <TabsContent value="layout">
                  <fieldset disabled={!editable || saving} className="grid gap-4 md:grid-cols-2">
                    {choice('layout', 'kdsLayout', [['auto', 'kdsAdaptive'], ['flex', 'kdsFlex'], ['tiles', 'kdsTiles'], ['one', 'kdsOneRail'], ['two', 'kdsTwoRails'], ['three', 'kdsThreeRails']])}
                    {numberField('columns', 'kdsColumns', 4, 10)}
                    {choice('text_size', 'kdsTextSize', [['small', 'kdsSmall'], ['medium', 'kdsMedium'], ['large', 'kdsLarge']])}
                  </fieldset>
                </TabsContent>
                <TabsContent value="tickets">
                  <fieldset disabled={!editable || saving} className="space-y-2">
                    {choice('sort_items', 'kdsSort', [['entry', 'fullServiceSortEntry'], ['seat', 'fullServiceSortSeat'], ['alpha', 'kdsAlpha'], ['category', 'kdsCategorySort'], ['custom_category', 'kdsCustomCategorySort']])}
                    {draft.sort_items === 'custom_category' && <KitchenListOrder
                      label={t('kdsCustomCategorySort')} choices={[...categories, {id: 0, name: t('uncategorized')}]}
                      order={draft.category_order ?? []} update={(next) => patch('category_order', next)} />}
                    {config?.modifier_sets && config.modifier_sets.length > 1 && <details><summary>{t('kdsModifierOrder')}</summary>
                      <KitchenListOrder label={t('kdsModifierOrder')} choices={config.modifier_sets}
                        order={draft.modifier_order ?? []} update={(next) => patch('modifier_order', next)} />
                    </details>}
                    {switchField('show_drafts', 'kdsDraftStation')}
                    {switchField('stagger_prep', 'kdsStaggerPrep')}
                    {switchField('show_held', 'fullServiceKdsHeld')}
                    {switchField('separate_held_counts', 'kdsHeldCounts')}
                  </fieldset>
                </TabsContent>
                <TabsContent value="timers">
                  <fieldset disabled={!editable || saving} className="grid gap-4 md:grid-cols-2">
                    {switchField('sound_on_arrival', 'kdsArrivalSound')}
                    {draft.sound_on_arrival && <Field label={t('kdsSoundVolume')}>
                      <input type="range" min={0} max={100} step={1} value={draft.sound_volume ?? 75}
                        onChange={(event) => patch('sound_volume', Number(event.target.value))} /> {draft.sound_volume ?? 75}%
                    </Field>}
                    {numberField('yellow_minutes', 'kdsYellow', 1, 239)}
                    {numberField('red_minutes', 'kdsRed', 2, 240)}
                  </fieldset>
                </TabsContent>
              </Tabs>
              <Button type="button" disabled={!editable || !dirty || saving} onClick={save}>
                {t(saving ? 'saving' : 'saveChanges')}
              </Button>
            </>
          )}
        </div>
      )}
      {error && (
        <div className="mt-4" role="alert">
          <p>{error}</p>
          {!draft && <Button onClick={() => setRetry((count) => count + 1)}>{t('retry')}</Button>}
        </div>
      )}
      <ConfirmDialog open={pending !== null}
        onOpenChange={(open) => { if (!open) setPending(null); }}
        title={t('discardUnsavedChanges')} confirmLabel={t('discardChanges')} cancelLabel={t('cancel')}
        onConfirm={() => {
          const value = pending;
          setPending(null);
          if (value !== null) select(value);
        }} />
    </Section>
    {config && <KitchenTablets rid={rid} config={{...config, stations}} editable={editable && config.manager} refresh={refresh} />}
  </>);
}
