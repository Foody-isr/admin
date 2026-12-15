'use client';
import { type ComponentType, useCallback, useEffect, useRef, useState } from 'react';
import {
  Block,
  Call,
  Design,
  Document,
  Draft,
  Language,
  Preview,
  Settings,
  Version,
  editable,
  fonts,
  Trigger,
  Variable,
  label,
  searchText,
  testSender,
  newDraft,
  workspaceData,
  permitsButton,
} from './catalog';
import Library, { CreateDialog } from './Library';
import { Dialog, Icon, type IconName } from './MailUI';
import ui from './email.module.css';

interface SenderProps {
  call: Call;
  data: Settings;
  locale: Language;
  onRefresh: () => Promise<void>;
}
type Props = { call: Call; locale: Language; testAddress?: string } & (
  | { workspace: 'restaurant'; senderPanel: ComponentType<SenderProps> }
  | { workspace: 'foody'; senderPanel?: never }
);
type Mode = 'list' | 'edit' | 'sender';
const choices: IconName[] = ['title', 'text', 'image', 'logo', 'button', 'signature', 'divider'];
const blockIcon = (type: string): IconName =>
  choices.find((icon) => icon === type) || (['code', 'action'].includes(type) ? 'shield' : 'receipt');

function MailFrame({
  preview,
  index,
  onChoose,
}: {
  preview: Preview;
  index: number;
  onChoose: (n: number) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const observer = useRef<ResizeObserver | null>(null);
  useEffect(() => () => observer.current?.disconnect(), []);
  function load() {
    const el = frame.current,
      doc = el?.contentDocument;
    if (!doc || !el) return;
    const height = () => {
      el.style.height = Math.max(210, doc.body.offsetHeight + 4) + 'px';
    };
    observer.current?.disconnect();
    observer.current = new ResizeObserver(height);
    observer.current.observe(doc.body);
    doc.querySelectorAll('a').forEach((a) => {
      a.removeAttribute('href');
    });
    doc.querySelectorAll<HTMLElement>('[data-block]').forEach((cell) => {
      cell.style.cursor = 'pointer';
      const n = Number(cell.dataset.block);
      cell.onclick = () => onChoose(n);
      cell.tabIndex = 0;
      cell.setAttribute('role', 'button');
      cell.onkeydown = (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onChoose(n);
        }
      };
      cell.style.outlineOffset = '-2px';
      cell.style.outline = n === index ? '2px solid #eb5204' : '';
      cell.onfocus = () => {
        cell.style.outline = '2px solid #eb5204';
      };
      cell.onblur = () => {
        cell.style.outline = cell.getAttribute('aria-pressed') === 'true' ? '2px solid #eb5204' : '';
      };
      cell.setAttribute('aria-pressed', String(n === index));
    });
    height();
  }
  useEffect(() => {
    frame.current?.contentDocument?.querySelectorAll<HTMLElement>('[data-block]').forEach((cell) => {
      cell.setAttribute('aria-pressed', String(Number(cell.dataset.block) === index));
      cell.style.outline = Number(cell.dataset.block) === index ? '2px solid #eb5204' : '';
    });
  }, [index]);
  return (
    <iframe
      ref={frame}
      title={preview.subject}
      sandbox="allow-same-origin"
      onLoad={load}
      srcDoc={preview.html}
    />
  );
}

