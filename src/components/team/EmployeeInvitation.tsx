'use client';

import { useEffect, useId, useRef, useState, type ComponentPropsWithoutRef, type FormEvent } from 'react';
import { ChevronRight, CircleCheck, Info } from 'lucide-react';
import { Button, ConfirmDialog } from '@/components/ds';
import { LicenceDenied } from '@/components/billing/Entitlements';
import SearchableSelect from '@/components/SearchableSelect';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { TeamEditor } from './TeamWorkspace';
import { StaffJobsFields } from './StaffJobsFields';
import { PermissionSetEditor } from './PermissionSetEditor';
import { ApiError, getRestaurant, inviteStaff, listPermissions, type InviteEmailStatus, type PermissionGroup, type RestaurantRole, type StaffJob } from '@/lib/api';
import { permissionLabel, roleDisplayDescription, roleDisplayName, roleMfaLabel } from '@/lib/permission-i18n';
import { useI18n } from '@/lib/i18n';
import { useFiscalMFAOnly } from '@/lib/use-fiscal-mfa-only';

interface Props {
  rid: number;
  roles: RestaurantRole[];
  jobs: StaffJob[];
  canManageRoles: boolean;
  onRoleSaved: (role: RestaurantRole) => void;
  onJobSaved: (job: StaffJob) => void;
  onClose: () => void;
  onInvited: (email: string, status: InviteEmailStatus) => void;
}

function ProfileField({ label, hint, wide, ...input }: ComponentPropsWithoutRef<'input'> & { label: string; hint?: string; wide?: boolean }) {
  const id = useId();
  return <div className={wide ? 'team-profile-field team-span' : 'team-profile-field'} data-hint={hint ? true : undefined}>
    <input {...input} id={id} placeholder=" " />
    <label htmlFor={id}>{label}</label>
    {hint && <Tooltip>
      <TooltipTrigger asChild><button type="button" className="team-profile-info" aria-label={hint}><Info aria-hidden /></button></TooltipTrigger>
      <TooltipContent sideOffset={6} className="max-w-64">{hint}</TooltipContent>
    </Tooltip>}
  </div>;
}

