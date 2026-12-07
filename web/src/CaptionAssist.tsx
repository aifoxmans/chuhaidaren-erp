import { useLayoutEffect, useRef, useState } from 'react';
import { request } from './api';
import { captionFrames, type CaptionSource } from './captionMedia';

export function useCaptionAssist({source,context,disabled,onApply}:{
  source:CaptionSource; context:string; disabled?:boolean; onApply:(caption:string)=>void;
}) {
  const [phase,setPhase]=useState('');
  const [error,setError]=useState('');
  const [suggestion,setSuggestion]=useState('');
  const active=useRef<AbortController>();
  const urls=(source.urls||[]).join('\n');
  useLayoutEffect(()=>{
    setPhase('');setSuggestion('');setError('');
    return ()=>{active.current?.abort();active.current=undefined;};
  },[source.file,source.identity,source.kind,urls]);
  async function extract(){
    if(disabled||active.current)return;
    setError('');
    if(!source.file&&!source.load&&!urls){setError('请先选择视频原片或填写图片网址。');return;}
    if(source.kind==='photo' && (source.urls?.length||0)>35){setError('每篇图文最多使用 35 张图片。');return;}
    if(source.kind==='video' && (source.urls?.length||0)>1){setError('视频作品只接受一个原片网址。');return;}
    const controller=new AbortController();
    active.current=controller;
    const timer=setTimeout(()=>controller.abort(),210000);
    try{
      setPhase(source.kind==='video'?'正在读取视频画面…':'正在读取原图…');
      const frames=await captionFrames(source,controller.signal);
      controller.signal.throwIfAborted();
      setPhase('正在提炼文案…');
      const result=await request<{caption:string}>('/api/content/caption',{method:'POST',signal:controller.signal,headers:{Accept:'text/event-stream'},
        body:JSON.stringify({kind:source.kind,frames,context:Array.from(context).slice(0,4000).join('')})});
      if(active.current===controller)setSuggestion(result.caption);
    } catch(e){
      if(active.current===controller)setError(controller.signal.aborted?'提炼已超时，请重试。':e instanceof Error?e.message:'提炼失败，请重试。');
    }finally{
      clearTimeout(timer);
      if(active.current===controller){active.current=undefined;setPhase('');}
    }
  }
  return { trigger: <button className="copy-ai-icon caption-ai-icon" type="button" disabled={disabled||!!phase}
    aria-label="AI提炼" title="AI 提炼 · 从视频或图片提炼文案" onClick={()=>void extract()}>
    <svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="1" y="2.5" width="14" height="11" rx="2"/><path d="m6.5 5.5 4 2.5-4 2.5z"/></svg>AI</button>,
    feedback: (phase || error || suggestion) ? <div className="caption-assist">
    {phase&&<small role="status">{phase}</small>}
    {error&&<small role="alert">{error}</small>}
    {suggestion&&<div className="caption-suggestion"><p>{suggestion}</p>
      <button className="btn small" type="button" disabled={disabled||!!phase} onClick={()=>{onApply(suggestion);setSuggestion('');}}>采用文案</button>
      <button className="btn small" type="button" disabled={!!phase} onClick={()=>setSuggestion('')}>舍弃</button></div>}
  </div> : null };
}
