'use client';

import Image from 'next/image';
import { useRef, useState, useImperativeHandle, type Ref, type RefObject, type ReactNode } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  Copy,
  Pencil,
  Printer,
  Utensils,
  Share2,
} from 'lucide-react';
import {
  createPurchaseOrder,
  previewService,
  type ServicePlan,
  type ServiceDish,
  type ServiceRecipe,
  type ServiceNeed,
} from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { usePermissions } from '@/lib/permissions-context';
import {
  type ServiceAction,
  type ServicePrompt,
  servicePrompt,
  nextPortions,
  matchesPortions,
  serviceFormat,
  purchaseQuantity as take,
} from '../../lib/service-plan';
import './service.css';
import ChefService from './ChefService';

type View = 'prep' | 'recipe' | 'buy';
const photo = (src?: string) => !!src && /^https?:\/\//i.test(src);
const gapLabels: Record<string, string> = {
  recipe: 'recipeMissing',
  source: 'recipeMissing',
  unit: 'unitMissing',
  count: 'countStock',
  variant: 'unknown',
  unknown: 'unknown',
  delivery: 'supply',
  batch: 'batch',
  no_history: 'nodata',
};

export type PlanFollowUp = { submit: (text: string) => boolean | 'busy' };

/** A single service snapshot. Quantity changes replace the entire snapshot atomically. */
export default function ServiceResponse({
  restaurantId,
  question,
  plan: service,
  onChange,
  followUp,
}: {
  restaurantId: number;
  question: string;
  followUp?: Ref<PlanFollowUp>;
  plan: ServicePlan;
  onChange: (plan: ServicePlan) => void;
}) {
  const { t, locale, direction } = useI18n();
  const { hasPermission } = usePermissions();
  const label = (key: string) => t('plan_' + key);
  const [view, setView] = useState<View>('prep');
  const [selection, setSelection] = useState<{ index: number; plan: ServicePlan } | null>(null);
  const index = selection?.index ?? -1;
  const plan = selection?.plan ?? service;
  const list = service.dishes ?? [];
  const many = list.length > 1;
  const all = many && !selection;
  const [detail, open] = useState(0);
  const [checks, setChecks] = useState<Record<number, string[]>>({});
  const done = checks[index] ?? [];
  const [large, enlarge] = useState(false);
  const [edit, setEdit] = useState(false);
  const [busy, lock] = useState(false);
  const [feedback, notify] = useState('');
  const [drafts, setDrafts] = useState<Record<number, number[]>>({});
  const saved = drafts[index] ?? [];
  const [confirm, setConfirm] = useState(0);
  const dishes = plan.dishes ?? [],
    dish = all ? undefined : dishes[0];
  const preps = plan.preparations ?? [],
    stock = plan.stock ?? [],
    gaps = plan.problems ?? [];
  const tabs = useRef<HTMLDivElement>(null);
  const unresolved = (service.problems ?? []).some((p) => p.code === 'unknown' || p.code === 'variant');
  const tasks = preps.filter((p) => p.missing > 0),
    raw = stock.filter((s) => s.direct);
  const count = tasks.length + raw.length;
  const buy = stock.filter((s) => s.missing > 0);
  const groups = Array.from(new Set(buy.map((s) => s.supplier_id || s.supplier)));
  const stations = Array.from(new Set(tasks.map((p) => p.category)));
  const { num, qty, heading } = serviceFormat(locale, label, plan.day);
  const money = (v: number) =>
    new Intl.NumberFormat(locale, { style: 'currency', currency: plan.currency || 'ILS' }).format(v);
  const allLabel = label('allDishes') + ' (' + list.length + ')';
  const describe = (d: ServiceDish) =>
    num(d.quantity) + ' × ' + d.name + (d.variant ? ' · ' + d.variant : '');
  const basis =
    service.basis === 'forecast'
      ? label('forecast').replace('{n}', String(service.days ?? 0))
      : service.basis === 'service'
        ? label('booked') + ' · ' + (service.orders ?? 0)
        : service.basis === 'combined'
          ? label('combined')
          : label('simulation');
  const [step, setStep] = useState(0);
  const stepAnchor = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState<{ id: number; step: number }>();
  const [undo, setUndo] = useState<number>();
  const [remaining, setRemaining] = useState(false);
  const [pending, setPending] = useState<number>();
  const [answer, setAnswer] = useState('');
  const [asked, setAsked] = useState('');
  const [explain, setExplain] = useState(false);
  const work = useRef<HTMLDivElement>(null);
  const selector = useRef<HTMLDivElement>(null);
  const active = view === 'prep' ? tasks.find((p) => p.id === detail) : undefined;
  const outstanding = tasks.filter((p) => !done.includes('p' + p.id));
  const resumable = outstanding.find((p) => p.id === paused?.id);
  const quickCount = dish ? nextPortions(dish.quantity) : 0;
  const checked = (p: ServiceNeed) => done.includes('p' + p.id);
  const visibleTasks = remaining ? outstanding : tasks;
  const visibleRaw = remaining ? raw.filter((p) => !done.includes('s' + p.id)) : raw;
  const scroll = (ref: RefObject<HTMLElement | null>) =>
    requestAnimationFrame(() => ref.current?.scrollIntoView({ block: 'start' }));
  function closeGuide() {
    open(0);
    setStep(0);
    setUndo(undefined);
    setExplain(false);
    setPending(undefined);
    setAnswer('');
    setAsked('');
  }
  function changeView(v: View, reset = false) {
    if (reset) setPaused(undefined);
    else if (active) setPaused({ id: active.id, step });
    setView(v);
    closeGuide();
    setConfirm(0);
    notify('');
  }
  function guide(p: ServiceNeed, fromPrompt = false) {
    const resume = p.id === resumable?.id ? (paused?.step ?? 0) : 0;
    changeView('prep', true);
    open(p.id);
    setStep(resume);
    if (fromPrompt) setAnswer(label(duration(p) > 0 ? 'startLong' : 'startDefault'));
    scroll(resume && !fromPrompt ? stepAnchor : work);
  }
  const duration = (p: ServiceNeed) => p.minutes || p.steps?.reduce((v, s) => v + (s.minutes || 0), 0) || 0;
  function finish(p: ServiceNeed) {
    if (busy) return;
    const id = 'p' + p.id;
    const completed = done.includes(id);
    const left = outstanding.filter((x) => x.id !== p.id);
    const next = left.find((x) => tasks.indexOf(x) > tasks.indexOf(p)) ?? left[0];
    setChecks((prev) => ({ ...prev, [index]: completed ? done.filter((k) => k !== id) : [...done, id] }));
    closeGuide();
    if (!completed) {
      setUndo(p.id);
      if (next) open(next.id);
    }
    scroll(work);
  }
  function revert() {
    const previous = tasks.find((p) => p.id === undo);
    if (!previous) return;
    setChecks((prev) => ({ ...prev, [index]: done.filter((k) => k !== 'p' + previous.id) }));
    guide(previous);
    setStep(Math.max(0, (previous.steps?.length ?? 0) - 1));
  }
  async function recalculate(rows: ServiceDish[]) {
    const next = await previewService(restaurantId, undefined, { ...service, dishes: rows });
    if (next.status !== 'ok' || !next.plan || !matchesPortions(next.plan, service.day, rows))
      throw new Error('Unexpected service preview');
    return next.plan;
  }
  async function selectDish(i: number, prompt = '', applyPending = true): Promise<void> {
    if (busy || unresolved) return;
    if (applyPending && pending && i >= 0) return scale(pending, i, asked);
    setEdit(false);
    if (i === index) {
      setPending(undefined);
      setAsked('');
      if (prompt) {
        changeView('prep');
        setRemaining(false);
        setAsked(prompt);
        scroll(selector);
      }
      return;
    }
    lock(true);
    notify('');
    try {
      const next = i === -1 ? null : await recalculate([list[i]]);
      setSelection(next ? { index: i, plan: next } : null);
      changeView(prompt ? 'prep' : view, true);
      setRemaining(false);
      setAsked(prompt);
      if (prompt) scroll(selector);
    } catch {
      notify('error');
    } finally {
      lock(false);
    }
  }
  async function scale(n: number, target = many ? index : 0, prompt = ''): Promise<void> {
    setEdit(false);
    if (busy || unresolved || !Number.isSafeInteger(n) || n < 1 || n > 1000000 || !list[target]) return;
    const old = list[target];
    if (old.quantity === n) {
      setPending(undefined);
      if (many && target !== index) return selectDish(target, prompt, false);
      setAsked(prompt);
      if (prompt) scroll(selector);
      return;
    }
    lock(true);
    notify('');
    const rows = list.map((d, i) => (i === target ? { ...d, quantity: n } : d));
    try {
      // The selected dish and the shared stock must change together.
      const [next, focused] = await Promise.all([
        recalculate(rows),
        many ? recalculate([rows[target]]) : null,
      ]);
      onChange(next);
      setSelection(focused ? { index: target, plan: focused } : null);
      setChecks((prev) => ({ ...prev, [-1]: [], [target]: [] }));
      setDrafts((prev) => ({ ...prev, [-1]: [], [target]: [] }));
      changeView(target !== index && many ? 'prep' : view, true);
      setRemaining(false);
      if (prompt) {
        setAsked(prompt);
        setAnswer(
          label('lastChange')
            .replace('{name}', old.name)
            .replace('{old}', num(old.quantity))
            .replace('{n}', num(n)),
        );
        scroll(selector);
      }
    } catch {
      notify('retryQty');
    } finally {
      lock(false);
    }
  }
  function ask(cmd: ServicePrompt, prompt = '') {
    if (busy || unresolved) return;
    const action = cmd.action;
    if (action === 'portion' && cmd.quantity) {
      const target = cmd.target ?? (many ? index : 0);
      if (target < 0) {
        changeView('prep');
        setAsked(prompt);
        setPending(cmd.quantity);
        scroll(selector);
      } else void scale(cmd.quantity, target, prompt);
      return;
    }
    if (action === 'all' || action === 'select') {
      void selectDish(many ? (cmd.target ?? -1) : -1, prompt);
      return;
    }
    if (action === 'explain' && active) {
      setExplain((v) => !v);
      setAnswer('');
      setAsked('');
      scroll(work);
      return;
    }
    if (action === 'resume' && resumable) {
      guide(resumable);
      return;
    }
    if (action === 'start' && outstanding.length) {
      const first = outstanding.reduce((a, b) => (duration(b) > duration(a) ? b : a));
      guide(first, true);
    } else {
      changeView(action === 'buy' || action === 'budget' ? 'buy' : action === 'recipe' ? 'recipe' : 'prep');
      if (action === 'list') setRemaining(false);
      if (action === 'remaining' || action === 'start') setRemaining(true);
      if (action === 'budget') {
        const complete =
          !gaps.length && (!buy.length || (!!plan.currency && buy.every((s) => (s.cost ?? 0) > 0)));
        setAnswer(
          !complete
            ? label('noEstimate')
            : !buy.length
              ? label('nothingToBuy')
              : label('budget') + ' · ' + money(buy.reduce((sum, s) => sum + s.cost!, 0)),
        );
      }
      if (action === 'explain') setAnswer(basis);
      scroll(work);
    }
    setAsked(prompt);
  }
  const chef = list.length > 0 && !unresolved && list.every((d) => d.work?.length);
  useImperativeHandle(chef ? undefined : followUp, () => ({
    submit(text: string) {
      const cmd = servicePrompt(text, list);
      if (!cmd || !list.length || unresolved || (cmd.action === 'resume' && !resumable)) return false;
      if (busy) return 'busy';
      ask(cmd, text);
      return true;
    },
  }));
  const suggestions: [ServiceAction, string][] = [];
  if (active) suggestions.push(['explain', label('stepPrompt')]);
  else if (resumable) suggestions.push(['resume', label('resumePrep')]);
  else if (view === 'prep' && outstanding.length) suggestions.push(['start', label('startPrep')]);
  if (quickCount > 0 && quickCount <= 1000000)
    suggestions.push(['portion', label('anotherCount').replace('{n}', String(quickCount))]);
  if (!active && view === 'prep' && done.length)
    suggestions.push([
      remaining ? 'list' : 'remaining',
      label(remaining ? 'showEverything' : 'remainingOnly'),
    ]);
  if (view !== 'buy') suggestions.push(['buy', label('buyPrompt')]);
  else suggestions.push(['budget', label('budgetPrompt')], ['list', label('back')]);
  if (many && !all) suggestions.push(['all', label('otherDishes')]);

  const ready = (p: ServiceNeed) =>
    locale === 'fr' && (p.unit === 'unit' || p.unit === 'units')
      ? p.available > 1
        ? 'déjà prêtes'
        : 'déjà prête'
      : label('ready');
  const taskKey = (v: ServiceNeed, prep: boolean) => (prep ? 'p' : 's') + v.id;
  const renderSteps = (item: ServiceRecipe) => (
    <>
      {!!item.steps?.length && (
        <ol>
          {item.steps.map((step, i) => (
            <li key={i}>
              {!!step.minutes && <span className="step-count">{step.minutes} min</span>}
              {step.text}
              {photo(step.image_url) && (
                <Image
                  alt=""
                  width={68}
                  height={68}
                  unoptimized
                  referrerPolicy="no-referrer"
                  loading="lazy"
                  src={step.image_url!}
                />
              )}
            </li>
          ))}
        </ol>
      )}
      {item.notes && <small>{item.notes}</small>}
    </>
  );
  const ingredients = (p: ServiceNeed) =>
    p.ingredients?.map((a, i) => (
      <div className="split" key={i}>
        <span>{a.name}</span>
        <span className="qty">{qty(a.amount * p.missing, a.unit, !!a.prep_id)}</span>
      </div>
    ));
  function guided(p: ServiceNeed) {
    const steps = p.steps ?? [],
      current = steps[step];
    const position = (key: string, i: number, n: number) =>
      label(key).replace('{i}', String(i)).replace('{n}', String(n));
    const next =
      outstanding.find((x) => tasks.indexOf(x) > tasks.indexOf(p)) ?? outstanding.find((x) => x.id !== p.id);
    const more = step + 1 < steps.length;
    const move = (n: number) => {
      setStep(n);
      scroll(stepAnchor);
    };
    return (
      <section className="fs-guide">
        <div className="split">
          <small>{position('taskPosition', tasks.indexOf(p) + 1, tasks.length)}</small>
          <button
            className="fs-link"
            onClick={() => {
              changeView('prep');
              scroll(work);
            }}
          >
            {label('list')}
          </button>
        </div>
        <h3>{p.name}</h3>
        <div className="fs-total">{qty(p.missing, p.unit, true)}</div>
        {!explain ? (
          <small>
            {qty(p.available, p.unit, true)} {ready(p)} · {label('estimated')} {qty(p.required, p.unit, true)}
          </small>
        ) : (
          <div className="fs-reason">
            {label('estimated')} · {qty(p.required, p.unit, true)}
            <br />
            {label('stock')} · {qty(p.available, p.unit, true)}
            <br />
            {label('net')} · {qty(p.missing, p.unit, true)}
            {p.unit === 'unit' && p.missing > p.required - p.available + 0.000001 && (
              <small>{label('roundUp')}</small>
            )}
          </div>
        )}
        {p.ingredients?.length ? (
          <div className="detail">{ingredients(p)}</div>
        ) : (
          <small>{label('batch')}</small>
        )}
        {current ? (
          <div ref={stepAnchor} className="fs-step">
            <small>
              {position('stepPosition', step + 1, steps.length)}
              {current.minutes ? ' · ' + current.minutes + ' min' : ''}
            </small>
            <progress max={steps.length} value={step + 1} aria-label={label('instructions')} />
            {photo(current.image_url) && (
              <Image
                alt=""
                unoptimized
                width={86}
                height={86}
                src={current.image_url!}
                referrerPolicy="no-referrer"
              />
            )}
            <div>{current.text}</div>
          </div>
        ) : (
          <small>{label('missingSteps')}</small>
        )}
        {p.notes && <small>{p.notes}</small>}
        <div className="fs-controls">
          {step > 0 && (
            <button aria-label={label('prevStep')} onClick={() => move(step - 1)}>
              <ArrowLeft size={21} />
            </button>
          )}
          <button className="fs-next" disabled={busy} onClick={() => (more ? move(step + 1) : finish(p))}>
            {label(more ? 'nextStep' : checked(p) ? 'undoTask' : next ? 'completeNext' : 'completeTask')}
            {more ? <ArrowRight size={18} /> : <Check size={18} />}
          </button>
        </div>
        <small>{label('simOnly')}</small>
      </section>
    );
  }
  function breakdown(id: number) {
    const p = preps.find((x) => x.id === id);
    if (!p || detail !== p.id) return null;
    return (
      <div className="detail">
        <strong>
          {p.name} · {qty(p.missing, p.unit, true)} {label('todo')}
        </strong>
        <small>
          {label('estimated')} · {qty(p.required, p.unit, true)} · {qty(p.available, p.unit, true)} {ready(p)}
        </small>
        {ingredients(p)}
        {p.missing > 0 && (
          <button disabled={busy} className="fs-link" onClick={() => guide(p)}>
            {label(resumable?.id === p.id ? 'resumePrep' : 'guide')}
          </button>
        )}
        {renderSteps(p)}
      </div>
    );
  }
  function task(v: ServiceNeed, prep: boolean) {
    const key = taskKey(v, prep);
    const name = prep ? v.name : label('reserve') + ' ' + v.name;
    const rawQty = (v1: number) => (v.unit === 'unit' ? num(v1) : qty(v1, v.unit));
    const sub = prep
      ? [qty(v.available, v.unit, true) + ' ' + ready(v), v.minutes ? v.minutes + ' min' : '']
          .filter(Boolean)
          .join(' · ')
      : v.missing || v.incoming
        ? [
            rawQty(v.available) + ' ' + label('stock'),
            v.incoming ? rawQty(v.incoming) + ' ' + label('incoming') : '',
            v.missing ? rawQty(v.missing) + ' ' + label('order').toLocaleLowerCase(locale) : '',
          ]
            .filter(Boolean)
            .join(', ')
        : label('enough');
    const content = (
      <>
        <span>
          <span className="task-title">{name}</span>
          <small>{sub}</small>
        </span>
        <span className="qty">
          {qty(prep ? v.missing : v.direct!, v.unit, prep)}
          {prep && <span className="next" />}
        </span>
      </>
    );
    return (
      <div key={key}>
        <div className="prep-row">
          <label>
            <input
              aria-label={name}
              type="checkbox"
              checked={done.includes(key)}
              onChange={() =>
                setChecks((old) => ({
                  ...old,
                  [index]: done.includes(key) ? done.filter((k) => k !== key) : [...done, key],
                }))
              }
            />
          </label>
          {prep ? (
            <button className="split" onClick={() => guide(v)}>
              {content}
            </button>
          ) : (
            <div className="split">{content}</div>
          )}
        </div>
      </div>
    );
  }
  const jump = (to: View, text: string) => (
    <button
      className="jump"
      onClick={() => {
        changeView(to);
        requestAnimationFrame(() => tabs.current?.scrollIntoView({ block: 'start' }));
      }}
    >
      {text}
      <span aria-hidden>→</span>
    </button>
  );
  async function draft(id: number, rows: ServiceNeed[]) {
    if (busy || saved.includes(id)) return;
    if (confirm !== id) {
      setConfirm(id);
      return;
    }
    lock(true);
    notify('');
    try {
      await createPurchaseOrder(restaurantId, {
        supplier_id: id,
        items: rows.map((s) => ({
          stock_item_id: s.id,
          name: s.name,
          unit: s.unit,
          quantity: take(s),
          price_per_unit: s.cost! / take(s),
        })),
      });
      setDrafts((old) => ({ ...old, [index]: [...saved, id] }));
      setConfirm(0);
    } catch {
      notify('status');
    } finally {
      lock(false);
    }
  }
  function exportText() {
    const lines = [
      plan.venue,
      heading,
      basis,
      '',
      ...dishes.map((d) => d.quantity + ' × ' + d.name + ' ' + (d.variant || '')),
      '',
      label('prep'),
    ];
    for (const p of tasks) {
      lines.push(
        (done.includes(taskKey(p, true)) ? '✓ ' : '○ ') + p.name + ' · ' + qty(p.missing, p.unit, true),
      );
      for (const a of p.ingredients ?? [])
        lines.push('  • ' + a.name + ' · ' + qty(a.amount * p.missing, a.unit));
      p.steps?.forEach((s, i) => lines.push('  ' + (i + 1) + '. ' + s.text));
    }
    for (const s of raw) lines.push(label('reserve') + ' ' + s.name + ' · ' + qty(s.direct!, s.unit));
    lines.push(
      '',
      label('order'),
      ...buy.map((s) => [s.supplier, s.name, qty(take(s), s.unit)].filter(Boolean).join(' · ')),
    );
    if (gaps.length)
      lines.push(label('review'), ...gaps.map((g) => g.name + ' · ' + label(gapLabels[g.code] || 'warn')));
    return lines.join('\n');
  }
  function print() {
    const page = window.open('', '_blank');
    if (!page) {
      notify('error');
      return;
    }
    page.opener = null;
    page.document.title = heading;
    page.document.body.dir = direction;
    page.document.body.style.cssText = 'white-space:pre-wrap;font:15px/1.5 system-ui';
    page.document.body.textContent = exportText();
    page.print();
  }
  async function share(copy = false) {
    try {
      const text = exportText();
      if (!copy && navigator.share) await navigator.share({ title: heading, text });
      else {
        await navigator.clipboard.writeText(text);
        notify('copied');
      }
    } catch (e) {
      if (!(e instanceof Error && e.name === 'AbortError')) notify('error');
    }
  }
  const table = (headers: string[], body: ReactNode) => (
    <table>
      <thead>
        <tr>
          {headers.map((h) => (
            <th key={h} scope="col">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{body}</tbody>
    </table>
  );
  const identity = (
    <>
      <span className="pic">
        {dish && photo(dish.image_url) ? (
          <Image
            alt=""
            width={60}
            height={60}
            unoptimized
            src={dish.image_url!}
            referrerPolicy="no-referrer"
          />
        ) : (
          <Utensils size={24} />
        )}
      </span>
      <span className="name">
        <strong>{dish ? describe(dish) : allLabel}</strong>
        <small>{label(!many ? 'count' : dish ? 'scopeOnly' : 'chooseDish')}</small>
      </span>
    </>
  );
  const delta = dish && dish.quantity >= 50 ? 10 : 1;
  return (
    <div className="foody-service" dir={direction}>
      <article
        dir={direction}
        className={'foody-message' + (chef ? ' fc-shell' : '') + (large ? ' kitchen' : '')}
        aria-busy={busy}
      >
        <div className="question" dir="auto">
          {question}
        </div>
        {chef ? (
          <ChefService
            key={[restaurantId, service.day, service.basis, list.map((d) => d.quantity)].join('/')}
            plan={service}
            restaurantId={restaurantId}
            basis={basis}
            followUp={followUp}
            busy={busy}
            notice={feedback && label(feedback)}
            gaps={gaps.map((p) => p.name + ' · ' + label(gapLabels[p.code] || 'warn'))}
            onScale={async (target, n) => {
              lock(true);
              notify('');
              try {
                const result = await recalculate(
                  list.map((d, i) => (i === target ? { ...d, quantity: n } : d)),
                );
                setDrafts({});
                setConfirm(0);
                onChange(result);
              } catch {
                notify('retryQty');
              } finally {
                lock(false);
              }
            }}
            draftButton={(id, rows) =>
              id &&
              rows.length &&
              !gaps.length &&
              rows.every((s) => (s.cost ?? 0) > 0) &&
              hasPermission('kitchen.manage') ? (
                <button
                  type="button"
                  className="fc-save"
                  disabled={busy || saved.includes(id)}
                  onClick={() => void draft(id, rows)}
                >
                  {label(saved.includes(id) ? 'saved' : confirm === id ? 'confirm' : 'draft')}
                </button>
              ) : null
            }
          />
        ) : (
          <>
            <h2>{heading}</h2>
            <div className="context">{basis}</div>
            {list.length > 0 && (
              <div className="dish" ref={selector}>
                {many ? (
                  <label className="choose-dish">
                    {identity}
                    <ChevronDown size={20} aria-hidden />
                    <select
                      aria-label={label('plates')}
                      value={index}
                      disabled={busy || unresolved}
                      onChange={(e) => void selectDish(Number(e.target.value))}
                    >
                      <option value={-1}>{allLabel}</option>
                      {list.map((d, i) => (
                        <option key={i} value={i}>
                          {describe(d)}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  dish && (
                    <button
                      className="choose-dish"
                      disabled={busy || unresolved}
                      onClick={() => setEdit(true)}
                    >
                      {identity}
                    </button>
                  )
                )}
                {dish &&
                  (edit ? (
                    <form
                      className="name count-edit"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void scale(Number(new FormData(e.currentTarget).get('count')));
                      }}
                    >
                      <input
                        type="number"
                        aria-label={label('count')}
                        name="count"
                        autoFocus
                        required
                        min="1"
                        max="1000000"
                        defaultValue={dish.quantity}
                        onBlur={(e) => void scale(e.currentTarget.valueAsNumber)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') setEdit(false);
                        }}
                      />
                    </form>
                  ) : (
                    <div className={'adjust' + (many ? ' with-edit' : '')}>
                      <button
                        disabled={busy || unresolved || dish.quantity <= 1}
                        aria-label={label('less')}
                        onClick={() => void scale(Math.max(1, dish.quantity - delta))}
                      >
                        −
                      </button>
                      {many && (
                        <button
                          disabled={busy || unresolved}
                          aria-label={label('count')}
                          onClick={() => setEdit(true)}
                        >
                          <Pencil size={16} aria-hidden />
                        </button>
                      )}
                      <button
                        disabled={busy || unresolved || dish.quantity >= 1000000}
                        className="fs-plus"
                        aria-label={label('more')}
                        onClick={() => void scale(Math.min(1000000, dish.quantity + delta))}
                      >
                        +
                      </button>
                    </div>
                  ))}
              </div>
            )}
            {pending && (
              <div role="status" className="fs-reason">
                {label('pendingDish').replace('{n}', String(pending))}
              </div>
            )}
            {many && all && !unresolved && (
              <div className="fs-chips" role="group" aria-label={label('chooseDish')}>
                {list.slice(0, 6).map((d, i) => (
                  <button key={i} disabled={busy} onClick={() => void selectDish(i)}>
                    {d.name}
                    {d.variant ? ' · ' + d.variant : ''} × {num(d.quantity)}
                  </button>
                ))}
              </div>
            )}
            <div ref={tabs} className="switcher" role="group" aria-label={label('plan')}>
              {(['prep', 'recipe', 'buy'] as const).map((v) => (
                <button
                  key={v}
                  aria-pressed={view === v}
                  disabled={!list.length}
                  onClick={() => changeView(v)}
                >
                  {label(v)}
                </button>
              ))}
            </div>
            <div className="fs-anchor" ref={work} />
            {!!list.length && !unresolved && (
              <div
                key={active ? 'guide' : view}
                className="fs-chips fs-questions"
                role="group"
                aria-label={label('quick')}
              >
                {suggestions.map(([action, text]) => (
                  <button
                    disabled={busy}
                    key={action}
                    onClick={() => ask({ action, quantity: quickCount }, action === 'portion' ? text : '')}
                  >
                    {text}
                  </button>
                ))}
              </div>
            )}
            <div role="status">
              {busy ? label('loading') : feedback && label(feedback)}
              {!busy && asked && <small dir="auto">{asked}</small>}
              {!busy && answer && <div className="fs-reason">{answer}</div>}
            </div>
            {undo !== undefined && (
              <div className="split fs-undo">
                <small>
                  {label('marked')} · {tasks.find((p) => p.id === undo)?.name}
                </small>
                <button disabled={busy} className="fs-link" onClick={revert}>
                  {label('undoTask')}
                </button>
              </div>
            )}
            {!list.length && !gaps.length && <p className="notice">{label('nodata')}</p>}
            {!!gaps.length && (
              <details className="notice" open={!list.length || unresolved}>
                <summary>
                  {label('review')} ({gaps.length})
                </summary>
                <ul>
                  {gaps.map((p, i) => (
                    <li key={i}>
                      {p.name} · {label(gapLabels[p.code] || 'warn')} {p.choices?.join(', ')}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {active && guided(active)}
            {view === 'prep' && !active && (
              <>
                <div className="subtitle">
                  <h3>{label('before')}</h3>
                  <span className="progress-label" aria-live="polite">
                    {done.length} {label('of')} {count}
                  </span>
                </div>
                {!count && !!list.length && !gaps.length && <small>{label('empty')}</small>}
                {remaining && count > 0 && !visibleTasks.length && !visibleRaw.length && (
                  <small>{label('allDone')}</small>
                )}
                {stations
                  .filter((station) => visibleTasks.some((p) => p.category === station))
                  .map((station) => (
                    <div key={station || ''}>
                      {station && stations.length > 1 && <div className="caption">{station}</div>}
                      {visibleTasks.filter((p) => p.category === station).map((p) => task(p, true))}
                    </div>
                  ))}
                {visibleRaw.map((p) => task(p, false))}
                {buy.length
                  ? jump('buy', label('shopping') + ' (' + buy.length + ')')
                  : !!list.length && jump('recipe', label(all ? 'plates' : 'view'))}
              </>
            )}
            {view === 'recipe' &&
              all &&
              list.map((d, i) => (
                <button
                  className="plate-row"
                  key={i}
                  disabled={busy || unresolved}
                  onClick={() => void selectDish(i)}
                >
                  {photo(d.image_url) && (
                    <Image
                      alt=""
                      width={42}
                      height={42}
                      unoptimized
                      src={d.image_url!}
                      referrerPolicy="no-referrer"
                    />
                  )}
                  {describe(d)}
                </button>
              ))}
            {view === 'recipe' && dish && (
              <>
                <div className="subtitle">
                  <h3>
                    {dish.name}
                    {dish.variant ? ' · ' + dish.variant : ''}
                  </h3>
                </div>
                {dish.ingredients?.length ? (
                  table(
                    [label('ingredient'), label('recipe'), label('forCount') + ' ' + num(dish.quantity)],
                    dish.ingredients.map((a, i) => (
                      <tr key={i}>
                        <td>
                          {a.prep_id && preps.some((p) => p.id === a.prep_id) ? (
                            <button
                              aria-expanded={detail === a.prep_id}
                              onClick={() => open(detail === a.prep_id ? 0 : a.prep_id!)}
                            >
                              {a.name}
                              <span className="next" />
                            </button>
                          ) : (
                            a.name
                          )}
                        </td>
                        <td>{qty(a.amount, a.unit, !!a.prep_id)}</td>
                        <td>{qty(a.amount * dish.quantity, a.unit, !!a.prep_id)}</td>
                      </tr>
                    )),
                  )
                ) : (
                  <small>{label('recipeMissing')}</small>
                )}
                {breakdown(detail)}
                {!!dish.steps?.length && (
                  <div className="subtitle">
                    <h3>{label('assembly')}</h3>
                  </div>
                )}
                {renderSteps(dish)}
                {jump('prep', label('remaining'))}
              </>
            )}
            {view === 'buy' && (
              <>
                <div className="subtitle">
                  <h3>{label('order')}</h3>
                </div>
                {!buy.length && !!list.length && !gaps.length && !answer && <small>{label('enough')}</small>}
                {groups.map((group) => {
                  const rows = buy.filter((v) => (v.supplier_id || v.supplier) === group),
                    first = rows[0];
                  const priced = rows.every((s) => s.cost && s.cost > 0);
                  return (
                    <section key={group ?? 0}>
                      <div className="caption">
                        {first.supplier || label('supplier')}
                        {first.slot
                          ? ' · ' +
                            (first.slot.order_by
                              ? first.slot.order_by + ' → ' + first.slot.window
                              : label('noTime'))
                          : ''}
                      </div>
                      {table(
                        [label('ingredient'), label('state'), label('short')],
                        rows.map((s) => (
                          <tr key={s.id}>
                            <td>{s.name}</td>
                            <td>
                              {qty(s.available, s.unit)}
                              {!!s.incoming && (
                                <small>
                                  + {qty(s.incoming, s.unit)} {label('incoming')}
                                </small>
                              )}
                            </td>
                            <td>
                              {qty(s.missing, s.unit)}
                              {!!s.packs && (
                                <small>
                                  {s.packs} × {qty(s.pack_size!, s.unit)}
                                </small>
                              )}
                            </td>
                          </tr>
                        )),
                      )}
                      <small>
                        {priced
                          ? label('cost') + ' · ' + money(rows.reduce((sum, s) => sum + s.cost!, 0))
                          : label('fees')}
                      </small>
                      {typeof group === 'number' &&
                        priced &&
                        hasPermission('kitchen.manage') &&
                        !gaps.length && (
                          <div className="serv-actions">
                            <button
                              disabled={busy || saved.includes(group)}
                              onClick={() => void draft(group, rows)}
                            >
                              {label(
                                saved.includes(group) ? 'saved' : confirm === group ? 'confirm' : 'draft',
                              )}
                            </button>
                          </div>
                        )}
                    </section>
                  );
                })}
                {stock.some((s) => !s.missing) && (
                  <details className="notice">
                    <summary>{label('enough')}</summary>
                    {stock
                      .filter((s) => !s.missing)
                      .map((s) => (
                        <div key={s.id}>
                          {s.name} · {qty(s.available, s.unit)}
                        </div>
                      ))}
                  </details>
                )}
                {jump('prep', label('back'))}
              </>
            )}
          </>
        )}
      </article>
      <div className="tools">
        <button aria-pressed={large} onClick={() => enlarge(!large)}>
          {large && <Check size={15} />}
          {label('mode')}
        </button>
        <button aria-label={label('print')} onClick={print}>
          <Printer size={18} />
        </button>
        <button aria-label={label('copy')} onClick={() => void share(true)}>
          <Copy size={18} />
        </button>
        <button aria-label={label('share')} onClick={() => void share()}>
          <Share2 size={18} />
        </button>
      </div>
    </div>
  );
}
