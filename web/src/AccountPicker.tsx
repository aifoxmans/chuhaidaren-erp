import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { getToken, getViewTenant, imgSrc, type Creator } from './api';
import { accountName, type BusinessAccount } from './BusinessAccounts';
import './accountPicker.css';

export interface AccountOption { id:string; name:string; avatar?:string; kind:'creator'|'business' }
export const creatorOption=(c:Creator):AccountOption=>({id:c.id,name:c.nickname || c.username || c.creator_open_id || '未命名达人',avatar:c.avatar_url,kind:'creator'});
export const businessOption=(a:BusinessAccount):AccountOption=>({id:a.id,name:accountName(a),avatar:a.profile.profile_image,kind:'business'});

export function AccountAvatar({account}:{account:AccountOption}) {
  const [src,setSrc]=useState('');
  const raw=imgSrc(account.avatar), tenant=getViewTenant();
  useEffect(()=>{
    setSrc('');
    if(!raw)return;
    if(!/^https?:/.test(raw)){setSrc(raw);return;}
    let objectUrl='';
    const controller=new AbortController();
    const path=account.kind==='business'?'business/accounts':'creators';
    const token=getToken();
    fetch('/api/'+path+'/'+encodeURIComponent(account.id)+'/avatar',{signal:controller.signal,headers:{
      ...(token?{Authorization:'Bearer '+token}:{}),...(tenant?{'x-view-tenant':tenant}:{})}})
      .then(async r=>{if(!r.ok || !r.headers.get('content-type')?.startsWith('image/'))throw Error();return r.blob();})
      .then(blob=>{if(!controller.signal.aborted){objectUrl=URL.createObjectURL(blob);setSrc(objectUrl);}})
      .catch(()=>{if(!controller.signal.aborted)setSrc(raw);});
    return ()=>{controller.abort();if(objectUrl)URL.revokeObjectURL(objectUrl);};
  },[account.id,account.kind,raw,tenant]);
  return <span className="acct-avatar" aria-hidden="true">{Array.from(account.name.replace(/^@/,'').trim())[0]?.toUpperCase() || '·'}
    {src && <img src={src} alt="" referrerPolicy="no-referrer" onError={()=>setSrc('')}/>}</span>;
}

interface Props {label:string;id?:string;value:string;options:AccountOption[];onChange:(id:string)=>void;empty?:string;disabled?:boolean}
export function AccountPicker({label,id,value,options,onChange,empty,disabled}:Props) {
  const listId=useId(), trigger=useRef<HTMLButtonElement>(null), list=useRef<HTMLDivElement>(null);
  const [open,setOpen]=useState(false),[active,setActive]=useState(0),[position,setPosition]=useState<CSSProperties>({});
  const choices=empty?[{id:'',name:empty},...options]:options;
  const current=options.find(o=>o.id===value), selected=choices.findIndex(o=>o.id===value);
  const close=()=>setOpen(false);
  function choose(index:number) {const option=choices[index];if(option){onChange(option.id);close();trigger.current?.focus();}}
  function show(){setActive(Math.max(0,selected));setOpen(true);}
  useLayoutEffect(()=>{
    if(!open || !trigger.current)return;
    function place(){
      if(!trigger.current)return;
      const box=trigger.current.getBoundingClientRect(), space=window.innerHeight-box.bottom-10;
      if(box.bottom<0 || box.top>window.innerHeight){setOpen(false);return;}
      const above=space<170 && box.top>space, width=Math.min(window.innerWidth-16,Math.max(225,box.width));
      setPosition({width,left:Math.max(8,Math.min(box.left,window.innerWidth-width-8)),maxHeight:Math.min(300,above?box.top-12:space),
        ...(above?{bottom:window.innerHeight-box.top+4}:{top:box.bottom+4})});
    }
    function outside(e:PointerEvent){if(!trigger.current?.contains(e.target as Node)&&!list.current?.contains(e.target as Node))setOpen(false);}
    place();document.addEventListener('pointerdown',outside);window.addEventListener('resize',place);window.addEventListener('scroll',place,true);
    return ()=>{document.removeEventListener('pointerdown',outside);window.removeEventListener('resize',place);window.removeEventListener('scroll',place,true);};
  },[open]);
  useEffect(()=>{if(open)list.current?.children[active]?.scrollIntoView({block:'nearest'});},[open,active]);
  function keyboard(e:KeyboardEvent<HTMLButtonElement>){
    if(e.key==='Escape'||e.key==='Tab'){close();return;}
    if(e.key==='ArrowDown'||e.key==='ArrowUp'||e.key==='Home'||e.key==='End'){
      e.preventDefault();if(!open){show();return;}
      setActive(i=>e.key==='Home'?0:e.key==='End'?choices.length-1:Math.max(0,Math.min(choices.length-1,i+(e.key==='ArrowDown'?1:-1))));
    }else if(open && (e.key==='Enter'||e.key===' ')){e.preventDefault();choose(active);}
    else if(open && e.key.length===1){const match=choices.findIndex(o=>o.name.replace(/^@/,'').toLowerCase().startsWith(e.key.toLowerCase()));if(match>=0)setActive(match);}
  }
  return <><button type="button" id={id} className="acct-picker" role="combobox" ref={trigger} disabled={disabled || !choices.length}
    aria-label={label} aria-expanded={open} aria-controls={open?listId:undefined} aria-haspopup="listbox"
    aria-activedescendant={open?listId+'-'+active:undefined} onBlur={close} onKeyDown={keyboard} onClick={()=>open?close():show()}>
    {current && <AccountAvatar key={current.id} account={current}/>}<span className="acct-name">{current?.name || empty || '暂无可用账号'}</span><span aria-hidden="true" className="acct-chevron">⌄</span>
  </button>{open && createPortal(<div id={listId} ref={list} role="listbox" aria-label={label} className="acct-options" style={position} onMouseDown={e=>e.preventDefault()}>
    {choices.map((o,i)=><div role="option" key={o.id} id={listId+'-'+i} aria-selected={o.id===value} className={active===i?'active':''} onMouseEnter={()=>setActive(i)} onClick={()=>choose(i)}>
      {'kind' in o && <AccountAvatar account={o as AccountOption}/>}<span className="acct-name">{o.name}</span>{o.id===value && <span className="acct-check" aria-hidden="true">✓</span>}
    </div>)}</div>,document.body)}</>;
}
