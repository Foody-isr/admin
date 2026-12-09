"use client";

import { useEffect, useRef, useState } from "react";
import { BooleanInput, Button, Field, Section, Select, Textarea } from "@/components/ds";
import {
  listAllItems, uploadSectionVideo,
  type AssistantCatalog, type AssistantLocalizedText, type AssistantMedia, type AssistantPairing, type MenuItem,
} from "@/lib/api";
import { SUPPORTED_LOCALES, useI18n, type Locale } from "@/lib/i18n";
import { assistantSettingsCopy, type AssistantSettingsCopy } from "./copy";

const blankText: AssistantLocalizedText = { en: "", fr: "", he: "" };

const newPairing = (): AssistantPairing => ({
  source_item_id: 0, reason: { ...blankText }, alternative_reason: { ...blankText }, format: { ...blankText },
});

function productOptions(items: MenuItem[], excluded: number[] = []) {
  return items.filter(item => !excluded.includes(item.id)).map(item => (
    <option key={item.id} value={item.id}>{item.name}</option>
  ));
}

function availableModifiers(item?: MenuItem) {
  return [...(item?.modifiers ?? []), ...(item?.modifier_sets ?? []).flatMap(set => set.modifiers ?? [])]
    .filter(modifier => modifier.is_active && !modifier.hide_online);
}

function localizedInput({
  copy, label, value, locale, disabled, maxLength, onChange,
}: {
  copy: AssistantSettingsCopy; label: string; value: AssistantLocalizedText; locale: Locale; disabled: boolean;
  maxLength: number; onChange: (value: AssistantLocalizedText) => void;
}) {
  const input = (language: Locale) => (
    <Field key={language} label={language === locale ? label : `${label} (${language.toUpperCase()})`}>
      <Textarea rows={maxLength < 100 ? 1 : 2} dir="auto" value={value[language] ?? ""} maxLength={maxLength} disabled={disabled}
        onChange={event => onChange({ ...value, [language]: event.target.value })} />
    </Field>
  );
  return <div className="space-y-2">
    {input(locale)}
    <details className="text-sm text-[var(--fg-muted)]">
      <summary className="min-h-8 cursor-pointer">{copy.otherLanguages}</summary>
      <div className="space-y-2">{SUPPORTED_LOCALES.filter(language => language !== locale).map(input)}</div>
    </details>
  </div>;
}

function pairingTrigger(rule: AssistantPairing) {
  if (rule.source_variant_id) return `variant-${rule.source_variant_id}`;
  if (rule.source_option_id) return `option-${rule.source_option_id}`;
  if (rule.source_modifier_id) return `modifier-${rule.source_modifier_id}`;
  return "";
}

function selectionPatch(value: string) {
  const [kind, id] = value.split("-");
  return {
    source_variant_id: kind === "variant" ? Number(id) : undefined,
    source_option_id: kind === "option" ? Number(id) : undefined,
    source_modifier_id: kind === "modifier" ? Number(id) : undefined,
  };
}

function photoChoices(item: MenuItem | undefined, copy: AssistantSettingsCopy) {
  const photos = Array.from(new Set([item?.image_url, ...(item?.image_urls ?? [])].filter(Boolean)));
  return photos.map((url, index) => <option key={url} value={url}>{copy.photo} {index + 1}</option>);
}

