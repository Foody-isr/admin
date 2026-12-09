"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Field, Input, Section, Select } from "@/components/ds";
import { listMenus, previewOrderAssistant, type AssistantPreview as PreviewResult, type Menu } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { assistantSettingsCopy } from "./copy";

type PreviewDraft = Omit<Parameters<typeof previewOrderAssistant>[1], "message" | "locale" | "menu_id" | "order_type" | "history">;

type PreviewTurn = { question: string; result: PreviewResult };

/** Test a draft conversation and its visual composition on the published menu. */
export function AssistantPreview({ rid, draft, active, disabled }: {
  rid: number; draft: PreviewDraft; active: boolean; disabled: boolean;
}) {
  const { locale, t, currency } = useI18n();
  const copy = assistantSettingsCopy(locale);
  const [menuID, setMenuID] = useState(0);
  const [mode, setMode] = useState<"pickup" | "delivery" | "dine_in">("pickup");
  const [question, setQuestion] = useState("");
  const [menus, setMenus] = useState<Menu[]>();
  const [menuError, setMenuError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [turns, setTurns] = useState<PreviewTurn[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [asked, setAsked] = useState("");
  const [partial, setPartial] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const current = useRef<AbortController | null>(null);
  const activeMenu = menus?.find(menu => menu.id === menuID) ?? menus?.[0];
  const money = new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: 0 });

  useEffect(() => {
    if (!active || menus) return;
    let stale = false;
    setMenuError(false);
    void listMenus(rid).then(values => {
      if (!stale) setMenus(values.filter(menu => menu.web_enabled && !menu.is_catering));
    }).catch(() => { if (!stale) setMenuError(true); });
    return () => { stale = true; };
  }, [active, rid, attempt, menus]);

  useEffect(() => () => current.current?.abort(), []);
  useEffect(() => {
    if (current.current) {
      current.current.abort();
      current.current = null;
      setBusy(false);
    }
    setTurns([]);
    setAsked("");
    setPicked([]);
    setQuestion("");
    setPartial("");
    setError(false);
  }, [draft, activeMenu?.id, mode, locale]);

  async function run(text = question.trim() || copy.prompt) {
    if (!activeMenu || current.current || disabled) return;
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setError(false);
    setAsked(text);
    setPicked([]);
    setPartial("");
    setQuestion("");
    try {
      const response = await previewOrderAssistant(rid, {
        ...draft, message: text, locale, menu_id: activeMenu.id, order_type: mode,
        history: turns.slice(-12).flatMap(turn => [
          { role: "user" as const, content: turn.question },
          { role: "assistant" as const, content: [turn.result.message, ...(turn.result.suggested_items ?? []).map(item => `${item.quantity ?? 1}× ${item.name}`)].join("\n") },
        ]),
      }, controller.signal, delta => { if (!controller.signal.aborted) setPartial(value => value + delta); });
      if (!controller.signal.aborted) setTurns(previous => [...previous, { question: text, result: response }]);
    } catch {
      if (!controller.signal.aborted) {
        setError(true);
        setQuestion(draftQuestion => draftQuestion || text);
      }
    } finally {
      if (!controller.signal.aborted) {
        current.current = null;
        setPartial("");
        setAsked("");
        setBusy(false);
      }
    }
  }

  return <Section title={copy.draftPreview} role="region" aria-label={copy.draftPreview} desc={copy.previewHint}>
    {menuError ? <div role="alert" className="space-y-2"><p>{t("loadFailed")}</p>
      <Button type="button" variant="secondary" onClick={() => setAttempt(value => value + 1)}>{t("retry")}</Button></div>
      : !menus ? <p role="status">{t("loading")}</p> : !activeMenu ? <p className="text-sm text-[var(--fg-muted)]">{copy.publicMenuUnavailable}</p> : <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={copy.menu}><Select value={activeMenu.id} onChange={event => setMenuID(Number(event.target.value))}>
          {menus.map(menu => <option key={menu.id} value={menu.id}>{menu.name}</option>)}
        </Select></Field>
        <Field label={copy.mode}><Select value={mode} onChange={event => setMode(event.target.value as typeof mode)}>
          {Object.entries(copy.modes).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </Select></Field>
      </div>
      {!turns.length && !busy && <div className="flex flex-wrap gap-2 py-2">
        {[[copy.testGroup, copy.askGroup], [copy.testFamily, copy.askFamily.replace("{budget}", money.format(800))],
          [copy.testPair, copy.askPair], [copy.testVeg, copy.askVeg], [copy.testLight, copy.askLight], [copy.testDiscovery, copy.askDiscovery]].map(([label, prompt]) =>
          <Button key={label} type="button" variant="secondary" size="sm" disabled={disabled} onClick={() => void run(prompt)}>{label}</Button>)}
      </div>}
      {turns.map((turn, index) => <div key={index} className="space-y-3 border-t border-[var(--line)] pt-4">
        <p dir="auto" className="ms-auto w-fit max-w-[85%] rounded-xl bg-[var(--surface-2)] px-3 py-2 text-sm">{turn.question}</p>
        <PreviewAnswer result={turn.result} mode={mode} />
        {index === turns.length - 1 && !busy && !!turn.result.quick_replies?.length && <div className="flex flex-wrap gap-2">
          {turn.result.quick_replies.map(text => {
            const max = turn.result.quick_reply_max ?? 1;
            const selected = picked.includes(text);
            return <Button key={text} type="button" variant={selected ? "primary" : "secondary"} size="sm" aria-pressed={max > 1 ? selected : undefined}
              disabled={disabled || (max > 1 && !selected && picked.length >= max)}
              onClick={() => max === 1 ? void run(text) : setPicked(previous => selected ? previous.filter(value => value !== text) : [...previous, text])}>{text}</Button>;
          })}
          {(turn.result.quick_reply_max ?? 1) > 1 && <Button type="button" size="sm" disabled={disabled || picked.length < (turn.result.quick_reply_min ?? 1)}
            onClick={() => void run(picked.join(", "))}>{t("confirm")}</Button>}
        </div>}
      </div>)}
      {busy && <div className="space-y-2"><p dir="auto" className="ms-auto w-fit max-w-[85%] rounded-xl bg-[var(--surface-2)] px-3 py-2 text-sm">{asked}</p>
        <p dir="auto" role="status" className="text-sm">{partial || "…"}</p></div>}
      <Field label={turns.length ? copy.followUp : copy.question}>
        <Input dir="auto" maxLength={1000} value={question} placeholder={copy.prompt} onChange={event => setQuestion(event.target.value)}
          onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void run(); } }} />
      </Field>
      {error && <p role="alert" className="text-sm text-[var(--danger-500)]">{copy.replyFailed}</p>}
      <Button type="button" variant="secondary" disabled={disabled || busy} onClick={() => void run()}>{busy ? t("loading") : copy.run}</Button>
      {turns.length > 0 && <Button type="button" variant="ghost" disabled={busy} onClick={() => { setTurns([]); setQuestion(""); setError(false); }}>{copy.restart}</Button>}
    </div>}
  </Section>;
}

