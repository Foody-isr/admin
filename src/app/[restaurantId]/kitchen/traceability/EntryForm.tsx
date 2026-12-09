'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ds';
import { useI18n } from '@/lib/i18n';
import {
  getTraceRecipe,
  listFoodLots,
  listPrepItems,
  listRecipeItems,
  listStockItems,
  listSuppliers,
  recordFoodLot,
  type FoodLot,
  type FoodLotEntry,
  type FoodLotKind,
  type KitchenTraceMovement,
  type TraceComponent,
  type TraceRecipe,
} from '@/lib/api';
import {
  control,
  Field,
  quantityLabel,
  siteMinute,
  traceError,
} from './fields';

interface Item {
  id: number;
  name: string;
  unit?: string;
  supplier?: string;
}
interface Row {
  key: number;
  lot: string;
  amount: string;
  component?: TraceComponent;
}
export type LinkedOperation = Pick<
  KitchenTraceMovement,
  'id' | 'kind' | 'product_id' | 'quantity' | 'occurred_at' | 'supplier'
> & { reportDay?: string };

function amount(value: number) {
  return String(Number(value.toFixed(6)));
}

/** Records observed quantities without preselecting a supplier lot or a check outcome. */
export default function EntryForm({
  rid,
  initial,
  zone,
  linked,
  onSave,
  onCancel,
}: {
  rid: number;
  initial: FoodLotKind;
  zone: string;
  linked?: LinkedOperation;
  onSave: (lot: FoodLot) => void;
  onCancel: () => void;
}) {
  const { t, locale } = useI18n();
  const [kind, setKind] = useState<FoodLotKind>(initial);
  const [items, setItems] = useState<Item[]>([]);
  const [id, setId] = useState(linked?.product_id ?? 0);
  const [option, setOption] = useState(0);
  const [qty, setQty] = useState(linked ? String(linked.quantity) : '');
  const [at, setAt] = useState(() =>
    siteMinute(linked ? new Date(linked.occurred_at) : new Date(), zone),
  );
  const [expiry, setExpiry] = useState('');
  const [supplier, setSupplier] = useState(linked?.supplier ?? '');
  const [supplierNames, setSupplierNames] = useState<string[]>([]);
  const [status, setStatus] = useState('');
  const [recipe, setRecipe] = useState<TraceRecipe | null>(null);
  const [lots, setLots] = useState<FoodLot[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [attempt, retry] = useState(0);
  const [catalogError, setCatalogError] = useState('');
  const [recipeError, setRecipeError] = useState('');
  const [lotError, setLotError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const request = useRef('');
  const next = useRef(0);
  const selected = items.find((item) => item.id === id);
  const isRun = kind === 'prep' || kind === 'product';
  useEffect(() => {
    if (kind !== 'receipt') return;
    let active = true;
    listSuppliers(rid)
      .then((rows) => {
        if (active)
          setSupplierNames(
            rows.filter((row) => row.is_active).map((row) => row.name),
          );
      })
      .catch(() => {
        if (active) setSupplierNames([]);
      });
    return () => {
      active = false;
    };
  }, [rid, kind]);
  const newRow = (component?: TraceComponent): Row => ({
    key: ++next.current,
    lot: '',
    amount: '',
    component,
  });
  useEffect(() => {
    let active = true;
    setItems([]);
    setCatalogError('');
    const call =
      kind === 'receipt'
        ? listStockItems(rid)
        : kind === 'prep'
          ? listPrepItems(rid, { is_active: true })
          : kind === 'product'
            ? listRecipeItems(rid)
            : Promise.resolve([]);
    call
      .then((value) => {
        if (active) setItems(value ?? []);
      })
      .catch((e) => {
        if (active) setCatalogError(traceError(e, t));
      });
    return () => {
      active = false;
    };
  }, [rid, kind, attempt, t]);

  useEffect(() => {
    let active = true;
    setRecipe(null);
    setRows([]);
    setRecipeError('');
    if (isRun && id)
      getTraceRecipe(rid, kind as 'prep' | 'product', id, option)
        .then((value) => {
          if (!active) return;
          setRecipe(value);
          setRows(
            value.components.length
              ? value.components.map((c) => newRow(c))
              : [newRow()],
          );
        })
        .catch((e) => {
          if (active) setRecipeError(traceError(e, t));
        });
    if (kind === 'dispatch') setRows([newRow()]);
    return () => {
      active = false;
    };
  }, [rid, kind, id, option, isRun, t, attempt]);

  useEffect(() => {
    let active = true;
    setLots([]);
    setLotError('');
    if (kind !== 'receipt' && at)
      listFoodLots(rid, { available_at: at })
        .then((value) => {
          if (active) setLots(value);
        })
        .catch((e) => {
          if (active) setLotError(traceError(e, t));
        });
    return () => {
      active = false;
    };
  }, [rid, at, kind, attempt, t]);

  function changeKind(value: FoodLotKind) {
    setKind(value);
    setId(0);
    setOption(0);
    setExpiry('');
    setRows([]);
    setRecipe(null);
    setError('');
  }
  function changeItem(value: number) {
    setId(value);
    setOption(0);
    setExpiry('');
    setRecipe(null);
    setRows([]);
    if (kind === 'receipt')
      setSupplier(items.find((i) => i.id === value)?.supplier ?? '');
  }
  function replaceRow(key: number, patch: Partial<Row>) {
    setRows((old) =>
      old.map((row) => (row.key === key ? { ...row, ...patch } : row)),
    );
  }
  function candidates(row: Row) {
    return lots.filter((lot) => {
      if (kind === 'dispatch')
        return lot.kind === 'prep' || lot.kind === 'product';
      if (lot.kind !== 'receipt' && lot.kind !== 'prep') return false;
      if (
        row.component &&
        (row.component.kind !== lot.kind ||
          row.component.product_id !== lot.product_id ||
          row.component.unit !== lot.unit)
      )
        return false;
      return true;
    });
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current) return;
    const data = new FormData(event.currentTarget);
    const field = (k: string) => String(data.get(k) || '').trim();
    const checked = (k: string) =>
      field(k) === '' ? undefined : field(k) === 'yes';
    const dispatchRow = rows[0];
    const entry: FoodLotEntry = {
      request_key: (request.current ||= crypto.randomUUID()),
      kind,
      occurred_at: at,
      quantity: Number(kind === 'dispatch' ? dispatchRow?.amount : qty),
      notes: field('notes'),
    };
    if (kind === 'receipt')
      Object.assign(entry, {
        product_id: id,
        supplier,
        supplier_lot: field('label'),
        expires_at: expiry,
        disposition: status,
        temperature: field('temp') ? Number(field('temp')) : undefined,
        receipt_id: linked?.kind === 'receipt' ? linked.id : undefined,
        supplier_approved: checked('approved'),
        condition_ok: checked('condition'),
        document: field('document'),
      });
    else {
      entry.inputs = rows.map((r) => ({
        id: Number(r.lot),
        quantity: Number(r.amount),
      }));
      if (kind === 'dispatch')
        Object.assign(entry, {
          destination: field('destination'),
          document: field('document'),
        });
      else
        Object.assign(entry, {
          product_id: id,
          option_id: option,
          prep_transaction_id: linked?.kind === 'prep' ? linked.id : undefined,
          expires_at: expiry,
          allergens: field('allergens'),
        });
    }
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const lot = await recordFoodLot(rid, entry);
      onSave(lot);
    } catch (e) {
      setError(traceError(e, t));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const loadError = catalogError || recipeError || lotError;
  const baseUnit = kind === 'receipt' ? selected?.unit : recipe?.unit;
  const unit = baseUnit === 'unit' ? t('tracePieces') : baseUnit;
  return (
    <form
      onSubmit={save}
      className="space-y-5 rounded-r-lg border border-[var(--line)] bg-[var(--surface)] p-4 sm:p-6"
    >
      <fieldset disabled={busy} className="space-y-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold">
            {t(
              kind === 'receipt'
                ? 'traceNewReceipt'
                : kind === 'dispatch'
                  ? 'traceNewDispatch'
                  : 'traceNewProduction',
            )}
          </h2>
          <span className="text-sm text-fg-secondary">
            {t('traceSiteTime')} · <bdi>{zone}</bdi>
          </span>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {isRun && !linked && (
            <Field name={t('traceEntryMode')}>
              <select
                className={control}
                value={kind}
                onChange={(e) => changeKind(e.target.value as FoodLotKind)}
              >
                <option value="product">{t('traceFinal')}</option>
                <option value="prep">{t('trace_prep')}</option>
              </select>
            </Field>
          )}
          {kind !== 'dispatch' && (
            <Field
              name={t(
                kind === 'receipt'
                  ? 'traceRaw'
                  : kind === 'prep'
                    ? 'trace_prep'
                    : 'traceFinal',
              )}
            >
              <select
                required
                disabled={!!linked}
                className={control}
                value={id || ''}
                onChange={(e) => changeItem(Number(e.target.value))}
              >
                <option value="">{t('selectItem')}</option>
                {items.map((i) => (
                  <option value={i.id} key={i.id}>
                    {i.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {!!recipe?.variants.length && (
            <Field name={t('traceVariant')}>
              <select
                className={control}
                required
                value={option || ''}
                onChange={(e) => setOption(Number(e.target.value))}
              >
                <option value="">{t('selectItem')}</option>
                {recipe.variants.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field name={t('traceWhen')}>
            <input
              className={control}
              type="datetime-local"
              value={at}
              readOnly={linked?.kind === 'prep'}
              onChange={(e) => setAt(e.target.value)}
              required
            />
          </Field>
          {kind !== 'dispatch' && (
            <Field name={[t('quantity'), unit].filter(Boolean).join(' · ')}>
              <input
                className={control}
                type="number"
                step="0.000001"
                min="0.000001"
                max={linked?.quantity ?? 1000000000}
                required
                value={qty}
                readOnly={linked?.kind === 'prep'}
                onChange={(e) => setQty(e.target.value)}
              />
            </Field>
          )}
          {kind === 'receipt' && (
            <>
              <Field name={t('supplier')}>
                <input
                  className={control}
                  list="trace-supplier-names"
                  maxLength={200}
                  value={supplier}
                  onChange={(e) => setSupplier(e.target.value)}
                  required
                />
              </Field>
              <datalist id="trace-supplier-names">
                {supplierNames.map((name) => (
                  <option value={name} key={name} />
                ))}
              </datalist>
              <Field name={t('traceLabelLot')}>
                <input
                  className={control}
                  dir="auto"
                  name="label"
                  maxLength={200}
                  required
                />
              </Field>
              <Field name={t('traceLabelExpiry')}>
                <input
                  className={control}
                  type="date"
                  value={expiry}
                  onChange={(e) => setExpiry(e.target.value)}
                  required
                />
              </Field>
              <Field name={t('traceDisposition')}>
                <select
                  className={control}
                  required
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                >
                  <option value="">—</option>
                  {['accepted', 'held', 'rejected'].map((k) => (
                    <option key={k} value={k}>
                      {t('trace_' + k)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field name={t('traceTemperature')}>
                <input
                  className={control}
                  type="number"
                  name="temp"
                  step="any"
                />
              </Field>
              {(['approved', 'condition'] as const).map((k) => (
                <Field
                  key={k}
                  name={t(
                    k === 'approved' ? 'traceApproval' : 'traceCondition',
                  )}
                >
                  <select className={control} name={k} defaultValue="">
                    <option value="">{t('traceUnrecorded')}</option>
                    <option value="yes">{t('yes')}</option>
                    <option value="no">{t('no')}</option>
                  </select>
                </Field>
              ))}
            </>
          )}
          {isRun && (
            <Field name={t('traceExpiry')}>
              <input
                type="datetime-local"
                className={control}
                required={!recipe?.shelf_life_hours}
                value={expiry}
                onChange={(e) => setExpiry(e.target.value)}
              />
              <small className="text-fg-secondary">
                {recipe?.shelf_life_hours
                  ? t('traceAutoExpiry') + ' · ' + recipe.shelf_life_hours
                  : t('traceExpiryHint')}
              </small>
            </Field>
          )}
          {kind === 'dispatch' && (
            <Field name={t('traceDestination')}>
              <input
                className={control}
                name="destination"
                maxLength={200}
                required
              />
            </Field>
          )}
          {(kind === 'dispatch' || kind === 'receipt') && (
            <Field name={t('traceDocument')}>
              <input
                className={control}
                name="document"
                maxLength={200}
                required={kind === 'dispatch'}
              />
            </Field>
          )}
        </div>
        {rows.length > 0 && (
          <section className="space-y-3 border-t border-[var(--line)] pt-4">
            <h3 className="font-semibold">
              {t(kind === 'dispatch' ? 'traceSource' : 'traceInputs')}
            </h3>
            {isRun && !recipe?.components.length && (
              <p className="text-sm text-fg-secondary">{t('traceNoRecipe')}</p>
            )}
            {rows.map((row) => {
              const available = candidates(row);
              const chosen = lots.find((l) => l.id === Number(row.lot));
              return (
                <div
                  key={row.key}
                  className="grid items-end gap-3 rounded-r-md bg-[var(--surface-2)] p-3 sm:grid-cols-[minmax(0,2fr)_minmax(8rem,1fr)_auto]"
                >
                  <Field name={row.component?.name || t('traceSource')}>
                    <select
                      className={control}
                      value={row.lot}
                      required
                      onChange={(e) =>
                        replaceRow(row.key, { lot: e.target.value })
                      }
                    >
                      <option value="">{t('traceChooseLot')}</option>
                      {available.map((l) => (
                        <option
                          key={l.id}
                          disabled={rows.some(
                            (r) => r.key !== row.key && Number(r.lot) === l.id,
                          )}
                          value={l.id}
                        >
                          {[l.name, l.supplier, l.supplier_lot, l.code]
                            .filter(Boolean)
                            .join(' · ')}{' '}
                          · {t('traceExpiryShort')}{' '}
                          {l.label_expiry ||
                            siteMinute(
                              new Date(l.expires_at),
                              l.timezone,
                            ).replace('T', ' ')}{' '}
                          · {t('traceAvailable')}
                          {quantityLabel(l.remaining, l.unit, locale, t)}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field
                    name={[
                      t(kind === 'dispatch' ? 'quantity' : 'traceActual'),
                      chosen?.unit || row.component?.unit,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  >
                    <input
                      className={control}
                      type="number"
                      step="0.000001"
                      min="0.000001"
                      max={chosen?.remaining}
                      required
                      value={row.amount}
                      onChange={(e) =>
                        replaceRow(row.key, { amount: e.target.value })
                      }
                    />
                  </Field>
                  {isRun && (
                    <div className="flex gap-2">
                      {(row.component || !recipe?.components.length) && (
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() =>
                            setRows((old) => [...old, newRow(row.component)])
                          }
                        >
                          {t('traceSplit')}
                        </Button>
                      )}
                      {rows.filter((r) => r.component === row.component)
                        .length > 1 && (
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={() =>
                            setRows((old) =>
                              old.filter((r) => r.key !== row.key),
                            )
                          }
                        >
                          {t('remove')}
                        </Button>
                      )}
                    </div>
                  )}
                  {row.component && qty && (
                    <small className="text-fg-secondary sm:col-span-full">
                      {t('traceTarget')} ·{' '}
                      {amount(row.component.per_unit * Number(qty))}{' '}
                      {row.component.unit}
                    </small>
                  )}
                  {!available.length && (
                    <small className="text-fg-secondary sm:col-span-full">
                      {t('traceEmptySources')}
                    </small>
                  )}
                </div>
              );
            })}
          </section>
        )}
        {isRun && (
          <Field name={t('traceAllergens')}>
            <input className={control} name="allergens" maxLength={500} />
          </Field>
        )}
        <Field name={t('notes')}>
          <textarea
            className={control}
            rows={2}
            name="notes"
            maxLength={2000}
            required={
              kind === 'receipt' && (status === 'held' || status === 'rejected')
            }
          />
        </Field>
      </fieldset>
      {loadError && (
        <div role="alert" className="flex items-center gap-3">
          <span>{loadError}</span>
          <Button
            type="button"
            variant="secondary"
            onClick={() => retry((v) => v + 1)}
          >
            {t('retry')}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-[var(--danger-600)]">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          onClick={onCancel}
        >
          {t('cancel')}
        </Button>
        <Button
          type="submit"
          disabled={busy || !!loadError || (isRun && !recipe)}
        >
          {t(busy ? 'loading' : 'save')}
        </Button>
      </div>
    </form>
  );
}