function PairingEditor({ copy, catalog, items, disabled, onChange, showInvalid }: {
  copy: AssistantSettingsCopy; catalog: AssistantCatalog; items: MenuItem[]; disabled: boolean; showInvalid: boolean; onChange: (catalog: AssistantCatalog) => void;
}) {
  const [editing, setEditing] = useState<number | null>(null);
  const { locale } = useI18n();
  const update = (index: number, next: Partial<AssistantPairing>) => {
    setEditing(index);
    onChange({ ...catalog, pairings: catalog.pairings.map((current, position) => position === index ? { ...current, ...next } : current) });
  };
  return <Section title={copy.pairings} role="region" aria-label={copy.pairings} desc={copy.pairingHint} aside={
    <Button type="button" variant="secondary" disabled={disabled || catalog.pairings.length >= 80}
      onClick={() => { setEditing(catalog.pairings.length); onChange({ ...catalog, pairings: [...catalog.pairings, newPairing()] }); }}>{copy.addPairing}</Button>
  }>
    <div className="space-y-4">
      {catalog.pairings.map((rule, index) => {
        const source = items.find(item => item.id === rule.source_item_id);
        const modifiers = availableModifiers(source);
        const target = items.find(item => item.id === rule.item_id)?.name ?? modifiers.find(mod => mod.id === rule.modifier_id)?.name;
        const invalid = !rule.source_item_id || !target || !Object.values(rule.reason).some(value => value?.trim()) ||
          (!!rule.alternative_item_id && !Object.values(rule.alternative_reason).some(value => value?.trim()));
        const expanded = editing === index || (showInvalid && invalid);
        return <div key={index} className="rounded-xl border border-[var(--line)]">
          <button type="button" aria-expanded={expanded} onClick={() => setEditing(expanded ? null : index)}
            className="flex min-h-12 w-full items-center justify-between gap-3 px-4 py-3 text-start text-sm font-semibold">
            <span dir="auto">{[source?.name, target].filter(Boolean).join(" · ") || copy.newPairing}</span>
            <span aria-hidden>{expanded ? "−" : "+"}</span>
          </button>
          {expanded && <div className="space-y-4 border-t border-[var(--line)] p-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={copy.source}>
                <Select value={rule.source_item_id || ""} disabled={disabled} required
                  onChange={event => update(index, { source_item_id: Number(event.target.value), ...selectionPatch(""), item_id: undefined, modifier_id: undefined, modifier_image: undefined, alternative_item_id: undefined })}>
                  <option value="">{copy.choose}</option>{productOptions(items)}
                </Select>
              </Field>
              <Field label={copy.target}>
                <Select value={rule.item_id ? `item-${rule.item_id}` : rule.modifier_id ? `modifier-${rule.modifier_id}` : ""} disabled={disabled || !source} required
                  onChange={event => {
                    const [type, id] = event.target.value.split("-");
                    update(index, { item_id: type === "item" ? Number(id) : undefined, modifier_id: type === "modifier" ? Number(id) : undefined, modifier_image: undefined });
                  }}>
                  <option value="">{copy.choose}</option>
                  <optgroup label={copy.products}>{items.filter(item => item.id !== rule.source_item_id && item.item_type !== "combo").map(item => (
                    <option value={`item-${item.id}`} key={item.id}>{item.name}</option>
                  ))}</optgroup>
                  {modifiers.length > 0 && <optgroup label={copy.choices}>
                    {modifiers.map(modifier => <option value={`modifier-${modifier.id}`} key={modifier.id}>{modifier.name}</option>)}
                  </optgroup>}
                </Select>
              </Field>
            </div>
            {localizedInput({ copy, label: copy.reason, value: rule.reason, locale, disabled, maxLength: 280, onChange: value => update(index, { reason: value }) })}
            <details className="space-y-3">
              <summary className="cursor-pointer py-1 text-sm font-semibold">{copy.details}</summary>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={copy.selection}>
                  <Select value={pairingTrigger(rule)} disabled={disabled || !source}
                    onChange={event => update(index, selectionPatch(event.target.value))}>
                    <option value="">{copy.anySelection}</option>
                    {(source?.option_sets ?? []).flatMap(set => (set.options ?? []).filter(option => option.is_active && !option.is_combo_only).map(option => (
                      <option key={option.id} value={`${set.selection_role === "identity" ? "option" : "variant"}-${option.id}`}>{set.name} · {option.name}</option>
                    )))}
                    {!source?.option_sets?.length && (source?.variant_groups ?? []).flatMap(group => group.variants.filter(variant => variant.is_active).map(variant => (
                      <option key={variant.id} value={`variant-${variant.id}`}>{group.title} · {variant.name}</option>
                    )))}
                    {modifiers.map(modifier => <option key={modifier.id} value={`modifier-${modifier.id}`}>{modifier.name}</option>)}
                  </Select>
                </Field>
                <Field label={copy.alternative}>
                  <Select value={rule.alternative_item_id || ""} disabled={disabled || !source}
                    onChange={event => update(index, { alternative_item_id: Number(event.target.value) || undefined })}>
                    <option value="">{copy.none}</option>{productOptions(items.filter(item => item.item_type !== "combo"), [rule.source_item_id, rule.item_id ?? 0])}
                  </Select>
                </Field>
                {rule.modifier_id && <Field label={copy.modifierImage}>
                  <Select value={rule.modifier_image || ""} disabled={disabled} onChange={event => update(index, { modifier_image: event.target.value || undefined })}>
                    <option value="">{copy.none}</option>{photoChoices(source, copy)}
                  </Select>
                </Field>}
              </div>
              <label className="flex min-h-10 items-center gap-3 text-sm">
                <BooleanInput checked={!!rule.alcohol_free} disabled={disabled} onChange={event => update(index, { alcohol_free: event.target.checked })} />
                {copy.free}
              </label>

              {localizedInput({ copy, label: copy.format, value: rule.format, locale, disabled, maxLength: 60, onChange: value => update(index, { format: value }) })}
              {rule.alternative_item_id && localizedInput({ copy, label: copy.alternativeReason, value: rule.alternative_reason, locale, disabled, maxLength: 280, onChange: value => update(index, { alternative_reason: value }) })}
            </details>
            <Button type="button" variant="secondary" disabled={disabled} onClick={() => {
              setEditing(null);
              onChange({ ...catalog, pairings: catalog.pairings.filter((_, position) => position !== index) });
            }}>{copy.remove}</Button>
          </div>}
        </div>;
      })}
    </div>
  </Section>;
}

