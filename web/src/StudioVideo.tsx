import { useEffect, useRef, useState } from 'react';
import { closestCenter, DndContext, KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors } from '@dnd-kit/core';
import { arrayMove, rectSortingStrategy, SortableContext, sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { imgSrc } from './api';
import type { AiTask, MediaKind, ProductDetail, VideoAsset, VideoMode, VideoProfile } from './api';
import { SafeImg } from './components';
import { isHttpUrl } from './validation';
import { useDialog } from './hooks';
import { MaterialIcon, StudioMaterialTile } from './StudioMaterialTile';

const modeNames = {reference:'参考素材生成',frames:'首尾帧生成',text:'文生视频'};
const kindNames = {image:'图片',video:'视频',audio:'音频'};
const fileTypes = {
  image:'image/jpeg,image/png,image/webp,image/gif,image/avif',
  video:'video/mp4,video/quicktime,video/webm',
  audio:'audio/mpeg,audio/mp4,audio/wav,audio/x-wav,audio/ogg,audio/webm,audio/flac,audio/aac',
};
type DraftAsset = VideoAsset & {key:string;file?:File};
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
    next.splice(index ?? next.length,index === undefined ? 0 : 1,...added);
    if (added.some(a => !fileTypes[a.kind]?.split(',').includes(a.file!.type) || !a.file!.size || a.file!.size > 40*1024*1024)) {
      throw Error('请选择支持的素材格式，每个文件须介于 1 字节和 40 MB 之间。');
    }
    if (!fits(next,limits)) throw Error('所选文件超出当前模型的素材数量或类型限制。');
    if (next.reduce((n,a)=>n+(a.file?.size || 0),0)>100*1024*1024) throw Error('上传素材合计不能超过 100 MB。');
    for (const a of added) { a.url = URL.createObjectURL(a.file!); urls.current.add(a.url); }
    setDraft(next);
  }
  return {id,profile,mode,ratio,resolution,duration,assets,limits,gallery,setDraft,restore,upload,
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

type MaterialDialog = 'url' | 'gallery' | 'preview';

export function VideoMaterials({v}:{v:Draft}) {
  const [error,setError] = useState('');
  const [remote,setRemote] = useState('');
  const [kind,setKind] = useState<MediaKind>('image');
  const [dialog,setDialog] = useState<MaterialDialog|null>(null);
  const [selected,setSelected] = useState<string[]>([]);
  const [preview,setPreview] = useState<VideoAsset|null>(null);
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
    add([{kind:currentKind,url:remote.trim()}]);
  }
  const title = dialog==='url'?'使用素材网址':dialog==='gallery'?'添加商品图':preview?.kind==='audio'?'音频预览':'视频预览';
  return <div className="studio-asset-panel">
    <div className="studio-material-heading">
      <strong>{v.mode==='frames'?'首尾帧素材':'参考素材'}</strong>
      {v.assets.length>1 && <small className="studio-sort-hint"><span>拖动排序</span><span>长按拖动排序</span></small>}
      <small className="studio-count" aria-label={'已用 '+v.assets.length+' 个素材位，共 '+v.limits.total+' 个'}
        title={kinds.map(k=>kindNames[k]+'最多 '+v.limits[k]+' 个').join(' · ')}>{v.assets.length} / {v.limits.total}</small>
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
            replace={()=>choose(i)} remove={()=>{v.setDraft(v.assets.filter(item=>item.key!==a.key));setError('');}}
            preview={()=>{setPreview(a);open('preview');}}/>)}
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
