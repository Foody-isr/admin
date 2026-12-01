'use client';

import { useState, useRef, useId, useEffect, type Ref } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { ChevronDown, Search } from 'lucide-react';
import { useI18n } from '@/lib/i18n';
import { SelectionIndicator } from '@/components/ds/Selection';
import { cn } from '@/lib/utils';
import { inputFieldClass } from '@/components/ds/Input';

export interface SearchableSelectOption {
  value: string;
  label: string;
  sublabel?: string;
}

interface SearchableSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SearchableSelectOption[];
  placeholder?: string;
  searchLabel?: string;
  emptyLabel?: string;
  className?: string;
  disabled?: boolean;
  dropdown?: boolean;
  triggerRef?: Ref<HTMLButtonElement>;
}

/** Searchable single-value picker with keyboard selection and viewport-aware placement. */
export default function SearchableSelect({ value, onChange, options, placeholder, searchLabel, emptyLabel, className, disabled, dropdown, triggerRef }: SearchableSelectProps) {
  const { t, locale, direction } = useI18n();
  const label = placeholder ?? t('search');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useId();
  const selected = options.find(option => option.value === value);
  const needle = search.trim().toLocaleLowerCase(locale);
  const filtered = options.filter(option => option.label.toLocaleLowerCase(locale).includes(needle));
  const activeIndex = Math.min(active, Math.max(0, filtered.length - 1));
  const display = selected ? `${selected.label}${selected.sublabel && !dropdown ? ` (${selected.sublabel})` : ''}` : label;
  useEffect(() => { if (open) document.getElementById(`${list}-${activeIndex}`)?.scrollIntoView({block:'nearest'}); }, [activeIndex, list, open]);
  function select(option: SearchableSelectOption) { onChange(option.value); setOpen(false); setSearch(''); }
  return (
    <Popover.Root open={open} onOpenChange={next => { setOpen(next); setSearch(''); setActive(0); }}>
      <Popover.Trigger asChild>
        <button type="button" ref={triggerRef} data-filled={Boolean(selected)} disabled={disabled} aria-label={selected ? `${label} · ${display}` : label} className={cn(inputFieldClass, 'flex items-center gap-2 text-start', className)}>
          {!dropdown && <Search aria-hidden className="h-4 w-4 shrink-0 text-[var(--fg-subtle)]" />}
          <span className="min-w-0 flex-1 truncate">
            {dropdown && selected && <span className="block text-sm font-semibold" data-select-label>{label}</span>}
            {display}
          </span>
          {dropdown && <ChevronDown aria-hidden className="h-4 w-4 shrink-0 text-[var(--fg-subtle)]" />}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={4} collisionPadding={8} dir={direction}
          onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus(); }}
          className="z-[70] flex w-[var(--radix-popover-trigger-width)] min-w-[220px] max-w-[calc(100vw-16px)] max-h-[var(--radix-popover-content-available-height)] flex-col rounded-r-md border border-[var(--line)] bg-[var(--surface)] p-2 text-[var(--fg)] shadow-2">
          <input ref={input} className={cn(inputFieldClass, 'shrink-0')} role="combobox" aria-label={searchLabel ?? label} aria-controls={list} aria-expanded={open} aria-autocomplete="list" aria-activedescendant={filtered.length ? `${list}-${activeIndex}` : undefined}
            placeholder={searchLabel ?? label} value={search} onChange={event => { setSearch(event.target.value); setActive(0); }}
            onKeyDown={event => {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setActive(index => Math.max(0, Math.min(filtered.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))); }
              if (event.key === 'Enter' && filtered[activeIndex]) { event.preventDefault(); select(filtered[activeIndex]); }
            }} />
          <div id={list} role="listbox" aria-label={label} className="mt-2 min-h-0 max-h-60 overflow-y-auto">
            {filtered.map((option, index) => <div key={option.value} id={`${list}-${index}`} role="option" aria-selected={option.value === value}
              onMouseDown={event => event.preventDefault()} onClick={() => select(option)} onMouseMove={() => setActive(index)}
              className={cn('flex min-h-12 cursor-pointer items-center gap-4 border-b border-[var(--line)] px-2 py-3 text-fs-sm last:border-0', index === activeIndex && 'bg-[var(--surface-2)]', option.value === value && 'text-[var(--brand-ink)] font-semibold')}>
              <span className="min-w-0 flex-1 break-words">{option.label}{option.sublabel && <span className="block text-fs-xs font-normal text-[var(--fg-muted)]">{option.sublabel}</span>}</span>
              <SelectionIndicator checked={option.value === value} />
            </div>)}
          </div>
          {!filtered.length && <p role="status" className="p-3 text-fs-sm text-[var(--fg-muted)]">{emptyLabel ?? t('noResults')}</p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
