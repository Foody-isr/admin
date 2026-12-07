"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Field, Input, Section, Select } from "@/components/ds";
import { previewOrderAssistant, type AssistantPreview as PreviewResult, type Menu } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { assistantSettingsCopy } from "./copy";

type PreviewDraft = Omit<Parameters<typeof previewOrderAssistant>[1], "message" | "locale" | "menu_id" | "order_type">;

/** Test a draft conversation and its visual composition on the published menu. */
export function AssistantPreview({ rid, draft, menus, disabled }: {
  rid: number; draft: PreviewDraft; menus: Menu[]; disabled: boolean;
}) {
  const { locale, t, currency } = useI18n();
  const copy = assistantSettingsCopy(locale);
  const [menuID, setMenuID] = useState(0);
  const [mode, setMode] = useState<"pickup" | "delivery" | "dine_in">("pickup");
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<PreviewResult>();
  const [added, setAdded] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const current = useRef<AbortController | null>(null);
  const activeMenu = menus.find(menu => menu.id === menuID) ?? menus[0];
  const text = question.trim() || copy.prompt;
  const money = new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: 0 });

  useEffect(() => () => current.current?.abort(), []);
  useEffect(() => {
    if (current.current) {
      current.current.abort();
      current.current = null;
      setBusy(false);
    }
    setResult(undefined);
    setAdded({});
    setError(false);
  }, [draft, activeMenu?.id, mode, locale]);

  async function run() {
    if (!activeMenu || current.current || disabled) return;
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setError(false);
    setResult(undefined);
    setAdded({});
    try {
      const response = await previewOrderAssistant(rid, {
        ...draft, message: text, locale, menu_id: activeMenu.id, order_type: mode,
      }, controller.signal);
      if (!controller.signal.aborted) setResult(response);
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally {
      if (!controller.signal.aborted) {
        current.current = null;
        setBusy(false);
      }
    }
  }

  return <Section title={copy.draftPreview} role="region" aria-label={copy.draftPreview} desc={copy.previewHint}>
    {!activeMenu ? <p className="text-sm text-[var(--fg-muted)]">{copy.publicMenuUnavailable}</p> : <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={copy.menu}><Select value={activeMenu.id} onChange={event => setMenuID(Number(event.target.value))}>
          {menus.map(menu => <option key={menu.id} value={menu.id}>{menu.name}</option>)}
        </Select></Field>
        <Field label={copy.mode}><Select value={mode} onChange={event => setMode(event.target.value as typeof mode)}>
          {Object.entries(copy.modes).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </Select></Field>
      </div>
      <Field label={copy.question}>
        <Input dir="auto" maxLength={1000} value={question} placeholder={copy.prompt} onChange={event => setQuestion(event.target.value)}
          onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void run(); } }} />
      </Field>
      <Button type="button" variant="secondary" disabled={disabled || busy} onClick={() => void run()}>{busy ? t("loading") : copy.run}</Button>
      {error && <p role="alert" className="text-sm text-[var(--danger-500)]">{t("loadFailed")}</p>}
      {result && <div className="space-y-3" aria-live="polite">
        {result.message && <p className="text-sm" dir="auto">{result.message}</p>}
        {!result.suggested_items?.length && <p className="text-sm">{copy.previewEmpty}</p>}
        {result.suggested_items?.map(item => {
          const options = (result.pairings ?? []).filter(pairing => pairing.source_id === item.id);
          const selected = options.find(pairing => pairing.key === added[item.id]);
          const cover = item.media?.whole || item.image_url;
          const pairingPhoto = selected?.image_url || selected?.item?.image_url;
          return <article key={item.id} className="grid gap-4 rounded-2xl border border-[#456366] bg-[#1b2b2d] p-3 text-[#edf7f3] sm:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
            {cover && <div aria-label={copy.composer} data-testid="assistant-composition"
              className={`grid aspect-[16/10] grid-rows-[minmax(0,1fr)] overflow-hidden rounded-xl bg-[#264142] ${pairingPhoto ? "grid-cols-[minmax(0,7fr)_minmax(0,4fr)]" : "grid-cols-1"}`}>
              {/* eslint-disable-next-line @next/next/no-img-element -- actual restaurant menu photo */}
              <img src={cover} alt={item.name} className="size-full object-cover" />
              {selected && pairingPhoto && (
                <div className="-ms-3 min-h-0 ltr:[mask-image:linear-gradient(to_right,transparent,black_0.75rem)] rtl:[mask-image:linear-gradient(to_left,transparent,black_0.75rem)]">
                  {/* eslint-disable-next-line @next/next/no-img-element -- actual restaurant pairing photo */}
                  <img src={pairingPhoto} alt={selected.name} className="size-full object-cover" />
                </div>
              )}
            </div>}
            <div className="min-w-0 space-y-2">
              <h3 className="text-xl font-extrabold" dir="auto">{item.name}</h3>
              {item.description && <p className="text-sm text-[#c3d6d3]" dir="auto">{item.description}</p>}
              {options[0] && <div className="rounded-xl border border-[#587674] p-2.5">
                <h4 className="mb-1 text-sm font-semibold text-[#d1e9e2]">{options[0].chef ? copy.enjoyWith : copy.tryWith}</h4>
                <p className="font-bold">{options[0].name}</p>
                <p className="text-sm text-[#c3d6d3]">{options[0].reason}</p>
                <button type="button" className="mt-2 flex min-h-10 w-full items-center justify-between gap-2 rounded-lg border border-[#c1d9d5] px-2 text-sm font-semibold"
                  onClick={() => setAdded(previous => ({ ...previous, [item.id]: selected ? "" : options[0].key }))}>
                  {selected ? copy.remove : copy.addToPreview}
                  <bdi>{options[0].price_minor === 0 ? copy.included : money.format(options[0].price_minor / 100)}</bdi>
                </button>
              </div>}
              <p className="w-fit rounded-lg bg-[#bce4dd] px-3 py-2 font-extrabold text-[#153238]"><bdi>{money.format(item.price + (selected?.price_minor ?? 0) / 100)}</bdi></p>
            </div>
          </article>;
        })}
      </div>}
    </div>}
  </Section>;
}
