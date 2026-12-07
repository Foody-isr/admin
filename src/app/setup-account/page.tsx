'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, Check, CircleAlert, Download, LayoutGrid, LoaderCircle, Monitor, Tablet } from 'lucide-react';
import { Button, Input } from '@/components/ds';
import { PasswordField } from '@/components/PasswordField';
import { useMFA } from '@/components/MFAChallenge';
import { ApiError, getPosDownloads, logout, setupAccount, validateInviteToken, type POSDownloads, type ValidateInviteResponse } from '@/lib/api';
import { ScopedLocale, SUPPORTED_LOCALES, useI18n, type Locale } from '@/lib/i18n';
import { SetupCard, SetupLayout } from './SetupLayout';

type PosPlatform = 'ipad' | 'macos' | 'both';
type SetupStep = 'stepPassword' | 'stepYourInfo' | 'stepPOSCode' | 'stepRestaurant' | 'stepPOS';
type InviteState = { data: ValidateInviteResponse } | { error: string; retry?: boolean };

const POS_PIN_LENGTH = 4;

function setupErrorKey(error: unknown): string | undefined {
  const codes: Record<string, string> = {
    setup_invite_invalid: 'invalidOrExpiredInvitation',
    setup_invite_used: 'setupInviteUsed',
    setup_invite_expired: 'setupInviteExpired',
    setup_invite_inactive: 'setupInviteInactive',
    setup_invite_context_missing: 'setupInviteResend',
    setup_pos_pin_invalid: 'setupPOSCodeInvalid',
    setup_pos_pin_in_use: 'setupPOSCodeInUse',
    setup_permissions_changed: 'setupPermissionsChanged',
    setup_password_too_long: 'setupPasswordTooLong',
    'POS code must contain 4 to 6 digits': 'setupPOSCodeInvalid',
    'POS code must contain exactly 4 digits': 'setupPOSCodeInvalid',
    'this POS code is already used in the restaurant': 'setupPOSCodeInUse',
    'Sign-in cancelled': 'mfaSetupResume',
  };
  if (!(error instanceof Error)) return undefined;
  return codes[error.message] ?? (error instanceof ApiError && error.details ? codes[error.details] : undefined);
}

function supportedLocale(value?: string | null) {
  return SUPPORTED_LOCALES.find(locale => locale === value);
}

function SetupStatus({ error, retry }: { error?: string; retry?: () => void }) {
  const { t } = useI18n();
  return <SetupCard>
    {error ? <>
      <div className="setup-state-icon" data-error aria-hidden><CircleAlert size={22} /></div>
      <h1 className="setup-title">{t(retry ? 'setupCouldNotVerify' : 'invalidInvitation')}</h1>
      <p className="setup-hint" role="alert">{t(error)}</p>
      <div className="setup-actions">
        {retry && <Button className="setup-action" onClick={retry}>{t('retry')}</Button>}
        <Button asChild variant={retry ? 'secondary' : 'primary'} className={retry ? undefined : 'setup-action'}>
          <Link href="/login">{t('goToLogin')}</Link>
        </Button>
      </div>
    </> : <div role="status" className="setup-loading">
      <LoaderCircle className="animate-spin" size={20} aria-hidden />{t('validatingInvitation')}
    </div>}
  </SetupCard>;
}

/** Activates an invitation with the restaurant context returned by the API. */
export default function SetupAccountPage() {
  return <Suspense fallback={<SetupLayout><SetupStatus /></SetupLayout>}><SetupAccountLink /></Suspense>;
}

function SetupAccountLink() {
  const params = useSearchParams();
  const token = params.get('token') || '';
  return <SetupInvitation key={token} token={token} linkLocale={supportedLocale(params.get('lang'))} />;
}

function SetupInvitation({ token, linkLocale }: { token: string; linkLocale?: Locale }) {
  const [checked, setChecked] = useState<InviteState | null>(null);
  const [choice, setChoice] = useState<Locale>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!token) return;
    let active = true;
    validateInviteToken(token).then(data => {
      if (active) setChecked(data.valid ? { data } : { error: 'invalidOrExpiredInvitation' });
    }).catch(error => {
      if (!active) return;
      const key = setupErrorKey(error);
      const retry = !key && (!(error instanceof ApiError) || error.status >= 500);
      setChecked({ error: key ?? (retry ? 'setupVerifyRetry' : 'invalidOrExpiredInvitation'), retry });
    });
    return () => { active = false; };
  }, [token, attempt]);
  const invite = checked && 'data' in checked ? checked.data : undefined;
  const statusError = !token ? 'noInvitationToken' : checked && 'error' in checked ? checked.error : undefined;
  const retry = checked && 'retry' in checked && checked.retry ? () => { setChecked(null); setAttempt(count => count + 1); } : undefined;
  return <ScopedLocale locale={choice ?? supportedLocale(invite?.restaurant?.default_locale) ?? linkLocale} onLocaleChange={setChoice}>
    <SetupLayout>
      {invite ? <ActivationForm token={token} invite={invite} /> : <SetupStatus error={statusError} retry={retry} />}
    </SetupLayout>
  </ScopedLocale>;
}