function MediaEditor({ rid, copy, items, catalog, disabled, onChange }: {
  rid: number; copy: AssistantSettingsCopy; items: MenuItem[]; catalog: AssistantCatalog;
  disabled: boolean; onChange: (catalog: AssistantCatalog) => void;
}) {
  const { t } = useI18n();
  const [itemID, setItemID] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState(false);
  const latestCatalog = useRef(catalog);
  latestCatalog.current = catalog;
  const item = items.find(item => item.id === itemID);
  const media = catalog.media.find(entry => entry.item_id === itemID) ?? { item_id: itemID };
  const recorded = catalog.media.some(entry => entry.item_id === itemID);
  const full = !recorded && catalog.media.length >= 80;
  const update = (patch: Partial<AssistantMedia>) => {
    const latest = latestCatalog.current;
    const current = latest.media.find(entry => entry.item_id === itemID) ?? { item_id: itemID };
    onChange({ ...latest, media: [...latest.media.filter(entry => entry.item_id !== itemID), { ...current, ...patch }] });
  };
  async function upload(file: File) {
    setUploading(true);
    setError(false);
    try {
      update({ video: await uploadSectionVideo(rid, file) });
    } catch {
      setError(true);
    } finally {
      setUploading(false);
    }
  }
  const photo = (key: "whole" | "reveal" | "plate" | "box", label: string) => <Field label={label}>
    <Select value={media[key] ?? ""} disabled={disabled || uploading || full} onChange={event => update({ [key]: event.target.value || undefined })}>
      <option value="">{copy.defaultPhoto}</option>{photoChoices(item, copy)}
    </Select>
  </Field>;
  return <Section title={copy.media} role="region" aria-label={copy.media} desc={copy.mediaHint}>
    <div className="space-y-4">
      <Field label={copy.source}>
        <Select value={itemID || ""} disabled={uploading} onChange={event => { setItemID(Number(event.target.value)); setError(false); }}>
          <option value="">{copy.choose}</option>{productOptions(items)}
        </Select>
      </Field>
      {item && <>
        {photo("whole", copy.whole)}
        {photo("reveal", copy.reveal)}
        <div className="space-y-2">
          <p className="text-sm font-semibold">{copy.serve}</p>
          <div className="grid gap-3 sm:grid-cols-2">{photo("plate", copy.plate)}{photo("box", copy.box)}</div>
        </div>
        <Field label={copy.video} hint={media.video ? copy.videoReady : undefined}>
          <input type="file" aria-label={copy.upload} accept="video/mp4,video/webm" disabled={disabled || uploading || full}
            className="block max-w-full text-sm" onChange={event => {
              const file = event.currentTarget.files?.[0];
              if (file) void upload(file);
              event.currentTarget.value = "";
            }} />
        </Field>
        {uploading && <p role="status" className="text-sm">{t("loading")}</p>}
        {error && <p role="alert" className="text-sm text-[var(--danger-500)]">{t("saveFailed")}</p>}
        {recorded && <Button type="button" variant="secondary" disabled={disabled || uploading} onClick={() => onChange({
          ...catalog, media: catalog.media.filter(entry => entry.item_id !== itemID),
        })}>{copy.remove}</Button>}
      </>}
    </div>
  </Section>;
}

