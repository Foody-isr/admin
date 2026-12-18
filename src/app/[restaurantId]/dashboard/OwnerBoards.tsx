'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ImageIcon, Info, ChevronDown, Download, Plus, RefreshCw, Send, Settings2, Sparkle, Trash2, X } from 'lucide-react';
import { ApiError, ownerBoards, type OwnerBoard, type BoardTile, type BoardPoint, type BoardPreview, type BoardResult, type FulfillmentSeries } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import styles from './OwnerBoards.module.css';

const templates:Record<string,string[]> = {"default":["revenue","orders","trend","products"],"seriesTemplate":["revenue","orders","series","products","stock","capacity"],"salesPreset":["revenue","ticket","trend","channels","payments"],"products":["items","products","margin"],"customerPreset":["orders","ticket","customers","channels"],"team":["orders","team","weekday"],"financePreset":["revenue","ticket","payments","purchases","margin"],"kitchenPreset":["items","production","food_cost"],"stock":["stock","capacity"],"purchases":["purchases","food_cost"],"forecast":["trend","forecast"]};
const metrics = ["revenue","orders","ticket","items","trend","order_trend","series","products","channels","payments","team","customers","stock","capacity","food_cost","margin","purchases","production","forecast","weekday"];
const periods = ["today","yesterday","week","month","current","previous"];
const formats = ["kpi","line","multi","bar","horizontal","stacked","pie","donut","heatmap","gauge","funnel","forecast","table"];
type Translate = (key:string) => string;

export function newTile(metric:string):BoardTile {
  const format = ['orders','revenue','ticket','items'].includes(metric) ? 'kpi' :
    ['channels','payments'].includes(metric) ? 'donut' :
    ['production','stock','customers'].includes(metric) ? 'table' :
    ['trend','order_trend'].includes(metric) ? 'line' :
    ({series:'bar', capacity:'gauge', weekday:'heatmap', forecast:'forecast'} as Record<string,string>)[metric] ?? 'horizontal';
  return { metric, format, wide: format !== 'kpi' };
}

function available(tile:BoardTile, format:string) {
  if (format === 'kpi') return newTile(tile.metric).format === 'kpi';
  if (format === 'stacked') return tile.metric === 'stock';
  if (format === 'forecast') return tile.metric === 'forecast';
  if (format === 'multi') return ['series','products','trend','order_trend','channels','payments','production','customers','stock','weekday'].includes(tile.metric);
  return true;
}

function csv(view:BoardPreview, label:Translate) {
  const cell = (s:string) => '"' + (/^[\s]*[=+@-]/.test(s) ? "'" : '') + s.replace(/"/g,'""') + '"';
  const unit = (u?:string) => cell(u === 'money' ? view.currency : u || '');
  const rows = view.tiles.flatMap(t => t.points.map(p => [
    cell(view.series || [view.from,view.to].join(' – ')),cell(label(t.metric)),cell(p.label),p.value,unit(p.unit || t.unit),p.secondary ?? '',unit(t.other),
  ].join(',')));
  const url = URL.createObjectURL(new Blob(['\uFEFFperiod,metric,label,value,unit,secondary,unit_2\r\n' + rows.join('\r\n')], {type:'text/csv;charset=utf-8'}));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'Foody-' + (view.series || view.to || 'AI') + '.csv';
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1500);
}

const weekdays=['sun','mon','tue','wed','thu','fri','sat'];
const dayOf=(date:string)=>weekdays[new Date(date).getUTCDay()];
function serviceDate(date:string, locale:string, year=false) {
  return new Intl.DateTimeFormat(locale,{weekday:'short',day:'numeric',month:'short',year:year?'numeric':undefined,timeZone:'UTC'}).format(new Date(date));
}

function Explanation({title,trigger,children,label}:{title:string;trigger?:ReactNode;children:ReactNode;label:Translate}){
  const dialog=useRef<HTMLDialogElement>(null);
  return <>
    <button type="button" className={trigger?styles.explain:styles.info}
      aria-haspopup="dialog" aria-label={trigger?undefined:label('info')+' · '+title}
      onClick={()=>dialog.current?.showModal()}>{trigger??<Info size={17}/>}</button>
    <dialog className={styles.modal} aria-label={title} ref={dialog} onClick={e=>{if(e.target===dialog.current)dialog.current.close();}}>
      <div><div className={styles.row}><h2>{title}</h2>
        <button type="button" aria-label={label('close')} onClick={()=>dialog.current?.close()}><X size={19}/></button></div>
        {children}</div>
    </dialog>
  </>;
}