/** Shared visual template workspace. The host only supplies its authorized API and language. */
export default function Editor({ call, locale, workspace, testAddress, senderPanel: SenderPanel }: Props) {
  const platform = workspace === 'foody';
  const mailText = (key: string) => label(locale, key);
  const [data, setData] = useState<Settings>();
  const [mode, setMode] = useState<Mode>('list');
  const [draft, setDraft] = useState<Draft>(() =>
    newDraft({ kind: platform ? 'foody_custom' : 'custom', required: '', restaurant: !platform }, locale),
  );
  const [lang, setLang] = useState<Language>(locale);
  const [query, setQuery] = useState('');
  const [dialog, setDialog] = useState<'create' | 'test'>();
  const [versions, setVersions] = useState<Version[]>([]);
  const [busy, setBusy] = useState(false),
    [status, say] = useState('');
  const [dirty, mark] = useState(false);
  const [index, select] = useState(-1);
  const [panel, setPanel] = useState('settings');
  const [rendered, display] = useState<{ source: Document; preview: Preview }>();
  const result = rendered?.preview;
  const inspector = useRef<HTMLDivElement>(null);
  const [error, setError] = useState(false);
  const [device, setDevice] = useState('desktop');
  const [undo, before] = useState<Document[]>([]),
    [redo, after] = useState<Document[]>([]);
  const drag = useRef(-1),
    lastField = useRef('subject'),
    locked = useRef(false);
  const doc = draft.document,
    block = doc.blocks[index];
  const changeBlock = useCallback((i: number) => {
    select(i);
    setPanel('block');
    const controls = inspector.current;
    if (controls) {
      controls.scrollTop = 0;
      if (controls.getBoundingClientRect().top > window.innerHeight * 0.75)
        controls.scrollIntoView({ block: 'start' });
    }
  }, []);
  const refresh = useCallback(async () => {
    const next = await call<Settings>('?locale=' + locale);
    setData(workspaceData(next, workspace));
  }, [call, locale, workspace]);
  const init = useCallback(() => {
    call<Settings>('?locale=' + locale)
      .then((s) => {
        setData(workspaceData(s, workspace));
        setLang(s.locale || locale);
        if (workspace === 'restaurant' && window.location.hash === '#sender') setMode('sender');
        say('');
      })
      .catch(() => say('fail'));
  }, [call, locale, workspace]);
  useEffect(() => {
    init();
  }, [init]);
  useEffect(() => {
    if (!dirty) return;
    const onLeave = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, [dirty]);
  useEffect(() => {
    if (mode !== 'edit') return;
    let alive = true;
    setError(false);
    const timer = setTimeout(() => {
      call<Preview>('/preview', 'POST', { kind: draft.kind, locale: draft.locale, document: doc })
        .then((r) => {
          if (alive) display({ source: doc, preview: r });
        })
        .catch(() => {
          if (alive) {
            setError(true);
            display(undefined);
          }
        });
    }, 245);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [call, doc, draft.kind, draft.locale, mode]);
  async function run(fn: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    say('');
    try {
      await fn();
    } catch (e) {
      const s = String(e);
      say(
        s.includes('stale_mail_revision')
          ? 'changed'
          : s.includes('mail_unconfirmed')
            ? 'failure'
            : s.includes('invalid_mail_settings')
              ? 'invalid'
              : 'fail',
      );
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  function leave(next: Mode) {
    if (dirty && !window.confirm(mailText('discard'))) return;
    mark(false);
    if (!platform) {
      const hash = next === 'sender' ? '#sender' : '';
      window.history.replaceState(
        window.history.state,
        '',
        window.location.pathname + window.location.search + hash,
      );
    }
    setMode(next);
    say('');
  }
  function start(d: Draft, history: Version[] = [], changed = false) {
    setDialog(undefined);
    setDraft(d);
    setVersions(history);
    mark(changed);
    setMode('edit');
    setPanel('settings');
    select(-1);
    lastField.current = 'subject';
    before([]);
    after([]);
    display(undefined);
    say('');
  }
  function load(d: Design, duplicate = false) {
    void run(async () => {
      const r = await call<{ document: Document; versions: Version[] }>('/designs/' + d.id);
      start(
        duplicate
          ? {
              ...d,
              document: r.document,
              name: d.name + ' · ' + mailText('copy'),
              id: 0,
              revision: 0,
              active: false,
              published: 0,
            }
          : { ...d, document: r.document },
        duplicate ? [] : r.versions,
        duplicate,
      );
    });
  }
  function update(next: Document) {
    before((u) => [...u.slice(-39), doc]);
    after([]);
    setDraft({ ...draft, document: next });
    mark(true);
    say('');
  }
  function patch(p: Partial<Document>) {
    update({ ...doc, ...p });
  }
  function patchBlock(p: Partial<Block>) {
    patch({ blocks: doc.blocks.map((b, i) => (i === index ? { ...b, ...p } : b)) });
  }
  function move(i: number, j: number) {
    if (i < 0 || i >= doc.blocks.length || j < 0 || j >= doc.blocks.length || j === i) return;
    const blocks = doc.blocks.slice();
    blocks.splice(j, 0, blocks.splice(i, 1)[0]);
    patch({ blocks });
    changeBlock(j);
  }
  function add(type: string, copy?: Block) {
    const blocks = doc.blocks.slice();
    const pos = index >= 0 ? index + 1 : blocks.length;
    const b: Block = copy ? { ...copy } : { type };
    if (!copy) {
      if (['image', 'logo'].includes(type)) b.size = type === 'logo' ? 126 : 480;
      else if (type !== 'divider') {
        b.text = mailText(type);
        b.size = type === 'title' ? 30 : 16;
        b.bold = type === 'title';
      }
    }
    blocks.splice(pos, 0, b);
    patch({ blocks });
    changeBlock(pos);
  }
  function rewind(forward: boolean) {
    const stack = forward ? redo : undo;
    if (!stack.length) return;
    if (forward) {
      after(redo.slice(0, -1));
      before([...undo, doc]);
    } else {
      before(undo.slice(0, -1));
      after([...redo, doc]);
    }
    say('');
    setDraft({ ...draft, document: stack[stack.length - 1] });
    mark(true);
    select(-1);
    setPanel('settings');
  }
  const selected = data?.triggers.find((t) => t.kind === draft.kind);
  function vars(field?: string) {
    if (!selected) return null;
    return (
      <VariablePicker
        key={field ? String(index) : 'message'}
        fields={selected.fields}
        locale={locale}
        insert={(token) => {
          const key = field || lastField.current;
          const el = document.getElementById('mail-' + key) as HTMLTextAreaElement | null;
          if (!el) return;
          el.setRangeText(token, el.selectionStart, el.selectionEnd, 'end');
          if (field) patchBlock({ text: el.value });
          else patch({ [key]: el.value });
          el.focus();
        }}
      />
    );
  }
  function save(publish: boolean) {
    void run(async () => {
      const { id, revision, kind, locale, name, document } = draft;
      const r = await call<Design>('/designs', 'PUT', { id, revision, kind, locale, name, document, publish });
      setDraft({ ...r, document });
      mark(false);
      setQuery('');
      setLang(locale);
      setMode('list');
      await refresh();
      say(publish ? 'published' : 'saved');
    });
  }
  function upload(file?: File) {
    if (!file) return;
    if (!/^(image\/jpeg|image\/png)$/.test(file.type) || file.size > 800000) {
      say('upload');
      return;
    }
    void run(async () => {
      const data = await new Promise<string>((resolve, reject) => {
        const f = new FileReader();
        f.onload = () => resolve(String(f.result).split(',')[1]);
        f.onerror = reject;
        f.readAsDataURL(file);
      });
      const result = await call<{ image: string }>('/images', 'POST', { data });
      patchBlock({ image: result.image });
    });
  }
  if (!data)
    return (
      <div className={ui.root}>
        <p>{mailText(status || 'loading')}</p>
        {status && <button onClick={init}>{mailText('retry')}</button>}
      </div>
    );
  const manual = selected?.manual;
  const rtl = draft.locale === 'he';
  const current = !!result && rendered?.source === doc && !error && !!selected;
  const create = (event: Trigger, language: Language) => start(newDraft(event, language), [], true);
  const deactivate = (d: Design) =>
    void run(async () => {
      await call('/designs/' + d.id + '/active?revision=' + d.published, 'DELETE');
      await refresh();
      say('unpublished');
    });
  const sender = selected && testSender(data, selected);
  const failure = ['invalid', 'changed', 'fail', 'failure', 'upload'].includes(status);
  return (
    <section className={ui.root} dir={locale === 'he' ? 'rtl' : 'ltr'}>
      {mode === 'edit' ? (
        <div className={ui.editorTop}>
          <div className={ui.editorName}>
            <button
              aria-label={mailText('back')}
              title={mailText('back')}
              disabled={busy}
              onClick={() => leave('list')}
            >
              <Icon name="back" size={19} />
            </button>
            <div>
              <h1 dir="auto">{draft.name || mailText('new')}</h1>
              <small>
                {draft.locale.toUpperCase()} ·{' '}
                {dirty
                  ? mailText('dirty')
                  : mailText(draft.active && draft.revision === draft.published ? 'active' : 'draft')}
              </small>
            </div>
          </div>
          <div className={ui.row}>
            <button disabled={busy || !current} onClick={() => setDialog('test')}>
              <Icon name="send" />
              {mailText('test')}
            </button>
            <button disabled={busy || !draft.name.trim()} onClick={() => save(false)}>
              {mailText('save')}
            </button>
            <button
              className={ui.primary}
              disabled={busy || !current || !draft.name.trim()}
              onClick={() => save(true)}
            >
              {mailText('publish')}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className={ui.top}>
            <div>
              <h1>{mailText(platform ? 'foodyEmails' : 'restaurantEmails')}</h1>
              <p>{platform ? mailText('foodyIntro') : <bdi>{data.restaurant}</bdi>}</p>
            </div>
            {mode === 'list' && (
              <button
                className={ui.primary}
                disabled={busy || !data.triggers.length}
                onClick={() => setDialog('create')}
              >
                <Icon name="plus" size={19} />
                {mailText('new')}
              </button>
            )}
          </div>
          {!platform && (
            <nav className={ui.tabs} aria-label={mailText('emails')}>
              <button
                aria-current={mode === 'list' ? 'page' : undefined}
                disabled={busy}
                onClick={() => leave('list')}
              >
                <Icon name="models" />
                {mailText('models')}
              </button>
              <button
                aria-current={mode === 'sender' ? 'page' : undefined}
                disabled={busy}
                onClick={() => leave('sender')}
              >
                <Icon name="send" />
                {mailText('sender')}
                {data.sender && <span className={ui.dot} role="img" aria-label={mailText('linked')} />}
              </button>
            </nav>
          )}
        </>
      )}
      {status && (
        <p role={failure ? 'alert' : 'status'} className={ui.notice}>
          {!failure && <Icon name="check" />}
          {mailText(status)}
          <button aria-label={mailText('close')} className={ui.quiet} onClick={() => say('')}>
            <Icon name="close" />
          </button>
        </p>
      )}
      {mode === 'sender' && SenderPanel && (
        <SenderPanel call={call} data={data} locale={locale} onRefresh={refresh} />
      )}
      {mode === 'list' && (
        <Library
          query={query}
          onQuery={setQuery}
          data={data}
          locale={locale}
          busy={busy}
          lang={lang}
          onLanguage={setLang}
          create={create}
          load={load}
          deactivate={deactivate}
        />
      )}
      {dialog === 'create' && (
        <CreateDialog
          data={data}
          lang={lang}
          locale={locale}
          create={create}
          onClose={() => setDialog(undefined)}
        />
      )}
      {dialog === 'test' && result && (
        <Dialog locale={locale} title={mailText('test')} onClose={() => setDialog(undefined)}>
          <dl>
            <div>
              <dt>{mailText('sender')}</dt>
              <dd>
                <bdi>{sender || 'Foody'}</bdi>
              </dd>
            </div>
            <div>
              <dt>{mailText('recipient')}</dt>
              <dd>
                <bdi>{testAddress || mailText('signedInAddress')}</bdi>
              </dd>
            </div>
            <div>
              <dt>{mailText('subject')}</dt>
              <dd dir={rtl ? 'rtl' : 'ltr'}>[TEST] {result.subject}</dd>
            </div>
          </dl>
          <p>{mailText('testInfo')}</p>
          <footer>
            <button onClick={() => setDialog(undefined)}>{mailText('cancel')}</button>
            <button
              className={ui.primary}
              disabled={busy || !current}
              onClick={() => {
                setDialog(undefined);
                void run(async () => {
                  await call('/test', 'POST', { kind: draft.kind, locale: draft.locale, document: doc });
                  say('testOk');
                });
              }}
            >
              <Icon name="send" />
              {mailText('sendTest')}
            </button>
          </footer>
        </Dialog>
      )}
      {mode === 'edit' && (
        <fieldset disabled={busy} className={ui.work}>
          <div className={ui.outline}>
            <div className={ui.line}>
              <h3>{mailText('structure')}</h3>
              <div className={ui.row}>
                <button
                  className={ui.quiet}
                  onClick={() => rewind(false)}
                  disabled={!undo.length}
                  title={mailText('undo')}
                  aria-label={mailText('undo')}
                >
                  <Icon name="undo" />
                </button>
                <button
                  className={ui.quiet}
                  onClick={() => rewind(true)}
                  disabled={!redo.length}
                  title={mailText('redo')}
                  aria-label={mailText('redo')}
                >
                  <Icon name="redo" />
                </button>
              </div>
            </div>
            <select
              className={ui.layerChoice}
              aria-label={mailText('structure')}
              value={panel === 'block' ? index : -1}
              onChange={(e) => changeBlock(Number(e.target.value))}
            >
              <option disabled value={-1}>
                {mailText('chooseBlock')}
              </option>
              {doc.blocks.map((b, i) => (
                <option key={i} value={i}>
                  {i + 1} · {mailText(b.type)}
                </option>
              ))}
            </select>
            <div className={ui.layers}>
              {doc.blocks.map((b, i) => (
                <button
                  key={i}
                  draggable
                  data-on={index === i && panel === 'block'}
                  onDragStart={(e) => {
                    drag.current = i;
                    e.dataTransfer.setData('text/plain', String(i));
                  }}
                  onDragEnd={() => (drag.current = -1)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    move(drag.current, i);
                    drag.current = -1;
                  }}
                  onClick={() => changeBlock(i)}
                >
                  <Icon name="grip" size={14} />
                  <Icon name={blockIcon(b.type)} size={16} />
                  <span>{mailText(b.type)}</span>
                  {selected?.required === b.type && <Icon name="lock" size={13} />}
                </button>
              ))}
            </div>
            <h3>{mailText('add')}</h3>
            <div className={ui.palette}>
              {choices
                .filter((k) => k !== 'button' || (selected && permitsButton(selected)))
                .map((k) => (
                  <button key={k} disabled={doc.blocks.length >= 32} onClick={() => add(k)}>
                    <Icon name={k} size={19} />
                    {mailText(k)}
                  </button>
                ))}
            </div>
          </div>
          <div className={ui.stage}>
            <div className={ui.previewBar}>
              <h3>{mailText('preview')}</h3>
              <div className={ui.switcher}>
                {(['desktop', 'phone', 'plain'] as const).map((d) => (
                  <button
                    key={d}
                    title={mailText(d)}
                    aria-label={mailText(d)}
                    aria-pressed={device === d}
                    onClick={() => setDevice(d)}
                  >
                    <Icon name={d === 'plain' ? 'text' : d} />
                    <span>{mailText(d)}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className={ui.preview} data-device={device} aria-busy={!current && !error}>
              {error ? (
                <p role="alert">{mailText('invalid')}</p>
              ) : result ? (
                <>
                  <div className={ui.subject}>
                    <small>{mailText('subject')}</small>
                    <strong dir={rtl ? 'rtl' : 'ltr'}>{result.subject}</strong>
                  </div>
                  {device === 'plain' ? (
                    <pre dir={rtl ? 'rtl' : 'ltr'}>{result.text}</pre>
                  ) : (
                    <MailFrame preview={result} index={panel === 'block' ? index : -1} onChoose={changeBlock} />
                  )}
                </>
              ) : (
                <p>{mailText('loading')}</p>
              )}
            </div>
            <p>
              {!current && !error ? (
                mailText('updating')
              ) : (
                <>
                  {mailText('previewHint')} {device !== 'plain' && mailText('fieldHint')}
                </>
              )}
            </p>
          </div>
          <div className={ui.options} ref={inspector}>
            <div className={ui.switcher}>
              {['settings', 'style', ...(block ? ['block'] : [])].map((p) => (
                <button aria-pressed={panel === p} key={p} onClick={() => setPanel(p)}>
                  {mailText(p === 'block' ? 'selectedBlock' : p)}
                </button>
              ))}
            </div>
            {panel === 'settings' && (
              <>
                <label>
                  {mailText('names')}
                  <input
                    value={draft.name}
                    maxLength={70}
                    onChange={(e) => {
                      setDraft({ ...draft, name: e.target.value });
                      mark(true);
                    }}
                  />
                </label>
                {(['subject', 'preview'] as const).map((key) => (
                  <label key={key}>
                    {mailText(key === 'subject' ? 'subject' : 'pre')}
                    <textarea
                      rows={key === 'subject' ? 3 : 2}
                      id={'mail-' + key}
                      dir={rtl ? 'rtl' : 'ltr'}
                      onFocus={() => (lastField.current = key)}
                      value={doc[key]}
                      onChange={(e) => patch({ [key]: e.target.value.replace(/[\r\n]/g, ' ') })}
                    />
                  </label>
                ))}
                {vars()}
                <div className={ui.context}>
                  <h3>{mailText(draft.kind)}</h3>
                  <p>{selected?.when}</p>
                  {manual && <p>{mailText('draftOnly')}</p>}
                  {selected?.language === 'en' && <p>{mailText('english')}</p>}
                  {selected?.language === 'fr' && <p>{mailText('french')}</p>}
                </div>
                {versions.length > 0 && (
                  <label>
                    {mailText('history')}
                    <select
                      value=""
                      onChange={(e) => {
                        const version = e.target.value;
                        if (dirty && !window.confirm(mailText('discard'))) return;
                        void run(async () => {
                          const r = await call<{ document: Document }>(
                            '/designs/' + draft.id + '?version=' + version,
                          );
                          update(r.document);
                          select(-1);
                          say('historyHint');
                        });
                      }}
                    >
                      <option value="" disabled>
                        {mailText('restore')}
                      </option>
                      {versions.map((v) => (
                        <option key={v.id} value={v.id}>
                          v{v.revision} · {new Date(v.created_at).toLocaleString(locale)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </>
            )}
            {panel === 'style' && (
              <>
                <label>
                  {mailText('font')}
                  <select value={doc.font} onChange={(e) => patch({ font: e.target.value })}>
                    {fonts.map((f) => (
                      <option key={f}>{f}</option>
                    ))}
                  </select>
                </label>
                {(['color', 'accent', 'background'] as const).map((k) => (
                  <label key={k} className={ui.line}>
                    {mailText(k === 'background' ? 'bg' : k)}
                    <span className={ui.swatch}>
                      <bdi dir="ltr">{doc[k]}</bdi>
                      <input type="color" value={doc[k]} onChange={(e) => patch({ [k]: e.target.value })} />
                    </span>
                  </label>
                ))}
                <label>
                  {mailText('radius')} · {doc.radius} px
                  <input
                    type="range"
                    min={0}
                    max={36}
                    value={doc.radius}
                    onChange={(e) => patch({ radius: Number(e.target.value) })}
                  />
                </label>
              </>
            )}
            {panel === 'block' && block && (
              <>
                <div className={ui.line}>
                  <h3>{mailText(block.type)}</h3>
                  <div className={ui.row}>
                    <button
                      disabled={index === 0}
                      title={mailText('previous')}
                      onClick={() => move(index, index - 1)}
                    >
                      <Icon name="up" />
                    </button>
                    <button
                      disabled={index === doc.blocks.length - 1}
                      title={mailText('next')}
                      onClick={() => move(index, index + 1)}
                    >
                      <Icon name="down" />
                    </button>
                  </div>
                </div>
                {!editable.includes(block.type) ? (
                  <>
                    <p>{mailText('protected')}</p>
                    {block.type === 'action' && (
                      <>
                        <label>
                          {mailText('actionLabel')}
                          <textarea
                            id="mail-text"
                            rows={2}
                            dir={rtl ? 'rtl' : 'ltr'}
                            value={block.text || ''}
                            onChange={(e) => patchBlock({ text: e.target.value })}
                          />
                        </label>
                        {vars('text')}
                      </>
                    )}
                  </>
                ) : (
                  <>
                    {['logo', 'image'].includes(block.type) && (
                      <label>
                        {mailText('upload')}
                        <input
                          key={index}
                          type="file"
                          accept="image/png,image/jpeg"
                          onChange={(e) => {
                            upload(e.target.files?.[0]);
                            e.target.value = '';
                          }}
                        />
                      </label>
                    )}
                    {block.type !== 'divider' && (
                      <>
                        <label>
                          {mailText(['logo', 'image'].includes(block.type) ? 'alt' : 'text')}
                          <textarea
                            id="mail-text"
                            dir={rtl ? 'rtl' : 'ltr'}
                            rows={4}
                            value={block.text || ''}
                            onChange={(e) => patchBlock({ text: e.target.value })}
                          />
                        </label>
                        {vars('text')}
                        {block.type === 'button' && (
                          <label>
                            {mailText('link')}
                            <input
                              dir="ltr"
                              type="url"
                              placeholder="https://"
                              value={block.link || ''}
                              onChange={(e) => patchBlock({ link: e.target.value })}
                            />
                          </label>
                        )}
                        <label>
                          {mailText('alignment')}
                          <select
                            value={block.align || (rtl ? 'right' : 'left')}
                            onChange={(e) => patchBlock({ align: e.target.value })}
                          >
                            {['left', 'center', 'right'].map((v) => (
                              <option key={v} value={v}>
                                {mailText(v)}
                              </option>
                            ))}
                          </select>
                        </label>
                        {['logo', 'image'].includes(block.type) ? (
                          <label>
                            {mailText('width')} · {block.size}px
                            <input
                              type="range"
                              min={28}
                              max={520}
                              value={block.size}
                              onChange={(e) => patchBlock({ size: Number(e.target.value) })}
                            />
                          </label>
                        ) : (
                          <>
                            <label>
                              {mailText('font')}
                              <select
                                value={block.font || ''}
                                onChange={(e) => patchBlock({ font: e.target.value })}
                              >
                                <option value="">{mailText('inherit')}</option>
                                {fonts.map((f) => (
                                  <option key={f}>{f}</option>
                                ))}
                              </select>
                            </label>
                            <label>
                              {mailText('size')} · {block.size}px
                              <input
                                type="range"
                                min={11}
                                max={56}
                                value={block.size}
                                onChange={(e) => patchBlock({ size: Number(e.target.value) })}
                              />
                            </label>
                            {block.type !== 'button' && (
                              <label className={ui.line}>
                                {mailText('color')}
                                <input
                                  type="color"
                                  value={block.color || (block.type === 'title' ? doc.accent : doc.color)}
                                  onChange={(e) => patchBlock({ color: e.target.value })}
                                />
                              </label>
                            )}
                            <div className={ui.row}>
                              <button
                                aria-pressed={!!block.bold}
                                onClick={() => patchBlock({ bold: !block.bold })}
                              >
                                <b>{mailText('bold')}</b>
                              </button>
                              <button
                                aria-pressed={!!block.italic}
                                onClick={() => patchBlock({ italic: !block.italic })}
                              >
                                <i>{mailText('italic')}</i>
                              </button>
                            </div>
                          </>
                        )}
                      </>
                    )}
                    <div className={ui.row}>
                      <button disabled={doc.blocks.length >= 32} onClick={() => add(block.type, block)}>
                        <Icon name="copy" size={15} />
                        {mailText('copy')}
                      </button>
                      <button
                        onClick={() => {
                          patch({ blocks: doc.blocks.filter((_, i) => i !== index) });
                          select(-1);
                          setPanel('settings');
                        }}
                      >
                        <Icon name="trash" size={15} />
                        {mailText('delete')}
                      </button>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </fieldset>
      )}
    </section>
  );
}

/** Keep insertion local to the last selected text field, even after a search. */
function VariablePicker({
  fields,
  locale,
  insert,
}: {
  fields: Variable[];
  locale: Language;
  insert: (token: string) => void;
}) {
  const mailText = (key: string) => label(locale, key);
  const [search, filter] = useState('');
  const [fallback, setFallback] = useState('');
  const matches = fields.filter((f) => searchText(f.label + ' ' + f.key).includes(searchText(search)));
  if (!fields.length) return null;
  return (
    <details className={ui.picker}>
      <summary>
        <Icon name="variable" />
        {mailText('vars')} <span className={ui.count}>{fields.length}</span>
      </summary>
      <div>
        <input
          type="search"
          aria-label={mailText('searchVars')}
          placeholder={mailText('searchHint')}
          value={search}
          onChange={(e) => filter(e.target.value)}
        />
        <label>
          {mailText('missing')}
          <input
            maxLength={100}
            value={fallback}
            placeholder={mailText('optional')}
            onChange={(e) => setFallback(e.target.value.replace(/[{}|]/g, ''))}
          />
        </label>
        <div className={ui.variables} role="group" aria-label={mailText('fields')}>
          {matches.map((field) => {
            const token = '{{' + field.key + (fallback.trim() ? '|' + fallback.trim() : '') + '}}';
            return (
              <button
                key={field.key}
                type="button"
                aria-label={field.label}
                title={token}
                onClick={() => {
                  insert(token);
                  setFallback('');
                  filter('');
                }}
              >
                <span>{field.label}</span>
                <small dir="auto">{field.example}</small>
              </button>
            );
          })}
          {!matches.length && <p>{mailText('noneFound')}</p>}
        </div>
        <p>{mailText('examples')}</p>
      </div>
    </details>
  );
}
