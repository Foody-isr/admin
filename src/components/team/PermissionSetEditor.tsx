'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import { Button, ConfirmDialog } from '@/components/ds';
import { LicenceDenied } from '@/components/billing/Entitlements';
import { TeamEditor, TeamSearch } from './TeamWorkspace';
import { createRole, deleteRole, updateRole, type PermissionGroup, type RestaurantRole } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { fiscalPermission, permissionDescription, permissionDomainLabel, permissionLabel, roleDisplayDescription, roleDisplayName, roleMfaLabel, roleMfaMinimum } from '@/lib/permission-i18n';

const standard = ['menu.view', 'tables.view', 'orders.view', 'orders.manage', 'payments.view', 'payments.manage'];
const advanced = [...standard, 'menu.edit', 'tables.manage', 'kitchen.view', 'kitchen.manage', 'shifts.view', 'shifts.manage', 'orders.discount', 'discounts.view'];
type Level = 'Standard' | 'Advanced' | 'Full';

interface Props {
  rid: number;
  role?: RestaurantRole;
  groups: PermissionGroup[];
  canManage: boolean;
  fiscalOnly: boolean;
  returnFocusRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
  onSaved: (role: RestaurantRole) => void;
  onDeleted?: (id: number) => void;
}

/** Shared editor for the permission-set directory and the employee invitation. */
export function PermissionSetEditor({ rid, role, groups, canManage, fiscalOnly, returnFocusRef, onClose, onSaved, onDeleted }: Props) {
  const { t, locale } = useI18n();
  const keys = groups.flatMap(g => g.permissions.map(p => p.key));
  const operationalKeys = keys.filter(key => key !== fiscalPermission);
  const preset = (level: Level) => operationalKeys.filter(key => level === 'Full' || (level === 'Standard' ? standard : advanced).includes(key));
  const [name, setName] = useState(role?.name ?? '');
  const [description, setDescription] = useState(role?.description ?? '');
  const [selected, setSelected] = useState(() => new Set(role ? role.permissions.map(p => p.permission) : preset('Standard')));
  const [level, setLevel] = useState<Level | null>(role ? null : 'Standard');
  const [customize, setCustomize] = useState(Boolean(role));
  const [points, setPoints] = useState(false);
  const [domain, setDomain] = useState(groups[0]?.domain);
  const [search, setSearch] = useState('');
  const [requireMfa, setRequireMfa] = useState(Boolean(role?.require_mfa));
  const [confirm, setConfirm] = useState<'discard' | 'delete' | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const initialKeys = useRef(new Set(selected));
  const systemName = role?.is_system_default ? role.name : '';
  const minimum = roleMfaMinimum(systemName, selected, fiscalOnly);
  const readonly = !canManage || busy;
  const initialName = role?.name ?? '', initialDescription = role?.description ?? '';
  const dirty = name !== initialName || description !== initialDescription || Boolean(role?.require_mfa) !== requireMfa
    || selected.size !== initialKeys.current.size || Array.from(selected).some(key => !initialKeys.current.has(key));
  const needle = search.trim().toLocaleLowerCase(locale);
  const matches = (value: string) => value.toLocaleLowerCase(locale).includes(needle);
  const filtered = groups.map(group => ({ ...group, permissions: group.permissions.filter(p =>
    matches(permissionDomainLabel(t, group.domain)) || matches(permissionLabel(t, p.key, p.label)) || matches(permissionDescription(t, p.key, p.description)) || matches(p.key)) })).filter(group => group.permissions.length > 0);
  const current = filtered.find(group => group.domain === domain) ?? filtered[0];
  const completeGroup = groups.find(group => group.domain === current?.domain);
  const count = (items: string[]) => items.filter(key => selected.has(key)).length;
  const updateKeys = (items: string[], enable: boolean) => {
    setSelected(previous => {
      const next = new Set(previous);
      for (const key of items) { if (enable) next.add(key); else next.delete(key); }
      return next;
    });
    setLevel(null);
  };
  function close() { if (!lock.current) { if (canManage && dirty) setConfirm('discard'); else onClose(); } }
  async function save() {
    if (!canManage || lock.current) return;
    if (!name.trim()) { setError(t('nameIsRequired')); return; }
    if (selected.size === 0) { setError(t('selectAtLeastOnePermission')); return; }
    lock.current = true; setBusy(true); setError('');
    const access = { permissions: Array.from(selected), ...(fiscalOnly ? {} : { require_mfa: requireMfa }) };
    try {
      const saved = role
        ? await updateRole(rid, role.id, { ...access, ...(role.is_system_default ? {} : { name: name.trim(), description: description.trim() }) })
        : await createRole(rid, { ...access, name: name.trim(), description: description.trim() });
      if (alive.current) onSaved({ ...saved, user_count: role?.user_count ?? 0 });
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : t('failedToSaveRole'));
    } finally { lock.current = false; if (alive.current) setBusy(false); }
  }
  async function remove() {
    if (!role || !onDeleted || !canManage || role.is_system_default || role.user_count || lock.current) return;
    lock.current = true; setBusy(true); setConfirm(null); setError('');
    try { await deleteRole(rid, role.id); if (alive.current) onDeleted(role.id); }
    catch (cause) { if (alive.current) setError(cause instanceof Error ? cause.message : t('failedToDeleteRole')); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  }
  const goBack = points ? () => setPoints(false) : !role && customize ? () => { setCustomize(false); setSearch(''); } : undefined;
  const activeKeys = completeGroup?.permissions.map(p => p.key) ?? [];
  const heading = points ? t('teamAccessPoints') : role ? roleDisplayName(t, role.name, role.is_system_default) : t(customize ? 'teamCustomizePermissions' : 'teamCreatePermissions');
  return <>
    <TeamEditor title={heading} onClose={close} onBack={goBack} busy={busy} wide={customize} returnFocusRef={returnFocusRef} actions={canManage && <>
      {!customize && <Button variant="secondary" onClick={() => setCustomize(true)}>{t('teamCustomize')}</Button>}
      {customize && !role && !points ? <Button onClick={() => {
        if (selected.size) { setError(''); setPoints(true); } else setError(t('selectAtLeastOnePermission'));
      }}>{t('next')}</Button> : <Button onClick={() => void save()} disabled={busy}>{t(busy ? 'saving' : 'save')}</Button>}
    </>}>
      <div className="team-form">
        <label className="team-field"><span>{t('teamPermissionsName')}</span><input aria-label={t('name')} maxLength={100} value={systemName ? roleDisplayName(t, systemName, true) : name} disabled={readonly || !!systemName} onChange={e => setName(e.target.value)} /></label>
        {customize && !points && <label className="team-field"><span>{t('description')}</span><input aria-label={t('description')} value={systemName ? roleDisplayDescription(t, systemName, description, true) : description} disabled={readonly || !!systemName} onChange={e => setDescription(e.target.value)} /></label>}
        {!customize && <fieldset className="team-levels"><legend>{t('teamPermissionLevel')}</legend>
          {(['Standard', 'Advanced', 'Full'] as const).map(value => <label className="team-level" key={value} data-selected={level === value}>
            <input type="radio" name="permission-level" checked={level === value} disabled={readonly} onChange={() => { setLevel(value); setSelected(new Set(preset(value))); }} />
            <span><strong>{t('teamLevel' + value)}</strong><small>{t('teamLevel' + value + 'Hint')}</small></span>
          </label>)}
          {level === null && <p>{t('teamCustomSelection')}</p>}
        </fieldset>}
        {customize && !points && <section className="team-domain-editor">
          <label className="team-permission-row"><span><strong>{t('teamLevelFull')}</strong><small>{t('teamLevelFullHint')}</small></span>
            <input type="checkbox" checked={operationalKeys.length > 0 && count(operationalKeys) === operationalKeys.length} disabled={readonly} onChange={e => updateKeys(operationalKeys, e.target.checked)} /></label>
          <TeamSearch value={search} onChange={setSearch} label={t('teamSearchRights')} />
          <div className="team-domains">
            <nav aria-label={t('teamPermissions')}>{filtered.map(g => {
              const all = groups.find(group => group.domain === g.domain)!;
              return <button key={g.domain} type="button" aria-pressed={current?.domain === g.domain} onClick={() => setDomain(g.domain)}>
                <span>{permissionDomainLabel(t, g.domain)}</span><small>{count(all.permissions.map(p => p.key))}/{all.permissions.length}</small>
              </button>;
            })}</nav>
            {current ? <section className="team-permission-group">
              <label className="team-permission-row"><span><strong>{permissionDomainLabel(t, current.domain)}</strong><small>{count(activeKeys)}/{activeKeys.length}</small></span>
                <input type="checkbox" aria-label={permissionDomainLabel(t, current.domain)} checked={count(activeKeys) === activeKeys.length} ref={el => { if (el) el.indeterminate = count(activeKeys) > 0 && count(activeKeys) < activeKeys.length; }} disabled={readonly} onChange={e => updateKeys(activeKeys, e.target.checked)} /></label>
              {current.permissions.map(p => <label key={p.key} className="team-permission-row"><span><strong>{permissionLabel(t, p.key, p.label)}</strong><small>{permissionDescription(t, p.key, p.description)}</small></span>
                <input type="checkbox" aria-label={permissionLabel(t, p.key, p.label)} checked={selected.has(p.key)} disabled={readonly} onChange={e => updateKeys([p.key], e.target.checked)} /></label>)}
            </section> : <p role="status">{t('listNoMatches')}</p>}
          </div>
        </section>}
        <div className="team-access-summary">
          <strong>{t('roleMfaTitle')}</strong><p aria-live="polite">{roleMfaLabel(t, systemName, selected, requireMfa, fiscalOnly)}</p>
          {minimum === 'optional' && canManage && <label className="team-permission-row"><span>{t('roleMfaEnforce')}</span><input type="checkbox" checked={requireMfa} disabled={busy} onChange={e => setRequireMfa(e.target.checked)} /></label>}
          {minimum !== 'none' && <small>{t(minimum === 'optional' ? 'roleMfaAccountNote' : 'roleMfaMinimumNote')}</small>}
          <p>{t('teamRightCount').replace('{count}', String(selected.size))}</p>
          {(points || !customize || role) && <><strong>{t('teamAccessPoints')}</strong><p>{t(selected.has('orders.manage') || selected.has('payments.manage') ? 'teamPosPinNeeded' : 'teamPosPinUnneeded')}</p></>}
        </div>
        {role && onDeleted && canManage && !role.is_system_default && <Button variant="danger" disabled={busy || role.user_count > 0} title={role.user_count ? t('cannotDeleteWithUsers') : undefined} onClick={() => setConfirm('delete')}>{t('deleteRole')}</Button>}
        {error === 'foody_licence_required' ? <LicenceDenied rid={rid} /> : error && <p role="alert" className="team-error">{error}</p>}
      </div>
    </TeamEditor>
    <ConfirmDialog open={confirm !== null} onOpenChange={open => { if (!open) setConfirm(null); }}
      title={t(confirm === 'delete' ? 'deleteRole' : 'discardUnsavedChanges')} description={confirm === 'delete' ? t('deleteRoleConfirm').replace('{name}', role?.name ?? '') : t('discardUnsavedChanges')}
      confirmLabel={t(confirm === 'delete' ? 'deleteRole' : 'discardChanges')} cancelLabel={t('cancel')} danger={confirm === 'delete'}
      onConfirm={() => { if (confirm === 'delete') void remove(); else onClose(); }} />
  </>;
}
