'use client';

import Image from 'next/image';
import { useEffect, useState, useRef, useImperativeHandle, type Ref, type ReactNode } from 'react';
import { Check, Minus, ArrowRight, ChevronDown, Utensils } from 'lucide-react';
import {
  serviceProgress,
  type ServicePlan,
  type ServiceNeed,
  type ServiceDelivery,
  type ServiceEdit,
  type ServiceProgress,
  type ServiceReceipt,
  type ServiceIssue,
  type ServiceDish,
  type ServiceRecipe,
} from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { serviceFormat, servicePrompt, chefPrompt, plateKeys, validReceipt } from '../../lib/service-plan';
import type { PlanFollowUp } from './ServicePlan';
import './chef.css';

type Props = {
  restaurantId: number;
  plan: ServicePlan;
  basis: string;
  busy: boolean;
  notice: string;
  gaps: string[];
  followUp?: Ref<PlanFollowUp>;
  onScale: (index: number, n: number) => Promise<void>;
  draftButton: (id: number | undefined, rows: ServiceNeed[]) => ReactNode;
};
const reasons: ServiceIssue[] = ['ok', 'quantity', 'damage', 'wrong'];
function Thumb({ src }: { src?: string }) {
  const [broken, fail] = useState(false);
  return !broken && src && /^https?:\/\//i.test(src) ? (
    <Image
      unoptimized
      src={src}
      alt=""
      className="fc-img"
      width={52}
      height={52}
      onError={() => fail(true)}
    />
  ) : (
    <Utensils aria-hidden className="fc-img" />
  );
}
function Mark({ on, partial, warn }: { on?: boolean; partial?: boolean; warn?: boolean }) {
  return (
    <span aria-hidden className={'fc-mark ' + (warn ? 'fc-warn' : on ? 'fc-on' : partial ? 'fc-part' : '')}>
      {warn ? '!' : on ? <Check /> : partial ? <Minus /> : null}
    </span>
  );
}
function groups<T extends { supplier_id?: number; supplier?: string }>(rows: T[]) {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const key = String(row.supplier_id || row.supplier || '');
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(row);
  }
  return Array.from(map.values());
}
function ReceiptEditor({
  line,
  receipt,
  label,
  price,
  save,
  disabled,
  stale,
}: {
  line: ServiceDelivery;
  receipt?: ServiceReceipt;
  label: (k: string) => string;
  price: string;
  save: (edit: ServiceEdit) => void;
  disabled: boolean;
  stale: boolean;
}) {
  const [quantity, setQty] = useState(String(receipt?.quantity ?? line.expected));
  const [issue, setIssue] = useState<ServiceIssue>(receipt?.issue ?? 'ok');
  const n = Number(quantity.replace(',', '.'));
  const count = ['unit', 'units', 'box', 'bag', 'pack', 'dose'].includes(line.unit);
  const valid = !stale && validReceipt(quantity, line.unit, line.expected, issue);
  return (
    <div className="fc-detail fc-editor">
      <h3>
        {label('scheduled')} · {line.expected} {line.unit === 'unit' ? label('pieces') : line.unit} · {price}
      </h3>
      <label className="fc-align">
        {label('receivedQty')} · {line.unit === 'unit' || line.unit === 'units' ? label('pieces') : line.unit}
        <span>
          <input
            inputMode={count ? 'numeric' : 'decimal'}
            maxLength={12}
            value={quantity}
            onChange={(e) => {
              const value = e.target.value;
              setQty(value);
              if (issue === 'ok' || issue === 'quantity')
                setIssue(Number(value.replace(',', '.')) === line.expected ? 'ok' : 'quantity');
            }}
          />
        </span>
      </label>
      <div className="fc-choices">
        {reasons.map((r) => (
          <button
            key={r}
            type="button"
            aria-pressed={issue === r}
            onClick={() => {
              setIssue(r);
              if (r === 'ok') setQty(String(line.expected));
            }}
          >
            {label(r)}
          </button>
        ))}
      </div>
      {!valid && (
        <div className="fc-error" role="alert">
          {label(stale ? 'refreshService' : 'invalidReceived')}
        </div>
      )}
      <button
        type="button"
        className="fc-save"
        disabled={disabled || !valid}
        onClick={() => save({ line: line.key, issue, quantity: n })}
      >
        {label(issue === 'ok' ? 'confirmDelivery' : 'saveIssue')}
      </button>
    </div>
  );
}