/** Edit products, pairings and product media using the restaurant's existing catalog. */
export function AssistantCatalogEditor({ rid, catalog, disabled, onChange, showInvalid }: {
  rid: number; catalog: AssistantCatalog; disabled: boolean; onChange: (catalog: AssistantCatalog) => void;
  showInvalid: boolean;
}) {
  const { locale, t } = useI18n();
  const copy = assistantSettingsCopy(locale);
  const [items, setItems] = useState<MenuItem[]>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let mounted = true;
    setError(false);
    void listAllItems(rid).then(catalog => {
      if (!mounted) return;
      setItems(catalog.filter(item => !item.combo_only).sort((a, b) => a.name.localeCompare(b.name, locale)));
    }).catch(() => { if (mounted) setError(true); });
    return () => { mounted = false; };
  }, [rid, locale, attempt]);

  if (error) return <Section title={copy.discovery}>
    <p role="alert" className="mb-2 text-sm">{t("loadFailed")}</p>
    <Button type="button" variant="secondary" onClick={() => setAttempt(value => value + 1)}>{t("retry")}</Button>
  </Section>;
  if (!items) return <p role="status" className="text-sm">{t("loading")}</p>;
  return <>
    <Section title={copy.discovery} desc={copy.discoveryHint}>
      <Field label={copy.discovery}>
        <Select value="" disabled={disabled || catalog.discovery.length >= 50} onChange={event => {
          const id = Number(event.target.value);
          if (id) onChange({ ...catalog, discovery: [...catalog.discovery, id] });
        }}>
          <option value="">{copy.choose}</option>{productOptions(items, catalog.discovery)}
        </Select>
      </Field>
      {catalog.discovery.length > 0 && <ul className="mt-3 flex flex-wrap gap-2">
        {catalog.discovery.map(id => <li key={id} className="flex items-center gap-2 rounded-lg border border-[var(--line)] ps-3 pe-1 text-sm">
          {items.find(item => item.id === id)?.name ?? id}
          <Button type="button" variant="secondary" size="sm" disabled={disabled} onClick={() => onChange({
            ...catalog, discovery: catalog.discovery.filter(current => current !== id),
          })}>{copy.remove}</Button>
        </li>)}
      </ul>}
    </Section>
    <PairingEditor showInvalid={showInvalid} copy={copy} catalog={catalog} items={items} disabled={disabled} onChange={onChange} />
    <MediaEditor rid={rid} copy={copy} items={items} catalog={catalog} disabled={disabled} onChange={onChange} />
  </>;
}
