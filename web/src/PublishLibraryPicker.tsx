import { CopyWorkLink, sourceWorkLink } from './WorkActions';
import { useEffect, useRef, useState } from 'react';
import { extractImageUrl, formatTime, imgSrc, type WorkAsset, type PublishMaterial } from './api';
import { useRemote } from './BusinessAccounts';
import { useDialog } from './hooks';
import { ErrorBox, SafeImg } from './components';
import { WorkPhone, WorkPreview } from './WorkPreview';
import { MaterialIcon } from './StudioMaterialTile';

function previewFrame(panel:HTMLElement|null) {
  const video=panel?.querySelector('video');
  if(!video || video.readyState<2 || !video.videoWidth || !video.videoHeight)return;
  const canvas=document.createElement('canvas');
  const scale=160/Math.max(video.videoWidth,video.videoHeight);
  canvas.width=Math.max(1,Math.round(video.videoWidth*scale));
  canvas.height=Math.max(1,Math.round(video.videoHeight*scale));
  try {
    const ctx=canvas.getContext('2d');
    if(!ctx)return;
    ctx.drawImage(video,0,0,canvas.width,canvas.height);
    return canvas.toDataURL('image/jpeg',0.82);
  } catch { return undefined; } // Third-party videos can play without permitting canvas access.
}

function SelectedThumbnail({material,thumbnail}:{material:PublishMaterial;thumbnail?:string}) {
  const [failed,setFailed]=useState<string[]>([]);
  const photo=material.kind==='photo';
  const cover=photo ? material.urls[0] || material.cover_url : thumbnail || material.cover_url;
  const frame=photo ? undefined : material.urls[0];
  const productImage=material.product && extractImageUrl(material.product);
  const fail=(url:string)=>setFailed(old=>old.includes(url)?old:[...old,url]);
  return <i className="library-selected-thumb">
    {cover && !failed.includes(cover) ? <img src={imgSrc(cover)} alt={photo?'图文首图':'作品封面'} referrerPolicy="no-referrer" onError={()=>fail(cover)}/>
      : frame && !failed.includes(frame) ? <video src={frame} muted playsInline preload="metadata" aria-label="视频封面"
          onLoadedMetadata={e=>{const video=e.currentTarget;if(video.duration>0)video.currentTime=Math.min(0.1,video.duration/2);}} onError={()=>fail(frame)}/>
      : productImage && !failed.includes(productImage) ? <img src={imgSrc(productImage)} alt="关联商品图" referrerPolicy="no-referrer" onError={()=>fail(productImage)}/>
      : <MaterialIcon name={photo?'gallery':'film'}/>}
  </i>;
}

