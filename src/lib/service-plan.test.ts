import assert from 'node:assert/strict';
import test from 'node:test';
import { serviceFormat, purchaseQuantity } from './service-plan';
import { servicePlanCopy } from './service-plan-i18n';

const label = (k: string) => servicePlanCopy.fr[('plan_' + k) as keyof typeof servicePlanCopy.fr];
test('local calendar day and unambiguous portion units', () => {
  const { heading, qty } = serviceFormat('fr', label, '2026-12-20');
  assert.equal(heading, 'Dimanche 20 décembre 2026');
  assert.equal(qty(0.025, 'kg'), '25 g');
  assert.equal(qty(1250, 'ml'), '1,25 l');
  assert.equal(qty(2, 'unit', true), '2 portions');
  assert.equal(qty(1, 'unit'), '1 pièce');
  assert.equal(qty(0.025 * 100 - 0.5, 'kg'), '2 kg');
  assert.equal(serviceFormat('fr', label).heading, 'Plan de service');
});
test('order whole packs only when a conversion was provided', () => {
  const s = { id: 1, name: 'Bread', unit: 'unit', available: 60, required: 100, missing: 40 };
  assert.equal(purchaseQuantity(s), 40);
  assert.equal(purchaseQuantity({ ...s, packs: 4, pack_size: 12 }), 48);
});
test('the same actions and warnings are available in all three languages', () => {
  for (const copy of [servicePlanCopy.he, servicePlanCopy.en]) {
    assert.deepEqual(Object.keys(copy).sort(), Object.keys(servicePlanCopy.fr).sort());
    assert.ok(Object.values(copy).every((s) => s.trim().length));
  }
});
