'use client';

import type { ReactNode } from 'react';
import { ChevronDown, Moon, Store, Sun } from 'lucide-react';
import FoodyLogo from '@/components/brand/FoodyLogo';
import { useI18n } from '@/lib/i18n';
import { useTheme } from '@/lib/theme-context';
import './setup-account.css';

/** The invitation header and its independent language and appearance controls. */
export function SetupLayout({ children }: { children: ReactNode }) {
  const { t, locale, direction, setLocale } = useI18n();
  const { theme, toggleTheme } = useTheme();
  return <div className="setup-shell" lang={locale} dir={direction}>
    <header className="setup-header">
      <div className="setup-header-inner">
        <FoodyLogo variant="lockup" width={108} />
        <div className="setup-preferences">
          <div className="setup-language">
            <label className="sr-only" htmlFor="setup-language">{t('language')}</label>
            <select id="setup-language" value={locale} onChange={event => setLocale(event.target.value as typeof locale)}>
              <option value="en" lang="en">English</option>
              <option value="fr" lang="fr">Français</option>
              <option value="he" lang="he">עברית</option>
            </select>
            <ChevronDown size={15} aria-hidden />
          </div>
          <button className="setup-theme" type="button" onClick={toggleTheme} aria-label={t(theme === 'dark' ? 'lightMode' : 'darkMode')}>
            {theme === 'dark' ? <Sun size={19} aria-hidden /> : <Moon size={19} aria-hidden />}
          </button>
        </div>
      </div>
    </header>
    <main className="setup-main">{children}</main>
  </div>;
}

/** The invitation context and segmented progress accompany the active step. */
export function SetupCard({ restaurant, email, steps = [], current = 0, children }: {
  restaurant?: string;
  email?: string;
  steps?: readonly string[];
  current?: number;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return <>
    {steps.length > 0 && <ol className="setup-steps" aria-label={t('completeYourSetup')}>
      {steps.map((key, index) => <li key={key} aria-current={index === current ? 'step' : undefined} data-completed={index < current}>
        <span className="sr-only">{t(key)}</span>
      </li>)}
    </ol>}
    <div className="setup-card">
      {(restaurant || email) && <section className="setup-context" aria-label={t('setupInvitation')}>
        <Store className="setup-context-icon" size={24} strokeWidth={1.6} aria-hidden />
        <div>
          <p className="setup-restaurant"><bdi>{restaurant || t('setupInvitation')}</bdi></p>
          {email && <p className="setup-address"><bdi dir="ltr">{email}</bdi></p>}
        </div>
      </section>}
      {children}
    </div>
  </>;
}
