import type { LoyaltyProgram, LoyaltyProgramInput, LoyaltyProgramState, LoyaltyRules } from './api';
import { RUNTIME_WEB_URL } from './runtime-origins';

/** URL of this restaurant's customer loyalty page on the matching storefront. */
export function loyaltyCustomerPage(restaurantId: number): string {
  return `${RUNTIME_WEB_URL}/r/${restaurantId}/account/loyalty`;
}

export const loyaltyLanguages = ['en', 'fr', 'he'] as const;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const object = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value);
const whole = (value: unknown, min = 0) => Number.isSafeInteger(value) && Number(value) >= min;
const text = (value: unknown, limit: number, multiline = false): value is string => typeof value === 'string' && !!value && value.trim() === value && Array.from(value).length <= limit && !(multiline ? /[\x00-\x08\x0b-\x1f\x7f-\x9f]/ : /[\x00-\x1f\x7f-\x9f]/).test(value);
const currency = (value: unknown) => ['ILS', 'EUR', 'USD', 'GBP'].includes(String(value));

function validCalendarDate(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const instant = new Date(value + 'T00:00:00Z');
  return Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 10) === value;
}

/** Return the balance unit shown to a member for this combination of rules. */
export function loyaltyProgressMode(mode: LoyaltyRules['mode'], e?: LoyaltyRules['earning']): LoyaltyRules['mode'] {
  return e && (e.purchase_bonus || e.products?.length || e.double_days || e.welcome || e.survey || e.referral || e.birthday) ? 'points' : mode;
}

