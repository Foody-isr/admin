import assert from 'node:assert/strict';
import test from 'node:test';
import {
  matchesPortions,
  plateKeys,
  validReceipt,
  chefPrompt,
  serviceFormat,
  purchaseQuantity,
  servicePrompt,
  nextPortions,
} from './service-plan';
import { servicePlanCopy } from './service-plan-i18n';

const label = (k: string) => servicePlanCopy.fr[('plan_' + k) as keyof typeof servicePlanCopy.fr];
test('local calendar day and unambiguous portion units', () => {
  const { heading, qty } = serviceFormat('fr', label, '2026-12-20');
  assert.equal(heading, 'Dimanche 20 décembre 2026');
  assert.equal(qty(0.025, 'kg'), '25 g');
  assert.equal(qty(1250, 'ml'), '1,25 l');
  assert.equal(qty(2, 'unit', true), '2 portions');
  assert.equal(qty(0.583333333, 'kg'), '583,33 g');
  assert.equal(qty(0.0003, 'g'), '0,0003 g');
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

test('a selected dish cannot display a different service, variant or quantity', () => {
  const day = '2026-12-20';
  const signature = { item_id: 4, name: 'Signature', quantity: 16, variant: 'Mini', option_id: 3 };
  const salmon = { item_id: 9, name: 'Salmon Melt', quantity: 8 };
  const plan = {
    day,
    venue: 'Sea You',
    basis: 'simulation',
    currency: 'ILS',
    version: 1,
    dishes: [signature],
  };
  assert.ok(matchesPortions(plan, day, [signature]));
  assert.ok(!matchesPortions(plan, '2026-12-19', [signature]));
  assert.ok(!matchesPortions({ ...plan, dishes: [signature, salmon] }, day, [signature]));
  for (const change of [{ item_id: 9 }, { option_id: 1 }, { variant: 'Regular' }, { quantity: 17 }]) {
    assert.ok(!matchesPortions(plan, day, [{ ...signature, ...change }]));
  }
});

test('service follow-ups target one named dish, never an order, date, or ambiguous variant', () => {
  const dishes = [
    { name: 'Signature', item_id: 3, quantity: 16 },
    { name: 'Salmon Melt', item_id: 4, quantity: 8 },
  ];
  assert.deepEqual(servicePrompt('Et pour 20 ?', dishes), { action: 'portion', quantity: 20 });
  assert.equal(servicePrompt('Et pour 100 Signature ?', dishes)?.target, 0);
  const mini = { name: 'Signature Mini', item_id: 5, quantity: 4 };
  assert.equal(servicePrompt('Et pour 100 mini signatures ?', [...dishes, mini])?.target, 2);
  assert.equal(servicePrompt('Reprendre la préparation', dishes)?.action, 'resume');
  assert.equal(servicePrompt('Et pour le Salmon Melt ?', dishes)?.target, 1);
  assert.equal(servicePrompt('Et le Salmon Melt ?', dishes)?.target, 1);
  assert.equal(servicePrompt('Combien ça va me coûter ?', dishes)?.action, 'budget');
  assert.equal(servicePrompt('Que dois-je commander ?', dishes)?.action, 'buy');
  assert.equal(servicePrompt('Quelle préparation commencer en premier ?', dishes)?.action, 'start');
  for (const msg of [
    'Pour 20 décembre',
    'Et pour 100 inconnus ?',
    'Envoie une commande',
    'Et pour 0 ?',
    'Et pour -20 ?',
    'Et pour 3,5 ?',
    'Que dois-je commander demain ?',
  ])
    assert.equal(servicePrompt(msg, dishes), null);
  assert.equal(
    servicePrompt(
      'Et pour 4 Signature ?',
      dishes.map((d) => ({ ...d, name: 'Signature' })),
    ),
    null,
  );
  assert.equal(nextPortions(16), 20);
});

test('a shared prep is retained when another plate still depends on it', () => {
  const dishes = ['Signature', 'Fish'].map((name, i) => ({
    item_id: i + 1,
    name,
    quantity: 10,
    work: [{ key: 'shared' }, { key: name }],
  }));
  assert.deepEqual(plateKeys(dishes, 0, {}), ['shared', 'Signature']);
  assert.deepEqual(plateKeys(dishes, 0, { shared: true, Signature: true, Fish: true }), ['Signature']);
  assert.deepEqual(plateKeys(dishes, 0, { shared: true, Signature: true }), ['shared', 'Signature']);
  assert.deepEqual(chefPrompt('J’ai terminé les Signature', dishes, []), { action: 'finish', index: 0 });
  assert.equal(chefPrompt('J’ai terminé les Signature', [...dishes, dishes[0]], []), null);
});
test('delivery quantities are explicit, use the order unit and preserve ambiguity', () => {
  assert.equal(validReceipt('1,5', 'kg', 2, 'quantity'), true);
  assert.equal(validReceipt('1,5', 'unit', 2, 'quantity'), false);
  assert.equal(validReceipt('1,5', 'kg', 2, 'ok'), false);
  assert.equal(validReceipt('2', 'kg', 2, 'quantity'), false);
  assert.equal(validReceipt('2', 'kg', 2, 'damage'), true);
  assert.equal(validReceipt('-1', 'kg', 2, 'wrong'), false);
  const line = {
    key: '2',
    name: 'Saumon',
    expected: 5,
    unit: 'kg',
    order_id: 1,
    supplier: 'Demo',
    supplier_id: 1,
    posted: false,
    price: 18,
  };
  const q = 'Il manque deux kilos de saumon';
  assert.deepEqual(chefPrompt(q, [], [line]), { action: 'shortage', line, quantity: 3 });
  assert.deepEqual(chefPrompt(q, [], [line, { ...line, key: '3' }]), { action: 'deliveries' });
  assert.deepEqual(chefPrompt(q, [], [{ ...line, posted: true }]), { action: 'deliveries' });
});