/** Invites an employee after the manager reviews their profile, jobs and access. */
export function EmployeeInvitation({ rid, roles, jobs, canManageRoles, onRoleSaved, onJobSaved, onClose, onInvited }: Props) {
  const { t, locale } = useI18n();
  const fiscalOnly = useFiscalMFAOnly();
  const [profile, setProfile] = useState({ first: '', last: '', email: '', phone: '', reference: '' });
  const [ids, setIds] = useState<number[]>([]);
  const [roleId, setRoleId] = useState<number | null>(null);
  const [step, setStep] = useState(0), [reviewEdit, setReviewEdit] = useState(false);
  const [groups, setGroups] = useState<PermissionGroup[] | null>(null);
  const [setEditor, setSetEditor] = useState<{ role?: RestaurantRole } | null>(null);
  const [discard, setDiscard] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [restaurantName, setRestaurantName] = useState('');
  const editorTrigger = useRef<HTMLButtonElement | null>(null);
  const setPicker = useRef<HTMLButtonElement>(null);
  const alive = useRef(true), lock = useRef(false);
  useEffect(() => {
    alive.current = true;
    let active = true;
    getRestaurant(rid).then(r => { if (active) setRestaurantName(r.name); }).catch(() => { /* The request and displayed identifier still refer to this restaurant. */ });
    return () => { alive.current = false; active = false; };
  }, [rid]);
  useEffect(() => {
    if (!setEditor || groups || !canManageRoles) return;
    let active = true;
    listPermissions().then(result => {
      if (active) setGroups(result);
    }).catch(() => {
      if (active) {
        setSetEditor(null);
        setError(t('couldNotLoad'));
      }
    });
    return () => { active = false; };
  }, [canManageRoles, groups, setEditor, t]);
  const requestedEditor = canManageRoles ? setEditor : null;
  const loadingRights = Boolean(requestedEditor && !groups);
  const role = roles.find(r => r.id === roleId);
  const roleName = role ? roleDisplayName(t, role.name, role.is_system_default) : '';
  const roleKeys = role?.permissions.map(p => p.permission) ?? [];
  const mfa = role && roleMfaLabel(t, role.is_system_default ? role.name : '', roleKeys, role.require_mfa, fiscalOnly);
  const location = restaurantName || `${t('restaurant')} #${rid}`;
  const fullName = [profile.first.trim(), profile.last.trim()].filter(Boolean).join(' ');
  const steps = ['teamProfile', 'teamJobs', 'teamAccess', 'teamReview'].map(t);
  const descriptions = ['teamProfileHint', 'teamJobsHint', 'teamAccessHint'].map(key => t(key).replace('{name}', () => profile.first.trim()));
  const selectedJobs = ids.filter(Boolean);
  const countLabel = (n: number) => t('teamRightCount').replace('{count}', String(n));
  const roleOptions = roles.map(r => ({ value: String(r.id), label: roleDisplayName(t, r.name, r.is_system_default), sublabel: countLabel(r.permissions.length) }))
    .sort((a, b) => a.label.localeCompare(b.label, locale));
  if (canManageRoles) roleOptions.unshift({ value: 'new', label: t('teamCreatePermissions'), sublabel: '' });
  const update = (key: keyof typeof profile, value: string) => setProfile(previous => ({ ...previous, [key]: value }));
  function go(n: number) { setError(''); setSetEditor(null); setStep(n); }
  function close() {
    if (lock.current) return;
    setSetEditor(null);
    if (Object.values(profile).some(Boolean) || selectedJobs.length || roleId) setDiscard(true);
    else onClose();
  }
  function openSetEditor(trigger: HTMLButtonElement | null, editedRole?: RestaurantRole) {
    editorTrigger.current = trigger;
    setError('');
    setSetEditor({ role: editedRole });
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (lock.current || requestedEditor) return;
    setError('');
    if (!profile.first.trim() || fullName.length > 120) { go(0); setError(t('staffProfileInvalid')); return; }
    if (step === 1 && ids.some((id, i) => !id && (i > 0 || ids.length > 1))) { setError(t('teamIncompleteJob')); return; }
    if (step >= 2 && !role) { setError(t('teamChooseSet')); return; }
    if (step < 3) { go(reviewEdit ? 3 : step + 1); setReviewEdit(false); return; }
    if (!role) return;
    lock.current = true; setBusy(true);
    try {
      const email = profile.email.trim();
      const { emailStatus } = await inviteStaff(rid, { full_name: fullName, email, phone: profile.phone.trim() || undefined, employee_reference: profile.reference.trim(), job_ids: selectedJobs, role_id: role.id });
      if (alive.current) onInvited(email, emailStatus);
    } catch (cause) {
      if (alive.current) setError(cause instanceof ApiError && cause.message === 'employee already belongs to this restaurant' ? t('teamAlreadyMember') : cause instanceof Error ? cause.message : t('failedToInvite'));
    } finally { lock.current = false; if (alive.current) setBusy(false); }
  }
  const reviewLine = (index: number, details: string[]) => <button type="button" className="team-review-line" disabled={busy} onClick={() => { setReviewEdit(true); go(index); }}>
    <span className="team-review-icon" aria-hidden><CircleCheck /></span>
    <span className="team-review-summary">
      <strong>{steps[index]}</strong>
      <small dir="auto">{details.filter(Boolean).join(' · ')}</small>
    </span>
    <ChevronRight className="team-review-edit rtl:rotate-180" aria-hidden />
  </button>;
  return <>
    <TeamEditor title={steps[step]} description={descriptions[step]} steps={steps} step={step} busy={busy} onClose={close}
      onBack={step ? () => { go(reviewEdit ? 3 : step - 1); setReviewEdit(false); } : undefined}
      actions={<Button type="submit" form="invite-team-member" disabled={busy || loadingRights} title={step === 3 ? t('teamSendInvitation') : undefined}>
        {t(step === 3 ? 'ok' : 'next')}
        {step === 3 && <span className="sr-only"> · {t(busy ? 'inviting' : 'teamSendInvitation')}</span>}
      </Button>}>
      <form id="invite-team-member" onSubmit={event => void submit(event)} className="team-form team-invite-form">
        {step === 0 && <div className="team-form-fields">
          <ProfileField label={t('teamPreferredName')} hint={t('teamInviteFirstNameInfo')} required autoComplete="given-name" maxLength={120} value={profile.first} onChange={e => update('first', e.target.value)} />
          <ProfileField label={t('teamFamilyName')} autoComplete="family-name" maxLength={120} value={profile.last} onChange={e => update('last', e.target.value)} />
          <ProfileField label={t('phoneNumber')} hint={t('teamInvitePhoneInfo')} type="tel" autoComplete="tel" dir="ltr" maxLength={40} value={profile.phone} onChange={e => update('phone', e.target.value)} />
          <ProfileField label={t('teamInviteEmail')} hint={t('teamInviteEmailInfo')} required type="email" autoComplete="email" dir="ltr" value={profile.email} onChange={e => update('email', e.target.value)} />
          <ProfileField label={t('teamInviteReference')} wide maxLength={64} value={profile.reference} onChange={e => update('reference', e.target.value)} />
        </div>}
        {step === 1 && <StaffJobsFields rid={rid} jobs={jobs} ids={ids} invitation onChange={setIds} onJobSaved={onJobSaved} />}
        {step === 2 && <>
          <section className="team-set-selection" aria-labelledby="invite-assign-permissions" aria-busy={loadingRights}>
            <h2 id="invite-assign-permissions">{t('teamAssignSet')}</h2>
            <SearchableSelect dropdown triggerRef={setPicker} value={role ? String(role.id) : ''} options={roleOptions} placeholder={t('teamPermissionSet')}
              searchLabel={t('teamFilterPermissions')} emptyLabel={t('listNoMatches')} className="team-set-picker" disabled={loadingRights}
              onChange={selected => {
                if (selected === 'new') { if (canManageRoles) openSetEditor(setPicker.current); return; }
                setRoleId(Number(selected));
                setError('');
              }} />
            {canManageRoles && role && <Button className="team-set-edit" type="button" variant="secondary" disabled={loadingRights} onClick={event => openSetEditor(event.currentTarget, role)}>
              {t('editRole').replace('{name}', () => roleName)}
            </Button>}
          </section>
          <dl className="team-invite-access">
            <div><dt>{t('teamLocation')}</dt><dd dir="auto">{location}</dd></div>
            {role && <>
              <div><dt>{t('teamAccessPoints')}</dt><dd>{t(roleKeys.includes('orders.manage') || roleKeys.includes('payments.manage') ? 'teamPosPinNeeded' : 'teamPosPinUnneeded')}</dd></div>
              <div><dt>{t('roleMfaTitle')}</dt><dd>{mfa}{!fiscalOnly && <small>{t('roleMfaAccountNote')}</small>}</dd></div>
            </>}
          </dl>
          {role && <details className="team-invite-rights">
            <summary>{countLabel(roleKeys.length)}</summary>
            {role.description && <p>{roleDisplayDescription(t, role.name, role.description, role.is_system_default)}</p>}
            <ul>{roleKeys.map(key => <li key={key}>{permissionLabel(t, key, key)}</li>)}</ul>
          </details>}
        </>}
        {step === 3 && <div className="team-review">
          {reviewLine(0, [fullName, profile.email.trim(), profile.phone.trim(), profile.reference.trim()])}
          {reviewLine(1, [selectedJobs.map(id => jobs.find(j => j.id === id)?.name).filter(Boolean).join(' · ') || t('teamNoJob')])}
          {reviewLine(2, [roleName, countLabel(roleKeys.length), location])}
        </div>}
        {error === 'foody_licence_required' ? <LicenceDenied rid={rid} /> : error && <p className="team-error" role="alert">{error}</p>}
      </form>
    </TeamEditor>
    {requestedEditor && groups && <PermissionSetEditor rid={rid} role={requestedEditor.role} groups={groups} canManage={canManageRoles} returnFocusRef={editorTrigger}
      fiscalOnly={fiscalOnly} onClose={() => setSetEditor(null)} onSaved={saved => {
        onRoleSaved(saved);
        if (!requestedEditor.role) setRoleId(saved.id);
        setSetEditor(null);
      }} />}
    <ConfirmDialog open={discard} onOpenChange={setDiscard} title={t('discardUnsavedChanges')} description={t('discardUnsavedChanges')} confirmLabel={t('discardChanges')} cancelLabel={t('cancel')} onConfirm={onClose} />
  </>;
}
