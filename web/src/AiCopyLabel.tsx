import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import DOMPurify from 'dompurify';
import { captionFrames, type CaptionSource } from './captionMedia';
import { request } from './api';
import { useRemote } from './BusinessAccounts';
import './copyTools.css';

type Context = Record<string, string | null | undefined>;
interface Props {
  id: string; label: string; value: string; onApply: (text: string) => void; context: Context;
  limit?: number; html?: boolean; disabled?: boolean; required?: boolean; scope?: string;
  captionSource?: CaptionSource;
}

export function visibleCopy(html: string) {
  const template = document.createElement('template');
  template.innerHTML = html;
  template.content.querySelectorAll('p,div,li,br,h1,h2,h3,h4').forEach(el => el.after('\n'));
  return (template.content.textContent || '').trim();
}

export function prepare(value: string, html: boolean) {
  if (!html) return { parts: [value], apply: (parts: string[]) => parts[0] };
  const template = document.createElement('template');
  template.innerHTML = DOMPurify.sanitize(value);
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) nodes.push(walker.currentNode as Text);
  return {
    parts: nodes.length ? nodes.map(n => n.data.trim()) : [''],
    apply(parts: string[]) {
      nodes.forEach((node, i) => { node.data = node.data.replace(/\S[\s\S]*\S|\S/, () => parts[i]); });
      if (!nodes.length) {
        const p = document.createElement('p'); p.textContent = parts[0]; template.content.append(p);
      }
      return template.innerHTML;
    },
  };
}


type Inputs = Record<string,string>;
type Changes = Record<string,string|null>;
interface Preferences {default_prompt:string; system_prompt:string; changes:Changes}
interface Row {id:number; name:string; text:string}
const copySources=new WeakMap<Element,{label:string;value:string;scope?:string}>();
const boundary='form,dialog,[role="dialog"],[data-copy-group]';

export function AiCopyLabel({id,label,value,onApply,context,limit=24000,html=false,disabled,required,scope,captionSource}:Props) {
  const [session,setSession]=useState<{snapshot:string;inputs:Inputs;caption?:CaptionSource}|null>(null);
  const snapshot=JSON.stringify([scope,label,value,context,limit,html,captionSource?.kind,captionSource?.identity,captionSource?.urls,!!captionSource?.load]);
  useEffect(()=>setSession(null),[snapshot,captionSource?.file]);
  function open(button:HTMLButtonElement,caption?:CaptionSource) {
    const inputs=new Map<string,string>();
    function add(name:string,text?:string|null){
      if(name!==label && text?.trim() && !inputs.has(name) && inputs.size<32)
        inputs.set(name,Array.from(text.trim()).slice(0,2000).join(''));
    }
    Object.entries(context).forEach(([k,v])=>add(k,v));
    const area=button.closest(boundary) || button.closest('main') || document.body;
    for(const el of area.querySelectorAll('[data-copy-source]')){
      const source=copySources.get(el);
      if(!source || el.closest(boundary)!==button.closest(boundary) || (scope && source.scope && source.scope!==scope))continue;
      add(source.label,source.value);
    }
    for(const control of area.querySelectorAll<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>('input,select,textarea')){
      if(control.closest(boundary)!==button.closest(boundary) || !control.getClientRects().length || control.id===id)continue;
      if(control instanceof HTMLInputElement && !['text','number'].includes(control.type))continue;
      const name=(control.getAttribute('aria-label') || control.labels?.[0]?.childNodes[0]?.textContent || '').trim();
      // Include descriptive product metadata and displayed choices, never credentials or routing inputs.
      if(!/^(品牌|商品类目|类目|颜色|尺寸|尺码|材质|规格|语气|风格|语言|目标语言|地区|市场|受众|生成模式|视频比例|时长|分辨率)(（[^）]*）)?$/.test(name))continue;
      add(name,control instanceof HTMLSelectElement ? control.selectedOptions[0]?.textContent : control.value);
    }
    setSession({snapshot,caption,inputs:Object.fromEntries(inputs)});
  }
  const prefKey=location.pathname.replace(/\/products\/[^/]+\/(edit|optimize)\/?$/,'/products/:id/$1')+'|'+label;
  return <span className="copy-field-label" data-copy-source ref={el=>{if(el)copySources.set(el,{label,value:html?visibleCopy(value):value,scope});}}>
    <label htmlFor={id} className={required?'req':undefined}>{label}</label>
    <button type="button" className="copy-ai-icon" disabled={disabled} aria-label={'AI 优化 · '+label} title={'AI 优化 · '+label}
      aria-haspopup="dialog" onClick={e=>open(e.currentTarget)}>
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M6 1.5 7.4 6l4.6 1.5-4.6 1.6L6 13.5 4.4 9.1 0 7.5 4.4 6zM12.8 0l.8 2.3 2.4.8-2.4.8-.8 2.4-.8-2.4-2.3-.8 2.3-.8z"/></svg>{captionSource?'AI 优化':'AI'}
    </button>
    {captionSource && <button type="button" className="copy-ai-icon caption-ai-icon" disabled={disabled} aria-label={'AI 提炼 · '+label} title="从素材画面提炼文案"
      aria-haspopup="dialog" onClick={e=>open(e.currentTarget,captionSource)}>
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="1" y="2.5" width="14" height="11" rx="2"/><path d="m6.5 5.5 4 2.5-4 2.5z"/></svg>AI 提炼
    </button>}
    {session?.snapshot===snapshot && !disabled && createPortal(<CopyDialog caption={session.caption} prefKey={session.caption?'caption|'+session.caption.kind+'|'+prefKey:prefKey} field={label} value={value} context={session.inputs} html={html} limit={limit}
      onClose={()=>setSession(null)} onApply={text=>{onApply(text);setSession(null);}}/>,document.body)}
  </span>;
}

