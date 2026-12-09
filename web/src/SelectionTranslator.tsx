import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { request } from './api';
import { eligibleWords, languages, needsTranslation, translationChunks } from './translationLanguage';

interface SelectionInfo {text:string;x:number;y:number;top:number;host:HTMLElement}
const restricted='[data-no-translate],.selection-translation,[autocomplete="current-password"],[autocomplete="new-password"],input[type="password"]';
function isPrivateField(el:HTMLInputElement|HTMLTextAreaElement){
  return el.closest(restricted) || (el instanceof HTMLInputElement && !['text','search',''].includes(el.type)) ||
    /password|secret|token|proxy|api.?key|credential|密钥|密码|令牌|代理地址/i.test([el.name,el.id,el.placeholder,el.autocomplete,...Array.from(el.labels || []).map(l=>l.childNodes[0]?.textContent)].join(' '));
}
function readSelection():SelectionInfo|null {
  const focus=document.activeElement;
  const selection=window.getSelection();
  let text='',rect:DOMRect,el:Element|null;
  if(focus instanceof HTMLTextAreaElement || focus instanceof HTMLInputElement){
    if(isPrivateField(focus))return null;
    const start=focus.selectionStart,end=focus.selectionEnd;
    if(start==null || end==null || start===end)return null;
    text=focus.value.slice(start,end);rect=focus.getBoundingClientRect();el=focus;
  }else{
    if(!selection?.rangeCount || selection.isCollapsed)return null;
    const range=selection.getRangeAt(0);
    el=range.commonAncestorContainer instanceof Element?range.commonAncestorContainer:range.commonAncestorContainer.parentElement;
    if(!el || el.closest(restricted))return null;
    text=selection.toString();rect=range.getBoundingClientRect();
  }
  text=text.trim();
  if(!eligibleWords(text) || rect.bottom<0 || rect.top>innerHeight)return null;
  return {text,x:rect.left,y:rect.bottom,top:rect.top,host:el.closest<HTMLElement>('dialog[open],[popover]') || document.body};
}

