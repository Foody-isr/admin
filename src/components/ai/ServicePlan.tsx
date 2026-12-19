'use client';

import Image from 'next/image';
import { useRef, useState, type ReactNode } from 'react';
import { Check, Copy, Printer, Utensils, Share2 } from 'lucide-react';
import {
  createPurchaseOrder,
  previewService,
  type ServicePlan,
  type ServiceRecipe,
  type ServiceNeed,
} from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { usePermissions } from '@/lib/permissions-context';
import { serviceFormat, purchaseQuantity as take } from '../../lib/service-plan';
import './service.css';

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

/** A single service snapshot. Quantity changes replace the entire snapshot atomically. */
export default function ServiceResponse({
  restaurantId,
  question,
  plan,
  onChange,
}: {
  restaurantId: number;
  question: string;
  plan: ServicePlan;
  onChange: (plan: ServicePlan) => void;
}) {
  const { t, locale, direction } = useI18n();
  const { hasPermission } = usePermissions();
  const label = (key: string) => t('plan_' + key);
  const [view, setView] = useState<View>('prep');
  const [index, setIndex] = useState(0);
  const [detail, open] = useState(0);
  const [done, check] = useState<string[]>([]);
  const [large, enlarge] = useState(false);
  const [edit, setEdit] = useState(false);
  const [busy, lock] = useState(false);
  const [feedback, notify] = useState('');
  const [saved, remember] = useState<number[]>([]);
  const [confirm, setConfirm] = useState(0);
  const dishes = plan.dishes ?? [],
    dish = dishes[index];
  const preps = plan.preparations ?? [],
    stock = plan.stock ?? [],
    gaps = plan.problems ?? [];
  const tabs = useRef<HTMLDivElement>(null);
  const unresolved = gaps.some((p) => p.code === 'unknown' || p.code === 'variant');
  const tasks = preps.filter((p) => p.missing > 0),
    raw = stock.filter((s) => s.direct);
  const count = tasks.length + raw.length;
  const buy = stock.filter((s) => s.missing > 0);
  const groups = Array.from(new Set(buy.map((s) => s.supplier_id || s.supplier)));
  const stations = Array.from(new Set(tasks.map((p) => p.category)));
  const { num, qty, heading } = serviceFormat(locale, label, plan.day);
  const money = (v: number) =>
    new Intl.NumberFormat(locale, { style: 'currency', currency: plan.currency || 'ILS' }).format(v);
  const basis =
    plan.basis === 'forecast'
      ? label('forecast').replace('{n}', String(plan.days ?? 0))
      : plan.basis === 'service'
        ? label('booked') + ' · ' + (plan.orders ?? 0)
        : plan.basis === 'combined'
          ? label('combined')
          : label('simulation');
  function changeView(v: View) {
    setView(v);
    open(0);
    setConfirm(0);
    notify('');
  }
  async function scale(n: number) {
    setEdit(false);
    if (busy || !Number.isSafeInteger(n) || n < 1 || n > 1000000 || dish.quantity === n) return;
    lock(true);
    notify('');
    try {
      const next = await previewService(restaurantId, undefined, {
        ...plan,
        dishes: dishes.map((d, i) => (i === index ? { ...d, quantity: n } : d)),
      });
      const edited = next.plan?.dishes?.[index];
      if (
        !edited ||
        !next.plan ||
        next.status !== 'ok' ||
        next.plan.dishes?.length !== dishes.length ||
        edited.item_id !== dish.item_id ||
        edited.quantity !== n
      )
        throw Error();
      onChange(next.plan);
      check([]);
      setConfirm(0);
    } catch {
      notify('retryQty');
    } finally {
      lock(false);
    }
  }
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
  function breakdown(id: number) {
    const p = preps.find((x) => x.id === id);
    if (!p || detail !== p.id) return null;
    return (
      <div className="detail">
        <strong>
          {p.name} · {qty(p.missing, p.unit, true)} {label('todo')}
        </strong>
        <small>
          {label('estimated')} · {qty(p.required, p.unit, true)} · {qty(p.available, p.unit, true)}{' '}
          {label('ready')}
        </small>
        {p.ingredients?.map((a, i) => (
          <div className="split" key={i}>
            <span>{a.name}</span>
            <span className="qty">{qty(a.amount * p.missing, a.unit, !!a.prep_id)}</span>
          </div>
        ))}
        {renderSteps(p)}
      </div>
    );
  }
  function task(v: ServiceNeed, prep: boolean) {
    const key = taskKey(v, prep);
    const name = prep ? v.name : label('reserve') + ' ' + v.name;
    const rawQty = (v1: number) => (v.unit === 'unit' ? num(v1) : qty(v1, v.unit));
    const ready =
      locale === 'fr' && v.unit === 'unit'
        ? v.available > 1
          ? 'déjà prêtes'
          : 'déjà prête'
        : label('ready');
    const sub = prep
      ? [qty(v.available, v.unit, true) + ' ' + ready, v.minutes ? v.minutes + ' min' : '']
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
                check((state) => (state.includes(key) ? state.filter((k) => k !== key) : [...state, key]))
              }
            />
          </label>
          {prep ? (
            <button
              className="split"
              aria-expanded={detail === v.id}
              onClick={() => open(detail === v.id ? 0 : v.id)}
            >
              {content}
            </button>
          ) : (
            <div className="split">{content}</div>
          )}
        </div>
        {prep && breakdown(v.id)}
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
      remember((list) => [...list, id]);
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
  const delta = dish?.quantity >= 50 ? 10 : 1;
  return (
    <div className="foody-service" dir={direction}>
      <article dir={direction} className={'foody-message' + (large ? ' kitchen' : '')} aria-busy={busy}>
        <header>
          <svg viewBox="0 0 28 26" width="24" height="23" aria-hidden>
            <path
              fill="currentColor"
              d="M1 15V8a7 7 0 017-7h20l-3.5 6H10a3 3 0 00-3 3v2Zm22-6v7a7 7 0 01-7 7H1l3.5-6H14a3 3 0 003-3v-2Z"
            />
          </svg>
          <span className="wordmark">
            foody <b>AI</b>
          </span>
          <span className="store">{plan.venue}</span>
        </header>
        <div className="question" dir="auto">
          {question}
        </div>
        <h2>{heading}</h2>
        <div className="context">{basis}</div>
        {dish && (
          <div className="dish">
            <div className="pic">
              {photo(dish.image_url) ? (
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
            </div>
            <div className="name">
              {edit ? (
                <form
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
                <button disabled={busy || unresolved} onClick={() => setEdit(true)}>
                  <span>{num(dish.quantity)}</span> × {dish.name}
                  {dish.variant ? ' · ' + dish.variant : ''}
                </button>
              )}
              {dishes.length > 1 ? (
                <select
                  aria-label={label('plates')}
                  value={index}
                  disabled={busy}
                  onChange={(e) => {
                    setIndex(Number(e.target.value));
                    open(0);
                    setConfirm(0);
                  }}
                >
                  {dishes.map((d, i) => (
                    <option key={i} value={i}>
                      {i === index
                        ? label('plates') + ' (' + dishes.length + ')'
                        : d.quantity + ' × ' + d.name + (d.variant ? ' · ' + d.variant : '')}
                    </option>
                  ))}
                </select>
              ) : (
                <small>{label('count')}</small>
              )}
            </div>
            <div className="adjust">
              <button
                disabled={busy || unresolved || dish.quantity <= 1}
                aria-label={label('less')}
                onClick={() => void scale(Math.max(1, dish.quantity - delta))}
              >
                −
              </button>
              <button
                disabled={busy || unresolved || dish.quantity >= 1000000}
                className="fs-plus"
                aria-label={label('more')}
                onClick={() => void scale(dish.quantity + delta)}
              >
                +
              </button>
            </div>
          </div>
        )}
        <div ref={tabs} className="switcher" role="group" aria-label={label('plan')}>
          {(['prep', 'recipe', 'buy'] as const).map((v) => (
            <button key={v} aria-pressed={view === v} disabled={!dish} onClick={() => changeView(v)}>
              {label(v)}
            </button>
          ))}
        </div>
        <div role="status">{busy ? label('loading') : feedback && label(feedback)}</div>
        {!dish && !gaps.length && <p className="notice">{label('nodata')}</p>}
        {!!gaps.length && (
          <details className="notice" open={!dish || unresolved}>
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
        {view === 'prep' && (
          <>
            <div className="subtitle">
              <h3>{label('before')}</h3>
              <span className="progress-label" aria-live="polite">
                {done.length} {label('of')} {count}
              </span>
            </div>
            {!count && !!dish && !gaps.length && <small>{label('empty')}</small>}
            {stations.map((station) => (
              <div key={station || ''}>
                {station && stations.length > 1 && <div className="caption">{station}</div>}
                {tasks.filter((p) => p.category === station).map((p) => task(p, true))}
              </div>
            ))}
            {raw.map((p) => task(p, false))}
            {buy.length
              ? jump('buy', label('shopping') + ' (' + buy.length + ')')
              : dish && jump('recipe', label('view'))}
          </>
        )}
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
            {!buy.length && !!dish && !gaps.length && <small>{label('enough')}</small>}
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
                  {typeof group === 'number' && priced && hasPermission('kitchen.manage') && !gaps.length && (
                    <div className="serv-actions">
                      <button
                        disabled={busy || saved.includes(group)}
                        onClick={() => void draft(group, rows)}
                      >
                        {label(saved.includes(group) ? 'saved' : confirm === group ? 'confirm' : 'draft')}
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