type GenerateListing=(system:string,context:Inputs,signal:AbortSignal)=>Promise<void>;
interface DialogProps {caption?:CaptionSource;generateListing?:GenerateListing;prefKey:string;field:string;value:string;context:Inputs;html:boolean;limit:number;onClose:()=>void;onApply:(v:string)=>void}
export function ListingReview({value,context,onClose,onGenerate}:{value:string;context:Inputs;onClose:()=>void;onGenerate:GenerateListing}){
  return createPortal(<CopyDialog prefKey="product|listing" field="商品优化稿" html={false} value={value} context={context} limit={24000}
    onClose={onClose} onApply={()=>{}} generateListing={onGenerate}/>,document.body);
}
function CopyDialog(props:DialogProps){
  const dialog=useRef<HTMLDialogElement>(null),[revision,retry]=useState(0);
  const pref=useRemote<Preferences>('/api/ai/copy/preferences?'+new URLSearchParams({key:props.prefKey}),revision);
  useEffect(()=>{const panel=dialog.current!;panel.showModal();return ()=>panel.close();},[]);
  const action=props.caption?'提炼':'优化';
  const title='AI '+action+' · '+props.field;
  const original=<details open className="copy-original"><summary>查看原文</summary>
    <p>{props.value?(props.html?visibleCopy(props.value):props.value):'此字段暂无原文。'}</p></details>;
  return <dialog ref={dialog} className="copy-suggestion copy-editor" aria-label={title}
    onKeyDown={e=>e.stopPropagation()} onCancel={e=>{e.preventDefault();props.onClose();}}>
    <header><div><h3>{title}</h3><p>核对本次发送的内容后，点击「确认并{action}」。</p></div>
      <button type="button" className="btn small" onClick={props.onClose} aria-label="关闭建议">×</button></header>
    {pref.data?<CopyEditor {...props} original={original} pref={pref.data}/>:<>
      <div className="copy-review-body">{original}
        <details open><summary>查看系统提示词</summary><p>{pref.error?'无法读取已保存的提示词。':'正在读取系统提示词…'}</p></details>
        <details open><summary>查看其他输入</summary><p>{pref.error?'无法读取已保存的参考项。':'正在读取参考项设置…'}</p></details>
        {pref.error && <p role="alert">{pref.error} <button type="button" className="btn small" onClick={()=>retry(n=>n+1)}>重新加载</button></p>}
      </div>
      <footer><button type="button" className="btn" onClick={props.onClose}>取消</button><button type="button" className="btn teal" disabled>确认并{action}</button></footer>
    </>}
  </dialog>;
}

