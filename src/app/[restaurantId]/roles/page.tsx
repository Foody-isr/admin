'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import { Lock } from 'lucide-react';
import { PermissionSetEditor } from '@/components/team/PermissionSetEditor';
import { TeamPageHeader, TeamSearch } from '@/components/team/TeamWorkspace';
import { TeamPasscodesDrawer } from '@/components/team/TeamPasscodesDrawer';
import { DataTable, DataTableHead, DataTableHeadCell, DataTableBody, DataTableRow, DataTableCell } from '@/components/data-table';
import { RestaurantRequestGuard } from '@/lib/restaurant-request-state';
import { useI18n } from '@/lib/i18n';
import { useFiscalMFAOnly } from '@/lib/use-fiscal-mfa-only';
import {
  permissionDomainLabel,
  roleDisplayName,
  roleMfaLabel,
} from '@/lib/permission-i18n';
import { usePermissions } from '@/lib/permissions-context';
import { Button } from '@/components/ds';
import {
  listRoles,
  listPermissions,
  RestaurantRole,
  PermissionGroup,
} from '@/lib/api';

/** Restaurant-scoped permission sets, displayed as the Square reference list. */
export default function RolesPage() {
  const { restaurantId } = useParams();
  const rid = Number(restaurantId);
  const { t, locale } = useI18n();
  const fiscalOnly = useFiscalMFAOnly();
  const { hasAnyPermission } = usePermissions();
  const canManage = hasAnyPermission('roles.manage');
  const canViewStaff = hasAnyPermission('staff.view', 'staff.manage');
  const [search, setSearch] = useState('');
  const [passcodesOpen, setPasscodesOpen] = useState(false);

  const [roles, setRoles] = useState<RestaurantRole[]>([]);
  const [permissionGroups, setPermissionGroups] = useState<PermissionGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [showEditor, setShowEditor] = useState(false);
  const [editingRole, setEditingRole] = useState<RestaurantRole | null>(null);

  const [loadError, setLoadError] = useState('');
  const requestGuard = useRef(new RestaurantRequestGuard());
  requestGuard.current.enterRestaurant(rid);

  const reload = useCallback(async () => {
    const guard = requestGuard.current;
    const token = guard.begin(rid);
    setLoading(true);
    setLoadError('');
    try {
      const [availableRoles, groups] = await Promise.all([listRoles(rid), listPermissions()]);
      if (guard.isCurrent(token)) {
        setRoles(availableRoles);
        setPermissionGroups(groups);
      }
    } catch (reason: unknown) {
      if (guard.isCurrent(token)) setLoadError(reason instanceof Error ? reason.message : t('couldNotLoad'));
    } finally {
      if (guard.isCurrent(token)) setLoading(false);
    }
  }, [rid, t]);
  useEffect(() => {
    const guard = requestGuard.current;
    setRoles([]);
    setPermissionGroups([]);
    setShowEditor(false);
    setPasscodesOpen(false);
    void reload();
    return () => guard.invalidate();
  }, [reload]);

  function openCreate() { setEditingRole(null); setShowEditor(true); }
  function openEdit(role: RestaurantRole) { setEditingRole(role); setShowEditor(true); }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20" role="status" aria-label={t('loading')}>
        <div className="animate-spin w-8 h-8 border-4 border-brand-500 border-t-transparent rounded-full" />
      </div>
    );
  }

  const filteredRoles = roles.filter(role => roleDisplayName(t, role.name, role.is_system_default).toLocaleLowerCase(locale).includes(search.trim().toLocaleLowerCase(locale)))
    .sort((a, b) => roleDisplayName(t, a.name, a.is_system_default).localeCompare(roleDisplayName(t, b.name, b.is_system_default), locale));
  const accessLabel = (role: RestaurantRole) => Array.from(new Set(role.permissions.map(permission => permissionDomainLabel(t, permission.permission.split('.')[0])))).join(', ') || '—';

  return (
    <div className="team-surface team-permissions">
      <TeamPageHeader title={t('teamPermissions')}>
        {canManage && <Button onClick={openCreate} disabled={!!loadError}>{t('teamCreatePermissions')}</Button>}
      </TeamPageHeader>
      <section className="team-passcodes" aria-labelledby="team-passcodes-heading">
        <span className="team-passcodes-icon"><Lock aria-hidden /></span>
        <div className="team-passcodes-copy"><h2 id="team-passcodes-heading">{t('teamPasscodes')}</h2><p>{t('teamPasscodesDescription')}</p></div>
        {canViewStaff && <Button variant="secondary" className="team-secondary" onClick={() => setPasscodesOpen(true)}>{t('teamManagePasscodes')}</Button>}
      </section>
      <section className="team-toolbar" aria-label={t('listTools')}><TeamSearch label={t('teamFilterPermissions')} value={search} onChange={setSearch} /></section>
      {loadError && <div role="alert" className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-[var(--danger-50)] p-4 text-[var(--danger-500)]"><span>{loadError}</span><Button variant="secondary" onClick={() => void reload()}>{t('retry')}</Button></div>}
      {!loadError && <DataTable className="team-table team-roles-table">
        <DataTableHead><DataTableHeadCell>{t('name')}</DataTableHeadCell><DataTableHeadCell>{t('teamAccess')}</DataTableHeadCell><DataTableHeadCell>{t('roleMfaTitle')}</DataTableHeadCell><DataTableHeadCell align="right">{t('teamMembers')}</DataTableHeadCell></DataTableHead>
        <DataTableBody>{filteredRoles.map((role, index) => <DataTableRow key={role.id} index={index}>
          <DataTableCell mobilePrimary><button type="button" className="team-role-name" aria-haspopup="dialog" onClick={() => openEdit(role)}>{roleDisplayName(t, role.name, role.is_system_default)}</button></DataTableCell>
          <DataTableCell mobileLabel={t('teamAccess')}><span className="team-role-access" title={accessLabel(role)}>{t('teamRightCount').replace('{count}', String(role.permissions.length))} · {accessLabel(role)}</span></DataTableCell>
          <DataTableCell mobileLabel={t('roleMfaTitle')}>{roleMfaLabel(t, role.is_system_default ? role.name : '', role.permissions.map(p => p.permission), role.require_mfa, fiscalOnly)}</DataTableCell>
          <DataTableCell mobileLabel={t('teamMembers')} align="right" className="tabular-nums">{role.user_count}</DataTableCell>
        </DataTableRow>)}</DataTableBody>
      </DataTable>}
      {!loadError && !filteredRoles.length && <p role="status" className="team-empty">{t(roles.length ? 'listNoMatches' : 'noRolesYet')}</p>}
      {passcodesOpen && canViewStaff && <TeamPasscodesDrawer key={rid} restaurantId={rid} onClose={() => setPasscodesOpen(false)} />}

      {showEditor && <PermissionSetEditor key={`${rid}:${editingRole?.id ?? 'new'}`} rid={rid} groups={permissionGroups} role={editingRole ?? undefined} canManage={canManage} fiscalOnly={fiscalOnly}
        onClose={() => setShowEditor(false)} onSaved={saved => {
          setRoles(previous => editingRole ? previous.map(role => role.id === saved.id ? saved : role) : [...previous, saved]);
          setShowEditor(false);
        }} onDeleted={id => { setRoles(previous => previous.filter(role => role.id !== id)); setShowEditor(false); }} />}
    </div>
  );
}
