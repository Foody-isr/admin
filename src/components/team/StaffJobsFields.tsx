'use client';

import { useEffect, useId, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { ChevronDown, ChevronRight, Info } from 'lucide-react';
import { Button } from '@/components/ds';
import Modal from '@/components/Modal';
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ApiError, saveStaffJob, type StaffJob } from '@/lib/api';
import { useI18n } from '@/lib/i18n';

interface Props {
  rid: number; jobs: StaffJob[]; ids: number[]; disabled?: boolean;
  invitation?: boolean;
  onChange: (ids: number[]) => void; onJobSaved: (job: StaffJob) => void;
}

function InvitationJobPicker({ id, label, available, job, clearable, disabled, onSelect, onCreate }: {
  id: string;
  label: string;
  available: StaffJob[];
  job?: StaffJob;
  clearable: boolean;
  disabled?: boolean;
  onSelect: (id: number) => void;
  onCreate: (name: string) => void;
}) {
  const { t, locale, direction } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const anchor = useRef<HTMLDivElement>(null);
  const list = `${id}-jobs`;
  const needle = (query ?? '').trim().toLocaleLowerCase(locale);
  const options = [
    { id: 'new', name: t('teamInviteCreateJob') },
    ...available.filter(option => option.name.toLocaleLowerCase(locale).includes(needle)),
    ...(clearable && !needle ? [{ id: 0, name: t('teamNoJob') }] : []),
  ];
  const highlighted = Math.min(active, options.length - 1);
  useEffect(() => {
    if (open) document.getElementById(`${list}-${highlighted}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, list, highlighted]);

  function show(next: boolean) {
    setOpen(next);
    setQuery(null);
    setActive(0);
  }
  function select(value: string | number) {
    show(false);
    if (value === 'new') onCreate(query?.trim() ?? '');
    else if (typeof value === 'number') onSelect(value);
  }

  return <Popover.Root open={open} onOpenChange={show}>
    <Popover.Anchor asChild>
      <div className="team-job-choice" ref={anchor}>
        <input id={id} autoComplete="off" maxLength={80} disabled={disabled} dir="auto"
          role="combobox" aria-expanded={open} aria-autocomplete="list"
          aria-controls={open ? list : undefined} aria-activedescendant={open ? `${list}-${highlighted}` : undefined}
          value={query ?? job?.name ?? ''} placeholder={t('teamInviteJobPlaceholder')}
          onClick={event => {
            if (open) return;
            event.currentTarget.select();
            show(true);
          }}
          onChange={event => { setQuery(event.target.value); setActive(0); setOpen(true); }}
          onKeyDown={event => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              if (!open) { event.currentTarget.select(); show(true); return; }
              setActive(Math.max(0, Math.min(options.length - 1, highlighted + (event.key === 'ArrowDown' ? 1 : -1))));
            } else if (event.key === 'Enter') {
              event.preventDefault();
              if (open) select(options[highlighted].id);
              else show(true);
            }
          }} />
        {job && !open && <ChevronDown aria-hidden />}
      </div>
    </Popover.Anchor>
    <Popover.Portal>
      <Popover.Content id={list} role="listbox" aria-label={label} className="team-job-search-results" dir={direction} align="start" collisionPadding={8}
        onOpenAutoFocus={event => event.preventDefault()} onCloseAutoFocus={event => event.preventDefault()}
        onInteractOutside={event => { if (event.target instanceof Node && anchor.current?.contains(event.target)) event.preventDefault(); }}>
        {options.map((option, index) => <div role="option" aria-selected={option.id === (job?.id ?? 0)} key={option.id} id={`${list}-${index}`}
          data-active={index === highlighted || undefined} data-create={option.id === 'new' || undefined}
          onMouseDown={event => event.preventDefault()} onMouseMove={() => setActive(index)} onClick={() => select(option.id)}>
          <span dir="auto">{option.name}</span>
        </div>)}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

/** Ordered job assignments and a restaurant-scoped catalogue editor. */
export function StaffJobsFields({ rid, jobs, ids, disabled, invitation, onChange, onJobSaved }: Props) {
  const { t, locale, direction } = useI18n();
  const jobFieldId = useId();
  const [edit, setEdit] = useState<{ index: number; id?: number } | null>(null);
  const [name, setName] = useState(''), [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const rows = ids.length ? ids : [0];
  const options = [...jobs].sort((a, b) => a.name.localeCompare(b.name, locale));
  const hasRoom = rows.length < 32;
  const allAssigned = ids.length > 0 && ids.every(Boolean);
  function replace(index: number, id: number) { onChange(rows.map((value, i) => i === index ? id : value)); }
  function open(index: number, job?: StaffJob, query = '') {
    setEdit({index, id:job?.id}); setName(job?.name ?? query); setError('');
  }
  async function save() {
    if (!edit || lock.current || !name.trim()) return;
    lock.current = true; setBusy(true); setError('');
    try {
      const saved = await saveStaffJob(rid, name.trim(), edit.id);
      if (alive.current) { onJobSaved(saved); replace(edit.index, saved.id); setEdit(null); }
    } catch (cause) {
      if (alive.current) setError(t(cause instanceof ApiError && cause.status === 409 ? 'teamJobExists' : 'teamJobSaveFailed'));
    } finally { lock.current = false; if (alive.current) setBusy(false); }
  }
  return <div className="team-jobs">
    {rows.map((id, index) => {
      const fieldId = `${jobFieldId}-${index}`;
      const label = t(index === 0 ? 'teamPrimaryJob' : 'teamAdditionalJob');
      const job = jobs.find(item => item.id === id);
      return <div className="team-job" key={index}>
        <div className="team-job-field">
          <div className="team-job-label">
            <label htmlFor={fieldId}>{label}</label>
            {invitation && index === 0 && <Tooltip>
              <TooltipTrigger asChild><button type="button" className="team-job-info" aria-label={t('teamInvitePrimaryJobInfo')}><Info aria-hidden /></button></TooltipTrigger>
              <TooltipContent sideOffset={6} className="max-w-64">{t('teamInvitePrimaryJobInfo')}</TooltipContent>
            </Tooltip>}
          </div>
          {invitation ? <InvitationJobPicker id={fieldId} label={label} job={job} clearable={Boolean(job && rows.length === 1)}
            available={options.filter(option => option.id === id || !ids.includes(option.id))} disabled={disabled}
            onSelect={value => replace(index, value)} onCreate={query => open(index, undefined, query)} />
          : <Select dir={direction} value={String(id)} disabled={disabled} onValueChange={value => {
            if (value === 'new') open(index);
            // The hidden form select can emit an empty value while adding a new option.
            else if (value !== '') replace(index, Number(value));
          }}>
            <SelectTrigger id={fieldId} className="team-job-trigger">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="team-job-options">
              <SelectItem value="0">{t('teamChooseJob')}</SelectItem>
              {options.map(job => <SelectItem key={job.id} value={String(job.id)} disabled={id !== job.id && ids.includes(job.id)}>{job.name}</SelectItem>)}
              <SelectSeparator />
              <SelectItem value="new" className="font-semibold">{t('teamCreateJob')}</SelectItem>
            </SelectContent>
          </Select>}
        </div>
        {(job || index > 0) && <div className="team-job-actions">
          {job && <button type="button" disabled={disabled} onClick={() => open(index, job)}>{t(invitation ? 'teamInviteEditJob' : 'teamEditJob')}{invitation && <ChevronRight className="rtl:rotate-180" aria-hidden />}</button>}
          {index > 0 && <button type="button" disabled={disabled} onClick={() => onChange(ids.filter((_, i) => i !== index))}>{t('remove')}</button>}
        </div>}
      </div>;
    })}
    {hasRoom && (invitation || allAssigned) && <button className="team-text-action" type="button"
      disabled={disabled || (rows.length > 1 && !allAssigned)} onClick={() => onChange([...rows, 0])}>{t(invitation ? 'teamInviteAddJob' : 'teamAddJob')}</button>}
    {edit && <Modal size="xl" onClose={() => setEdit(null)} closeDisabled={busy} title={t(edit.id ? 'teamEditJob' : 'teamCreateJob')}>
      <div className="team-form"><label className="team-field"><span>{t('teamJobTitle')}</span><input maxLength={80} autoFocus value={name} disabled={busy} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }} /></label>
        {edit.id && <p>{t('teamSharedJob')}</p>}{error && <p role="alert" className="team-error">{error}</p>}
        <Button type="button" disabled={!name.trim() || busy} onClick={() => void save()}>{t(busy ? 'saving' : 'save')}</Button>
      </div>
    </Modal>}
  </div>;
}
