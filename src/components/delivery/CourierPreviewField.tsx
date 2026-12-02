import { useId } from 'react';
import { Select } from '@/components/ds';

/** Chooses which stops and destinations the courier can consult in advance. */
export function CourierPreviewField({ full, onChange, disabled, planning = false, t }: {
  full: boolean;
  onChange: (full: boolean) => void;
  disabled?: boolean;
  planning?: boolean;
  t: (key: string) => string;
}) {
  const id = useId();
  return <div className="space-y-1.5">
    <label htmlFor={id} className="block text-fs-sm font-medium">{t('courierPreviewAccess')}</label>
    <Select id={id} disabled={disabled} value={full ? 'full' : 'progressive'} onChange={event => onChange(event.target.value === 'full')} aria-describedby={`${id}-help`}>
      <option value="full">{t('courierPreviewFull')}</option>
      <option value="progressive">{t('courierPreviewProgressive')}</option>
    </Select>
    <p id={`${id}-help`} className="text-fs-xs text-[var(--fg-muted)]">{t(full ? 'courierPreviewFullHelp' : 'courierPreviewProgressiveHelp')}</p>
    {planning && <p className="text-fs-xs text-[var(--fg-muted)]">{t('courierPreviewNewRoutes')}</p>}
  </div>;
}