function mediaReview(source:CaptionSource) {
  const count=source.urls?.length || 0;
  if(source.kind==='photo') {
    if(!count)return {error:'请先选择作品图片。'};
    if(count>35)return {error:'每篇图文最多使用 35 张图片。'};
    return {text:'已选 '+count+' 张图片，确认后将按顺序选取 '+Math.min(count,6)+' 张用于提炼。'};
  }
  if(!source.file && !source.load && !count)return {error:'请先选择视频原片。'};
  if(count>1)return {error:'视频作品只接受一个原片网址。'};
  return {text:(source.file?.name || '已选视频原片')+'，确认后将按播放顺序抽取最多 6 帧用于提炼。'};
}

function withChanges(inputs:Inputs,changes:Changes):Row[] {
  const items=new Map(Object.entries(inputs));
  for(const [key,val] of Object.entries(changes)){if(val==null)items.delete(key);else items.set(key,val);}
  return [...items].map(([name,text],id)=>({id,name,text}));
}
function CopyEditor({pref,prefKey,field,value,context,html,limit,onApply,onClose,generateListing,caption,original}:DialogProps & {pref:Preferences;original:React.ReactNode}){
  const [prompt,setPrompt]=useState(pref.system_prompt),[rows,setRows]=useState(()=>withChanges(context,pref.changes));
  const ids=useRef(rows.length);
  const [saved,setSaved]=useState(pref.changes),[status,setStatus]=useState(''),[error,setError]=useState('');
  const [busy,setBusy]=useState<'saving'|'generating'|''>(''),[suggestion,setSuggestion]=useState('');
  const active=useRef<AbortController>();
  useEffect(()=>()=>active.current?.abort(),[]);
  function edit(){active.current?.abort();setBusy('');setError('');setStatus('');setSuggestion('');}
  function rowChange(id:number,patch:Partial<Row>){edit();setRows(list=>list.map(row=>row.id===id?{...row,...patch}:row));}
  const locked=!!busy;
  const prepared=prepare(value,html);
  const inputs=Object.fromEntries(rows.map(r=>[r.name.trim(),r.text]));
  const maxReference=generateListing?24000:2000;
  const media=caption?mediaReview(caption):undefined;
  const payload=generateListing?inputs:caption?{原文:value,其他输入:inputs}:{field,parts:prepared.parts,context:inputs,limit};
  function changes():Changes {
    // Keep exclusions for dynamic fields that are absent on this record.
    const diff:Changes=Object.fromEntries(Object.entries(saved).filter(([k,v])=>v===null && !(k in inputs)));
    for(const k of Object.keys(context))if(!(k in inputs))diff[k]=null;
    for(const [k,v] of Object.entries(inputs))if(context[k]!==v)diff[k]=v;
    return diff;
  }
  async function run(save:boolean){
    if(active.current || (!save && media?.error))return;
    if(!prompt.trim() || [...prompt].length>8000 || rows.length>32 || rows.some(r=>!r.name.trim() || !r.text.trim() || [...r.text].length>maxReference || new TextEncoder().encode(r.name.trim()).length>200) || Object.keys(inputs).length!==rows.length){
      setError('请填写系统提示词和参考项内容，并为每项设置不同的名称。');return;
    }
    if(!save && !caption && !rows.length && (generateListing || !prepared.parts.some(p=>p.trim()))){setError('请先填写原文或添加参考项。');return;}
    const controller=new AbortController();active.current=controller;
    setBusy(save?'saving':'generating');setError('');setStatus('');if(!save)setSuggestion('');
    const timer=setTimeout(()=>{if(active.current===controller){controller.abort();setError('请求超时，请重试');setBusy('');active.current=undefined;}},caption?210000:155000);
    try{
      if(save){
        const diff=changes();
        await request('/api/ai/copy/preferences',{method:'PUT',signal:controller.signal,body:JSON.stringify({key:prefKey,system_prompt:prompt,changes:diff})});
        if(!controller.signal.aborted){setSaved(diff);setStatus('已保存，下次打开此字段时沿用。');}
      }else if(generateListing){
        await generateListing(prompt,inputs,controller.signal);
        if(!controller.signal.aborted)onClose();
      }else if(caption){
        const frames=await captionFrames(caption,controller.signal);
        controller.signal.throwIfAborted();
        const result=await request<{caption:string}>('/api/content/caption',{method:'POST',signal:controller.signal,headers:{Accept:'text/event-stream'},
          body:JSON.stringify({confirmed:true,kind:caption.kind,system_prompt:prompt,frames,inputs:payload})});
        if(!controller.signal.aborted)setSuggestion(result.caption);
      }else{
        const result=await request<{parts:string[]}>('/api/ai/copy/rewrite',{method:'POST',headers:{Accept:'text/event-stream'},signal:controller.signal,body:JSON.stringify({...payload,system_prompt:prompt,confirmed:true})});
        if(!controller.signal.aborted)setSuggestion(prepared.apply(result.parts));
      }
    }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'请求失败，请重试');}
    finally{clearTimeout(timer);if(active.current===controller){active.current=undefined;setBusy('');}}
  }
  return <>
    <div className="copy-review-body">{original}
    {media && <section className="copy-media-review"><strong>本次参考素材</strong><p>{media.text || media.error}</p></section>}
    <details open><summary>查看系统提示词</summary><textarea className="input" aria-label="系统提示词" rows={4} maxLength={8000} disabled={locked} value={prompt} onChange={e=>{edit();setPrompt(e.target.value);}}/>
      <button type="button" className="btn small" disabled={!!busy} onClick={()=>{edit();setPrompt(pref.default_prompt);}}>恢复默认提示词</button></details>
    <details open><summary>查看其他输入 <small>{rows.length} 项</small></summary>
      {!rows.length && <p className="muted">暂无其他输入，可添加参考项。</p>}
      <fieldset disabled={locked}>{rows.map((r,i)=><div key={r.id} className="copy-input-row">
        <input className="input" aria-label={'参考项名称 '+(i+1)} maxLength={64} value={r.name} onChange={e=>rowChange(r.id,{name:e.target.value})}/>
        <textarea className="input" rows={2} aria-label={'参考项内容 '+(i+1)} maxLength={maxReference} value={r.text} onChange={e=>rowChange(r.id,{text:e.target.value})}/>
        <button type="button" className="btn small" aria-label={'移除 '+(r.name||'参考项')} onClick={()=>{edit();setRows(list=>list.filter(v=>v.id!==r.id));}}>移除</button>
      </div>)}</fieldset><div className="copy-input-actions"><button type="button" className="btn small" disabled={rows.length>=32||!!busy} onClick={()=>{edit();setRows([...rows,{id:ids.current++,name:'',text:''}]);}}>添加参考项</button>
      <button type="button" className="btn small" disabled={!!busy} onClick={()=>{edit();setSaved({});const restored=withChanges(context,{});ids.current=restored.length;setRows(restored);}}>恢复页面输入</button></div>
      <details><summary>查看发送给模型的数据</summary><pre>{JSON.stringify(payload,null,2)}</pre></details></details>
    </div>
    <div className="copy-review-result" aria-live="polite">{error && <p role="alert">{error}</p>}{status && <p role="status">{status}</p>}{busy==='generating' && <p role="status">{caption?'正在读取素材并提炼文案…':'正在优化…'}</p>}
    {suggestion && <p className="copy-suggestion-text">{html?visibleCopy(suggestion):suggestion}</p>}</div>
    <footer><button type="button" className="btn small" onClick={onClose}>取消</button><button type="button" className="btn small" disabled={!!busy} onClick={()=>void run(true)}>保存设置</button>
      <button type="button" className={'btn '+(suggestion?'':'teal')} disabled={!!busy || !!media?.error} onClick={()=>void run(false)}>确认并{caption?'提炼':'优化'}</button>
      {suggestion && <button type="button" className="btn teal" disabled={!!busy} onClick={()=>onApply(suggestion)}>{caption?'采用文案':'采用建议'}</button>}</footer>
  </>;
}
