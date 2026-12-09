import { CopyWorkLink, sourceWorkLink } from './WorkActions';
import { useEffect, useState } from 'react';
import { formatTime, imgSrc, type WorkAsset, type PublishMaterial } from './api';
import { useRemote } from './BusinessAccounts';
import { useDialog } from './hooks';
import { ErrorBox, SafeImg } from './components';
import { WorkPhone, WorkPreview } from './WorkPreview';
import { MaterialIcon } from './StudioMaterialTile';

export default function PublishLibraryPicker({material,disabled,onPick}:{material?:PublishMaterial;disabled:boolean;onPick:(work:WorkAsset)=>void}) {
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
      <MaterialIcon name={material?.kind==='photo'?'gallery':'film'}/><span><strong>{material?.caption || (material?'已选素材':'从素材库选择作品')}</strong>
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
      <aside className="library-phone" aria-label="作品手机预览"><header><h3>作品预览</h3>{selected && <CopyWorkLink key={selected.id} url={sourceWorkLink(selected.url)}/>}</header>
        {selected?<><WorkPhone key={selected.source+selected.id} work={selected}/><strong title={selected.title}>{selected.title || '未命名作品'}</strong></>:<div className="library-no-preview">暂无可预览的作品</div>}</aside></div>
      <footer><div className="library-paging">{(offset>0 || works.data?.more) && <><button disabled={!offset} onClick={()=>setOffset(Math.max(0,offset-200))}>上一页</button>
        <button disabled={!works.data?.more} onClick={()=>setOffset(offset+200)}>下一页</button></>}</div>
        <button type="button" className="btn teal" disabled={!selected} onClick={()=>{if(selected){setOpen(false);onPick(selected);}}}>使用此作品</button></footer>
    </div></div>}
  </div>;
}
