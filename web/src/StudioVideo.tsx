import { useEffect, useRef, useState } from 'react';
import { closestCenter, DndContext, KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors } from '@dnd-kit/core';
import { arrayMove, rectSortingStrategy, SortableContext, sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { imgSrc } from './api';
import type { AiTask, MediaKind, ProductDetail, VideoAsset, VideoMode, VideoProfile } from './api';
import { SafeImg } from './components';
import { isHttpUrl } from './validation';
import { useDialog } from './hooks';
import { MaterialIcon, StudioMaterialTile } from './StudioMaterialTile';
import { findShopOriginal, isTikTokPage, type StudioReference } from './studioReference';

const modeNames = {reference:'参考素材生成',frames:'首尾帧生成',text:'文生视频'};
const kindNames = {image:'图片',video:'视频',audio:'音频'};
const fileTypes = {
  image:'image/jpeg,image/png,image/webp,image/gif,image/avif',
  video:'video/mp4,video/quicktime,video/webm',
  audio:'audio/mpeg,audio/mp4,audio/wav,audio/x-wav,audio/ogg,audio/webm,audio/flac,audio/aac',
};
type DraftAsset = VideoAsset & {key:string;file?:File;reference?:StudioReference};
type Limits = Record<MediaKind,number> & {total:number};

function fits(assets: DraftAsset[], limits: Limits) {
  return assets.length <= limits.total && (Object.keys(kindNames) as MediaKind[]).every(kind =>
    assets.filter(a => a.kind === kind).length <= limits[kind]);
}

export function useVideoDraft(product: ProductDetail|null, defaultId: string, models: VideoProfile[]) {
  const [override,setOverride] = useState<string|null>(null);
  const [requestedMode,setMode] = useState<VideoMode>();
  const [requestedRatio,setRatio] = useState('9:16');
  const [requestedResolution,setResolution] = useState('720p');
  const [requestedDuration,setDuration] = useState(5);
  const [draft,setDraft] = useState<DraftAsset[]|null>(null);
  const urls = useRef(new Set<string>());
  const gallery = [...new Set([product?.main_image_url,...(product?.images || [])].filter((s):s is string => !!s && isHttpUrl(s)))];
  const id = override ?? (defaultId || models[0]?.id || '');
  const profile = models.find(m => m.id === id);
  const modes = profile?.modes || [];
  const mode = requestedMode && modes.includes(requestedMode) ? requestedMode :
    !gallery.length && modes.includes('text') ? 'text' : modes[0];
  const ratio = profile?.ratios.includes(requestedRatio) ? requestedRatio : profile?.ratios[0] || '';
  const resolution = profile?.resolutions.includes(requestedResolution) ? requestedResolution : profile?.resolutions[0] || '';
  const duration = profile?.durations.includes(requestedDuration) ? requestedDuration : profile?.durations[0] || 0;
  const limits:Limits = mode === 'frames' ? {image:profile!.frames,video:0,audio:0,total:profile!.frames} :
    mode === 'reference' ? {image:profile!.images,video:profile!.videos,audio:profile!.audio,total:profile!.total} :
    {image:0,video:0,audio:0,total:0};
  const initial:DraftAsset[] = gallery.slice(0,mode === 'frames' ? 1 : limits.image).map((url,i) => ({key:'product-'+i,url,kind:'image'}));
  const assets:DraftAsset[] = [];
  for (const a of draft ?? initial) { if (fits([...assets,a],limits)) assets.push(a); }
  const pending = assets.find(a=>a.reference && !a.url);

  // A ranking can identify a published clip even when it omits the media URL.
  useEffect(()=>{
    const videoId=pending?.reference?.videoId;
    if (!pending || !videoId) return;
    const key=pending.key, controller=new AbortController();
    // The tile accepts a user-supplied original when the shop has no usable copy.
    void findShopOriginal(videoId,controller.signal).then(source=>{
      if (!source || controller.signal.aborted || (source instanceof File && source.size>40*1024*1024)) return;
      const original=typeof source==='string' ? {url:source} : {url:URL.createObjectURL(source),file:source};
      if (original.file) urls.current.add(original.url);
      setDraft(items=>items?.map(a=>a.key===key && !a.url ? {...a,...original} : a) ?? null);
    }).catch(()=>{});
    return ()=>controller.abort();
  },[pending?.key,pending?.reference?.videoId]);

  useEffect(() => {
    const active = new Set(draft?.map(a => a.url));
    for (const url of urls.current) if (!active.has(url)) { URL.revokeObjectURL(url); urls.current.delete(url); }
  },[draft]);
  useEffect(() => { const owned = urls.current; return () => { for (const url of owned) URL.revokeObjectURL(url); }; },[]);

  function restore(t:AiTask) {
    const g = t.studio_input;
    if (!g) return;
    setOverride(t.model); setMode(g.mode || (g.first_frame ? 'frames' : 'text'));
    setRatio(g.ratio); setResolution(g.resolution); setDuration(g.duration);
    const saved:VideoAsset[] = g.assets || [g.first_frame,g.last_frame].filter((url):url is string=>!!url).map(url=>({kind:'image',url}));
    setDraft(saved.map(a=>({...a,key:crypto.randomUUID()})));
  }
  function upload(files: File[], index?:number) {
    const next = [...assets];
    const added:DraftAsset[] = files.map(file => ({key:crypto.randomUUID(),kind:file.type.split('/')[0] as MediaKind,url:'',file}));
    if (index!==undefined && assets[index]?.reference && added.length===1 && added[0].kind==='video') added[0].reference=assets[index].reference;
    next.splice(index ?? next.length,index === undefined ? 0 : 1,...added);
    if (added.some(a => !fileTypes[a.kind]?.split(',').includes(a.file!.type) || !a.file!.size || a.file!.size > 40*1024*1024)) {
      throw Error('请选择支持的素材格式，每个文件须介于 1 字节和 40 MB 之间。');
    }
    if (!fits(next,limits)) throw Error('所选文件超出当前模型的素材数量或类型限制。');
    if (next.reduce((n,a)=>n+(a.file?.size || 0),0)>100*1024*1024) throw Error('上传素材合计不能超过 100 MB。');
    for (const a of added) { a.url = URL.createObjectURL(a.file!); urls.current.add(a.url); }
    setDraft(next);
  }
  function applyReference(ref:StudioReference) {
    if (!profile?.modes.includes('reference') || !profile.videos) {
      setDraft(items=>items?.filter(a=>!a.reference || a.reference.url===ref.url) ?? null);
      return '当前模型不支持视频参考。';
    }
    setMode('reference');
    const caps={image:profile.images,video:profile.videos,audio:profile.audio,total:profile.total};
    const source=draft ?? gallery.slice(0,Math.min(caps.image,caps.total-1)).map((url,i):DraftAsset=>({key:'product-'+i,kind:'image',url}));
    const next:DraftAsset[]=[], hidden:DraftAsset[]=[];
    for(const a of source) {
      if (fits([...next,a],caps)) next.push(a);
      else hidden.push(a);
    }
    const existing=next.findIndex(a=>a.reference || (a.kind==='video' && a.url===ref.url));
    const same=existing>=0 && (next[existing].reference?.url===ref.url || next[existing].url===ref.url);
    if (!same) {
      const item:DraftAsset={key:crypto.randomUUID(),kind:'video',url:ref.embedded?'':ref.url,reference:ref};
      next.splice(existing<0?next.length:existing,existing<0?0:1,item);
      if (!fits(next,caps)) return '素材已满。移除一个素材后可再次复刻。';
      setDraft([...next,...hidden.filter(a=>!a.reference)]);
    }
    return ref.embedded && !(same && next[existing].url) ? '已加入参考视频。若店铺没有保存原片，请在素材中补充。' : '已填入视频参考素材。';
  }
  return {id,profile,mode,ratio,resolution,duration,assets,limits,gallery,pending,setDraft,restore,upload,applyReference,
    setModel:(value:string)=>{setOverride(value || null);},setMode,setRatio,setResolution,setDuration};
}

type Draft = ReturnType<typeof useVideoDraft>;
export function VideoParameters({v,models,defaultId,onModelChange}:{v:Draft;models:VideoProfile[];defaultId:string;onModelChange:()=>void}) {
  const p = v.profile;
  return <div className="studio-parameters" role="group" aria-labelledby="studio-parameters-title">
    <h3 id="studio-parameters-title">生成参数</h3>
    <label className="studio-wide-param">视频模型<select className="input" aria-label="视频模型" value={v.id}
      onChange={e=>{v.setModel(e.target.value === defaultId ? '' : e.target.value);onModelChange();}}>
      {!p && <option value={v.id}>{v.id || '正在读取模型…'}</option>}
      {models.map(m=><option key={m.id} value={m.id}>{m.id}{m.id===defaultId?'（默认）':''}</option>)}</select></label>
    {p && <>
      <label className="studio-wide-param">生成方式<select className="input" aria-label="生成方式" value={v.mode} onChange={e=>v.setMode(e.target.value as VideoMode)}>
        {p.modes.map(m=><option key={m} value={m}>{m==='frames' && p.frames===1 ? '首帧生成' : modeNames[m]}</option>)}</select></label>
      <label>画面比例<select className="input" aria-label="画面比例" value={v.ratio} onChange={e=>v.setRatio(e.target.value)}>{p.ratios.map(x=><option key={x}>{x}</option>)}</select></label>
      <label>分辨率<select className="input" aria-label="分辨率" value={v.resolution} onChange={e=>v.setResolution(e.target.value)}>{p.resolutions.map(x=><option key={x}>{x}</option>)}</select></label>
      <label>时长<select className="input" aria-label="时长" value={v.duration} onChange={e=>v.setDuration(Number(e.target.value))}>{p.durations.map(x=><option key={x} value={x}>{x} 秒</option>)}</select></label>
    </>}
  </div>;
}

type MaterialDialog = 'url' | 'gallery' | 'preview' | 'original';

export function VideoMaterials({v}:{v:Draft}) {
  const [error,setError] = useState('');
  const [remote,setRemote] = useState('');
  const [kind,setKind] = useState<MediaKind>('image');
  const [dialog,setDialog] = useState<MaterialDialog|null>(null);
  const [selected,setSelected] = useState<string[]>([]);
  const [preview,setPreview] = useState<DraftAsset|null>(null);
  function closeDialog() {setError('');setDialog(null);}
  const panel = useDialog(dialog!==null,closeDialog);
  const picker = useRef<HTMLInputElement>(null);
  const replaceIndex = useRef<number>();
  const kinds = (Object.keys(kindNames) as MediaKind[]).filter(k=>v.limits[k]>0);
  const currentKind = kinds.includes(kind) ? kind : kinds[0];
  const room = v.limits.total-v.assets.length;
  const imageRoom = Math.min(room,v.limits.image-v.assets.filter(a=>a.kind==='image').length);
  const available = v.gallery.filter(url=>!v.assets.some(a=>a.url===url));
  const keys = v.assets.map(a=>a.key);
  const sensors = useSensors(
    useSensor(MouseSensor,{activationConstraint:{distance:5}}),
    useSensor(TouchSensor,{activationConstraint:{delay:180,tolerance:6}}),
    useSensor(KeyboardSensor,{coordinateGetter:sortableKeyboardCoordinates}),
  );
  function open(which:MaterialDialog) {setError('');setSelected([]);setDialog(which);}
  function choose(index?:number) {
    replaceIndex.current=index;
    if (picker.current) {picker.current.multiple=index===undefined;picker.current.click();}
  }
  function add(items:VideoAsset[]) {
    const next = [...v.assets,...items.map(item=>({...item,key:crypto.randomUUID()}))];
    if (!fits(next,v.limits)) {setError('已达到当前模型的素材数量或类型上限。');return;}
    v.setDraft(next);setError('');setRemote('');setDialog(null);
  }
  function addUrl() {
    if(!isHttpUrl(remote.trim())) {setError('请输入有效的素材网址。');return;}
    if ((dialog==='original' || currentKind==='video') && isTikTokPage(remote.trim())) {setError('请填写视频文件直链，或上传原片。');return;}
    if (dialog==='original') {
      v.setDraft(v.assets.map(a=>a.key===preview?.key ? {...a,url:remote.trim()} : a));
      setRemote('');closeDialog();return;
    }
    add([{kind:currentKind,url:remote.trim()}]);
  }
  const title = dialog==='original'?'补充视频原片':dialog==='url'?'使用素材网址':dialog==='gallery'?'添加商品图':preview?.kind==='audio'?'音频预览':'视频预览';
  return <div className="studio-asset-panel">
    <div className="studio-material-heading">
      <strong>{v.mode==='frames'?'首尾帧素材':'参考素材'}</strong>
      <div className="studio-material-usage" role="group" aria-label="当前模型支持的素材及用量" aria-live="polite">
        <span>支持</span>
        {(['image','audio','video'] as const).filter(k=>v.limits[k]>0).map(k=>{
          const count=v.assets.filter(a=>a.kind===k).length, label=kindNames[k]+' '+count+'/'+v.limits[k];
          return <span key={k} className="studio-usage-item" role="img" aria-label={label} title={label}>
            <MaterialIcon name={({image:'gallery',audio:'sound',video:'film'} as const)[k]}/>{count}/{v.limits[k]}</span>;
        })}
        {kinds.reduce((sum,k)=>sum+v.limits[k],0)>v.limits.total && <span className="studio-usage-total">合计 {v.assets.length}/{v.limits.total}</span>}
      </div>
    </div>
    <DndContext sensors={sensors} collisionDetection={closestCenter}
      accessibility={{screenReaderInstructions:{draggable:'按空格键开始排序，用方向键移动，再按空格键放下，或按 Escape 取消。'},
        announcements:{
          onDragStart:({active})=>'已拿起第 '+(keys.indexOf(String(active.id))+1)+' 个素材。',
          onDragOver:({over})=>over?'移至第 '+(keys.indexOf(String(over.id))+1)+' 个位置。':undefined,
          onDragEnd:()=>'排序结束。',onDragCancel:()=>'已取消排序。',
        }}}
      onDragEnd={({active,over})=>{
        if(!over || active.id===over.id)return;
        const from=keys.indexOf(String(active.id)),to=keys.indexOf(String(over.id));
        if(from>=0 && to>=0)v.setDraft(arrayMove(v.assets,from,to));
      }}>
      <SortableContext items={keys} strategy={rectSortingStrategy}>
        <ol className="studio-asset-grid" aria-label="创作素材">
          {v.assets.map((a,i)=><StudioMaterialTile key={a.key} id={a.key} asset={a} index={i} sortable={v.assets.length>1} frame={v.mode==='frames'}
            pending={!!a.reference && !a.url} poster={a.reference?.image}
            replace={()=>choose(i)} remove={()=>{v.setDraft(v.assets.filter(item=>item.key!==a.key));setError('');}}
            preview={()=>{setPreview(a);setRemote('');open(a.reference && !a.url?'original':'preview');}}/>)}
          <li className="studio-asset-sources">
            <button type="button" disabled={!room} onClick={()=>choose()}><MaterialIcon name="upload"/>上传素材</button>
            <button type="button" disabled={!room} onClick={()=>open('url')} aria-haspopup="dialog" aria-label="使用素材网址"><MaterialIcon name="link"/>素材网址</button>
            <button type="button" disabled={!imageRoom || !available.length} onClick={()=>open('gallery')} aria-haspopup="dialog"><MaterialIcon name="gallery"/>添加商品图</button>
          </li>
        </ol>
      </SortableContext>
    </DndContext>
    <input type="file" ref={picker} hidden multiple accept={kinds.map(k=>fileTypes[k]).join(',')} aria-label="上传参考素材" onChange={e=>{
      const files=Array.from(e.target.files || []);e.target.value='';if(!files.length)return;
      if(replaceIndex.current!==undefined && files.length!==1){setError('替换时请选择一个文件。');return;}
      try {v.upload(files,replaceIndex.current);setError('');}catch(err){setError((err as Error).message);}
    }}/>
    {error && !dialog && <div className="alert error" role="alert">{error}</div>}
    {dialog && <div className="modal-mask studio-material-mask" onClick={closeDialog}>
      <div ref={panel} className="modal studio-material-dialog" aria-label={title} onClick={e=>e.stopPropagation()}>
        <header><h3>{title}</h3><button type="button" className="studio-dialog-close" aria-label="关闭" onClick={closeDialog}><MaterialIcon name="close"/></button></header>
        {dialog==='preview' && preview && (preview.kind==='video'?<video src={preview.url} controls autoPlay playsInline/>:<audio src={preview.url} controls autoPlay/>)}
        {dialog==='original' && preview?.reference && <>
          <p className="studio-original-note">《{preview.reference.title}》的榜单仅提供播放页。可上传原片或填写视频文件直链。</p>
          <label>视频文件直链<input type="url" className="input" placeholder="https://" value={remote} onChange={e=>setRemote(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();addUrl();}}}/></label>
          {error && <div className="alert error" role="alert">{error}</div>}
          <footer><label className="btn studio-original-upload">上传原片<input type="file" accept={fileTypes.video} onChange={e=>{
            const file=e.target.files?.[0];if(!file)return;
            e.target.value='';
            if(!fileTypes.video.split(',').includes(file.type)){setError('请选择 MP4、MOV 或 WebM 视频。');return;}
            const index=v.assets.findIndex(a=>a.key===preview.key);
            if(index<0){closeDialog();return;}
            try {v.upload([file],index);closeDialog();}catch(err){setError((err as Error).message);}
          }}/></label><button type="button" className="btn teal" onClick={addUrl}>使用直链</button></footer>
        </>}
        {dialog==='url' && <>
          <label>素材类型<select className="input" value={currentKind} onChange={e=>setKind(e.target.value as MediaKind)}>{kinds.map(k=><option key={k} value={k}>{kindNames[k]}</option>)}</select></label>
          <label>素材网址<input className="input" type="url" value={remote} placeholder="https://" onChange={e=>setRemote(e.target.value)}
            onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();addUrl();}}}/></label>
          {error && <div className="alert error" role="alert">{error}</div>}
          <footer><button type="button" className="btn teal" onClick={addUrl}>添加素材</button></footer>
        </>}
        {dialog==='gallery' && <>
          <div className="studio-gallery-choice">{available.map((url,i)=>{
            const picked=selected.includes(url);
            return <button key={url} type="button" aria-label={'商品图 '+(i+1)} aria-pressed={picked} disabled={!picked && selected.length>=imageRoom}
              onClick={()=>setSelected(picked?selected.filter(s=>s!==url):[...selected,url])}>
              <SafeImg src={imgSrc(url)} alt=""/>{picked && <i><MaterialIcon name="check"/></i>}
            </button>;
          })}</div>
          <footer><button type="button" className="btn" onClick={()=>setSelected(available.slice(0,imageRoom))}>选取可添加图片</button>
            <button type="button" className="btn teal" disabled={!selected.length} onClick={()=>add(selected.map(url=>({kind:'image',url})))}>
              添加{selected.length?' '+selected.length+' 张':''}</button></footer>
        </>}
      </div>
    </div>}
  </div>;
}
