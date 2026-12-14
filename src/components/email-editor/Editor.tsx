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
  languages,
  newDraft,
  workspaceData,
  groupTriggers,
  permitsButton,
} from './catalog';
import ui from './email.module.css';

interface SenderProps {
  call: Call;
  data: Settings;
  locale: Language;
  onRefresh: () => Promise<void>;
}
type Props = { call: Call; locale: Language } & (
  | { workspace: 'restaurant'; senderPanel: ComponentType<SenderProps> }
  | { workspace: 'foody'; senderPanel?: never }
);
type Mode = 'list' | 'edit' | 'sender';
const choices = ['title', 'text', 'image', 'logo', 'button', 'signature', 'divider'];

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
      cell.style.outlineOffset = '-2px';
      cell.style.outline = n === index ? '2px solid #eb5204' : '';
    });
    height();
  }
  useEffect(() => {
    frame.current?.contentDocument?.querySelectorAll<HTMLElement>('[data-block]').forEach((cell) => {
      cell.style.outline = Number(cell.dataset.block) === index ? '2px solid #eb5204' : '';
    });
  }, [index]);
  return (
    <iframe ref={frame} title={preview.subject} sandbox="allow-same-origin" onLoad={load} srcDoc={preview.html} />
  );
}

/** Shared visual template workspace. The host only supplies its authorized API and language. */
export default function Editor({ call, locale, workspace, senderPanel: SenderPanel }: Props) {
  const platform = workspace === 'foody';
  const mailText = (key: string) => label(locale, key);
  const [data, setData] = useState<Settings>();
  const [mode, setMode] = useState<Mode>('list');
  const [draft, setDraft] = useState<Draft>(() =>
    newDraft({ kind: platform ? 'foody_custom' : 'custom', required: '', restaurant: !platform }, locale),
  );
  const [lang, setLang] = useState<Language>(locale);
  const [kind, setKind] = useState(platform ? 'billing' : 'order');
  const [versions, setVersions] = useState<Version[]>([]);
  const [busy, setBusy] = useState(false),
    [status, say] = useState('');
  const [dirty, mark] = useState(false);
  const [index, select] = useState(-1);
  const [panel, setPanel] = useState('settings');
  const [result, display] = useState<Preview>();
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
          if (alive) display(r);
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
    setMode(next);
    say('');
  }
  function start(d: Draft, history: Version[] = [], changed = false) {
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
    if (i < 0 || j < 0 || j >= doc.blocks.length || j === i) return;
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
  const list = data.designs.filter((d) => d.locale === lang);
  const byKind = (key: string) => data.triggers.find((t) => t.kind === key);
  const current = byKind(kind);
  const manual = selected?.manual;
  const automatic = data.triggers.filter((t) => !t.manual);
  const groups = groupTriggers(data.triggers);
  function customize(event: Trigger) {
    const langForEvent = event.language || lang;
    const published = data?.designs.find((d) => d.kind === event.kind && d.active && d.locale === langForEvent);
    if (published) load(published);
    else start(newDraft(event, langForEvent), [], true);
  }
  const rtl = draft.locale === 'he';
  const tabs = !platform && (
    <div className={ui.row}>
      <button type="button" data-on={mode === 'list'} onClick={() => leave('list')}>
        {mailText('models')}
      </button>
      <button type="button" data-on={mode === 'sender'} onClick={() => leave('sender')}>
        {mailText('sender')}
      </button>
    </div>
  );
  return (
    <section className={ui.root} dir={locale === 'he' ? 'rtl' : 'ltr'}>
      <div className={ui.top}>
        <div>
          <h1>{mailText(platform ? 'foodyEmails' : 'restaurantEmails')}</h1>
          <p>
            {platform
              ? mailText('foodyIntro')
              : [data.restaurant, data.sender?.address || mailText('system')].filter(Boolean).join(' · ')}
          </p>
        </div>
        {mode === 'edit' ? (
          <div className={ui.row}>
            <button disabled={busy} onClick={() => leave('list')}>
              {mailText('back')}
            </button>
            <button
              disabled={busy || error || !result}
              onClick={() =>
                void run(async () => {
                  await call('/test', 'POST', { kind: draft.kind, locale: draft.locale, document: doc });
                  say('testOk');
                })
              }
            >
              {mailText('test')}
            </button>
            <button disabled={busy || !draft.name.trim()} onClick={() => save(false)}>
              {mailText('save')}
            </button>
            <button
              className={ui.primary}
              disabled={busy || error || !result || !draft.name.trim()}
              onClick={() => save(true)}
            >
              {mailText('publish')}
            </button>
          </div>
        ) : (
          tabs
        )}
      </div>
      {status && (
        <p role="status" className={ui.notice}>
          {mailText(status)}
        </p>
      )}
      {mode === 'sender' && SenderPanel && (
        <SenderPanel call={call} data={data} locale={locale} onRefresh={refresh} />
      )}
      {mode === 'list' && (
        <>
          <div className={ui.actions}>
            <label>
              {mailText('language')}
              <select value={lang} onChange={(e) => setLang(e.target.value as Language)}>
                {languages.map((l) => (
                  <option value={l} key={l}>
                    {l === 'fr' ? 'Français' : l === 'he' ? 'עברית' : 'English'}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {mailText('type')}
              <select value={kind} onChange={(e) => setKind(e.target.value)}>
                {groups.map(([group, items]) => (
                  <optgroup key={group} label={mailText(group)}>
                    {items.map(({ kind: k }) => (
                      <option key={k} value={k}>
                        {mailText(k)}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <button
              disabled={busy || !current}
              className={ui.primary}
              onClick={() => current && start(newDraft(current, current.language || lang), [], true)}
            >
              ＋ {mailText('new')}
            </button>
          </div>
          {current && (
            <div className={ui.triggerIntro}>
              <strong>{mailText(current.kind)}</strong>
              <p>
                {current.when} {current.language && mailText(current.language === 'en' ? 'english' : 'french')}
              </p>
            </div>
          )}
          <h2>
            {mailText('library')} · {lang.toUpperCase()}
          </h2>
          {!list.length && <p className={ui.empty}>{mailText('empty')}</p>}
          {list.map((d) => (
            <div className={ui.entry} key={d.id}>
              <div>
                <b dir="auto">{d.name}</b>
                <p>{mailText(d.kind)}</p>
              </div>
              <small>
                {d.active
                  ? mailText('active') +
                    ' · v' +
                    d.published +
                    (d.revision !== d.published ? ' + ' + mailText('draft') : '')
                  : mailText('draft')}
              </small>
              <div className={ui.row}>
                <button disabled={busy} onClick={() => load(d)}>
                  {mailText('edit')}
                </button>
                <button disabled={busy} onClick={() => load(d, true)}>
                  {mailText('copy')}
                </button>
                {d.active && (
                  <button
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await call('/designs/' + d.id + '/active?revision=' + d.published, 'DELETE');
                        await refresh();
                        say('unpublished');
                      })
                    }
                  >
                    {mailText('removeLive')}
                  </button>
                )}
              </div>
            </div>
          ))}
          <div className={ui.triggers}>
            <h2>
              {mailText('triggers')} · {automatic.length}
            </h2>
            {groups
              .filter(([group]) => group !== 'reusable')
              .map(([group, items]) => (
                <section key={group}>
                  <h3 className={ui.groupTitle}>{mailText(group)}</h3>
                  {group === 'identity' && <p>{mailText('identityHint')}</p>}
                  {items.map((event) => {
                    const language = event.language || lang;
                    const published = data.designs.find(
                      (d) => d.locale === language && d.kind === event.kind && d.active,
                    );
                    return (
                      <div key={event.kind} className={ui.entry}>
                        <div>
                          <strong>{mailText(event.kind)}</strong>
                          <p>{event.when}</p>
                          {event.fallback && !published && (
                            <small>
                              {mailText('fallbackModel')} · {mailText(event.fallback)}
                            </small>
                          )}
                        </div>
                        <small>
                          {language.toUpperCase()} · {published?.name || mailText('defaultMail')}
                        </small>
                        <button disabled={busy} onClick={() => customize(event)}>
                          {mailText(published ? 'edit' : 'customize')}
                        </button>
                      </div>
                    );
                  })}
                </section>
              ))}
            <h3>{mailText('other')}</h3>
            {!platform && <p>{mailText('outside')}</p>}
            <p>{mailText('testTrigger')}</p>
          </div>
        </>
      )}
      {mode === 'edit' && (
        <fieldset disabled={busy} className={ui.work}>
          <div className={ui.outline}>
            <h3>{mailText('blocks')}</h3>
            <div className={ui.row}>
              <button onClick={() => rewind(false)} disabled={!undo.length} title={mailText('undo')}>
                ↶
              </button>
              <button onClick={() => rewind(true)} disabled={!redo.length} title={mailText('redo')}>
                ↷
              </button>
            </div>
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
                <span aria-hidden>⠿</span> {mailText(b.type)}
                {selected?.required === b.type ? '  •' : ''}
              </button>
            ))}
            <label>
              {mailText('add')}
              <select value="" disabled={doc.blocks.length >= 32} onChange={(e) => add(e.target.value)}>
                <option disabled value="">
                  ＋
                </option>
                {choices
                  .filter((k) => k !== 'button' || (selected && permitsButton(selected)))
                  .map((k) => (
                    <option key={k} value={k}>
                      {mailText(k)}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          <div className={ui.stage}>
            <div className={ui.line}>
              <b>{draft.locale.toUpperCase()}</b>
              <div className={ui.row}>
                {['desktop', 'phone', 'plain'].map((d) => (
                  <button key={d} data-on={device === d} onClick={() => setDevice(d)}>
                    {mailText(d)}
                  </button>
                ))}
              </div>
            </div>
            <div className={ui.preview} data-device={device}>
              {error ? (
                <p role="alert">{mailText('invalid')}</p>
              ) : result ? (
                <>
                  <b dir={rtl ? 'rtl' : 'ltr'}>{result.subject}</b>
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
              {mailText('previewHint')} {mailText('fieldHint')}
            </p>
            {dirty && <p>{mailText('dirty')}</p>}
          </div>
          <div className={ui.options}>
            <div className={ui.row}>
              {['settings', 'style', ...(block ? ['block'] : [])].map((p) => (
                <button data-on={panel === p} key={p} onClick={() => setPanel(p)}>
                  {mailText(p === 'block' ? 'blocks' : p)}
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
                      rows={2}
                      id={'mail-' + key}
                      dir={rtl ? 'rtl' : 'ltr'}
                      onFocus={() => (lastField.current = key)}
                      value={doc[key]}
                      onChange={(e) => patch({ [key]: e.target.value.replace(/[\r\n]/g, ' ') })}
                    />
                  </label>
                ))}
                {vars()}
                <h3>{mailText(draft.kind)}</h3>
                <p>{selected?.when}</p>
                {manual && <p>{mailText('draftOnly')}</p>}
                {selected?.language === 'en' && <p>{mailText('english')}</p>}
                {selected?.language === 'fr' && <p>{mailText('french')}</p>}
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
                    <input type="color" value={doc[k]} onChange={(e) => patch({ [k]: e.target.value })} />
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
                      ↑
                    </button>
                    <button
                      disabled={index === doc.blocks.length - 1}
                      title={mailText('next')}
                      onClick={() => move(index, index + 1)}
                    >
                      ↓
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
                              <button data-on={!!block.bold} onClick={() => patchBlock({ bold: !block.bold })}>
                                <b>{mailText('bold')}</b>
                              </button>
                              <button
                                data-on={!!block.italic}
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
                        {mailText('copy')}
                      </button>
                      <button
                        onClick={() => {
                          patch({ blocks: doc.blocks.filter((_, i) => i !== index) });
                          select(-1);
                          setPanel('settings');
                        }}
                      >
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
  const normalize = (s: string) =>
    s
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/_/g, ' ');
  const matches = fields.filter((f) => normalize(f.label + ' ' + f.key).includes(normalize(search.trim())));
  if (!fields.length) return null;
  return (
    <details className={ui.picker}>
      <summary>
        {mailText('vars')} · {fields.length}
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