function ActivationForm({ token, invite }: { token: string; invite: ValidateInviteResponse }) {
  const { t } = useI18n();
  const mfa = useMFA();
  const lock = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusAfterNavigation = useRef(false);
  const [current, setCurrent] = useState(0);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [fullName, setFullName] = useState(invite.user.full_name || '');
  const [phone, setPhone] = useState(invite.user.phone || '');
  const [pin, setPin] = useState('');
  const [pinConfirmation, setPinConfirmation] = useState('');
  const [restaurantName, setRestaurantName] = useState(invite.restaurant?.name === 'My Restaurant' ? '' : invite.restaurant?.name || '');
  const [restaurantSlug, setRestaurantSlug] = useState(invite.restaurant?.slug || '');
  const [restaurantAddress, setRestaurantAddress] = useState(invite.restaurant?.address || '');
  const [restaurantPhone, setRestaurantPhone] = useState(invite.restaurant?.phone || '');
  const [posPlatform, setPosPlatform] = useState<PosPlatform>(
    invite.restaurant?.pos_platform === 'macos' || invite.restaurant?.pos_platform === 'both' ? invite.restaurant.pos_platform : 'ipad',
  );
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [dashboardUrl, setDashboardUrl] = useState('/login');
  const [downloads, setDownloads] = useState<POSDownloads>({});
  const [downloadsLoading, setDownloadsLoading] = useState(false);

  // Older API versions lack an explicit invite kind.
  const isStaff = invite.kind ? invite.kind === 'staff_setup' : !invite.restaurant;
  const modularInvite = invite.kind === 'modular_onboarding';
  const requiresPIN = isStaff && invite.pos_pin_required !== false;
  const steps: SetupStep[] = ['stepPassword', 'stepYourInfo'];
  if (requiresPIN) steps.push('stepPOSCode');
  if (!isStaff && !modularInvite) steps.push('stepRestaurant', 'stepPOS');
  const step = steps[current];
  const last = current === steps.length - 1;
  const passwordTooLong = new TextEncoder().encode(password).length > 72;
  const eligible = {
    stepPassword: Array.from(password).length >= 8 && password === confirmation && !passwordTooLong,
    stepYourInfo: Boolean(fullName.trim()),
    stepPOSCode: pin.length === POS_PIN_LENGTH && pin === pinConfirmation,
    stepRestaurant: Boolean(restaurantName.trim()),
    stepPOS: Boolean(posPlatform),
  }[step];
  const headingKey = {
    stepPassword: 'createYourPassword', stepYourInfo: 'yourInformation', stepPOSCode: 'createPOSCode',
    stepRestaurant: 'restaurantDetails', stepPOS: 'chooseYourPOS',
  }[step];
  const hintKey = {
    stepPassword: 'setupPasswordGuide', stepYourInfo: 'setupProfileGuide', stepPOSCode: 'posCodeSetupHint',
    stepRestaurant: 'setupRestaurantInfo', stepPOS: 'whichDevice',
  }[step];

  useEffect(() => {
    if (!focusAfterNavigation.current) return;
    focusAfterNavigation.current = false;
    heading.current?.focus();
  }, [current, success]);

  function go(index: number) {
    setError('');
    focusAfterNavigation.current = true;
    setCurrent(index);
  }

  async function complete() {
    lock.current = true;
    setError('');
    setLoading(true);
    try {
      const ownerSetup = !isStaff && !modularInvite;
      const result = await setupAccount({
        token, password,
        full_name: fullName.trim() || undefined,
        phone: phone.trim() || undefined,
        restaurant_name: ownerSetup ? restaurantName : undefined,
        restaurant_slug: ownerSetup ? restaurantSlug || undefined : undefined,
        restaurant_address: ownerSetup ? restaurantAddress || undefined : undefined,
        restaurant_phone: ownerSetup ? restaurantPhone || undefined : undefined,
        pos_platform: ownerSetup ? posPlatform : undefined,
        pos_pin: requiresPIN ? pin : undefined,
      }, mfa.prompt);

      if (modularInvite) {
        const rid = invite.restaurant?.id;
        window.location.replace(rid && result.restaurant_ids.includes(rid) ? `/${rid}/billing` : '/select-restaurant');
        return;
      }
      if (isStaff) {
        logout();
      } else {
        const [rid] = result.restaurant_ids;
        if (result.restaurant_ids.length === 1) setDashboardUrl(`/${rid}/dashboard`);
        else if (result.restaurant_ids.length > 1) setDashboardUrl('/select-restaurant');
        if (posPlatform !== 'ipad') {
          setDownloadsLoading(true);
          getPosDownloads().then(setDownloads).catch(() => setDownloads({})).finally(() => setDownloadsLoading(false));
        }
      }
      setPassword('');
      setConfirmation('');
      setPin('');
      setPinConfirmation('');
      focusAfterNavigation.current = true;
      setSuccess(true);
    } catch (error) {
      const key = setupErrorKey(error);
      setError(key === 'setupPOSCodeInvalid' && !requiresPIN ? 'setupPermissionsChanged' : key ?? 'accountSetupFailed');
    } finally {
      lock.current = false;
      setLoading(false);
    }
  }

  const context = { restaurant: isStaff || modularInvite ? invite.restaurant?.name : restaurantName, email: invite.user.email };
  if (success) {
    const mac = downloads.macos;
    return <SetupCard {...context}>
      <div role="status">
        <div className="setup-state-icon" aria-hidden><Check size={23} strokeWidth={2.1} /></div>
        <h1 ref={heading} tabIndex={-1} className="setup-title">{t('youreAllSet')}</h1>
        <p className="setup-hint">{isStaff
          ? t(requiresPIN ? 'staffSetupReady' : 'staffSetupAccountReady')
          : <>{t('yourAccountAnd')} <bdi>{restaurantName}</bdi> {t('areReady')}</>}
        </p>
      </div>
      {!isStaff && posPlatform !== 'ipad' && (mac
        ? <a className="setup-download" href={mac.url} target="_blank" rel="noopener noreferrer"><Download size={19} aria-hidden />
          <span><strong>{t('downloadMacOS')}</strong><span className="block text-sm text-[var(--fg-muted)]">{mac.name}{mac.version ? ` v${mac.version}` : ''}</span></span>
        </a>
        : <p className="setup-hint" role="status">{t(downloadsLoading ? 'loading' : 'posDownloadUnavailable')}</p>)}
      <div className="setup-actions">
        <Button asChild className="setup-action"><Link href={isStaff ? '/login' : dashboardUrl}>{t(isStaff ? 'signIn' : 'goToDashboard')}</Link></Button>
      </div>
    </SetupCard>;
  }

  return <>
    {mfa.view}
    <SetupCard {...context} steps={steps} current={current}>
      <form onSubmit={event => {
        event.preventDefault();
        if (lock.current || !eligible) return;
        if (last) void complete();
        else go(current + 1);
      }} aria-busy={loading}>
        <h1 ref={heading} tabIndex={-1} className="setup-title">{t(headingKey)}</h1>
        <p className="setup-hint" id="setup-step-hint">{t(hintKey)}</p>
        {error && <div role="alert" className="setup-alert">
          <p>{t(error)}</p>
          {error === 'mfaSetupResume' && <Link href="/login">{t('signIn')}</Link>}
        </div>}
        {step === 'stepPassword' && <div className="setup-fields">
          <PasswordField id="setup-password" label={t('passwordRequired')} name="password" autoComplete="new-password" required
            aria-describedby="setup-step-hint" value={password} onChange={event => setPassword(event.target.value)} disabled={loading}
            error={passwordTooLong ? t('setupPasswordTooLong') : undefined} />
          <PasswordField id="setup-confirmPassword" label={t('confirmPasswordRequired')} name="confirmPassword" autoComplete="new-password" required
            value={confirmation} onChange={event => setConfirmation(event.target.value)} disabled={loading}
            error={confirmation && password !== confirmation ? t('passwordsMismatch') : undefined} />
        </div>}
        {step === 'stepYourInfo' && <div className="setup-fields">
          <div><label htmlFor="setup-fullName" className="mb-2 block text-sm font-medium">{t('fullNameRequired')}</label>
            <Input id="setup-fullName" name="fullName" autoComplete="name" required value={fullName} disabled={loading} onChange={event => setFullName(event.target.value)} />
          </div>
          <div><label htmlFor="setup-phone" className="mb-2 block text-sm font-medium">{t('phoneOptional')}</label>
            <Input type="tel" id="setup-phone" name="phone" autoComplete="tel" dir="ltr" value={phone} disabled={loading} onChange={event => setPhone(event.target.value)} />
          </div>
        </div>}
        {step === 'stepPOSCode' && <div className="setup-fields">
          <PasswordField id="setup-posPin" label={t('posCode')} name="posPin" inputMode="numeric" pattern="[0-9]{4}" dir="ltr" autoComplete="off" required maxLength={POS_PIN_LENGTH}
            aria-describedby="setup-step-hint" className="text-center tracking-[0.25em]" value={pin} disabled={loading}
            onChange={event => setPin(event.target.value.replace(/\D/g, '').slice(0, POS_PIN_LENGTH))} />
          <PasswordField id="setup-confirmPosPin" label={t('confirmPOSCode')} name="confirmPosPin" inputMode="numeric" pattern="[0-9]{4}" dir="ltr" autoComplete="off" required maxLength={POS_PIN_LENGTH}
            className="text-center tracking-[0.25em]" value={pinConfirmation} disabled={loading}
            onChange={event => setPinConfirmation(event.target.value.replace(/\D/g, '').slice(0, POS_PIN_LENGTH))}
            error={pinConfirmation && pin !== pinConfirmation ? t('posCodesMismatch') : undefined} />
        </div>}
        {step === 'stepRestaurant' && <div className="setup-fields">
          <div><label htmlFor="setup-restaurantName" className="mb-2 block text-sm font-medium">{t('restaurantNameRequired')}</label>
            <Input id="setup-restaurantName" name="restaurantName" autoComplete="organization" required value={restaurantName} disabled={loading} onChange={event => {
              const name = event.target.value;
              setRestaurantName(name);
              setRestaurantSlug(name.toLowerCase().replace(/[^a-z0-9\s-]/g, '').trim().replace(/\s+/g, '-').replace(/-+/g, '-'));
            }} />
          </div>
          <div><label htmlFor="setup-restaurantAddress" className="mb-2 block text-sm font-medium">{t('address')}</label>
            <Input id="setup-restaurantAddress" name="restaurantAddress" autoComplete="street-address" value={restaurantAddress} disabled={loading} onChange={event => setRestaurantAddress(event.target.value)} />
          </div>
          <div><label htmlFor="setup-restaurantPhone" className="mb-2 block text-sm font-medium">{t('restaurantPhone')}</label>
            <Input type="tel" id="setup-restaurantPhone" name="restaurantPhone" autoComplete="tel" dir="ltr" value={restaurantPhone} disabled={loading} onChange={event => setRestaurantPhone(event.target.value)} />
          </div>
        </div>}
        {step === 'stepPOS' && <fieldset className="setup-fields setup-choices" disabled={loading}>
          <legend className="sr-only">{t('chooseYourPOS')}</legend>
          {([
            { value: 'ipad', title: 'ipad', description: 'iosApp', Icon: Tablet },
            { value: 'macos', title: 'macos', description: 'desktopApp', Icon: Monitor },
            { value: 'both', title: 'both', description: 'multiStation', Icon: LayoutGrid },
          ] as const).map(({ value, title, description, Icon }) => <label key={value} className="setup-choice">
            <input type="radio" name="pos-platform" value={value} checked={posPlatform === value} onChange={() => setPosPlatform(value)} />
            <Icon size={22} aria-hidden />
            <span><strong className="block text-sm">{t(title)}</strong><span className="block text-xs text-[var(--fg-muted)]">{t(description)}</span></span>
          </label>)}
        </fieldset>}
        <div className="setup-navigation">
          {current > 0 && <Button type="button" variant="ghost" disabled={loading} onClick={() => go(current - 1)}><ArrowLeft className="rtl:rotate-180" aria-hidden />{t('back')}</Button>}
          <Button type="submit" className="setup-action" disabled={!eligible || loading || error === 'mfaSetupResume'}>{t(loading ? 'settingUp' : last ? 'completeSetup' : 'continue')}</Button>
        </div>
      </form>
    </SetupCard>
  </>;
}