export function SelectionTranslator({target,onTarget}:{target:string;onTarget:(value:string)=>void}){
  const [selected,setSelected]=useState<SelectionInfo|null>(null),[result,setResult]=useState(''),[error,setError]=useState('');
  const [retry,setRetry]=useState(0),[expanded,setExpanded]=useState(true),[position,setPosition]=useState({left:0,top:0});
  const panel=useRef<HTMLDivElement>(null), cache=useRef(new Map<string,string>()), reading=useRef(0);
  const targetRef=useRef(target);targetRef.current=target;
  useEffect(()=>{
    let timer=0,dragging=false;
    const inside=(n:EventTarget|null)=>n instanceof Element && !!n.closest('.selection-translation');
    const dismiss=()=>{reading.current++;clearTimeout(timer);setSelected(null);};
    function schedule(){
      if(dragging || inside(document.activeElement) || inside(window.getSelection()?.anchorNode?.parentElement || null))return;
      clearTimeout(timer);const version=++reading.current;
      timer=window.setTimeout(async()=>{
        const info=readSelection();
        if(!info){if(version===reading.current)setSelected(null);return;}
        const wanted=targetRef.current;
        const show=await needsTranslation(info.text,wanted).catch(()=>false);
        if(version!==reading.current || wanted!==targetRef.current)return;
        if(!show){setSelected(null);return;}
        setSelected(old=>old?.text===info.text && old.host===info.host && old.x===info.x && old.y===info.y?old:info);
      },280);
    }
    function down(e:PointerEvent){if(inside(e.target))return;dragging=true;dismiss();}
    function up(e:PointerEvent){dragging=false;if(!inside(e.target))schedule();}
    function key(e:KeyboardEvent){if(e.key==='Escape'){dismiss();return;}if(!inside(e.target))schedule();}
    function scroll(e:Event){if(!inside(e.target))dismiss();}
    document.addEventListener('pointerdown',down,true);document.addEventListener('pointerup',up,true);
    document.addEventListener('pointercancel',up,true);document.addEventListener('selectionchange',schedule);
    document.addEventListener('select',schedule,true);document.addEventListener('keyup',key,true);document.addEventListener('scroll',scroll,true);
    document.addEventListener('close',dismiss,true);window.addEventListener('resize',dismiss);
    return ()=>{clearTimeout(timer);reading.current++;document.removeEventListener('pointerdown',down,true);document.removeEventListener('pointerup',up,true);
      document.removeEventListener('pointercancel',up,true);document.removeEventListener('selectionchange',schedule);document.removeEventListener('select',schedule,true);
      document.removeEventListener('keyup',key,true);document.removeEventListener('scroll',scroll,true);document.removeEventListener('close',dismiss,true);window.removeEventListener('resize',dismiss);};
  },[]);
  const text=selected?.text;
  useEffect(()=>{
    setResult('');setError('');setExpanded(true);
    if(!text)return;
    const controller=new AbortController();
    const timeout=setTimeout(()=>{controller.abort();setError('翻译超时，请重试');},345000*Math.max(1,translationChunks(text).length));
    async function translate(){
      if(!await needsTranslation(text!,target)){if(!controller.signal.aborted)setSelected(null);return;}
      if(controller.signal.aborted)return;
      const key=target+'\n'+text;
      let translated=cache.current.get(key);
      if(!translated){
        const translatedParts:string[]=[];
        for(const part of translationChunks(text!)){
          if(controller.signal.aborted)return;
          if(!/\p{L}/u.test(part)){translatedParts.push(part);continue;}
          const r=await request<{translation:string}>('/api/ai/translate',{method:'POST',headers:{Accept:'text/event-stream'},signal:controller.signal,body:JSON.stringify({text:part,target})});
          translatedParts.push(r.translation);
        }
        if(controller.signal.aborted)return;
        translated=translatedParts.join('\n');
        if(cache.current.size>=60)cache.current.delete(cache.current.keys().next().value!);
        cache.current.set(key,translated);
      }
      setResult(translated);
    }
    void translate().catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:'翻译失败');}).finally(()=>clearTimeout(timeout));
    return ()=>{clearTimeout(timeout);controller.abort();};
  },[text,target,retry]);
  useLayoutEffect(()=>{
    if(!selected || !panel.current)return;
    const box=panel.current.getBoundingClientRect(),below=selected.y+7;
    const y=below+box.height+8<=innerHeight?below:Math.max(8,Math.min(innerHeight-box.height-8,selected.top-box.height-7));
    setPosition({left:Math.max(8,Math.min(selected.x,innerWidth-box.width-8)),top:y});
  },[selected,result,error,expanded,target]);
  if(!selected || !selected.host.isConnected)return null;
  return createPortal(<div ref={panel} className="selection-translation" role="region" aria-label="划词翻译" style={position}
    onPointerDown={e=>e.stopPropagation()} onMouseDown={e=>{if((e.target as Element).closest('button'))e.preventDefault();}}>
    <header><button type="button" className="translation-icon" title="展开或收起译文" aria-label="展开或收起译文" aria-expanded={expanded} onClick={()=>setExpanded(v=>!v)}>
      <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M3 5h12M9 2v3m4 0c-1 5-4 9-9 12m2-9c1 3 3 6 6 8m1 5 4.5-11L22 21m-7-4h5"/></svg></button>
      <select aria-label="翻译目标语言" value={target} onChange={e=>onTarget(e.target.value)}>{Object.entries(languages).map(([code,name])=><option key={code} value={code}>{name}</option>)}</select>
      <button type="button" className="translation-close" aria-label="关闭翻译" onClick={()=>{reading.current++;setSelected(null);}}>×</button></header>
    {expanded && <div className="translation-result" aria-live="polite">{error?<><span role="alert">{error}</span> <button className="btn small" onClick={()=>setRetry(n=>n+1)}>重试</button></>:result || '正在翻译…'}</div>}</div>,selected.host);
}