// A checklist is shared only for a restaurant service, never for a what-if calculation.
function useProgress(restaurantId: number, day: string) {
  const [data, set] = useState<ServiceProgress>({
    day,
    editable: !day,
    revision: day ? -1 : 0,
    done: {},
    deliveries: [],
    receipts: {},
  });
  const [error, report] = useState('');
  const [writing, busy] = useState(false);
  const writingNow = useRef(false);
  const sequence = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!day) return;
    let visible = true,
      disposed = false;
    const read = async () => {
      if (writingNow.current || !visible || document.hidden) return;
      const ticket = ++sequence.current;
      try {
        const saved = await serviceProgress(restaurantId, day);
        if (!disposed && ticket === sequence.current) {
          set(saved);
          report((v) => (v === 'offlineService' ? '' : v));
        }
      } catch {
        if (!disposed && ticket === sequence.current) report('offlineService');
      }
    };
    const observer = new IntersectionObserver((entries) => {
      visible = entries[0].isIntersecting;
      if (visible) void read();
    });
    if (root.current) observer.observe(root.current);
    const tick = setInterval(read, 5000);
    document.addEventListener('visibilitychange', read);
    return () => {
      disposed = true;
      clearInterval(tick);
      observer.disconnect();
      document.removeEventListener('visibilitychange', read);
    };
  }, [restaurantId, day]);
  async function apply(edit: ServiceEdit) {
    if (!data.editable || writingNow.current) return false;
    if (!day) {
      if (!('keys' in edit)) return false;
      const done = { ...data.done };
      for (const key of edit.keys) done[key] = edit.checked;
      set({ ...data, done });
      return true;
    }
    writingNow.current = true;
    busy(true);
    sequence.current++;
    try {
      set(await serviceProgress(restaurantId, day, { ...edit, revision: data.revision }));
      report('');
      return true;
    } catch {
      try {
        set(await serviceProgress(restaurantId, day));
        report('refreshService');
      } catch {
        report('offlineService');
      }
      return false;
    } finally {
      writingNow.current = false;
      busy(false);
    }
  }
  return { data, error, writing, apply, root };
}