function PreviewAnswer({ result, mode }: { result: PreviewResult; mode: "pickup" | "delivery" | "dine_in" }) {
  const { locale, currency } = useI18n();
  const copy = assistantSettingsCopy(locale);
  const money = new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: 0 });
  const [added, setAdded] = useState<Record<number, string>>({});
  const [offerIndex, setOfferIndex] = useState<Record<number, number>>({});
  const [mediaView, setMediaView] = useState<Record<number, "whole" | "reveal" | "portion" | "video">>({});
  return <div className="space-y-3" aria-live="polite">
    {result.message && <p className="text-sm" dir="auto">{result.message}</p>}
    {result.meal_total_minor != null && <p className="flex justify-between border-b border-[var(--line)] pb-2 text-sm font-semibold">{copy.mealTotal}<bdi>{money.format(result.meal_total_minor / 100)}</bdi></p>}
    {result.suggested_items?.map(item => {
      const options = (result.pairings ?? []).filter(pairing => pairing.source_id === item.id);
      const selected = options.find(pairing => pairing.key === added[item.id]);
      const offer = options[offerIndex[item.id] ?? 0];
      const whole = item.media?.whole || item.image_url;
      const portion = mode === "dine_in" ? item.media?.plate : item.media?.box;
      const view = mediaView[item.id] ?? "whole";
      const cover = (view === "reveal" ? item.media?.reveal : view === "portion" ? portion : whole) || whole;
      const buttons = [
        { view: "reveal", src: item.media?.reveal, label: copy.viewReveal },
        { view: "portion", src: portion, label: mode === "dine_in" ? copy.viewPlate : copy.viewBox },
        { view: "video", src: item.media?.video, label: copy.viewVideo },
      ] as const;
      const pairingPhoto = selected?.image_url || selected?.item?.image_url;
      return <article key={item.id} className="grid gap-4 rounded-2xl border border-[#456366] bg-[#1b2b2d] p-3 text-[#edf7f3] sm:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
        {(cover || item.media?.video) && <div className="min-w-0"><div aria-label={copy.composer} data-testid="assistant-composition"
          className={`grid aspect-[16/10] grid-rows-[minmax(0,1fr)] overflow-hidden rounded-xl bg-[#264142] ${pairingPhoto ? "grid-cols-[minmax(0,7fr)_minmax(0,4fr)]" : "grid-cols-1"}`}>
          {view === "video" && item.media?.video ? <video controls playsInline preload="metadata" src={item.media.video} poster={whole}
            aria-label={copy.viewVideo} className="col-span-full size-full object-contain" /> : cover && (
            // eslint-disable-next-line @next/next/no-img-element -- actual restaurant menu photo
            <img src={cover} alt={item.name} className="size-full object-cover" />
          )}
          {view !== "video" && selected && pairingPhoto && (
            <div className="-ms-3 min-h-0 ltr:[mask-image:linear-gradient(to_right,transparent,black_0.75rem)] rtl:[mask-image:linear-gradient(to_left,transparent,black_0.75rem)]">
              {/* eslint-disable-next-line @next/next/no-img-element -- actual restaurant pairing photo */}
              <img src={pairingPhoto} alt={selected.name} className="size-full object-cover" />
            </div>
          )}
        </div>
          <div className="flex flex-wrap gap-x-3">{buttons.filter(button => button.src).map(button => (
            <button key={button.view} type="button" aria-pressed={view === button.view} className="min-h-10 text-sm underline"
              onClick={() => setMediaView(previous => ({ ...previous, [item.id]: view === button.view ? "whole" : button.view }))}>
              {view === button.view ? copy.viewWhole : button.label}
            </button>
          ))}</div>
        </div>}
        <div className="min-w-0 space-y-2">
          <h3 className="text-xl font-extrabold" dir="auto">{(item.quantity ?? 1) > 1 && <span>{item.quantity}× </span>}{item.name}</h3>
          {item.description && <p className="text-sm text-[#c3d6d3]" dir="auto">{item.description}</p>}
          {offer && <div className="rounded-xl border border-[#587674] p-2.5">
            <h4 className="mb-1 text-sm font-semibold text-[#d1e9e2]">{offer.chef ? copy.enjoyWith : copy.tryWith}</h4>
            <p className="font-bold">{offer.name} {offer.format && <span className="text-sm font-normal">{offer.format}</span>}</p>
            <p className="text-sm text-[#c3d6d3]">{offer.reason}</p>
            {result.can_add && <button type="button" className="mt-2 flex min-h-10 w-full items-center justify-between gap-2 rounded-lg border border-[#c1d9d5] px-2 text-sm font-semibold"
              onClick={() => setAdded(previous => ({ ...previous, [item.id]: selected?.key === offer.key ? "" : offer.key }))}>
              {selected?.key === offer.key ? copy.remove : copy.addToPreview}
              <bdi>{offer.price_minor === 0 ? copy.included : money.format(offer.price_minor / 100)}</bdi>
            </button>}
            {options.length > 1 && <button type="button" className="min-h-10 text-sm underline" onClick={() => setOfferIndex(previous => ({ ...previous, [item.id]: ((previous[item.id] ?? 0) + 1) % options.length }))}>{copy.nextOffer}</button>}
          </div>}
          <p className="w-fit rounded-lg bg-[#bce4dd] px-3 py-2 font-extrabold text-[#153238]">{!result.can_add && <span className="me-2">{copy.viewMenu}</span>}<bdi>{money.format(item.price * (item.quantity ?? 1) + (selected?.price_minor ?? 0) / 100)}</bdi></p>
        </div>
      </article>;
    })}
  </div>;
}
