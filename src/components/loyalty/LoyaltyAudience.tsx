'use client';

import { Plus, X } from 'lucide-react';
import { Button, ChoiceRow, Field, Input } from '@/components/ds';
import { useI18n } from '@/lib/i18n';
import { validTester, type LoyaltyProgramDraft } from '@/lib/loyalty-program';

interface Props {
  draft: LoyaltyProgramDraft;
  wasPilot: boolean;
  locked: boolean;
  frozen: boolean;
  update: (change: Partial<LoyaltyProgramDraft>) => void;
}

export default function LoyaltyAudience({ draft, wasPilot, locked, frozen, update }: Props) {
  const { t } = useI18n();
  const { pilot, pilotEmails, tester, resetPilot } = draft;
  const email = tester.trim().toLowerCase();
  const full = pilotEmails.length >= 100;
  const duplicate = pilotEmails.includes(email);
  const valid = !full && !duplicate && validTester(email);
  function add() {
    if (valid && !frozen) update({ tester: '', pilotEmails: [...pilotEmails, email] });
  }
  return <fieldset disabled={frozen} className="min-w-0 space-y-3">
    <legend className="mb-2 font-semibold">{t('pilotAudience')}</legend>
    <div className="grid min-w-0 gap-2 md:grid-cols-2">
      <ChoiceRow type="radio" name="audience" label={t('pilotPublic')} aria-label={t('pilotPublic')}
        checked={!pilot} description={t('pilotAll')} onChange={() => update({ pilot: false, resetPilot: wasPilot, tester: '' })} />
      <ChoiceRow type="radio" name="audience" label={t('pilotMode')} aria-label={t('pilotMode')}
        disabled={!wasPilot && locked} checked={pilot} description={t(!wasPilot && locked ? 'pilotLock' : 'pilotDescription')}
        onChange={() => update({ pilot: true, resetPilot: false })} />
    </div>
    {pilot && <div className="space-y-3 rounded-r-lg bg-[var(--surface-2)] p-4">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1 basis-56">
          <Field label={t('pilotTesters')}>
            <Input type="email" dir="ltr" autoComplete="off" spellCheck={false} maxLength={254} disabled={full}
              value={tester} placeholder="nom@example.com" aria-label={t('pilotTesters')} aria-describedby="pilot-email-hint"
              onChange={event => update({ tester: event.target.value })}
              onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); add(); } }} />
          </Field>
        </div>
        <Button type="button" disabled={!valid} onClick={add}><Plus aria-hidden="true" />{t('pilotAdd')}</Button>
        <span dir="ltr" className="self-end py-2 text-sm tabular-nums text-[var(--fg-muted)]">{pilotEmails.length} / 100</span>
      </div>
      <p id="pilot-email-hint" aria-live="polite" className="text-sm text-[var(--fg-muted)]">
        {email ? t(duplicate ? 'pilotAlready' : valid ? 'pilotPending' : 'pilotInvalid') : !pilotEmails.length ? t('pilotEmpty') : null}
      </p>
      {!!pilotEmails.length && <ul className="flex max-h-52 flex-wrap gap-2 overflow-auto p-1">
        {pilotEmails.map(address => <li key={address} className="flex min-w-0 max-w-full items-center rounded-r-md bg-[var(--surface)] ps-3 text-sm">
          <bdi dir="ltr" className="break-all">{address}</bdi>
          <Button type="button" variant="ghost" icon aria-label={t('pilotRemove') + ' ' + address}
            onClick={() => update({ pilotEmails: pilotEmails.filter(a => a !== address) })}><X aria-hidden="true" /></Button>
        </li>)}
      </ul>}
      <p className="text-sm text-[var(--fg-muted)]">{t('pilotHint')}</p>
    </div>}
    {wasPilot && pilot && <ChoiceRow type="checkbox" label={t('pilotRestart')} checked={resetPilot}
      onChange={event => update({ resetPilot: event.target.checked })} />}
    {resetPilot && <p role="alert" className="border-s-2 border-[var(--warning-500)] ps-3 text-sm">{t('pilotWarning')}</p>}
  </fieldset>;
}
