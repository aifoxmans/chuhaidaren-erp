import { useRef, useState } from 'react';
import { MaterialIcon } from './StudioMaterialTile';
import { isHttpUrl } from './validation';

export function sourceWorkLink(url?:string|null, id?:string|null, shareUrl?:string) {
  for (const value of [shareUrl,url,id]) {
    if (!value || !isHttpUrl(value)) continue;
    const site=new URL(value);
    if (site.username || site.password || !/(^|\.)tiktok\.com$/i.test(site.hostname)) continue;
    if (/^\/@[^/]+\/live\/?$/.test(site.pathname) || /^\/(?:@[^/]+\/(?:video|photo)\/|t\/|share\/)/.test(site.pathname) || /^(vm|vt)\./.test(site.hostname)) return value;
  }
  const videoId=[id,url,shareUrl].map(v=>v && (/^\d{15,25}$/.test(v)?v:v.match(/^https?:\/\/(?:www\.)?tiktok\.com\/(?:player\/v1|embed(?:\/v2)?)\/(\d{15,25})(?:[/?#]|$)/i)?.[1])).find(Boolean);
  if (videoId) return 'https://www.tiktok.com/player/v1/'+videoId;
  if (url && isHttpUrl(url)) {
    const cdn=new URL(url);
    if (!cdn.username && !cdn.password && /(^|\.)(tiktokcdn(?:-us|-eu)?\.com|tokcdn\.com|tiktokv\.com|byteoversea\.com|ibytedtos\.com|muscdn\.com)$/.test(cdn.hostname)) return url;
  }
  return '';
}
export function CopyWorkLink({url}:{url:string}) {
  const [copied,setCopied]=useState(false),[manual,setManual]=useState(false);
  if(!url)return null;
  async function copy(){
    try {
      await navigator.clipboard.writeText(url);setCopied(true);setManual(false);
    } catch {setManual(true);}
  }
  return <span className="work-link-action">
    <button type="button" className="work-icon-action" aria-label="复制作品链接" title={copied?'已复制作品链接':'复制作品链接'} onClick={()=>void copy()}><MaterialIcon name="link"/></button>
    {copied && <small role="status">已复制</small>}{manual && <input aria-label="手动复制作品链接" readOnly value={url} autoFocus onFocus={e=>e.target.select()}/>}
  </span>;
}
export function DeleteAction({label,confirmText,remove,disabled,onError}:{label:string;confirmText:string;remove:()=>Promise<unknown>;disabled?:boolean;onError:(message:string)=>void}) {
  const pending=useRef(false),[busy,setBusy]=useState(false);
  async function act(){
    if(pending.current || !window.confirm(confirmText))return;
    pending.current=true;setBusy(true);
    try {await remove();}catch(e){onError(e instanceof Error?e.message:'删除失败，请重试');}
    finally {pending.current=false;setBusy(false);}
  }
  return <button type="button" className="work-icon-action work-delete" disabled={disabled || busy} aria-label={label} title={label} onClick={()=>void act()}><MaterialIcon name="remove"/></button>;
}
