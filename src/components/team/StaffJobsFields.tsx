'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ds';
import Modal from '@/components/Modal';
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ApiError, saveStaffJob, type StaffJob } from '@/lib/api';
import { useI18n } from '@/lib/i18n';

interface Props {
  rid: number; jobs: StaffJob[]; ids: number[]; disabled?: boolean;
  onChange: (ids: number[]) => void; onJobSaved: (job: StaffJob) => void;
}

/** Ordered job assignments and a restaurant-scoped catalogue editor. */
export function StaffJobsFields({ rid, jobs, ids, disabled, onChange, onJobSaved }: Props) {
  const { t, locale, direction } = useI18n();
  const jobFieldId = useId();
  const [edit, setEdit] = useState<{ index: number; id?: number } | null>(null);
  const [name, setName] = useState(''), [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const rows = ids.length ? ids : [0];
  const options = [...jobs].sort((a, b) => a.name.localeCompare(b.name, locale));
  function replace(index: number, id: number) { onChange(rows.map((value, i) => i === index ? id : value)); }
  function open(index: number, job?: StaffJob) {
    setEdit({index, id:job?.id}); setName(job?.name ?? ''); setError('');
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
    {rows.map((id, index) => <div className="team-job" key={index}>
      <div className="team-job-field">
        <label htmlFor={`${jobFieldId}-${index}`}>{t(index === 0 ? 'teamPrimaryJob' : 'teamAdditionalJob')}</label>
        <Select dir={direction} value={String(id)} disabled={disabled} onValueChange={value => {
          if (value === 'new') open(index);
          // The hidden form select can emit an empty value while adding a new option.
          else if (value !== '') replace(index, Number(value));
        }}>
          <SelectTrigger id={`${jobFieldId}-${index}`} className="team-job-trigger">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="team-job-options">
            <SelectItem value="0">{t('teamChooseJob')}</SelectItem>
            {options.map(job => <SelectItem key={job.id} value={String(job.id)} disabled={id !== job.id && ids.includes(job.id)}>{job.name}</SelectItem>)}
            <SelectSeparator />
            <SelectItem value="new" className="font-semibold">{t('teamCreateJob')}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {(id > 0 || index > 0) && <div className="team-job-actions">
        {id > 0 && <button type="button" disabled={disabled} onClick={() => open(index, jobs.find(j => j.id === id))}>{t('teamEditJob')}</button>}
        {index > 0 && <button type="button" disabled={disabled} onClick={() => onChange(ids.filter((_, i) => i !== index))}>{t('remove')}</button>}
      </div>}
    </div>)}
    {ids.length > 0 && ids.length < 32 && ids.every(Boolean) && <button className="team-text-action" type="button" disabled={disabled} onClick={() => onChange([...ids, 0])}>{t('teamAddJob')}</button>}
    {edit && <Modal size="xl" onClose={() => setEdit(null)} closeDisabled={busy} title={t(edit.id ? 'teamEditJob' : 'teamCreateJob')}>
      <div className="team-form"><label className="team-field"><span>{t('teamJobTitle')}</span><input maxLength={80} autoFocus value={name} disabled={busy} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }} /></label>
        {edit.id && <p>{t('teamSharedJob')}</p>}{error && <p role="alert" className="team-error">{error}</p>}
        <Button type="button" disabled={!name.trim() || busy} onClick={() => void save()}>{t(busy ? 'saving' : 'save')}</Button>
      </div>
    </Modal>}
  </div>;
}