/** Interactive service checklist rendered in the original assistant turn. */
export default function ChefService({
  restaurantId,
  plan,
  basis,
  followUp,
  busy,
  notice,
  gaps,
  onScale,
  draftButton,
}: Props) {
  const { t, locale } = useI18n();
  const l = (k: string) => t('plan_' + k);
  const { qty, num, heading } = serviceFormat(locale, l, plan.day);
  const money = (n: number) =>
    new Intl.NumberFormat(locale, { style: 'currency', currency: plan.currency || 'ILS' }).format(n);
  const dishes = plan.dishes!,
    stock = plan.stock ?? [];
  const day = ['service', 'forecast'].includes(plan.basis) ? plan.day || '' : '';
  const { data, apply, error, writing, root } = useProgress(restaurantId, day);
  const locked = busy || writing || !data.editable || error === 'offlineService';
  const [tab, receiving] = useState(false);
  const [open, expand] = useState(0);
  const [editor, setEditor] = useState<{ key: string; revision: number; proposal?: ServiceReceipt }>();
  const editing = editor?.key;
  function edit(key: string, proposal?: ServiceReceipt) {
    setEditor(key ? { key, revision: data.revision, proposal } : undefined);
  }
  const [pending, choose] = useState<number>();
  const [onlyLeft, filter] = useState(false);
  const [sim, simulate] = useState(false);
  const [question, ask] = useState('');
  const lines = data.deliveries ?? [];
  const receipt = (g: ServiceDelivery): ServiceReceipt | undefined =>
    g.posted && g.received != null && (!data.receipts[g.key] || data.receipts[g.key].issue === 'ok')
      ? { quantity: g.received, issue: g.received === g.expected ? 'ok' : 'quantity' }
      : data.receipts[g.key];
  const issues = lines.filter((g) => receipt(g) && receipt(g)?.issue !== 'ok');
  const checked = (d: ServiceDish) => d.work!.filter((w) => data.done[w.key]).length;
  const ready = (d: ServiceDish) => checked(d) === d.work!.length;
  const count = dishes.filter(ready).length;
  const uses = new Map<string, number>();
  const preps = new Map(plan.preparations?.map((p) => [p.id, p]));
  const stockByDish = dishes.map((d) => {
    const ids = new Set(d.ingredients?.map((i) => i.stock_id).filter(Boolean));
    for (const w of d.work!) {
      uses.set(w.key, (uses.get(w.key) || 0) + 1);
      if (w.prep_id)
        for (const i of preps.get(w.prep_id)?.ingredients ?? []) if (i.stock_id) ids.add(i.stock_id);
    }
    return ids;
  });
  const prepared = new Set<number>();
  dishes.forEach((d) => {
    for (const w of d.work!)
      if (data.done[w.key] && d.work!.every((other) => other.prep_id !== w.prep_id || data.done[other.key])) {
        const r = w.prep_id ? preps.get(w.prep_id) : d;
        for (const ing of r?.ingredients ?? []) if (ing.stock_id) prepared.add(ing.stock_id);
      }
  });
  const summary = (n: number, total: number) => num(n) + ' ' + l('of') + ' ' + num(total);
  function reveal(index = -1) {
    requestAnimationFrame(() =>
      (root.current?.querySelector('[data-plate="' + index + '"]') ?? root.current)?.scrollIntoView({
        block: 'start',
        behavior: 'smooth',
      }),
    );
  }
  function switchTo(incoming: boolean) {
    receiving(incoming);
    edit('');
    choose(undefined);
    simulate(false);
    filter(false);
  }
  function show(i: number) {
    switchTo(false);
    expand(i);
    reveal(i);
  }
  useImperativeHandle(followUp, () => ({
    submit(text) {
      if (busy || writing) return 'busy';
      const intent = chefPrompt(text, dishes, lines);
      if (intent) {
        ask(text);
        if (intent.action === 'finish') {
          const i = intent.index;
          const dish = dishes[i];
          show(i);
          if (!locked && !ready(dish)) void toggle(dish, plateKeys(dishes, i, data.done), true, i);
        } else {
          switchTo(true);
          if (intent.action === 'shortage' && !locked && !data.receipts[intent.line.key]) {
            edit(intent.line.key, { quantity: intent.quantity, issue: 'quantity' });
            requestAnimationFrame(() =>
              root.current?.querySelector('.fc-editor')?.scrollIntoView({ block: 'center' }),
            );
          } else reveal();
        }
        return true;
      }
      const cmd = servicePrompt(text, dishes);
      if (!cmd) return false;
      const target = cmd.target ?? (dishes.length === 1 ? 0 : open);
      ask(text);
      switchTo(cmd.action === 'buy' || cmd.action === 'budget');
      if (cmd.action === 'portion' && cmd.quantity) {
        if (target < 0) choose(cmd.quantity);
        else if (dishes[target].quantity !== cmd.quantity) void onScale(target, cmd.quantity);
      } else if (cmd.action === 'remaining') {
        filter(true);
        expand(-1);
      } else if (['start', 'resume'].includes(cmd.action)) {
        show(dishes.findIndex((d) => !ready(d)));
        return true;
      } else if (['select', 'recipe', 'explain'].includes(cmd.action)) {
        show(Math.max(0, target));
        return true;
      } else if (cmd.action === 'all' || cmd.action === 'list') expand(-1);
      reveal();
      return true;
    },
  }));
  function ingredients(recipe: ServiceRecipe, n: number) {
    return (
      <>
        {recipe.ingredients?.map((x, i) => (
          <div className="fc-ing" key={i}>
            <span>{x.name}</span>
            <strong>{qty(n * x.amount, x.unit, !!x.prep_id)}</strong>
          </div>
        ))}
        {recipe.notes && <span className="fc-sub">{recipe.notes}</span>}
      </>
    );
  }
  async function toggle(d: ServiceDish, keys: string[], on: boolean, i: number) {
    if (
      (await apply({ keys, checked: on })) &&
      on &&
      i === open &&
      d.work!.every((w) => data.done[w.key] || keys.includes(w.key))
    )
      expand(-1);
  }
  function plate(d: ServiceDish, i: number) {
    const finished = ready(d),
      n = checked(d),
      work = d.work!,
      name = d.name + (d.variant ? ' · ' + d.variant : '');
    const alert = issues.filter((g) => g.stock_id && stockByDish[i].has(g.stock_id));
    if (onlyLeft && finished) return null;
    return (
      <section className="fc-entry" data-plate={i} key={i}>
        <div className={'fc-row ' + (finished ? 'fc-finished' : '')}>
          <button
            type="button"
            className="fc-box"
            role="checkbox"
            aria-label={l('checkSteps') + ' · ' + name}
            aria-checked={finished || (n ? 'mixed' : false)}
            disabled={locked}
            onClick={() => void toggle(d, plateKeys(dishes, i, data.done), !finished, i)}
          >
            <Mark on={finished} partial={n > 0} />
          </button>
          <button
            type="button"
            className="fc-item"
            aria-expanded={i === open}
            onClick={() => {
              if (pending) {
                void onScale(i, pending);
                choose(undefined);
              }
              simulate(false);
              expand(i === open ? -1 : i);
            }}
          >
            <Thumb src={d.image_url} />
            <span className="fc-title">
              <span className="fc-label">
                {num(d.quantity)} × {name}
              </span>
              <span className="fc-sub">
                {finished
                  ? l('marked')
                  : summary(n, work.length) + ' ' + l(work.length === 1 ? 'stepCount' : 'stepsCount')}
              </span>
              {!!alert.length && (
                <span className="fc-sub fc-warn">
                  {l('issue')} · {alert.map((g) => g.name).join(', ')}
                </span>
              )}
            </span>
            <ChevronDown className="fc-z" />
          </button>
        </div>
        {i === open && (
          <div className="fc-detail">
            <h3>
              {l('recipeCard')} · {qty(d.quantity, 'unit', true)}
            </h3>
            {ingredients(d, d.quantity)}
            <div className="fc-rule" />
            <h3>{l('before')}</h3>
            {work.map((w, j) => {
              const checked = !!data.done[w.key],
                p = w.prep_id ? preps.get(w.prep_id) : undefined;
              const step = w.step ? (p ?? d).steps?.[w.step - 1] : null;
              const common = uses.get(w.key)!;
              const first = p && work[j - 1]?.prep_id !== w.prep_id;
              return (
                <div key={w.key}>
                  {first && (
                    <>
                      <strong className="fc-sub">
                        {p.name} · {qty(p.missing, p.unit, true)} {l('todo')}
                      </strong>
                      {p.available > 0 && (
                        <span className="fc-sub">
                          {qty(p.available, p.unit, true)} {l('ready')}
                        </span>
                      )}
                      {common > 1 && (
                        <span className="fc-sub">{l('sharedPrep').replace('{n}', String(common))}</span>
                      )}
                      {ingredients(p, p.missing)}
                    </>
                  )}
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    className={'fc-step ' + (checked ? 'fc-finished' : '')}
                    disabled={locked}
                    onClick={() => void toggle(d, [w.key], !checked, i)}
                  >
                    <Mark on={checked} />
                    <span>
                      <span className="fc-label">{step?.text || p?.name || l('checkReady')}</span>
                      {!!step?.minutes && <span className="fc-sub">{step.minutes} min</span>}
                    </span>
                    {step?.image_url && <Thumb src={step.image_url} />}
                  </button>
                </div>
              );
            })}
            {sim ? (
              <form
                className="fc-editor"
                onSubmit={(e) => {
                  e.preventDefault();
                  const n = Number(new FormData(e.currentTarget).get('n'));
                  if (Number.isInteger(n) && n > 0 && n <= 1e6 && n !== d.quantity) void onScale(i, n);
                  simulate(false);
                }}
              >
                <label className="fc-align">
                  {l('count')}
                  <input
                    name="n"
                    required
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={1000000}
                    defaultValue={d.quantity}
                  />
                </label>
                <button type="submit" disabled={busy} className="fc-save">
                  {l('simulation')}
                </button>
              </form>
            ) : (
              <button className="fc-link" type="button" disabled={busy} onClick={() => simulate(true)}>
                {l('simulate')}
              </button>
            )}
          </div>
        )}
      </section>
    );
  }

  async function save(change: ServiceEdit) {
    if (await apply(change)) edit('');
  }
  function delivery(g: ServiceDelivery) {
    const r = receipt(g),
      ok = r?.issue === 'ok',
      warn = !!r && !ok;
    const flip = () => edit(editing === g.key ? '' : g.key);
    const amount = qty(g.expected, g.unit);
    return (
      <div className="fc-entry fc-purchase" key={g.key}>
        <div className="fc-row">
          <button
            type="button"
            className="fc-box"
            role={warn ? 'button' : 'checkbox'}
            aria-label={(warn ? l('issue') : l('confirmDelivery')) + ' · ' + g.name}
            aria-checked={warn ? undefined : ok}
            disabled={locked || g.posted}
            onClick={() =>
              warn
                ? flip()
                : void save(
                    ok ? { line: g.key, issue: 'clear' } : { line: g.key, issue: 'ok', quantity: g.expected },
                  )
            }
          >
            <Mark on={ok} warn={warn} />
          </button>
          <button
            type="button"
            className="fc-item"
            aria-expanded={editing === g.key}
            disabled={g.posted}
            onClick={flip}
          >
            <Thumb src={g.image_url} />
            <span className="fc-title">
              {g.name}
              <span className={'fc-sub ' + (warn ? 'fc-warn' : ok ? 'fc-success' : '')}>
                {warn
                  ? l(r.issue) + ' · ' + qty(r.quantity, g.unit) + ' ' + l('of') + ' ' + amount
                  : (g.posted ? l('posted') : ok ? l('receivedGood') : l('scheduled')) + ' · ' + amount}
              </span>
              {!r && !g.posted && g.stock_id && prepared.has(g.stock_id) && (
                <span className="fc-sub">{l('checkDelivery')}</span>
              )}
            </span>
            <span className="fc-cost">{money(g.expected * g.price)}</span>
            {!g.posted && <ChevronDown className="fc-z" />}
          </button>
        </div>
        {editing === g.key && !g.posted && (
          <ReceiptEditor
            key={g.key}
            stale={editor?.revision !== data.revision}
            line={g}
            receipt={editor?.proposal ?? r}
            label={l}
            price={money(g.price) + ' / ' + qty(1, g.unit)}
            save={save}
            disabled={locked}
          />
        )}
      </div>
    );
  }
  const total = (rows: ServiceDelivery[]) => money(rows.reduce((v, g) => v + g.price * g.expected, 0));
  const shortage = stock.filter((g) => g.missing > 0);
  return (
    <div className="fc-pane" ref={root}>
      <h2>{heading}</h2>
      <div className="fc-meta">
        {basis} ·{' '}
        {qty(
          dishes.reduce((s, d) => s + d.quantity, 0),
          'unit',
          true,
        )}
      </div>
      <div className="fc-tabs" role="group" aria-label={l('plan')}>
        <button type="button" aria-pressed={!tab} onClick={() => switchTo(false)}>
          {l('toPrepare')}
        </button>
        <button type="button" aria-pressed={tab} onClick={() => switchTo(true)}>
          {l('receiving')}
          {!!issues.length && (
            <span className="fc-flag">
              {' '}
              · {issues.length} {issues.length === 1 ? l('issue').toLocaleLowerCase(locale) : l('issues')}
            </span>
          )}
        </button>
      </div>
      {question && (
        <div className="fc-meta" dir="auto">
          {question}
        </div>
      )}
      {(error || notice) && (
        <div role="alert" className="fc-error">
          {error ? l(error) : notice}
        </div>
      )}
      {(busy || (data.revision < 0 && !error)) && <div role="status">{l('loading')}</div>}
      {data.revision >= 0 && !data.editable && !error && <div className="fc-meta">{l('readOnly')}</div>}
      {!day && <div className="fc-meta">{l('simOnly')}</div>}
      {gaps.map((v, i) => (
        <div className="fc-sub fc-warn" key={i}>
          {v}
        </div>
      ))}
      {tab ? (
        <>
          {lines.length ? (
            <>
              <div className="fc-info" role="status">
                <span>
                  {summary(lines.filter((g) => receipt(g)?.issue === 'ok').length, lines.length)}{' '}
                  {l('conforming')}
                </span>
                <span>
                  {l('scheduled')} · {total(lines)}
                </span>
              </div>
              <div className="fc-meta">{l('receiptHint')}</div>
              {groups(lines).map((rows) => (
                <section key={rows[0].supplier_id}>
                  <div className="fc-supplier">
                    <h3>{rows[0].supplier}</h3>
                    <span>{total(rows)}</span>
                  </div>
                  {rows.map(delivery)}
                </section>
              ))}
            </>
          ) : (
            day && data.revision >= 0 && !error && <div className="fc-notes">{l('receivingNone')}</div>
          )}
          {!!stock.length && (
            <>
              <div className="fc-rule" />
              <h3>{l('needs')}</h3>
              <div className="fc-meta">{l('needsHint')}</div>
              <div className="fc-meta">
                {!shortage.length && !gaps.length
                  ? l('nothingToBuy')
                  : !gaps.length && shortage.every((s) => s.cost)
                    ? l('budget') + ' · ' + money(shortage.reduce((n, s) => n + s.cost!, 0))
                    : l('noEstimate')}
              </div>
              {groups(stock).map((rows, i) => (
                <section key={i}>
                  <div className="fc-supplier">
                    <h3>{rows[0].supplier || l('supplier')}</h3>
                  </div>
                  {rows.map((s) => (
                    <div className="fc-entry fc-purchase" key={s.id}>
                      <div className="fc-item">
                        <Thumb src={s.image_url} />
                        <span className="fc-title">
                          {s.name}
                          <span className="fc-sub">
                            {qty(s.required, s.unit)} · {qty(s.available, s.unit)} {l('stock')}
                            {!!s.incoming && ' · ' + qty(s.incoming, s.unit) + ' ' + l('incoming')}
                          </span>
                          {s.missing > 0 && (
                            <span className="fc-sub fc-warn">
                              {l('short')} · {qty(s.missing, s.unit)}
                              {s.cost ? ' · ' + money(s.cost) : ''}
                            </span>
                          )}
                        </span>
                        <span className="fc-cost">{s.unit_cost ? money(s.unit_cost * s.required) : '—'}</span>
                      </div>
                    </div>
                  ))}
                  {draftButton(
                    rows[0].supplier_id,
                    rows.filter((s) => s.missing > 0),
                  )}
                </section>
              ))}
            </>
          )}
        </>
      ) : (
        <>
          <div className="fc-info" role="status">
            <span>
              {summary(count, dishes.length)} {l('dishesReady')}
            </span>
            <span className="fc-bar" aria-hidden>
              <span style={{ width: (count * 100) / dishes.length + '%' }} />
            </span>
          </div>
          {pending && <div className="fc-notes">{l('pendingDish').replace('{n}', String(pending))}</div>}
          {onlyLeft && (
            <button type="button" className="fc-link" onClick={() => filter(false)}>
              {l('showEverything')}
            </button>
          )}
          {dishes.map(plate)}
        </>
      )}
      <div className="fc-foot">
        <button
          type="button"
          onClick={() => {
            switchTo(!tab);
            reveal();
          }}
        >
          {l(tab ? 'resumePlan' : 'seeReceipts')}
          <ArrowRight />
        </button>
      </div>
    </div>
  );
}
