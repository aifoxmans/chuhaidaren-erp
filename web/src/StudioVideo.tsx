import { saveBoard } from './studioBoard';
import { prepareReference, readOriginal, type ArchivedVideo } from './referenceVideo';
import { CopyWorkLink, sourceWorkLink } from './WorkActions';
import { useEffect, useRef, useState } from 'react';
import { closestCenter, DndContext, KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors } from '@dnd-kit/core';
import { arrayMove, rectSortingStrategy, SortableContext, sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { imgSrc, request } from './api';
import { VideoModelPicker } from './VideoModelPicker';
import type { AiTask, MediaKind, ProductDetail, VideoAsset, VideoMode, VideoProfile } from './api';
import { SafeImg } from './components';
import { isHttpUrl } from './validation';
import { useDialog } from './hooks';
import { MaterialIcon, StudioMaterialTile } from './StudioMaterialTile';
import { extractedOriginal, findShopOriginal, isTikTokPage, type StudioReference } from './studioReference';

const modeNames = {reference:'参考素材生成',frames:'首尾帧生成',text:'文生视频'};
const kindNames = {image:'图片',video:'视频',audio:'音频'};
const fileTypes = {
  image:'image/jpeg,image/png,image/webp,image/gif,image/avif',
  video:'video/mp4,video/quicktime,video/webm',
  audio:'audio/mpeg,audio/mp4,audio/wav,audio/x-wav,audio/ogg,audio/webm,audio/flac,audio/aac',
};
type DraftAsset = VideoAsset & {key:string;file?:File;reference?:StudioReference; lookup?:'extracted'|'fallback'; lookupError?:string; revision?:string; originalUrl?:string; originalFile?:Blob; archived?:ArchivedVideo; preparedCap?:number; failedCap?:number; status?:string; storedId?:string};
interface ReferencePlan {
  assets:DraftAsset[]|null;
  videoKey?:string;
  mode?:'reference';
  notice:string;
}
type Limits = Record<MediaKind,number> & {total:number;editImages?:number};

function referenceLimits(profile:VideoProfile,withVideo:boolean):Limits {
  const editImages=profile.video_edit?.max_images;
  const image=withVideo && editImages!==undefined ? editImages : profile.images;
  return {image,video:profile.videos,audio:profile.audio,total:Math.min(profile.total,image+profile.videos+profile.audio),editImages};
}

function limitMessage(model:string, limits:Limits) {
  if (!limits.video && !limits.audio && limits.image) {
    return `${model} 仅支持图片参考，最多 ${Math.min(limits.image,limits.total)} 张。可以替换或移除已选图片。`;
  }
  if(limits.editImages!==undefined)return model+' 视频编辑最多使用 1 段视频和 '+limits.editImages+' 张参考图。';
  return '所选素材超出当前模型的数量或类型限制。';
}

function fits(assets: DraftAsset[], limits: Limits) {
  if(limits.editImages!==undefined && assets.some(a=>a.kind==='video') && assets.filter(a=>a.kind==='image').length>limits.editImages)return false;
  return assets.length <= limits.total && (Object.keys(kindNames) as MediaKind[]).every(kind =>
    assets.filter(a => a.kind === kind).length <= limits[kind]);
}

type OriginalVideo = {file:Blob; extracted:boolean};
export async function loadOriginal(item:DraftAsset, url:string|undefined, signal:AbortSignal, status:(text:string)=>void):Promise<OriginalVideo> {
  if(item.originalFile)return {file:item.originalFile,extracted:false};
  const ref=item.reference;
  const direct=url || (ref && !ref.embedded && ref.url);
  if(direct)return {file:await readOriginal(direct,signal,status),extracted:false};
  if(!ref)throw Error('缺少参考视频原片。');
  let cause:unknown;
  try {
    const parsed=await extractedOriginal(ref,signal);
    if(parsed)return {file:await readOriginal(parsed,signal,status),extracted:true};
  } catch(e) {signal.throwIfAborted();cause=e;}
  const shop=ref.videoId && await findShopOriginal(ref.videoId,signal,ref.shopId);
  if(shop)return {file:typeof shop==='string'?await readOriginal(shop,signal,status):shop,extracted:false};
  throw cause instanceof Error?cause:Error('未取得可读原片，请上传文件或填写视频直链。');
}

export function useVideoDraft(product: ProductDetail|null, defaultId: string, models: VideoProfile[], reservePerson=false) {
  const [override,setOverride] = useState<string|null>(null);
  const [requestedMode,setMode] = useState<VideoMode>();
  const [requestedRatio,setRatio] = useState('9:16');
  const [requestedResolution,setResolution] = useState<string>();
  const [requestedDuration,setDuration] = useState(15);
  const [draft,setDraft] = useState<DraftAsset[]|null>(null);
  const urls = useRef(new Set<string>());
  const gallery = [...new Set([product?.main_image_url,...(product?.images || [])].filter((s):s is string => !!s && isHttpUrl(s)))];
  const preferred = override || defaultId;
  const group = models.find(m => m.id === preferred || m.variants?.some(v=>v.model===preferred)) ?? models[0];
  const preferredResolution = group?.variants?.find(v=>v.model===preferred)?.resolution || '720p';
  const resolution = [requestedResolution,preferredResolution,'720p'].find((r):r is string=>!!r && !!group?.resolutions.includes(r)) || group?.resolutions[0] || '';
  const variant = group?.variants?.find(v=>v.resolution===resolution);
  const profile = group && variant?.capabilities ? {...group,...variant.capabilities} : group;
  const id = profile?.id || '';
  const modes = profile?.modes || [];
  const mode = requestedMode && modes.includes(requestedMode) ? requestedMode : modes.includes('reference') ? 'reference' : modes[0];
  const ratio = profile?.ratios.includes(requestedRatio) ? requestedRatio : profile?.ratios[0] || '';
  const durations = variant?.durations || profile?.durations || [];
  const duration = durations.includes(requestedDuration) ? requestedDuration : durations.includes(15) ? 15 : durations[0] || 0;
  const limits:Limits = mode === 'frames' ? {image:profile!.frames,video:0,audio:0,total:profile!.frames} :
    mode === 'reference' ? referenceLimits(profile!,!!draft?.some(a=>a.kind==='video')) :
    {image:0,video:0,audio:0,total:0};
  const suggested=(max:number)=>reservePerson&&max>1?max-1:max;
  const initial:DraftAsset[] = gallery.slice(0,mode === 'frames' ? 1 : suggested(limits.image)).map((url,i) => ({key:'product-'+i,url,kind:'image'}));
  const lastProduct = useRef(product);
  useEffect(()=>{
    const previous = lastProduct.current;
    if(previous?.id===product?.id)return;
    lastProduct.current=product;
    const previousImages=new Set([previous?.main_image_url,...(previous?.images || [])]);
    setDraft(current=>{
      if(current===null)return null;
      const kept=current.filter(a=>!(a.key.startsWith('product-') && previousImages.has(a.url)));
      // Keep the chosen reference and any manual uploads ahead of suggested product images.
      const additions=initial.filter(a=>!kept.some(other=>other.url===a.url));
      return [...kept,...additions.map(a=>({...a,key:'product-'+crypto.randomUUID()}))];
    });
  },[product?.id]);
  const assets:DraftAsset[] = [];
  const hasVideo=draft?.some(a=>a.kind==='video')?1:0;
  const suggestions=suggested(Math.min(limits.image,limits.total-hasVideo));
  for (const a of draft ?? initial) {
    if(mode==='reference'&&a.key.startsWith('product-')&&assets.filter(item=>item.kind==='image').length>=suggestions)continue;
    if(fits([...assets,a],limits))assets.push(a);
  }
  let selectionNote = '';
  if (mode === 'reference' && !draft && limits.image > 0 && gallery.length > assets.length) {
    selectionNote = `已选用前 ${assets.length} 张商品图（共 ${gallery.length} 张），可替换。`;
  } else if (mode === 'reference' && draft && draft.length > assets.length) {
    selectionNote = `另有 ${draft.length-assets.length} 项素材超出当前模型限制，本次生成仅使用下方所列素材。`;
  }
  const edit=mode==='reference' && assets.some(a=>a.kind==='video') ? profile?.video_edit : undefined;
  const missingEditImage=!!edit && assets.filter(a=>a.kind==='image').length<edit.min_images;
  const kinds:MediaKind[]=['image','video','audio'];
  const audioOnly=mode==='reference' && profile?.requires_visual && assets.length>0 && assets.every(a=>a.kind==='audio');
  const missingMinimum = audioOnly ? '音频需搭配图片或视频' : mode==='reference' ? kinds.flatMap((kind,i)=>{
    const needed=profile?.minimum?.[i] || 0;
    return assets.filter(a=>a.kind===kind).length<needed ? [`${kindNames[kind]}至少 ${needed} ${kind==='image'?'张':'段'}`] : [];
  }).join('、') : '';
  const referenceCap=profile?.max_reference_video_seconds || Math.max(0,...durations);
  const needsPreparation=(a:DraftAsset)=>!!(a.reference || a.storedId) && a.preparedCap!==referenceCap;
  const pending=assets.find(needsPreparation);
  const next=assets.find(a=>needsPreparation(a) && a.failedCap!==referenceCap);
  const originals=useRef(new Map<string,{controller:AbortController;result:Promise<OriginalVideo>}>());
  useEffect(()=>{const sources=originals.current;return ()=>{for(const entry of sources.values())entry.controller.abort();sources.clear();};},[]);
  const boards=useRef(new Set<string>());
  async function ensureBoard(item:DraftAsset){
    const id=item.archived?.id;
    if(!id)throw Error('请先准备原片');
    if(item.reference?.boardId===id||boards.current.has(id))return id;
    const signal=AbortSignal.timeout(90000);
    const original=originals.current.get(item.revision||item.key);
    const file=original?(await original.result).file:await readOriginal(item.archived!.url,signal,()=>{});
    await saveBoard(file,id,signal);
    boards.current.add(id);
    return id;
  }
  const prepared=useRef(new Map<string,ArchivedVideo>());
  useEffect(()=>{
    const active=new Set(draft?.map(a=>a.revision||a.key));
    for(const [key,entry] of originals.current)if(!active.has(key)){entry.controller.abort();originals.current.delete(key);}
    for(const key of prepared.current.keys())if(!active.has(key.split('/')[0]))prepared.current.delete(key);
  },[draft]);
  useEffect(()=>{
    if(!next)return;
    const item=next, key=item.key, sourceKey=item.revision||key, cacheKey=sourceKey+'/'+referenceCap;
    const controller=new AbortController(),signal=controller.signal;
    const update=(patch:Partial<DraftAsset>)=>{
      if(!signal.aborted)setDraft(list=>list?.map(a=>a.key===key?{...a,...patch}:a) ?? null);
    };
    async function prepare(){
      let lookup=item.lookup;
      let archived=prepared.current.get(cacheKey), source:string|Blob|undefined=item.originalUrl;
      if(!archived && item.storedId){
        archived=await request<ArchivedVideo>('/api/references/video-objects/'+item.storedId,{signal});
        if(archived.duration>referenceCap){source=archived.url;archived=undefined;}
      }
      if(!archived){
        update({status:'正在读取视频原片…',lookupError:undefined});
        let original=originals.current.get(sourceKey);
        if(!original){
          const sourceController=new AbortController();
          const progress=(status:string)=>{
            if (!sourceController.signal.aborted) setDraft(list=>list?.map(a=>(a.revision||a.key)===sourceKey ? {...a,status} : a) ?? null);
          };
          original={controller:sourceController,result:loadOriginal(item,source,sourceController.signal,progress)};
          originals.current.set(sourceKey,original);
        }
        let result:OriginalVideo;
        try { result=await original.result; }
        catch(e){if(originals.current.get(sourceKey)===original)originals.current.delete(sourceKey);throw e;}
        signal.throwIfAborted();
        lookup=result.extracted?'extracted':'fallback';
        const file=result.file;
        archived=await prepareReference(file,referenceCap,signal,status=>update({status,lookupError:undefined}));
      }
      signal.throwIfAborted();prepared.current.set(cacheKey,archived);
      update({archived,url:archived.url,preparedCap:referenceCap,failedCap:undefined,status:'',lookup,lookupError:undefined});
    }
    void prepare().catch(e=>update({failedCap:referenceCap,status:'',lookup:'fallback',lookupError:e instanceof Error?e.message:'处理失败，请重试。'}));
    return ()=>controller.abort();
  },[next?.key,next?.revision,next?.originalUrl,next?.originalFile,next?.storedId,referenceCap]);

  useEffect(() => {
    const active = new Set(draft?.map(a => a.url));
    for (const url of urls.current) if (!active.has(url)) { URL.revokeObjectURL(url); urls.current.delete(url); }
  },[draft]);
  useEffect(() => { const owned = urls.current; return () => { for (const url of owned) URL.revokeObjectURL(url); }; },[]);

  function restore(t:AiTask) {
    const g = t.studio_input;
    if (!g) return [];
    setOverride(t.model); setMode(g.mode || (g.first_frame ? 'frames' : 'text'));
    setRatio(g.ratio); setResolution(g.resolution); setDuration(g.duration);
    const saved:VideoAsset[] = g.assets || [g.first_frame,g.last_frame].filter((url):url is string=>!!url).map(url=>({kind:'image',url}));
    const restored=saved.map(a=>({...a,key:crypto.randomUUID(),...(a.url.startsWith('studio-object:')?{storedId:a.url.slice(14),url:''}:{})}));
    setDraft(restored);
    return restored;
  }
  function upload(files: File[], index?:number) {
    const next = [...assets];
    const added:DraftAsset[] = files.map(file => ({key:crypto.randomUUID(),kind:file.type.split('/')[0] as MediaKind,url:'',file}));
    if (index!==undefined && added.length===1) {
      
      added[0].key=assets[index].key;added[0].revision=crypto.randomUUID();
      if (added[0].kind==='video' && (assets[index].reference || assets[index].storedId)) {added[0].reference=assets[index].reference || {url:'',image:'',title:'手动原片',embedded:false};added[0].originalFile=added[0].file;}
    }
    next.splice(index ?? next.length,index === undefined ? 0 : 1,...added);
    if (added.some(a => !fileTypes[a.kind]?.split(',').includes(a.file!.type) || !a.file!.size || (!a.originalFile && a.file!.size > 40*1024*1024))) {
      throw Error('请选择支持的素材格式，每个文件须介于 1 字节和 40 MB 之间。');
    }
    if (!fits(next,limits)) throw Error(limitMessage(id,limits));
    if (next.reduce((n,a)=>n+(a.originalFile?0:a.file?.size || 0),0)>100*1024*1024) throw Error('上传素材合计不能超过 100 MB。');
    for (const a of added) { if(a.originalFile){delete a.file;continue;} a.url = URL.createObjectURL(a.file!); urls.current.add(a.url); }
    setDraft(next);
  }
  function planReference(ref:StudioReference):ReferencePlan {
    if (!profile?.modes.includes('reference') || !profile.videos) {
      return {assets:draft?.filter(a=>!a.reference || a.reference.url===ref.url) ?? null,notice:'当前模型不支持视频参考。'};
    }
    const caps=referenceLimits(profile,true);
    const source=draft ?? gallery.slice(0,suggested(Math.min(caps.image,caps.total-1))).map((url,i):DraftAsset=>({key:'product-'+i,kind:'image',url}));
    const next:DraftAsset[]=[], hidden:DraftAsset[]=[];
    for(const a of source) {
      if(a.key.startsWith('product-') && next.filter(item=>item.kind==='image').length>=suggested(Math.min(caps.image,caps.total-1)))hidden.push(a);
      else if (fits([...next,a],caps)) next.push(a);
      else hidden.push(a);
    }
    const existing=next.findIndex(a=>a.reference || (a.kind==='video' && a.url===ref.url));
    const same=existing>=0 && !!ref.url && (next[existing].reference?.url===ref.url || next[existing].url===ref.url);
    const previous=next[existing];
    const item:DraftAsset=same && (previous.url || !previous.lookup) ? previous : {key:crypto.randomUUID(),kind:'video',url:ref.embedded?'':ref.url,reference:ref,storedId:ref.boardId};
    next.splice(existing<0?next.length:existing,existing<0?0:1,item);
    if (!fits(next,caps)) return {assets:draft,mode:'reference',notice:'素材已满。移除一个素材后可再次复刻。'};
    return {assets:[...next,...hidden.filter(a=>!a.reference)],mode:'reference',videoKey:item.key,notice:''};
  }
  return {id,ensureBoard,referenceCap,upstream:variant?.model || id,profile,mode,ratio,resolution,duration,durations,assets,limits,gallery,pending,edit,missingEditImage,missingMinimum,selectionNote,setDraft,restore,upload,planReference,
    setModel:(value:string)=>{setOverride(value || null);},setMode,setRatio,setResolution,setDuration};
}

type Draft = ReturnType<typeof useVideoDraft>;
export function VideoParameters({v,models,defaultId,onModelChange,sync,syncing}:{v:Draft;models:VideoProfile[];defaultId:string;onModelChange:()=>void;sync:()=>void;syncing:boolean}) {
  const p = v.profile;
  return <div className="studio-parameters" role="group" aria-labelledby="studio-parameters-title">
    <div className="video-parameters-heading"><h3 id="studio-parameters-title">生成参数</h3>
      <button type="button" className="btn small" disabled={syncing} onClick={sync}>{syncing?'正在同步…':'同步模型'}</button></div>
    <div className="studio-wide-param video-model-row"><span>视频模型</span>
      <VideoModelPicker models={models} selected={p} defaultId={defaultId} onChange={id=>{
        const target=models.find(m=>m.id===id);
        v.setModel(id===defaultId || target?.variants?.some(t=>t.model===defaultId) ? '' : id);
        onModelChange();
      }}/></div>
    {p && <>
      <label className="studio-wide-param">生成方式<select className="input" aria-label="生成方式" value={v.mode} onChange={e=>v.setMode(e.target.value as VideoMode)}>
        {p.modes.map(m=><option key={m} value={m}>{m==='frames' && p.frames===1 ? '首帧生成' : modeNames[m]}</option>)}</select></label>
      <label>画面比例<select className="input" aria-label="画面比例" value={v.ratio} onChange={e=>v.setRatio(e.target.value)}>{p.ratios.map(x=><option key={x}>{x}</option>)}</select></label>
      <label>分辨率<select className="input" aria-label="分辨率" value={v.resolution} onChange={e=>v.setResolution(e.target.value)}>{p.resolutions.map(x=><option key={x}>{x}</option>)}</select></label>
      <label>时长<select className="input" aria-label="时长" value={v.duration} onChange={e=>v.setDuration(Number(e.target.value))}>{v.durations.map(x=><option key={x} value={x}>{x} 秒</option>)}</select></label>
    </>}
  </div>;
}

type MaterialDialog = 'url' | 'gallery' | 'preview' | 'original';

export function VideoMaterials({v,productImages=true}:{v:Draft;productImages?:boolean}) {
  const [error,setError] = useState('');
  const [remote,setRemote] = useState('');
  const [kind,setKind] = useState<MediaKind>('image');
  const [dialog,setDialog] = useState<MaterialDialog|null>(null);
  const [selected,setSelected] = useState<string[]>([]);
  const [preview,setPreview] = useState<DraftAsset|null>(null);
  function closeDialog() {setError('');setDialog(null);}
  const panel = useDialog(dialog!==null,closeDialog);
  const pending = v.pending;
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
  function previewAsset(asset:DraftAsset) {
    setPreview(asset);setRemote('');
    open(asset.reference && asset.preparedCap!==v.referenceCap ? 'original' : 'preview');
  }
  function removeAsset(key:string) {
    v.setDraft(items=>(items ?? v.assets).filter(a=>a.key!==key));
    setError('');
  }
  function choose(index?:number) {
    replaceIndex.current=index;
    if (picker.current) {picker.current.multiple=index===undefined;picker.current.click();}
  }
  function add(items:VideoAsset[]) {
    const next = [...v.assets,...items.map(item=>({...item,key:crypto.randomUUID()}))];
    if (!fits(next,v.limits)) {setError(limitMessage(v.id,v.limits));return;}
    v.setDraft(next);setError('');setRemote('');setDialog(null);
  }
  function addUrl() {
    if(!isHttpUrl(remote.trim())) {setError('请输入有效的素材网址。');return;}
    if ((dialog==='original' || currentKind==='video') && isTikTokPage(remote.trim())) {setError('请填写视频文件直链，或上传原片。');return;}
    if (dialog==='original') {
      const url=remote.trim(), ref=preview?.reference;
      if (url===ref?.image || ref?.alternatives?.includes(url) || /\.(?:avif|gif|jpe?g|png|svg|webp)$/i.test(new URL(url).pathname)) {
        setError('这是图片链接，请填写视频文件直链或上传视频文件。');return;
      }
      v.setDraft(v.assets.map(a=>a.key===preview?.key ? {key:a.key,revision:crypto.randomUUID(),kind:a.kind,reference:a.reference,originalUrl:url,url:''} : a));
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
        {v.mode==='reference' && v.profile?.reference_doc && v.profile.limit_sources?.some(s=>s!=='description') &&
          <a href={v.profile.reference_doc} target="_blank" rel="noopener noreferrer" title="查看模型官方素材说明">规格</a>}
        {(['image','audio','video'] as const).filter(k=>v.limits[k]>0).map(k=>{
          const count=v.assets.filter(a=>a.kind===k).length, label=kindNames[k]+' '+count+'/'+v.limits[k];
          const source=v.mode==='reference' && v.profile?.limit_sources?.[{image:0,video:1,audio:2}[k]];
          const origin=({description:'上游描述',official:'厂商文档',route:'网关适配规则',inferred:'模型经验值'} as Record<string,string>)[source || ''];
          return <span key={k} className="studio-usage-item" role="img" aria-label={label} title={origin?label+' · '+origin:label}>
            <MaterialIcon name={({image:'gallery',audio:'sound',video:'film'} as const)[k]}/>{count}/{v.limits[k]}</span>;
        })}
        {kinds.reduce((sum,k)=>sum+v.limits[k],0)>v.limits.total && <span className="studio-usage-total">合计 {v.assets.length}/{v.limits.total}</span>}
      </div>
    </div>
    {v.edit && <p className="muted">视频编辑使用 1 段原片，搭配 {v.edit.min_images} 至 {v.edit.max_images} 张参考图。源视频最长 {v.referenceCap} 秒。</p>}
    {v.selectionNote && <p className="muted">{v.selectionNote}</p>}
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
            pending={!!a.reference && a.preparedCap!==v.referenceCap} poster={a.reference?.image}
            replace={()=>a.reference && a.preparedCap!==v.referenceCap ? previewAsset(a) : choose(i)} remove={()=>removeAsset(a.key)}
            preview={()=>previewAsset(a)}/>)}
          <li className="studio-asset-sources">
            <button type="button" disabled={!room} onClick={()=>choose()}><MaterialIcon name="upload"/>上传素材</button>
            <button type="button" disabled={!room} onClick={()=>open('url')} aria-haspopup="dialog" aria-label="使用素材网址"><MaterialIcon name="link"/>素材网址</button>
            {productImages && <button type="button" disabled={!imageRoom || !available.length} onClick={()=>open('gallery')} aria-haspopup="dialog"><MaterialIcon name="gallery"/>添加商品图</button>}
          </li>
        </ol>
      </SortableContext>
    </DndContext>
    {v.assets.filter(a=>a.archived && a.preparedCap===v.referenceCap).map(a=><small key={a.key} className="muted">参考视频已转存 · {Number(a.archived!.duration.toFixed(2))} 秒 · {a.archived!.width} × {a.archived!.height} · {a.archived!.has_audio?'含音轨':'无音轨'} · {(a.archived!.size/1048576).toFixed(1)} MiB</small>)}
    {pending && <div className="studio-original-required">
      <div id="studio-missing-original" role="status">
        <strong>{pending.failedCap===v.referenceCap?'参考素材处理失败':pending.status || '正在准备参考素材…'}</strong>
        {pending.lookupError && <p>{pending.lookupError}</p>}
        <p>{pending.lookup==='fallback'?'请上传原片或填写视频文件直链，也可移除这条参考，保留脚本中的播放地址。':'取得原片后会自动填入素材，也可以手动添加。'}</p>
      </div>
      <div className="studio-original-actions">
        {pending.failedCap===v.referenceCap && <button type="button" className="btn small" onClick={()=>v.setDraft(items=>items?.map(a=>a.key===pending.key?{...a,failedCap:undefined,lookupError:undefined}:a)??null)}>重试处理</button>}
        <button className="btn small" type="button" aria-haspopup="dialog" onClick={()=>previewAsset(pending)}>添加原片</button>
        <button className="btn small" type="button" onClick={()=>removeAsset(pending.key)}>移除这条参考</button>
      </div>
    </div>}
    <input type="file" ref={picker} hidden multiple accept={kinds.map(k=>fileTypes[k]).join(',')} aria-label="上传参考素材" onChange={e=>{
      const files=Array.from(e.target.files || []);e.target.value='';if(!files.length)return;
      if(replaceIndex.current!==undefined && files.length!==1){setError('替换时请选择一个文件。');return;}
      try {v.upload(files,replaceIndex.current);setError('');}catch(err){setError((err as Error).message);}
    }}/>
    {error && !dialog && <div className="alert error" role="alert">{error}</div>}
    {dialog && <div className="modal-mask studio-material-mask" onClick={closeDialog}>
      <div ref={panel} className="modal studio-material-dialog" aria-label={title} onClick={e=>e.stopPropagation()}>
        <header><h3>{title}</h3>{preview && (dialog==='preview' || dialog==='original') && <CopyWorkLink url={sourceWorkLink(preview.reference?.url || preview.url,preview.reference?.videoId,preview.reference?.shareUrl) || preview.reference?.sourceLink || ''}/>}<button type="button" className="studio-dialog-close" aria-label="关闭" onClick={closeDialog}><MaterialIcon name="close"/></button></header>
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