function Setting({id,label,children,help='help_'+id,hint}:{id:string;label:Translate;children:ReactNode;help?:string;hint?:string}){
  return <div className={styles.setting}>
    <div><b>{label(id)}</b><Explanation label={label} title={label(id)}><p>{label(help)}</p></Explanation></div>
    {children}{hint && <small>{hint}</small>}
  </div>;
}

function Figure({result:r, spec, currency, label, threshold, day}:{result:BoardResult;spec:BoardTile;currency:string;label:Translate;threshold?:number;day:string}) {
  const [more,setMore] = useState(false);
  const {locale} = useI18n();
  function amount(n:number,unit:string) {
    if (unit === 'money') return new Intl.NumberFormat(locale,{style:'currency',currency,currencyDisplay:'narrowSymbol'}).format(n);
    return n.toLocaleString(locale,{maximumFractionDigits:unit==='percent'?0:2}) + (unit === 'percent' ? ' %' : !['quantity','orders','count','reserved'].includes(unit) ? ' '+unit : '');
  }
  const shortDate=(date:string)=>new Intl.DateTimeFormat(locale,{month:'short',day:'numeric',timeZone:'UTC'}).format(new Date(date));
  function pointName(name:string) {
    if(r.metric==='weekday' && /^[0-6]$/.test(name)) return new Intl.DateTimeFormat(locale,{weekday:'long',timeZone:'UTC'}).format(new Date(Date.UTC(2023,0,1+Number(name))));
    if(r.metric==='series')return serviceDate(name,locale);
    return ['trend','order_trend','forecast'].includes(r.metric)&&/^\d{4}-\d{2}-\d{2}$/.test(name)?shortDate(name):name;
  }
  const series=r.metric==='series';
  const rows = series ? [...r.points].reverse() : r.points;
  const single = spec.format === 'kpi' && r.points.length === 1;
  const note = r.scope === 'forecast' ? 'baseline' : r.scope === 'catalog' ? 'catalog' : r.metric === 'source' ? 'baseReport' : spec.format === 'multi' ? 'dual' : '';
  const gauge=spec.format==='gauge' && r.metric==='capacity';
  const bars=gauge || (spec.format==='horizontal' && r.points.every(p=>p.value>=0));
  const limit = bars?8:spec.format==='table'?6:3;
  const max = gauge?100:Math.max(1,...rows.map(p=>p.value));
  const ref=r.reference;
  const dates=ref?.keys||[];
  const comparison=ref?.mode==='average' && dates.length>1
    ? label('avgShort').replace('{n}',String(dates.length))
    : dates.length?serviceDate(dates[0],locale):ref?.from&&ref.to?Array.from(new Set([shortDate(ref.from),shortDate(ref.to)])).join(' – '):r.compared_to?serviceDate(r.compared_to,locale):'';
  const badge=<span className={styles.delta}>
    {r.delta!=null?<b data-negative={r.delta<0}>{r.delta<0?'▼':r.delta>0?'▲':'='} {Math.abs(r.delta).toLocaleString(locale)} %</b>:<small>{label('noBase')}</small>}
    <small>{label('vs')} {comparison}</small>{ref&&<Info size={14} aria-label={label('calc')}/>}
  </span>;
  function detail(p:BoardPoint){
    if(p.secondary==null)return null;
    if(p.capacity!=null)return <small>{label('reservedOf').replace('{n}',amount(p.secondary,'quantity')).replace('{total}',amount(p.capacity,p.measure||'quantity'))}</small>;
    return <small>{amount(p.secondary,r.other || 'quantity')} {r.other !== 'money' && label(p.secondary===1 && r.other==='orders'?'order':r.other || 'quantity').toLocaleLowerCase(locale)}</small>;
  }
  const axis=series && spec.format==='bar';
  const shown=bars?(more?rows.length:Math.min(rows.length,limit)):r.visible;
  const count=shown && shown<rows.length ? label(r.metric==='products'?'productsShown':'shown').replace('{n}',String(shown)).replace('{total}',String(rows.length)):'';
  return <article data-wide={!!spec.wide} className={styles.tile}>
    <h2>{label(r.metric)}</h2>
    {note && <small>{label(note)}</small>}
    {series && day && <small>{day}</small>}
    {!r.points.length ? <p>{label(r.status || 'empty')}</p> : single ?
      <><strong className={styles.big}>{amount(r.points[0].value,r.unit)}</strong>
      {ref ? <Explanation label={label} title={label('change')} trigger={badge}>
        <p>{label(r.metric)}<strong>{amount(r.points[0].value,r.unit)}</strong></p>
        <p>{label('ref')} · {comparison}<strong>{amount(ref.value,r.unit)}</strong></p>
        {dates.length>1&&<small>{dates.map(k=>serviceDate(k,locale,true)).reverse().join(' · ')}</small>}
        <p>{r.delta==null?label('noBase'):label('calc')}</p>
        {r.delta!=null&&<b>{r.delta.toLocaleString(locale)} %</b>}
      </Explanation>:r.delta!=null && r.compared_to && badge}</> :
      <>
        {count && <small>{count}</small>}
        {!bars && r.svg && <>
          {['multi','stacked'].includes(spec.format) && <small>● {label(r.unit)}　○ {label(r.other || 'quantity')}</small>}
          <div className={styles.plot} dir="ltr" ref={el=>{if(el && axis && !more) el.scrollLeft=el.scrollWidth;}}>
            <div style={axis?{minWidth:r.points.length*56}:undefined}>
              {/* Only display server geometry as an isolated image. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img alt="" width={320} height={148} src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(r.svg)} />
              {axis ? <div className={styles.dates}>{r.points.map(p=><span key={p.label}>{shortDate(p.label)}</span>)}</div>
                : r.visible && r.visible>1 && ['line','multi','bar','forecast','stacked'].includes(spec.format) && <div className={styles.axis}><span>{pointName(r.points[0].label)}</span><span>{pointName(r.points[r.visible - 1].label)}</span></div>}
            </div>
          </div>
        </>}
        <table><tbody>{rows.map((p,i)=><tr key={i} className={!more && i>=limit ? styles.extra:''}>
          <th scope="row" colSpan={bars?2:1}>
            <div className={styles.barTitle}>
              {(r.metric==='stock'||r.metric==='capacity')&&<span className={styles.stockImage} aria-hidden="true">
                <ImageIcon size={18}/>
                {p.image_url && /^https?:\/\//i.test(p.image_url) &&
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img key={p.image_url} src={p.image_url} alt="" width={40} height={40} loading="lazy" referrerPolicy="no-referrer" onError={event => {event.currentTarget.hidden=true;}}/>}
              </span>}
              <div>{r.svg && ['pie','donut'].includes(spec.format) && <span aria-hidden style={{color:['#006aff','#68bfff','#704ce3','#00b28e','#f9b03f','#dc526c','#677892','#16869b','#de9ceb','#98cc59'][i]}}>● </span>}{pointName(p.label)}
                {p.stock_state&&p.stock_state!=='available'?<small className={styles[p.stock_state]}>{label(p.stock_state)}</small>:p.alert&&<small>{label('notice')}</small>}
              </div>
              {bars&&<div><b>{amount(p.value,p.unit||r.unit)}</b>{detail(p)}</div>}
            </div>
            {bars&&<div className={styles.track} aria-hidden="true">
              <span data-state={p.stock_state} style={{width:Math.min(100,p.value/max*100)+'%'}}/>
              {gauge&&!!threshold&&<i style={{insetInlineStart:'calc('+threshold+'% - 2px)'}}/>}
            </div>}
          </th>
          {!bars&&<td><b>{amount(p.value,p.unit || r.unit)}</b>{detail(p)}</td>}
        </tr>)}</tbody></table>
        {r.points.length>limit && <button className={styles.link} onClick={()=>setMore(!more)}>{label(more?'less':'rows')} ({r.points.length})</button>}
      </>}
  </article>;
}

type Props = {restaurantId:number;enabled:boolean;series:FulfillmentSeries[];children:ReactNode};

export default function OwnerBoards({restaurantId,enabled,series,children}:Props) {
  const {t,locale}=useI18n();
  const label:Translate=k=>t('board_'+k);
  const api=useMemo(()=>ownerBoards(restaurantId),[restaurantId]);
  const [rows,setRows]=useState<OwnerBoard[]>();
  const [selected,setSelected]=useState('');
  const [edit,setEdit]=useState<OwnerBoard>();
  const [busy,setBusy]=useState(false);
  const [problem,setProblem]=useState('');
  const [failed,setFailed]=useState(false);
  const [refresh,setRefresh]=useState(0);
  const [result,setResult]=useState<{query:string;view:BoardPreview}>();
  const [prompt,setPrompt]=useState('');
  const [thread,setThread]=useState('');
  const [chat,setChat]=useState<string[]>([]);
  const [confirm,setConfirm]=useState(false);
  const [reading,setReading]=useState('');
  const epoch=useRef(0);
  const current=edit || rows?.find(r=>r.id===selected);
  const d=current?.definition;
  const query=d?JSON.stringify({...d,name:d.series_day?'preview':d.name || 'preview'}):'';
  const view=result?.query===query ? result.view:undefined;
  const load=useCallback(async()=>{
    const turn=++epoch.current;
    try {
      const data=await api.list();
      if (turn!==epoch.current) return;
      setRows(data.dashboards);
      setFailed(false);
      setRefresh(v=>v+1);
    } catch (e) {
      if(turn!==epoch.current)return;
      if (e instanceof ApiError && [401,402,403,404].includes(e.status)) {
        setRows(undefined);setEdit(undefined);setSelected('');setResult(undefined);setThread('');setChat([]);setFailed(false);
      } else setFailed(true);
    }
  },[api]);
  useEffect(()=>{
    if (!enabled) return;
    void load();
    const reload=()=>{if(!document.hidden) void load();};
    const timer=window.setInterval(reload,60000);
    window.addEventListener('focus',reload);
    return ()=>{window.clearInterval(timer);window.removeEventListener('focus',reload);};
  },[enabled,load]);
  useEffect(()=>{
    if(!query || !enabled)return;
    let active=true;
    setReading('');
    const timer=setTimeout(()=>{
      api.preview(JSON.parse(query)).then(view=>{if(active)setResult({view,query});})
        .catch(()=>{if(active){setReading('failed');setResult(undefined);}});
    },140);
    return ()=>{active=false;clearTimeout(timer);};
  },[api,enabled,query,refresh]);
  function open(id:string) {
    setProblem('');setPrompt('');setChat([]);setThread('');setConfirm(false);setEdit(undefined);setSelected(id);
  }
  function fromTemplate(name:string){
    const items=templates[name];
    const series=items.includes("stock");
    setEdit({id:crypto.randomUUID(),revision:0,definition:{name:label(name),period:series?'current':'week',series_day:name==='seriesTemplate'?'fri':'all',comparison:'previous',compare:4,threshold:series?80:0,tiles:items.map(newTile)}});
  }
  function create(ai:boolean) {
    open('');
    if(ai){setThread(crypto.randomUUID());return;}
    fromTemplate('default');
  }
  function patch(values:Partial<OwnerBoard['definition']>){
    if(edit)setEdit({...edit,definition:{...edit.definition,...values}});
  }
  function change(index:number,action:string,value?:string) {
    if(!d)return;
    const tiles=d.tiles.slice();
    if(action==='remove')tiles.splice(index,1);
    if(action==='width')tiles[index]={...tiles[index],wide:!tiles[index].wide};
    if(action==='format'&&value)tiles[index]={...tiles[index],format:value};
    if(action==='up'||action==='down')tiles.splice(index+(action==='up'?-1:1),0,tiles.splice(index,1)[0]);
    patch({tiles});
  }
  async function ask(){
    const message=prompt.trim();
    if(!message||busy)return;
    setProblem('');setBusy(true);
    try{
      const prefix=locale==='fr'?'Crée un tableau de bord. ':locale==='he'?'צור לוח בקרה. ':'Create a dashboard. ';
      const response=await api.ask(thread,(chat.length?'':prefix)+message,locale);
      setEdit({id:edit?.id||crypto.randomUUID(),revision:0,definition:response.reply.dashboard});
      setChat(prev=>[...prev,message]);
      setPrompt('');
    }catch{setProblem('retryPrompt');}finally{setBusy(false);}
  }
  async function save(remove=false) {
    if(!edit||busy)return;
    setBusy(true);setProblem('');
    try{
      if(remove) {await api.remove(edit);setRows(old=>old?.filter(row=>row.id!==edit.id));open('');}
      else {
        const saved=await api.put({...edit,definition:{...edit.definition,name:edit.definition.name.trim()}});
        setRows(old=>[saved,...(old||[]).filter(row=>row.id!==saved.id)]);open(saved.id);
      }
      await load();
    } catch(e){setProblem(e instanceof ApiError&&e.status===409?'conflict':'failedSave');void load();}
    finally{setBusy(false);}
  }
  if(!enabled||(!rows&&!failed))return <>{children}</>;
  const period = d && (periods.includes(d.period)?label(d.period):d.period);
  const when = view?.series ? serviceDate(view.series, locale, true) : [view?.from,view?.to].filter(Boolean).join(' – ');
  const isSeries = !!d && !periods.slice(0,4).includes(d.period);
  const hasChart = d?.tiles.some(t=>t.metric==='series');
  const showDelta = isSeries && d?.tiles.some(t=>newTile(t.metric).format==='kpi');
  const day = d?.series_day ?? 'all';
  const dayLabel = day==='all'?'':label(day);
  const showCompare = hasChart || (showDelta && d?.comparison==='average');
  return <>
    <div className={styles.root}>
      <nav className={styles.nav} aria-label={label('open')}>
        <label className={styles.picker}>
          <select aria-label={label('open')} disabled={busy} value={selected} onChange={e=>open(e.target.value)}>
            <option value="">{label('default')}</option>
            {rows?.map(row=><option key={row.id} value={row.id}>{row.definition.name}</option>)}
          </select>
          <ChevronDown size={18} aria-hidden/>
        </label>
        <button type="button" onClick={()=>create(false)} disabled={busy}><Plus size={18}/>{label('new')}</button>
        <button type="button" className={styles.primary} onClick={()=>create(true)} disabled={busy}><Sparkle size={17}/>{label('create')}</button>
      </nav>
      {failed && <button onClick={()=>void load()}>{label('failed')} · {label('again')}</button>}
      {thread && <div className={styles.chat}>
        <div className={styles.row}><strong>{label('aiName')}</strong>
          <button aria-label={label('close')} onClick={()=>open('')} disabled={busy}><X size={18}/></button></div>
        {chat.map((msg,i)=><p key={i}>{msg}</p>)}
        {!chat.length && <button className={styles.example} onClick={()=>setPrompt(label('prompt'))}>{label('prompt')}</button>}
        <form onSubmit={e=>{e.preventDefault();void ask();}}>
          <input aria-label={label('aiName')} maxLength={1900} placeholder={label(chat.length?'refine':'ask')} value={prompt} onChange={e=>setPrompt(e.target.value)} />
          <button className={styles.primary} aria-label={label('send')} disabled={busy||!prompt.trim()}><Send size={18}/></button>
        </form>
      </div>}
      {problem && <p role="alert">{label(problem)}</p>}
      {d && current && <section className={styles.board} aria-busy={busy}>
        <header className={styles.row}>
          <div>
            <h1>{d.name || label('draft')}</h1>
            <small>{view?.series && !periods.includes(d.period) ? when : [period,when].filter(Boolean).join(' · ')}</small>
          </div>
          <div className={styles.actions}>
            {!edit ? <>
              <button aria-label={label('refresh')} onClick={()=>void load()}><RefreshCw size={17}/></button>
              {view && <>
                <button onClick={()=>csv(view,label)}><Download size={17}/>CSV</button>
                <button onClick={()=>window.print()}>{label('print')}</button>
              </>}
              <button className={styles.primary} onClick={()=>setEdit(current)}><Settings2 size={17}/>{label('edit')}</button>
            </> : <>
              <button disabled={busy} onClick={()=>open(selected)}>{label('cancel')}</button>
              <button className={styles.primary} disabled={busy||!d.name.trim()} onClick={()=>void save()}>{label('save')}</button>
            </>}
          </div>
        </header>
        <div className={edit?styles.editing:undefined}>
          {edit && <fieldset className={styles.editor} disabled={busy}>
            {!edit.revision && !thread && <select aria-label={label('templates')} value="" onChange={e=>fromTemplate(e.target.value)}>
              <option value="" disabled>{label('templates')}</option>
              {Object.keys(templates).map(id=><option key={id} value={id}>{label(id)}</option>)}
            </select>}
            <label>{label('name')}<input maxLength={90} value={d.name} onChange={e=>patch({name:e.target.value})}/></label>
            <Setting label={label} id="period" hint={isSeries ? (view?.series ? serviceDate(view.series,locale,true) : '') : ''} help={isSeries?'help_period':'help_calendar'}>
              <select aria-label={label('period')} value={d.period} onChange={e=>patch({period:e.target.value})}>
                {Array.from(new Set([...periods,...series.map(s=>s.key),d.period])).filter(k=>periods.includes(k)||k===d.period||day==='all'||dayOf(k)===day).map(key=><option key={key} value={key}>{periods.includes(key)?label(key):serviceDate(key,locale,true)}</option>)}
              </select>
            </Setting>
            {(isSeries||hasChart) && <Setting label={label} id="series_day">
              <select aria-label={label('series_day')} value={day} onChange={e=>{
                const next=e.target.value;
                patch({series_day:next,period:!periods.includes(d.period) && next!=='all' && dayOf(d.period)!==next?'current':d.period});
              }}>
                {['all',...weekdays].map(k=><option key={k} value={k}>{label(k)}</option>)}
              </select>
            </Setting>}
            {showCompare && <Setting label={label} id="compare" hint={hasChart?label('chartCount').replace('{n}',String(d.compare+1)):''}>
              <select aria-label={label('compare')} value={d.compare} onChange={e=>patch({compare:Number(e.target.value)})}>
                {Array.from({length:12},(_,i)=><option key={i}>{i+1}</option>)}
              </select>
            </Setting>}
            {showDelta && <Setting label={label} id="comparison">
              <select aria-label={label('comparison')} value={d.comparison||'previous'} onChange={e=>patch({comparison:e.target.value==='average'?'average':'previous'})}>
                {['previous','average'].map(k=><option key={k} value={k}>{label(k)}</option>)}
              </select>
            </Setting>}
            {isSeries && d.tiles.some(t=>['stock','capacity'].includes(t.metric)) && <Setting label={label} id="alert" hint={d.threshold?label('thresholdHint').replace('{n}',String(d.threshold)):''}>
              <select aria-label={label('alert')} value={d.threshold||0} onChange={e=>patch({threshold:Number(e.target.value)})}>
                {Array.from({length:101},(_,i)=><option key={i} value={i}>{i?i+' %':label('none')}</option>)}
              </select>
            </Setting>}
            {d.tiles.map((tile,i)=><div className={styles.control} key={tile.metric+'-'+i}>
              <div className={styles.row}>
                <b>{label(tile.metric)}</b>
                <div>
                  <button aria-label={label('up')} disabled={!i} onClick={()=>change(i,'up')}><ArrowUp size={15}/></button>
                  <button aria-label={label('down')} disabled={i===d.tiles.length-1} onClick={()=>change(i,'down')}><ArrowDown size={15}/></button>
                  <button aria-label={label('remove')} disabled={d.tiles.length===1} onClick={()=>change(i,'remove')}><X size={15}/></button>
                </div>
              </div>
              <select aria-label={label('format')+' · '+label(tile.metric)} value={tile.format} onChange={e=>change(i,'format',e.target.value)}>
                {formats.filter(f=>available(tile,f)||f===tile.format).map(f=><option key={f} value={f}>{label(f)}</option>)}
              </select>
              <label className={styles.width}><input type="checkbox" checked={!!tile.wide} onChange={()=>change(i,'width')}/>{label('wide')}</label>
            </div>)}
            {d.tiles.length<12 && <select value="" aria-label={label('add')} onChange={e=>patch({tiles:[...d.tiles,newTile(e.target.value)]})}>
              <option value="" disabled>＋ {label('add')}</option>
              {metrics.filter(m=>!d.tiles.some(t=>t.metric===m)).map(m=><option key={m} value={m}>{label(m)}</option>)}
            </select>}
            {edit.revision>0 && (confirm ? <div><p>{label('delete')}</p>
              <button onClick={()=>setConfirm(false)}>{label('cancel')}</button>
              <button className={styles.remove} onClick={()=>void save(true)}>{label('remove')}</button>
            </div>:<button className={styles.remove} onClick={()=>setConfirm(true)}><Trash2 size={16}/>{label('remove')}</button>)}
          </fieldset>}
          <div className={styles.grid}>
            {reading?<button onClick={()=>void load()}>{label(reading)} · {label('again')}</button>:
              view?view.tiles.map((r,i)=><Figure key={i+'-'+r.metric} result={r} spec={d.tiles[i]} threshold={d.threshold} day={dayLabel} currency={view.currency} label={label}/>):<progress aria-label={label('preview')}/>}
          </div>
        </div>
      </section>}
    </div>
    {!thread&&!current&&children}
  </>;
}