export default function PublishLibraryPicker({material,thumbnail,disabled,onPick}:{material?:PublishMaterial;thumbnail?:string;disabled:boolean;onPick:(work:WorkAsset,thumbnail?:string)=>void}) {
  const phone=useRef<HTMLElement>(null);
  const [open,setOpen]=useState(false);
  const [preview,setPreview]=useState(false);
  const [highlight,setHighlight]=useState('');
  const [usage,setUsage]=useState('unused'),[kind,setKind]=useState(''),[query,setQuery]=useState('');
  const [search,setSearch]=useState(''),[offset,setOffset]=useState(0),[revision,setRevision]=useState(0);
  const dialog=useDialog(open,()=>setOpen(false));
  useEffect(()=>{const timer=setTimeout(()=>{setSearch(query.trim());setOffset(0);},180);return ()=>clearTimeout(timer);},[query]);
  const params=new URLSearchParams({usage,offset:String(offset),q:search});
  if(kind)params.set('kind',kind);
  const works=useRemote<{items:WorkAsset[];more:boolean}>(open?'/api/assets/works?'+params:'',revision);
  const selected=works.data?.items.find(w=>w.source+':'+w.id===highlight) || works.data?.items[0];
  return <div className="publish-library"><h3>创作素材</h3>
    <button type="button" className="library-trigger" disabled={disabled} onClick={()=>{setHighlight(material?(new URLSearchParams(location.search).get('source') || 'post')+':'+material.id:'');setOpen(true);}}>
      {material?<SelectedThumbnail key={material.id} material={material} thumbnail={thumbnail}/>:<MaterialIcon name="film"/>}<span><strong>{material?.display_title || material?.caption || (material?'已选素材':'从素材库选择作品')}</strong>
        {material && <small>{material.kind==='photo'?'图文素材':'视频素材'}</small>}</span><b>{material?'更换':'选择'} ›</b>
    </button>
    {material && <button className="btn small library-preview-btn" onClick={()=>setPreview(true)}>手机预览</button>}
    {preview && material && <WorkPreview work={{source:new URLSearchParams(location.search).get('source') || 'post',id:material.id,
      kind:material.kind,title:material.caption,url:material.source_url || null,publishable:true,status:'completed',created_at:''}} onClose={()=>setPreview(false)}/>}
    {open && <div className="modal-mask" onClick={e=>{if(e.target===e.currentTarget)setOpen(false);}}><div ref={dialog} className="modal library-picker" aria-label="选择素材库作品">
      <header><h2>选择素材库作品</h2><button type="button" className="btn small" onClick={()=>setOpen(false)}>关闭</button></header>
      <div className="library-filters"><label>使用状态<select className="input" value={usage} onChange={e=>{setUsage(e.target.value);setOffset(0);}}>
        <option value="unused">成功且未预发或发布</option><option value="used">已预发或发布</option><option value="all">全部可用作品</option></select></label>
        <label>作品类型<select className="input" value={kind} onChange={e=>{setKind(e.target.value);setOffset(0);}}><option value="">全部类型</option><option value="video">视频</option><option value="photo">图文</option></select></label>
        <label>作品名称<input className="input" value={query} onChange={e=>setQuery(e.target.value)} placeholder="搜索素材名称"/></label></div>
      <div className="library-browser"><div className="library-results" aria-label="素材列表">
        {works.error?<><ErrorBox message={works.error}/><button className="btn small" onClick={()=>setRevision(v=>v+1)}>重新加载</button></>:!works.data?<p role="status">正在读取素材…</p>:!works.data.items.length?<p role="status">没有符合筛选条件的作品。</p>:works.data.items.map(w=>
          <button type="button" key={w.source+w.id} aria-pressed={w===selected} onClick={()=>setHighlight(w.source+':'+w.id)}>
            {w.cover_url?<SafeImg src={imgSrc(w.cover_url)} alt=""/>:<i><MaterialIcon name={w.kind==='photo'?'gallery':'film'}/></i>}
            <span><strong>{w.title || '未命名作品'}</strong><small>{w.kind==='photo'?'图文':'视频'} · {w.used?'已使用':'未使用'} · {formatTime(w.created_at)}</small></span>
          </button>)}
      </div>
      <aside ref={phone} className="library-phone" aria-label="作品手机预览"><header><h3>作品预览</h3>{selected && <CopyWorkLink key={selected.id} url={sourceWorkLink(selected.url)}/>}</header>
        {selected?<><WorkPhone key={selected.source+selected.id} work={selected}/><strong title={selected.title}>{selected.title || '未命名作品'}</strong></>:<div className="library-no-preview">暂无可预览的作品</div>}</aside></div>
      <footer><div className="library-paging">{(offset>0 || works.data?.more) && <><button disabled={!offset} onClick={()=>setOffset(Math.max(0,offset-200))}>上一页</button>
        <button disabled={!works.data?.more} onClick={()=>setOffset(offset+200)}>下一页</button></>}</div>
        <button type="button" className="btn teal" disabled={!selected} onClick={()=>{if(selected){const thumbnail=selected.kind==='video'?previewFrame(phone.current):undefined;setOpen(false);onPick(selected,thumbnail);}}}>使用此作品</button></footer>
    </div></div>}
  </div>;
}
