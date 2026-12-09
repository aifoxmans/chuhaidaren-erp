/// <reference types="vite/client" />
import { useEffect, useId, useRef, useState } from 'react';
import agnes from './assets/video-models/agnes.png';
import sandai from './assets/video-models/sandai.svg';
import happyhorse from './assets/video-models/happyhorse.svg';
import type { VideoProfile } from './api';

const artwork = import.meta.glob<string>(
  '/node_modules/@lobehub/icons-static-svg/icons/{alibabacloud-color,bytedance-color,doubao-color,gemini-color,google-color,grok,kling-color,meta-color,minimax-color,openai,qwen-color,sora-color,vidu-color,xai}.svg',
  { eager: true, query: '?url', import: 'default' },
);
const icons = Object.fromEntries(Object.entries(artwork).map(([path,url])=>[path.split('/').pop()!.replace(/(-color)?\.svg$/,''),url]));

Object.assign(icons,{agnes,sandai,happyhorse});

function Mark({icon,name}:{icon?:string;name:string}) {
  const src=icons[(icon || '').split('.')[0].toLowerCase()];
  return <span className="video-model-mark" aria-hidden="true">{src ? <img src={src} alt=""/> : name.slice(0,1).toUpperCase()}</span>;
}

export function VideoModelPicker({models,selected,defaultId,onChange}:{models:VideoProfile[];selected?:VideoProfile;defaultId:string;onChange:(id:string)=>void}) {
  const [open,setOpen]=useState(false);
  const root=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement>(null);
  const listId=useId();
  const groups=new Map<string,VideoProfile[]>();
  for (const model of models) {
    const vendor=model.vendor || '其他供应商';
    if (!groups.has(vendor)) groups.set(vendor,[]);
    groups.get(vendor)!.push(model);
  }
  useEffect(()=>{
    if (!open) return;
    const menu=root.current!;
    (menu.querySelector<HTMLElement>('[aria-selected="true"]') ?? menu.querySelector<HTMLElement>('[role="option"]'))?.focus();
    const outside=(e:PointerEvent)=>{if(!menu.contains(e.target as Node))setOpen(false);};
    document.addEventListener('pointerdown',outside);
    return ()=>document.removeEventListener('pointerdown',outside);
  },[open]);
  function close(){setOpen(false);trigger.current?.focus();}
  return <div className="video-model-picker" ref={root} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setOpen(false);}}>
    <button type="button" ref={trigger} className="input video-model-trigger" aria-label="视频模型" aria-haspopup="listbox" aria-expanded={open} aria-controls={open?listId:undefined}
      disabled={!models.length} onClick={()=>setOpen(!open)} onKeyDown={e=>{if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();setOpen(true);}}}>
      {selected && <Mark name={selected.id} icon={selected.icon || selected.vendor_icon}/>}
      <span>{selected?.id || '暂无可选模型'}</span><span aria-hidden="true">⌄</span>
    </button>
    {open && <div role="listbox" aria-label="可选视频模型" id={listId} className="video-model-options" onKeyDown={e=>{
      if(e.key==='Escape'){e.preventDefault();close();return;}
      const options=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]'));
      const index=options.indexOf(document.activeElement as HTMLButtonElement);
      const next=({ArrowDown:index+1,ArrowUp:index-1,Home:0,End:options.length-1} as Record<string,number>)[e.key];
      if(next!==undefined){e.preventDefault();options[Math.min(options.length-1,Math.max(0,next))]?.focus();}
    }}>
      {[...groups].sort(([a],[b])=>a.localeCompare(b)).map(([vendor,items])=><div role="group" aria-label={vendor} key={vendor}>
        <div className="video-model-vendor"><Mark icon={items[0].vendor_icon} name={vendor}/>{vendor}</div>
        {items.map(m=><button type="button" role="option" tabIndex={-1} aria-selected={m.id===selected?.id} key={m.id}
          onClick={()=>{onChange(m.id);close();}}>
          <Mark name={m.id} icon={m.icon || m.vendor_icon}/><span>{m.id}</span>
          {(m.id===defaultId || m.variants?.some(v=>v.model===defaultId)) && <small>默认</small>}
        </button>)}
      </div>)}
    </div>}
  </div>;
}
