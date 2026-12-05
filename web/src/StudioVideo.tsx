import { useEffect, useRef, useState } from 'react';
import { imgSrc } from './api';
import type { AiTask, MediaKind, ProductDetail, VideoAsset, VideoMode, VideoProfile } from './api';
import { SafeImg } from './components';
import { isHttpUrl } from './validation';

const modeNames = {reference:'参考素材生成',frames:'首尾帧生成',text:'文生视频'};
const kindNames = {image:'图片',video:'视频',audio:'音频'};
const fileTypes = {
  image:'image/jpeg,image/png,image/webp,image/gif,image/avif',
  video:'video/mp4,video/quicktime,video/webm',
  audio:'audio/mpeg,audio/mp4,audio/wav,audio/x-wav,audio/ogg,audio/webm,audio/flac,audio/aac',
};
type DraftAsset = VideoAsset & {file?:File};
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
  const initial:DraftAsset[] = gallery.slice(0,mode === 'frames' ? 1 : limits.image).map(url => ({url,kind:'image'}));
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
    setDraft(g.assets || [g.first_frame,g.last_frame].filter((url):url is string=>!!url).map(url=>({kind:'image',url})));
  }
  function upload(files: File[], index?:number) {
    const next = [...assets];
    const added:DraftAsset[] = files.map(file => ({kind:file.type.split('/')[0] as MediaKind,url:'',file}));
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

export function VideoMaterials({v}:{v:Draft}) {
  const [error,setError] = useState('');
  const [remote,setRemote] = useState('');
  const [kind,setKind] = useState<MediaKind>('image');
  const picker = useRef<HTMLInputElement>(null);
  const replaceIndex = useRef<number>();
  const kinds = (Object.keys(kindNames) as MediaKind[]).filter(k=>v.limits[k]>0);
  const currentKind = kinds.includes(kind) ? kind : kinds[0];
  const accept = kinds.map(k=>fileTypes[k]).join(',');
  function add(asset:DraftAsset) {
    const next = [...v.assets,asset];
    if (!fits(next,v.limits)) {setError('已达到当前模型的素材数量或类型上限。');return;}
    v.setDraft(next);setError('');setRemote('');
  }
  function choose(index?:number) {
    replaceIndex.current=index;
    if (picker.current) {picker.current.multiple=index===undefined;picker.current.click();}
  }
  return <div className="studio-asset-panel">
    <div className="studio-field-head"><strong>{v.mode==='frames'?'首尾帧素材':'参考素材'}</strong><small className="studio-count">{v.assets.length} / {v.limits.total}</small></div>
    <small className="muted">{v.mode==='frames' ? (v.limits.total===2?'第一张作为首帧，第二张作为尾帧。':'第一张作为首帧。') :
      kinds.map(k=>kindNames[k]+'最多 '+v.limits[k]+' 个').join(' · ')}</small>
    {!!v.assets.length && <ol className="studio-asset-grid">{v.assets.map((a,i)=><li key={a.url+'-'+i}>
      {a.kind==='image'?<SafeImg src={imgSrc(a.url)} alt={'素材 '+(i+1)}/> :
        a.kind==='video'?<video src={a.url} controls playsInline preload="metadata"/>:<audio src={a.url} controls preload="metadata"/>}
      <small>{v.mode==='frames'?(i?'尾帧':'首帧'):(i+1)+' · '+kindNames[a.kind]}</small>
      <div><button type="button" aria-label={'替换素材 '+(i+1)} onClick={()=>choose(i)}>替换</button>
        {v.assets.length>1 && <button type="button" aria-label={'前移素材 '+(i+1)} disabled={i===0} onClick={()=>{
          const next=[...v.assets];[next[i],next[i-1]]=[next[i-1],next[i]];v.setDraft(next);
        }}>前移</button>}
        <button type="button" aria-label={'移除素材 '+(i+1)} onClick={()=>{v.setDraft(v.assets.filter((_,j)=>i!==j));setError('');}}>移除</button></div>
    </li>)}</ol>}
    <input type="file" ref={picker} hidden multiple={true} accept={accept} aria-label="上传参考素材" onChange={e=>{
      const files=Array.from(e.target.files || []);e.target.value='';if(!files.length)return;
      if(replaceIndex.current!==undefined && files.length!==1){setError('替换时请选择一个文件。');return;}
      try {v.upload(files,replaceIndex.current);setError('');}catch(err){setError((err as Error).message);}
    }}/>
    <div className="studio-inline"><button type="button" className="btn" disabled={v.assets.length>=v.limits.total} onClick={()=>choose()}>上传素材</button>
      {v.gallery.some(url=>!v.assets.some(a=>a.url===url)) && <button type="button" className="btn" disabled={v.assets.length>=v.limits.total} onClick={()=>{
        const next=[...v.assets]; for(const url of v.gallery) {const asset:DraftAsset={kind:'image',url};
          if(!next.some(a=>a.url===url) && fits([...next,asset],v.limits))next.push(asset);}
        v.setDraft(next);setError('');
      }}>添加商品图</button>}
    </div>
    <details className="studio-frames"><summary>使用素材网址</summary><div className="studio-inline">
      <select aria-label="网址素材类型" value={currentKind} onChange={e=>setKind(e.target.value as MediaKind)}>{kinds.map(k=><option key={k} value={k}>{kindNames[k]}</option>)}</select>
      <input className="input" aria-label="素材网址" value={remote} placeholder="https://" onChange={e=>setRemote(e.target.value)}/>
      <button type="button" className="btn" onClick={()=>{if(!isHttpUrl(remote.trim())){setError('请输入有效的素材网址。');return;}add({kind:currentKind,url:remote.trim()});}}>添加</button>
    </div></details>
    {error && <div className="alert error" role="alert">{error}</div>}
  </div>;
}
