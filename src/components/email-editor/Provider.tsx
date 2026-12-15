import { Icon } from './MailUI';
import type { Settings } from './catalog';

export const providerNames = { google: 'Gmail', microsoft: 'Microsoft 365', smtp: 'SMTP', foody: 'Foody' };
export type Provider = keyof typeof providerNames;

export function availableProviders(data: Settings): Provider[] {
  const list: Provider[] = [];
  if (data.google) list.push('google');
  if (data.microsoft) list.push('microsoft');
  if (data.smtp_hosts.length) list.push('smtp');
  return list;
}

// Local brand marks. https://commons.wikimedia.org/wiki/File:Gmail_icon_(2020).svg
// https://commons.wikimedia.org/wiki/File:Microsoft_logo.svg and public/brand/foody-symbol.svg
export function ProviderLogo({ provider, size = 32 }: { provider: string; size?: number }) {
  const props = { 'aria-hidden': true, width: size, height: size };
  switch (provider) {
    case 'google':
      return (
        <svg {...props} viewBox="52 42 88 66">
          <path fill="#4285f4" d="M58 108h14V74L52 59v43c0 3.32 2.69 6 6 6" />
          <path fill="#34a853" d="M120 108h14c3.32 0 6-2.69 6-6V59l-20 15" />
          <path fill="#fbbc04" d="M120 48v26l20-15v-8c0-7.42-8.47-11.65-14.4-7.2" />
          <path fill="#ea4335" d="M72 74V48l24 18 24-18v26L96 92" />
          <path fill="#c5221f" d="M52 51v8l20 15V48l-5.6-4.2c-5.94-4.45-14.4-.22-14.4 7.2" />
        </svg>
      );
    case 'microsoft':
      return (
        <svg {...props} viewBox="0 0 21 21">
          <path fill="#f25022" d="M0 0h10v10H0z" />
          <path fill="#7fba00" d="M11 0h10v10H11z" />
          <path fill="#00a4ef" d="M0 11h10v10H0z" />
          <path fill="#ffb900" d="M11 11h10v10H11z" />
        </svg>
      );
    case 'foody':
      return (
        <svg {...props} viewBox="0 0 100 100">
          <path
            fill="#eb5204"
            d="M30 0H96L81 26H38C30 26 26 30 26 38V61L0 76V30C0 12 12 0 30 0Z M70 100H4L19 74H62C70 74 74 70 74 62V39L100 24V70C100 88 88 100 70 100Z"
          />
        </svg>
      );
    default:
      return <Icon name="server" size={size} />;
  }
}
