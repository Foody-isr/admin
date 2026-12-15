import { useState } from 'react';
import {
  groupTriggers,
  label,
  languages,
  searchText,
  type Language,
  type Settings,
  type Design,
  type Trigger,
} from './catalog';
import { Dialog, Icon } from './MailUI';
import ui from './email.module.css';

const languageNames = { fr: 'Français', he: 'עברית', en: 'English' };
type Props = {
  data: Settings;
  locale: Language;
  lang: Language;
  busy: boolean;
  query: string;
  onQuery: (query: string) => void;
  onLanguage: (l: Language) => void;
  create: (event: Trigger, lang: Language) => void;
  load: (design: Design, duplicate?: boolean) => void;
  deactivate: (design: Design) => void;
};

export function CreateDialog({
  data,
  locale,
  lang,
  create,
  onClose,
}: Pick<Props, 'data' | 'locale' | 'lang' | 'create'> & { onClose: () => void }) {
  const mailText = (key: string) => label(locale, key);
  const [kind, choose] = useState(data.triggers[0]?.kind);
  const [language, setLanguage] = useState(lang);
  const event = data.triggers.find((t) => t.kind === kind);
  return (
    <Dialog locale={locale} title={mailText('new')} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (event) create(event, event.language || language);
        }}
      >
        <label>
          {mailText('type')}
          <select value={kind} onChange={(e) => choose(e.target.value)}>
            {groupTriggers(data.triggers).map(([group, items]) => (
              <optgroup key={group} label={mailText(group)}>
                {items.map((t) => (
                  <option value={t.kind} key={t.kind}>
                    {mailText(t.kind)}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <p>{event?.when}</p>
        <label>
          {mailText('language')}
          <select
            disabled={!!event?.language}
            value={event?.language || language}
            onChange={(e) => setLanguage(e.target.value as Language)}
          >
            {languages.map((l) => (
              <option key={l} value={l}>
                {languageNames[l]}
              </option>
            ))}
          </select>
        </label>
        {event?.language && <p>{mailText(event.language === 'en' ? 'english' : 'french')}</p>}
        <footer>
          <button type="button" onClick={onClose}>
            {mailText('cancel')}
          </button>
          <button className={ui.primary} disabled={!event}>
            {mailText('openEditor')}
            <Icon name="next" />
          </button>
        </footer>
      </form>
    </Dialog>
  );
}

// Small, decorative previews for the three ready-to-edit starter layouts.
function Miniature({ event }: { event: Trigger }) {
  const kind = event.manual
    ? 'letter'
    : event.required === 'code' || event.required === 'action'
      ? 'account'
      : 'receipt';
  return (
    <span className={ui.art} data-kind={kind} aria-hidden="true">
      <svg viewBox="0 0 244 100" fill="none" width="244" height="100" focusable="false">
        <rect x="47" y="15" width="150" height="104" rx="6" fill="#fff" />
        {kind === 'letter' ? (
          <>
            <rect x="59" y="26" width="126" height="41" rx="3" fill="#f9e0b9" />
            <circle cx="150" cy="41" r="11" fill="#f69b56" />
            <path d="M59 48q21-16 48 1t55 4l23-9v19q0 4-4 4H63q-4 0-4-4Z" fill="#bc6d46" />
            <path d="M59 61q24 6 53-8t73 3v8q0 3-3 3H62q-3 0-3-3Z" fill="#5f483e" />
            <rect x="59" y="75" width="70" height="5" rx="2" fill="currentColor" />
            <path d="M60 88h98m-98 6h115" stroke="#ded9d6" strokeWidth="3" strokeLinecap="round" />
          </>
        ) : kind === 'account' ? (
          <>
            <circle cx="122" cy="37" r="12" fill="currentColor" />
            <path d="m117 37 3.5 3.5 6.5-7" stroke="white" strokeWidth="2" strokeLinecap="round" />
            <rect x="88" y="55" width="68" height="5" rx="2" fill="currentColor" />
            <path d="M80 68h84m-75 6h66" stroke="#dcdfdf" strokeWidth="3" strokeLinecap="round" />
            {event.required === 'code' ? (
              Array.from({ length: 6 }, (_, i) => (
                <rect
                  key={i}
                  x={83 + i * 13.5}
                  y="83"
                  width="11"
                  height="14"
                  rx="2"
                  fill="currentColor"
                  opacity=".24"
                />
              ))
            ) : (
              <rect x="93" y="82" width="58" height="13" rx="3" fill="currentColor" />
            )}
          </>
        ) : (
          <>
            <rect x="60" y="27" width="72" height="6" rx="2" fill="currentColor" />
            <rect x="60" y="39" width="102" height="3" rx="1.5" fill="#d7dfda" />
            {[0, 1, 2].map((i) => (
              <g key={i} transform={'translate(60 ' + (51 + 20 * i) + ')'}>
                <rect width="15" height="15" rx="3" fill="currentColor" opacity=".18" />
                <path d="M22 4h36m-36 6h51" stroke="#d7dfda" strokeWidth="3" strokeLinecap="round" />
                <rect x="103" y="4" width="20" height="4" rx="2" fill="currentColor" opacity=".65" />
              </g>
            ))}
          </>
        )}
      </svg>
    </span>
  );
}

export default function Library({
  data,
  locale,
  lang,
  busy,
  onLanguage,
  create,
  load,
  deactivate,
  query,
  onQuery,
}: Props) {
  const mailText = (key: string) => label(locale, key);
  const [removing, setRemoving] = useState<Design>();
  const q = searchText(query);
  const matches = (...text: string[]) => searchText(text.join(' ')).includes(q);
  const all = data.designs.filter((d) => d.locale === lang);
  const saved = all.filter((d) => matches(d.name, mailText(d.kind)));
  const starters = data.triggers.filter((t) => {
    if (q) return t.manual && matches(mailText(t.kind), t.when);
    return (
      !all.length &&
      ['order', 'customer_signup', 'newsletter', 'billing', 'owner', 'foody_newsletter'].includes(t.kind)
    );
  });
  const events = data.triggers.filter((t) => !t.manual && matches(mailText(t.kind), t.when));
  const published = (t: Trigger) =>
    data.designs.find((d) => d.active && d.kind === t.kind && d.locale === (t.language || lang));
  return (
    <div className={ui.library}>
      <div className={ui.filters}>
        <label className={ui.search}>
          <Icon name="search" size={19} />
          <input
            type="search"
            aria-label={mailText('searchLibrary')}
            placeholder={mailText('searchPlaceholder')}
            value={query}
            onChange={(e) => onQuery(e.target.value)}
          />
        </label>
        <label className={ui.language}>
          <Icon name="globe" />
          <span>{mailText('language')}</span>
          <select
            value={lang}
            aria-label={mailText('language')}
            onChange={(e) => onLanguage(e.target.value as Language)}
          >
            {languages.map((l) => (
              <option key={l} value={l}>
                {languageNames[l]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!!saved.length && (
        <section>
          <h2>
            {mailText('library')} <span className={ui.count}>{saved.length}</span>
          </h2>
          <div className={ui.table}>
            {saved.map((d) => (
              <div key={d.id} className={ui.entry}>
                <span className={ui.tile}>
                  <Icon name="mail" size={19} />
                </span>
                <div className={ui.summary}>
                  <strong dir="auto">{d.name}</strong>
                  <p>{mailText(d.kind)}</p>
                </div>
                <div className={ui.row}>
                  {d.active && (
                    <span className={ui.live}>
                      <Icon name="check" size={13} />
                      {mailText('active')} · v{d.published}
                    </span>
                  )}
                  {(!d.active || d.revision !== d.published) && (
                    <span className={ui.tag}>{mailText('draft')}</span>
                  )}
                </div>
                <div className={ui.row}>
                  <button disabled={busy} onClick={() => load(d)}>
                    <Icon name="edit" size={15} />
                    {mailText('edit')}
                  </button>
                  <button
                    disabled={busy}
                    title={mailText('copy')}
                    aria-label={mailText('copy') + ' · ' + d.name}
                    onClick={() => load(d, true)}
                  >
                    <Icon name="copy" size={16} />
                  </button>
                  {d.active && (
                    <button disabled={busy} className={ui.quiet} onClick={() => setRemoving(d)}>
                      {mailText('removeLive')}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
      {!!starters.length && (
        <section>
          <h2>{mailText('starters')}</h2>
          <div className={ui.starters}>
            {starters.map((t) => (
              <button key={t.kind} disabled={busy} onClick={() => create(t, t.language || lang)}>
                <Miniature event={t} />
                <span>
                  {mailText(t.kind)}
                  <Icon name="next" size={16} />
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
      {!!events.length && (
        <section>
          <h2>
            {mailText('triggers')} <span className={ui.count}>{events.length}</span>
          </h2>
          <div className={ui.table}>
            {groupTriggers(events).map(([group, items]) => (
              <section key={group}>
                <div className={ui.groupTitle}>
                  <h3>{mailText(group)}</h3>
                  {group === 'identity' && <p>{mailText('identityHint')}</p>}
                </div>
                {items.map((t) => {
                  const design = published(t);
                  const language = t.language || lang;
                  return (
                    <div key={t.kind} className={ui.entry}>
                      <div className={ui.summary}>
                        <strong>{mailText(t.kind)}</strong>
                        <p>{t.when}</p>
                        {t.fallback && !design && (
                          <small>
                            {mailText('fallbackModel')} · {mailText(t.fallback)}
                          </small>
                        )}
                      </div>
                      <span className={design ? ui.live : ui.state}>
                        <bdi>{language.toUpperCase()}</bdi> ·{' '}
                        <bdi>{design?.name || mailText('defaultMail')}</bdi>
                      </span>
                      <button disabled={busy} onClick={() => (design ? load(design) : create(t, language))}>
                        {mailText(design ? 'edit' : 'customize')}
                        <Icon name="next" size={14} />
                      </button>
                    </div>
                  );
                })}
              </section>
            ))}
          </div>
        </section>
      )}
      {!events.length && !saved.length && !starters.length && (
        <div className={ui.empty}>
          <p>{mailText('noMatches')}</p>
          {q && <button onClick={() => onQuery('')}>{mailText('clearSearch')}</button>}
        </div>
      )}
      <details className={ui.more}>
        <summary>{mailText('other')}</summary>
        {data.triggers.some((t) => t.restaurant) && <p>{mailText('outside')}</p>}
        <p>{mailText('testTrigger')}</p>
      </details>
      {removing && (
        <Dialog locale={locale} title={mailText('removeLive')} onClose={() => setRemoving(undefined)}>
          <strong dir="auto">{removing.name}</strong>
          <p>{mailText('clearedLive')}</p>
          <footer>
            <button onClick={() => setRemoving(undefined)}>{mailText('cancel')}</button>
            <button
              className={ui.primary}
              onClick={() => {
                setRemoving(undefined);
                deactivate(removing);
              }}
            >
              {mailText('removeLive')}
            </button>
          </footer>
        </Dialog>
      )}
    </div>
  );
}