/** Validate the activity configuration before displaying or submitting a program. */
export function validEarning(value: unknown, mode?: unknown): boolean {
  if (value === undefined) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const e = value as Record<string, unknown>;
  const number = (n: unknown, max: number, min = 0) => typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max;
  if (['welcome', 'survey', 'referral', 'birthday'].some(k => e[k] !== undefined && !number(e[k], 1000000))) return false;
  if ((e.double_days !== undefined && !number(e.double_days, 127)) || (e.birthday_gift !== undefined && typeof e.birthday_gift !== 'boolean') || (e.products_only !== undefined && typeof e.products_only !== 'boolean') || (e.birthday_gift && e.birthday) || (e.welcome_gift !== undefined && typeof e.welcome_gift !== 'boolean') || (e.welcome_gift && e.welcome)) return false;
  if (e.purchase_bonus !== undefined) {
    const bonus = e.purchase_bonus;
    if (!object(bonus) || e.products_only || !number(bonus.units, 1000000, 1) ||
        !number(bonus.spend_minor, Number.MAX_SAFE_INTEGER, mode === 'visits' ? 1 : 0) ||
        (mode === 'points' && bonus.spend_minor !== 0)) return false;
  }
  const { double_from: from, double_until: until } = e;
  if ([from, until].some(d => d !== undefined && (!e.double_days || !validCalendarDate(d)))) return false;
  if (typeof from === 'string' && typeof until === 'string' && from > until) return false;
  const products = e.products === undefined ? [] : e.products;
  if (!Array.isArray(products) || products.length > 32 || (e.products_only && !products.length)) return false;
  const seen = new Set<string>();
  return products.every(p => {
    if (!p || typeof p !== 'object' || (p.item_id === undefined) === (p.category_id === undefined) || !number(p.item_id ?? p.category_id, Number.MAX_SAFE_INTEGER, 1) || !number(p.units, 1000000, 1)) return false;
    const key = p.item_id ? 'item-' + p.item_id : 'category-' + p.category_id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function rulesValid(r: unknown): r is LoyaltyRules {
  if (!object(r) || !validEarning(r.earning, r.mode) || !currency(r.currency) || !whole(r.minimum_purchase_minor) || !whole(r.reward_threshold, 1) || !whole(r.reward_validity_days) || r.reward_validity_days > 3650 || !text(r.terms_version, 80)) return false;
  if (r.mode === 'points' ? !whole(r.spend_step_minor, 1) || !whole(r.units_per_step, 1) : r.mode !== 'visits' || r.spend_step_minor !== 0 || r.units_per_step !== 1) return false;
  return r.reward_type === 'fixed' ? whole(r.reward_amount_minor, 1) && r.reward_item_id == null && r.reward_variant_id == null : r.reward_type === 'item' && r.reward_amount_minor === 0 && whole(r.reward_item_id, 1) && (r.reward_variant_id == null || whole(r.reward_variant_id, 1));
}

/** Reject incomplete version/money contracts; legacy empty translations remain editable. */
export function checkedLoyaltyProgram(value: unknown): LoyaltyProgram {
  if (!object(value) || !uuid.test(value.id) || !uuid.test(value.version_id) || !whole(value.revision, 1) || typeof value.enabled !== 'boolean' || !rulesValid(value.rules) || !object(value.content) || typeof value.updated_at !== 'string' || !Number.isFinite(Date.parse(value.updated_at))) throw new Error('loyalty_program_invalid');
  for (const lang of loyaltyLanguages) if (!object(value.content[lang]) || typeof value.content[lang].name !== 'string' || typeof value.content[lang].terms !== 'string') throw new Error('loyalty_program_invalid');
  return value as LoyaltyProgram;
}

/** Missing server authority stays read-only and never falls back to a role name. */
export function checkedLoyaltyProgramState(value: unknown): LoyaltyProgramState {
  if (!object(value) || !currency(value.restaurant_currency) || typeof value.identity_locked !== 'boolean' || (value.can_manage_program !== undefined && typeof value.can_manage_program !== 'boolean') || value.program === undefined) throw new Error('loyalty_program_invalid');
  if (value.pilot !== undefined && typeof value.pilot !== 'boolean' ||
      value.pilot && value.can_manage_program && !validTesters(value.pilot_emails) ||
      value.pilot_emails !== undefined && !value.pilot) throw new Error('loyalty_program_invalid');
  const audience = value.pilot ? { pilot: true, ...(value.can_manage_program ? { pilot_emails: value.pilot_emails } : {}) } : {};
  return { ...audience, ...(object(value.survey) && whole(value.survey.count) && typeof value.survey.average==='number' && value.survey.average>=0 && value.survey.average<=5 ? {survey:{count:value.survey.count,average:value.survey.average}} : {}), program: value.program === null ? null : checkedLoyaltyProgram(value.program), restaurant_currency: value.restaurant_currency, identity_locked: value.identity_locked, can_manage_program: value.can_manage_program === true };
}

/** Money input uses decimal strings so an exact cent is never a float approximation. */
export function loyaltyMinor(value: string): number {
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(value)) throw new Error('loyalty_program_invalid');
  const [whole, decimal = ''] = value.replace(',', '.').split('.');
  const minor = Number(whole) * 100 + Number(decimal.padEnd(2, '0'));
  if (!Number.isSafeInteger(minor)) throw new Error('loyalty_program_invalid');
  return minor;
}
const major = (value: number) => (value / 100).toFixed(2);
const integer = (value: string, min = 0) => { if (!/^\d+$/.test(value) || !whole(Number(value), min)) throw new Error('loyalty_program_invalid'); return Number(value); };
export function validTester(email: string) {
  return email.length <= 254 && /^[^\s@"<>(),:;\\[\]]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*$/i.test(email) &&
    !email.startsWith('.') && !email.includes('..') && !email.includes('.@');
}
function validTesters(emails: unknown): emails is string[] {
  return Array.isArray(emails) && emails.length > 0 && emails.length <= 100 &&
    emails.every(email => typeof email === 'string' && email.length > 0 && email.length <= 254) && new Set(emails).size === emails.length;
}
export interface LoyaltyProgramDraft { pilot: boolean; pilotEmails: string[]; tester: string; resetPilot: boolean; earning?: LoyaltyRules['earning']; mode: 'points' | 'visits'; enabled: boolean; threshold: string; minimum: string; step: string; units: string; reward: 'fixed' | 'item'; amount: string; item: string; variant: string; validity: string; termsVersion: string; content: LoyaltyProgram['content'] }

/** A new program has no invented earning threshold, benefit value or legal terms. */
export function loyaltyProgramDraft(p: Pick<LoyaltyProgram, 'rules' | 'enabled' | 'content'> | null, emails?: string[]): LoyaltyProgramDraft {
  return { pilot: !!emails, pilotEmails: emails ?? [], tester: '', resetPilot: false, ...(p?.rules.earning ? {earning: structuredClone(p.rules.earning)} : {}), mode: p?.rules.mode ?? 'points', enabled: p?.enabled ?? false, threshold: p ? String(p.rules.reward_threshold) : '', minimum: p ? major(p.rules.minimum_purchase_minor) : '0', step: p ? major(p.rules.spend_step_minor) : '', units: p ? String(p.rules.units_per_step) : '1', reward: p?.rules.reward_type ?? 'fixed', amount: p ? major(p.rules.reward_amount_minor) : '', item: p?.rules.reward_item_id ? String(p.rules.reward_item_id) : '', variant: p?.rules.reward_variant_id ? String(p.rules.reward_variant_id) : '', validity: p ? String(p.rules.reward_validity_days) : '0', termsVersion: p?.rules.terms_version ?? '', content: p ? structuredClone(p.content) : { en: { name: '', terms: '' }, fr: { name: '', terms: '' }, he: { name: '', terms: '' } } };
}

/** Convert the displayed draft into the complete, explicitly reviewed server contract. */
export function loyaltyProgramPayload(d: LoyaltyProgramDraft, code: string, revision: number, request: string, programID: string | null = null): LoyaltyProgramInput {
  if (d.earning && [d.earning.welcome, d.earning.survey, d.earning.referral, d.earning.birthday].some(n => n === 0)) throw new Error('loyalty_program_invalid');
  const r: LoyaltyRules = { ...(d.earning ? {earning: Object.fromEntries(Object.entries(d.earning).filter(([, v]) => Array.isArray(v) ? v.length > 0 : Boolean(v)))} : {}), mode: d.mode, currency: code, spend_step_minor: d.mode === 'points' ? loyaltyMinor(d.earning?.products_only && !d.step ? '1' : d.step) : 0, units_per_step: d.mode === 'points' ? integer(d.units, 1) : 1, minimum_purchase_minor: loyaltyMinor(d.minimum), reward_threshold: integer(d.threshold, 1), reward_type: d.reward, reward_amount_minor: d.reward === 'fixed' ? loyaltyMinor(d.amount) : 0, reward_validity_days: integer(d.validity), terms_version: d.termsVersion, ...(d.reward === 'item' ? { reward_item_id: integer(d.item, 1), ...(d.variant ? { reward_variant_id: integer(d.variant, 1) } : {}) } : {}) };
  if (d.pilot && (d.tester.trim() || !validTesters(d.pilotEmails))) throw new Error('loyalty_program_invalid');
  const input = { ...(d.pilot ? { pilot_emails: d.pilotEmails.slice().sort() } : {}), ...(d.resetPilot ? {reset_pilot: true} : {}), program_id: programID, request_id: request, expected_revision: revision, enabled: d.enabled, rules: r, content: structuredClone(d.content) };
  if (!validInput(input)) throw new Error('loyalty_program_invalid');
  return input;
}
function validInput(i: unknown): i is LoyaltyProgramInput {
  return object(i) && uuid.test(i.request_id) && whole(i.expected_revision) && (i.expected_revision === 0 ? i.program_id === null : typeof i.program_id === 'string' && uuid.test(i.program_id)) && typeof i.enabled === 'boolean' && rulesValid(i.rules) && object(i.content) && loyaltyLanguages.every(lang => object(i.content[lang]) && text(i.content[lang].name, 100) && text(i.content[lang].terms, 4000, true));
}
const canonical = (value: any): string => object(value) ? JSON.stringify(Object.keys(value).filter(key => value[key] !== undefined).sort().map(key => [key, canonical(value[key])])) : JSON.stringify(value);

/** An acknowledgement must match the exact submitted version, rules and enabled state. */
export function checkedProgramAck(value: unknown, saved: PendingLoyaltyProgram): LoyaltyProgram {
  if (!object(value)) throw new Error('loyalty_program_invalid');
  const p = checkedLoyaltyProgram(value.program), input = saved.input;
  const expected = input.reset_pilot
    ? p.revision === 1 && !!saved.program_id && p.id !== saved.program_id
    : p.revision === input.expected_revision + 1 && (saved.program_id === null || p.id === saved.program_id);
  if (!expected || p.enabled !== input.enabled || canonical(p.rules) !== canonical(input.rules) || canonical(p.content) !== canonical(input.content)) throw new Error('loyalty_program_invalid');
  return p;
}

export interface PendingLoyaltyProgram { restaurant: number; actor: number; program_id: string | null; input: LoyaltyProgramInput }
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const key = (rid: number, actor: number) => `foody.loyalty-program.v1:${rid}:${actor}`;
/** A corrupt or unavailable scoped journal blocks replacement rather than losing an intent. */
export function readProgramIntent(store: Store, rid: number, actor: number): PendingLoyaltyProgram | null {
  try { if (!whole(rid, 1) || !whole(actor, 1)) throw new Error(); const raw = store.getItem(key(rid, actor)); if (raw === null) return null; const v = JSON.parse(raw); if (!object(v) || v.restaurant !== rid || v.actor !== actor || v.program_id !== null && !uuid.test(v.program_id) || !validInput(v.input) || v.program_id !== v.input.program_id) throw new Error(); return v as PendingLoyaltyProgram; } catch { throw new Error('loyalty_program_storage'); }
}
/** Write and read back the original configuration before its first transmission. */
export function storeProgramIntent(store: Store, saved: PendingLoyaltyProgram): PendingLoyaltyProgram {
  try { const prior = readProgramIntent(store, saved.restaurant, saved.actor); if (prior && canonical(prior) !== canonical(saved)) throw new Error(); store.setItem(key(saved.restaurant, saved.actor), JSON.stringify(saved)); const checked = readProgramIntent(store, saved.restaurant, saved.actor); if (!checked || canonical(checked) !== canonical(saved)) throw new Error(); return checked; } catch { throw new Error('loyalty_program_storage'); }
}
/** Remove only an acknowledged or definitively rejected request after explicit review. */
export function clearProgramIntent(store: Store, saved: PendingLoyaltyProgram): void {
  try { if (readProgramIntent(store, saved.restaurant, saved.actor)?.input.request_id !== saved.input.request_id) throw new Error(); store.removeItem(key(saved.restaurant, saved.actor)); if (readProgramIntent(store, saved.restaurant, saved.actor) !== null) throw new Error(); } catch { throw new Error('loyalty_program_storage'); }
}
