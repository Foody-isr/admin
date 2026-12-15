import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  editable,
  label,
  languages,
  newDraft,
  workspaceData,
  groupTriggers,
  permitsButton,
  testSender,
  searchText,
  type Settings,
} from '../components/email-editor/catalog';
import { requiredPermissionsForPath } from './route-permissions';
import { settingsNavigation } from './settings-navigation';
import { supportTopicForPath } from './help/context';

// Expected API contract. Runtime choices and variables come from the scoped server response.
const required: Record<string, string> = {
  order: 'items',
  supplier: 'details',
  delivery_export: 'details',
  newsletter: 'unsubscribe',
  custom: '',
  customer_signup: 'code',
  customer_recovery: 'code',
  staff: 'action',
  branch_manager: 'action',
  foody_newsletter: 'unsubscribe',
  foody_custom: '',
  owner: 'action',
  access: 'action',
  reset: 'action',
  signup: 'code',
  login: 'code',
  recovery: 'code',
  mfa: 'code',
  mfa_setup: 'code',
  mailbox: 'code',
  contact: '',
  billing: 'details',
  billing_upgrade: 'details',
  billing_renewal: 'details',
  billing_invoice: 'details',
  billing_resend: 'details',
};
const allEvents = Object.keys(required);
const localEvents = ['order', 'supplier', 'delivery_export', 'customer_signup', 'customer_recovery', 'staff', 'mailbox', 'newsletter', 'custom'];
const starterKeys: Record<string, string[]> = {
  order: ['restaurant', 'numero_commande', 'client'],
  supplier: ['restaurant'],
  delivery_export: ['restaurant'],
  newsletter: ['restaurant'],
  custom: ['restaurant'],
  customer_signup: ['restaurant', 'prenom'],
  customer_recovery: ['restaurant', 'prenom'],
  staff: ['client', 'restaurant', 'role'],
  branch_manager: ['client', 'restaurant', 'role'],
  mailbox: ['email', 'nom_expediteur'],
  contact: ['client', 'email', 'telephone', 'entreprise', 'secteur', 'commandes_mensuelles'],
};
test('the navigation, route and guide target the same scoped email settings', () => {
  const route = '/45/settings/emails';
  const item = settingsNavigation(45)
    .flatMap((group) => group.items)
    .find((entry) => entry.href === route);
  assert.deepEqual(item?.perm, ['settings.edit']);
  assert.deepEqual(requiredPermissionsForPath(route), item?.perm);
  assert.equal(supportTopicForPath(route), 'communications');
});

test('the two portals have separate triggers, designs, buttons and starters', () => {
  const triggers = allEvents.map((kind) => ({
    kind,
    restaurant: localEvents.includes(kind),
    fields: [],
    when: 'example',
    required: required[kind],
    manual: kind.endsWith('custom') || kind.endsWith('newsletter'),
  }));
  const data: Settings = {
    triggers,
    designs: triggers.map((t) => newDraft(t, 'fr')),
    can_connect: false,
    smtp_hosts: [],
    google: false,
    microsoft: false,
    system_available: true,
  };
  const local = workspaceData(data, 'restaurant'),
    foody = workspaceData(data, 'foody');
  assert.deepEqual(local.triggers.map((t) => t.kind).sort(), [...localEvents].sort());
  assert.equal(local.triggers.filter((t) => !t.manual).length, 7);
  assert.equal(foody.triggers.filter((t) => !t.manual).length, 15);
  assert.deepEqual(
    groupTriggers(local.triggers)
      .map(([k]) => k)
      .sort(),
    ['customerAccounts', 'operations', 'restaurantTeam', 'reusable'],
  );
  assert.deepEqual(
    groupTriggers(foody.triggers)
      .map(([k]) => k)
      .sort(),
    ['identity', 'onboarding', 'plans', 'reusable', 'sales'],
  );
  const sender = {name:'Restaurant', provider:'google', address:'hello@example.org'};
  for (const t of triggers) {
    const useMailbox = t.restaurant && !['staff','customer_signup','customer_recovery'].includes(t.kind);
    assert.equal(testSender({...data,sender},t), useMailbox ? sender.address : undefined, t.kind);
    assert.equal(testSender(data,t),undefined);
  }
  for (const item of foody.designs) assert.ok(!local.designs.some((t) => t.kind === item.kind));
  for (const t of triggers) {
    if (t.required === 'action' || t.required === 'code') assert.ok(!permitsButton(t));
    if (t.manual) assert.ok(permitsButton(t));
    if (t.kind.startsWith('foody_')) assert.ok(!JSON.stringify(newDraft(t, 'fr')).includes('{{restaurant}}'));
  }
});

test('every starter contains its required section and only supported variables in all three languages', () => {
  for (const kind of allEvents) {
    for (const locale of languages) {
      const draft = newDraft({ kind, required: required[kind], restaurant: localEvents.includes(kind) }, locale);
      assert.equal(draft.active, false);
      assert.equal(draft.locale, locale);
      const locked = draft.document.blocks.filter((block) => !editable.includes(block.type));
      assert.deepEqual(
        locked.map((block) => block.type),
        required[kind] ? [required[kind]] : [],
      );
      assert.ok(draft.document.subject.trim());
      if (kind === 'customer_signup' || kind === 'customer_recovery') {
        assert.match(draft.document.subject, /\{\{restaurant\}\}/);
        assert.notEqual(draft.name, draft.document.blocks[0].text);
        assert.match(draft.document.blocks[1].text ?? '', /\{\{prenom\}\}/);
      }
      const variables = JSON.stringify(draft.document).matchAll(/\{\{([a-z_]+)\}\}/g);
      for (const [, variable] of Array.from(variables)) assert.ok(starterKeys[kind]?.includes(variable), kind);
    }
  }
});

// The portable dictionary is separate from the portal's useI18n catalogue.
test('each static editor label and message type resolves in every supported language', () => {
  const keys = new Set([...allEvents, ...editable, ...Object.values(required).filter(Boolean)]);
  for (const file of ['Editor.tsx', 'Library.tsx', 'MailUI.tsx', 'Sender.tsx', 'catalog.ts']) {
    const source = readFileSync('src/components/email-editor/' + file, 'utf8');
    for (const [, key] of Array.from(source.matchAll(/\bmailText\(\s*'([a-zA-Z_]+)'\s*\)/g))) keys.add(key);
  }
  for (const locale of languages)
    for (const key of Array.from(keys)) {
      assert.notEqual(label(locale, key), key, locale + '/' + key);
      assert.ok(label(locale, key).trim());
    }
});

test('templates and variables use the same case- and accent-insensitive search', () => {
  assert.equal(searchText('  Numéro_COMMANDE '), 'numero commande');
  assert.equal(searchText('  לקוח  '), 'לקוח');
});
