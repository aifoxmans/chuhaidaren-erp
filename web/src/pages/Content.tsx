import { PeopleLibrary } from '../StudioPeople';
import { TemplateLibrary,templateClip,type Template } from '../StudioTemplates';
import { rankedAccounts,personFor,type DailyAccounts,type Person } from '../studioCasting';
import { startReference, watchReference, jobLabel } from '../referenceJobs';
import { ReferenceJobs } from '../ReferenceTaskList';
import { PotentialContent, clipFor } from '../PotentialContent';
import { root as trendsRoot, send as trendSend, workUrl, type Work, type Adoption } from '../potential';
import { AccountPicker, businessOption, creatorOption } from '../AccountPicker';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, imgSrc } from '../api';
import type { AiTask, ContentPost, Creator, ProductDetail, ProductListItem, Shop, VideoProfile } from '../api';
import { ErrorBox, SafeImg, StatusBadge } from '../components';
import { AiCopyLabel } from '../AiCopyLabel';
import type { CaptionSource } from '../captionMedia';
import { MaterialHistory, References, ReferencePreview, VideoPlayer, errorMessage, finishedVideo, generatedFile } from '../StudioMedia';
import '../studio.css';
import { useRemote, type BusinessAccount, type Registry } from '../BusinessAccounts';
import { useStudioHistory } from '../useStudioHistory';
import { useVideoDraft, VideoMaterials, VideoParameters } from '../StudioVideo';
import { playbackPage, remixPrefix, type StudioReference } from '../studioReference';

type Mode = 'ai' | 'upload';
const modes: [Mode,string][] = [['ai','AI 视频'],['upload','上传视频']];
const clip = (s: string, length: number) => Array.from(s).slice(0,length).join('');

function ProductPicker({ current,shops,onSelect,locked,associated }: {current:ProductDetail|null;shops:Shop[];onSelect:(id:string)=>void;locked:boolean;associated:boolean}) {
  const [open,setOpen] = useState(!current);
  const [shop,setShop] = useState(current?.shop_id || '');
  const [query,setQuery] = useState('');
  const [liveOnly,setLiveOnly] = useState(true);
  const [items,setItems] = useState<Pick<ProductListItem,'id'|'title'|'shop_name'|'main_image_url'>[]>([]);
  const [error,setError] = useState('');
  const [loading,setLoading] = useState(false);
  const [page,setPage] = useState(1);
  const [total,setTotal] = useState(0);
  useEffect(()=>{if(current?.id)setOpen(false);},[current?.id]);
  useEffect(()=>{
    if (!open) return;
    let active = true;
    setLoading(true); setError('');
    const filters={shop_id:shop,q:query,page,page_size:12};
    const timer = setTimeout(()=>(liveOnly ? api.productsOfficial({...filters,tab:'live'}) : api.products(filters)).then(r=>{
      if(active){setItems(r.items);setTotal(r.total);}
    }).catch(e=>{if(active)setError(errorMessage(e));}).finally(()=>{if(active)setLoading(false);}),200);
    return ()=>{active=false;clearTimeout(timer);};
  },[open,shop,query,page,liveOnly]);
  return <fieldset className="studio-product" disabled={locked}>
    {current && <SafeImg className="studio-product-photo" src={imgSrc(current.main_image_url)} fallbackSrcs={current.images?.map(imgSrc)} alt=""/>}
    <div className="studio-product-name">
      {current && <small>创作商品</small>}
      <strong title={current?.title}>{current?.title || '选择创作商品'}</strong>
      {current && <div className="studio-product-meta">
        <span>{shops.find(s=>s.id===current.shop_id)?.shop_name || current.shop_name || '未关联店铺'}</span>
        <span>商品 ID <bdi>{current.tiktok_product_id || '待关联平台'}</bdi></span>
      </div>}
    </div>
    {associated && <button type="button" className="studio-clear-product" aria-label="移除创作商品" title="移除创作商品" onClick={()=>{onSelect('');setOpen(true);}}>×</button>}
    <button type="button" className="btn small" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?'收起列表':current?'更换商品':'选择商品'}</button>
    {open && <div className="studio-picker"><div className="studio-inputs"><label>店铺<select className="input" value={shop} onChange={e=>{setShop(e.target.value);setPage(1);}}>
      <option value="">全部店铺</option>{shops.map(s=><option key={s.id} value={s.id}>{s.shop_name}</option>)}</select></label>
      <label>商品范围<select className="input" value={liveOnly?'live':'all'} onChange={e=>{setLiveOnly(e.target.value==='live');setPage(1);}}><option value="live">仅在售商品</option><option value="all">全部商品</option></select></label>
      <label>查找商品<input className="input" value={query} onChange={e=>{setQuery(e.target.value);setPage(1);}} placeholder="输入商品名称"/></label></div>
      <ErrorBox message={error}/>{loading ? <p role="status">正在查询商品…</p> : <div className="studio-picker-list">{!items.length && '没有匹配的商品'}
        {items.map(p => <button key={p.id} onClick={() => { onSelect(p.id); setOpen(false); }}>
          <SafeImg className="studio-product-photo" src={imgSrc(p.main_image_url)} alt=""/>
          <span><strong title={p.title}>{p.title}</strong><small>{p.shop_name}</small></span>
        </button>)}</div>}
      {total>12 && <div className="studio-page-controls"><button disabled={page<=1} onClick={()=>setPage(n=>n-1)}>上一页</button>{page} / {Math.ceil(total/12)}<button disabled={page*12>=total} onClick={()=>setPage(n=>n+1)}>下一页</button></div>}
    </div>}
  </fieldset>;
}

export default function Content() {
  const [params,setParams] = useSearchParams();
  const [library,setLibrary]=useState<'people'|'templates'>();
  const [editorBusy,setEditorBusy]=useState(false);
  const id = params.get('product') || '';
  const traffic = !id;
  const registry=useRemote<Registry>(traffic?'/api/business/accounts':'');
  const [product,setProduct] = useState<ProductDetail|null>(null);
  const [shops,setShops] = useState<Shop[]>([]);
  const creatorList=useRemote<Creator[]>(traffic?'':'/api/creators');
  const creators=creatorList.data || [];
  const [model,setModel] = useState('');
  const [models,setModels] = useState<VideoProfile[]>([]);
  const [catalogSource,setCatalogSource] = useState('');
  const [catalogRevision,setCatalogRevision] = useState(0);
  const [syncing,setSyncing] = useState(true);
  const [catalogStatus,setCatalogStatus]=useState('');
  const [configured,setConfigured] = useState(false);
  const [settingsReady,setSettingsReady] = useState(false);
  const commerceHistory=useStudioHistory(id,'shoppable',!traffic);
  const trafficHistory=useStudioHistory('','traffic',traffic);
  const {tasks,refresh}=traffic?trafficHistory:commerceHistory;
  const [error,setError] = useState('');
  const [reload,setReload] = useState(0);
  useEffect(()=>{
    setError('');let active=true;
    const onError = (e:unknown)=>{if(active)setError(errorMessage(e));};
    api.shops().then(s=>{if(active)setShops(s);}).catch(onError);
    api.aiSettings().then(s=>{if(active){setModel(s.video_model);setConfigured(!!(s.has_api_key && s.base_url));}}).catch(onError)
      .finally(()=>{if(active)setSettingsReady(true);});

    return ()=>{active=false;};
  },[reload]);
  useEffect(()=>{
    let active=true;
    let timer:ReturnType<typeof setTimeout>;
    setSyncing(true);
    async function read(cachedOnly:boolean) {
      try {
        const c=await api.videoModels(cachedOnly);
        if(!active)return;
        setModels(c.models);setCatalogSource(c.source);setSyncing(!!c.syncing);
        setCatalogStatus(c.error || (c.synced_at ? '最近同步 '+new Date(c.synced_at).toLocaleTimeString()+' · '+((c.duration_ms ?? 0)/1000).toFixed(2)+' 秒' : ''));
        if(c.syncing)timer=setTimeout(()=>void read(true),800);
      } catch(e) {if(active){setCatalogStatus(errorMessage(e));setSyncing(false);}}
    }
    void read(false);
    return ()=>{active=false;clearTimeout(timer);};
  },[reload,catalogRevision]);
  const [productError,setProductError] = useState('');
  useEffect(()=>{
    let active=true;setProductError('');
    if(id && !traffic) api.product(id).then(p=>{if(active)setProduct(p);}).catch(e=>{if(active)setProductError(errorMessage(e));});
    return ()=>{active=false;};
  },[id,reload,traffic]);
  const pending = tasks.some(t=>t.studio_input && !finishedVideo(t) && t.status!=='failed');
  useEffect(()=>{
    if(!pending)return;
    const timer=setInterval(()=>void refresh(),7000);
    return ()=>clearInterval(timer);
  },[pending,refresh]);
  const activeProduct=product?.id===id ? product : null;
  const shared={shops,creators,model,models,catalogSource,configured,catalogStatus,syncing,settingsReady,
    sync:()=>setCatalogRevision(i=>i+1),onSelect:(product:string)=>setParams(prev=>{
      prev.delete('flow');
      if(product)prev.set('product',product);else prev.delete('product');
      return prev;
    })};
  return <div className="creation-studio">
    <header className="edit-head studio-heading">
      <h1 className="page-title">创作发布</h1>
      <div className="sl-row">
      <button className="btn" disabled={editorBusy} onClick={()=>setLibrary('templates')}>爆款模板库</button>
      <button className="btn" disabled={editorBusy} onClick={()=>setLibrary('people')}>人物库</button>
      <Link className="btn" to={traffic?'/content-ops?flow=traffic#tasks':'/content-ops#tasks'}>查看运营任务</Link></div>
    </header>
    {(registry.error || creatorList.error) && <ErrorBox message={registry.error || creatorList.error || ''}/>}
    {(error || productError) && <div><ErrorBox message={[error,productError].filter(Boolean).join(' · ')}/><button className="btn small" onClick={()=>setReload(n=>n+1)}>重新加载</button></div>}
    {!traffic && id && !activeProduct && !productError && <p role="status">正在加载关联商品…</p>}
    <Studio library={library} setLibrary={setLibrary} setEditorBusy={setEditorBusy} product={activeProduct} traffic={traffic} accounts={registry.data?.accounts || []}
      {...shared} {...(traffic ? trafficHistory : commerceHistory)} historyError={(traffic ? trafficHistory : commerceHistory).error}/>
  </div>;
}

interface StudioProps {
  library?:'people'|'templates';setLibrary:(name?:'people'|'templates')=>void;setEditorBusy:(busy:boolean)=>void;
  traffic:boolean; accounts:BusinessAccount[]; settingsReady:boolean;
  sync:()=>void; syncing:boolean;catalogStatus:string;
  product:ProductDetail|null; shops:Shop[]; creators:Creator[]; model:string; models:VideoProfile[]; catalogSource:string; configured:boolean; posts:ContentPost[]; tasks:AiTask[];
  onSelect:(id:string)=>void; refresh:()=>Promise<void>; historyError:string;
  scope:ReturnType<typeof useStudioHistory>['scope'];
}
function SelectedTrend({id,onRemove,onScript,onMaterial,onReady,locked}:{id:string;onRemove:()=>void;onScript:(a:Adoption)=>void;onMaterial:(a:Adoption)=>void;onReady?:(a:Adoption)=>void;locked:boolean}){
  const result=useRemote<Adoption>(trendsRoot+'/adoptions/'+encodeURIComponent(id)),a=result.data;
  const [preview,setPreview]=useState(false);
  useEffect(()=>{if(a && onReady)onReady(a);},[a,onReady]);
  const cover=a && clipFor(a.item);
  return <article className="studio-selected-trend">
    {cover && <button type="button" className="studio-selected-poster" aria-label={'预览已选参考 '+cover.title} onClick={()=>setPreview(true)}>
      {cover.image && <SafeImg src={imgSrc(cover.image)} fallbackSrcs={cover.alternatives.map(imgSrc)} alt=""/>}<span aria-hidden="true">▶</span></button>}
    <div><small>已选参考{a && ' · '+a.item.market}</small><strong>{a?.item.title||result.error||'读取选题…'}</strong>
      {a && <div className="studio-trend-actions"><button type="button" disabled={locked} onClick={()=>onScript(a)}>将参考写入脚本</button>
        <button type="button" disabled={locked} onClick={()=>onMaterial(a)}>使用已获授权的原片</button></div>}</div>
    <button type="button" className="studio-clear-product" disabled={locked} aria-label="移除选题" onClick={onRemove}>×</button>
    {preview && cover && <ReferencePreview item={cover} onClose={()=>setPreview(false)}/>}</article>;
}
function videoNumber(assets:ReadonlyArray<{kind:string;key:string}>, key?:string) {
  return assets.filter(asset=>asset.kind==='video').findIndex(asset=>asset.key===key)+1;
}
function Studio({library,setLibrary,setEditorBusy,product,traffic,accounts,shops,creators,model,models,catalogSource,configured,sync,syncing,settingsReady,catalogStatus,posts,tasks,onSelect,refresh,historyError,scope}:StudioProps) {
  const [params,setParams]=useSearchParams();
  const trendIds=params.getAll('trend');
  const [sourcesOpen,setSourcesOpen]=useState(true);
  const appliedRemix=useRef('');
  const selectedWorks=useRef(new Map<string,string>());
  function selectTrends(ids:string[]){setParams(prev=>{
    prev.delete('trend');for(const id of new Set(ids))prev.append('trend',id);
    if(!ids.includes(prev.get('remix') || ''))prev.delete('remix');
    return prev;
  },{replace:true});}
  const [mode,setMode] = useState<Mode>('ai');
  // Keep the editable text separate from the prefix so reordering never rewrites the user's script.
  const [scriptBody,setScriptBody] = useState('');
  const [remixSource,setRemixSource] = useState<{key?:string;instructions?:string;page?:string;ref?:StudioReference}|null>(null);
  const [smart,setSmart]=useState(false);
  const [customScript,setCustomScript]=useState(false);
  const [savingTemplate,setSavingTemplate]=useState(false);
  const [market,setMarket]=useState<string>();
  const [language,setLanguage]=useState('');
  const targetMarket=market??shops.find(shop=>shop.id===product?.shop_id)?.region??'';
  const [revision,bump]=useState(0);
  const cast=useRemote<Person[]>('/api/studio/cast',revision);
  const people=cast.data||[];
  const daily=useRemote<DailyAccounts>('/api/studio/accounts',revision);
  const options=rankedAccounts(traffic?accounts.filter(a=>a.ready&&a.scopes.includes('video.publish')).map(businessOption):creators.map(creatorOption),daily.data);
  const [manualAccount,setManualAccount]=useState<{scope:string;id:string}>();
  const accountScope=traffic?'traffic':product?.id||'';
  const creator=manualAccount?.scope===accountScope&&(!manualAccount.id||options.some(a=>a.id===manualAccount.id))?manualAccount.id:options[0]?.id||'';
  const [override,setOverride]=useState<{account:string;id:string}>();
  const selectedOverride=override?.account===creator?override.id:undefined;
  const person=personFor(people,creator,selectedOverride);
  function setCreator(id:string){
    setManualAccount({scope:accountScope,id});
    if(id!==creator)setOverride(undefined);
  }
  const templateId=params.get('template');
  const templates=useRemote<Template[]>(templateId?'/api/studio/templates':'');
  const appliedTemplate=useRef('');
  useEffect(()=>{
    if(!templateId||!templates.data||appliedTemplate.current===templateId||!models.length||(!traffic&&!product))return;
    const item=templates.data.find(t=>t.video_id===templateId);
    if(item){appliedTemplate.current=templateId;remix(templateClip(item),false)}
    else setMaterialError('模板已移除，请重新选择。');
  },[templateId,templates.data,models,product,traffic]);
  const writing = useRef<HTMLTextAreaElement>(null);
  const [remixNotice,setRemixNotice] = useState('');
  const video = useVideoDraft(product,model,models,!!person);
  const linked=video.assets.find(a=>a.key===remixSource?.key);
  const smartOnly=!!remixSource?.ref&&!linked;
  const useSmart=!!remixSource&&(smart||smartOnly);
  useEffect(()=>{
    if(remixSource?.key&&!linked&&video.profile?.videos&&video.mode==='reference'&&!video.assets.some(item=>item.reference)){
      setRemixSource(null);setRemixNotice('');setSmart(false);
    }
  },[remixSource,linked,video.profile?.videos,video.mode,video.assets]);
  const prefix=remixSource && useSmart?'按参考分镜重构开场、动作、运镜和卖点节奏，使用本次选择的素材重新创作。':remixSource ? remixPrefix(videoNumber(video.assets,remixSource.key),remixSource.instructions,
    linked?.lookup==='extracted'?'':remixSource.page,traffic) : '';
  const prompt=(customScript?'':prefix)+scriptBody;
  const [taskId,setTaskId] = useState('');
  const [file,setFile] = useState<File>();
  const [caption,setCaption] = useState(product ? clip(product.title,2200) : '');
  const [anchor,setAnchor] = useState(product ? clip(product.title,30) : '');
  const [allow,setAllow]=useState(true);
  const [precheck,setPrecheck] = useState(true);
  const [materialError,setMaterialError] = useState('');
  const [submitError,setSubmitError] = useState('');
  const [busy,setBusy] = useState('');
  const [success,setSuccess] = useState('');
  const [submitted,setSubmitted] = useState('');
  const requestId = useRef(crypto.randomUUID());
  const lastProduct=useRef(product);
  useEffect(()=>{
    if(!product && !traffic)return;
    const previous=lastProduct.current;
    if(product?.id===previous?.id)return;
    lastProduct.current=product;
    setCaption(value=>!value || value===clip(previous?.title || '',2200) ? clip(product?.title || '',2200) : value);
    setAnchor(value=>!value || value===clip(previous?.title || '',30) ? clip(product?.title || '',30) : value);
    setTaskId('');setSubmitError('');requestId.current=crypto.randomUUID();
  },[product,traffic]);
  const genKey = useRef({payload:'',id:crypto.randomUUID()});
  const task = tasks.find(t=>t.id===taskId);
  const archive = taskId ? posts.find(p=>p.payload?.mode==='ai' && p.payload.ai_task_id===taskId) : undefined;
  const delivery=useSmart?video.assets.filter(a=>a.kind!=='video'):video.assets;
  const imageCount=delivery.filter(a=>a.kind==='image').length;
  const audioCount=delivery.filter(a=>a.kind==='audio').length;
  const imageCap=useSmart?video.profile?.images||0:video.limits.image;
  const room=video.mode==='reference'?(video.profile?.total||0)-delivery.length:0;
  const usePortrait=!!person && imageCount<imageCap && room>0;
  const useVoice=!!person?.voice && audioCount<video.limits.audio && room>Number(usePortrait);
  const needsMaterial = !!video.mode && video.mode!=='text' && !delivery.length && !usePortrait && !(useSmart&&video.profile?.modes.includes('text'));
  const pendingSource=video.pending&&!(useSmart&&remixSource?.ref?.boardId&&!linked?.revision);
  const missingEdit=!useSmart&&video.missingEditImage;
  function pickTask(t:AiTask) {
    setMode('ai');setTaskId(t.id);setMaterialError('');setSubmitError('');
    if(!t.studio_input)return;
    selectTrends(t.studio_input.trend_refs||[]);
    const saved=t.studio_input.prompt;
    const restored=video.restore(t);
    const number=Number(saved.match(/^参考 @视频(\d+) /)?.[1] || 0);
    const original=restored.filter(a=>a.kind==='video')[number-1];
    const savedPrefix=remixPrefix(number,'','',traffic);
    const linked=original && saved.startsWith(savedPrefix);
    const r=t.studio_input.remix;
    const source=r&&restored.find(a=>a.storedId===r.source_id);
    const ref=r?{url:'',embedded:true,image:'',title:'历史复刻',videoId:r.video_id,boardId:r.source_id}:undefined;
    setCustomScript(false);
    setMarket(r?.market);
    setLanguage(r?.language||'');
    setSmart(t.remix_stage==='smart'||!!r?.smart);
    setOverride({account:creator,id:t.studio_input.person_id||''});
    setRemixSource(r?{key:source?.key,ref}:linked?{key:original.key}:null);
    setScriptBody(r?r.brief:linked?saved.slice(savedPrefix.length):saved);
    setRemixNotice('');
  }
  async function generate() {
    if(task?.submission_uncertain){setMaterialError('上次提交结果尚未确认，请先核对上游任务，勿重复提交。');return;}
    if((!traffic && !product) || !prompt.trim()){setMaterialError(traffic?'请填写视频脚本。':'请先选择商品并填写视频脚本。');return;}
    if(!video.profile || !video.mode){setMaterialError('请选择可用的视频模型。');return;}
    if(pendingSource || missingEdit || !!video.missingMinimum || needsMaterial || prompt.length>4000)return;
    if(video.assets.reduce((sum,a)=>sum+(a.file?.size || 0),0)>100*1024*1024){setMaterialError('上传素材合计不能超过 100 MB。');return;}
    setBusy('generate');setMaterialError('');setSubmitError('');setSuccess('');
    try {
      let source=useSmart&&!linked?.revision?remixSource?.ref?.boardId:undefined;
      if(remixSource&&!source){
        setRemixNotice('正在提取全片分镜…');
        if(linked?.archived)source=await video.ensureBoard(linked);
        else if(remixSource.ref){
          const signal=AbortSignal.timeout(1200000);
          const job=await startReference({reference:remixSource.ref,objectId:remixSource.ref.boardId},video.referenceCap||15,signal);
          const archived=await watchReference(job,signal,(task,connection)=>setRemixNotice(connection || jobLabel(task)));
          source=archived.id;
        }
      }
      setRemixNotice('');
      const remix=source?{source_id:source,video_id:remixSource?.ref?.videoId,smart:useSmart,brief:scriptBody,market:targetMarket,language}:undefined;
      const input = {person_id:person?.id,remix,...(trendIds.length?{trend_refs:trendIds}:{}),flow:traffic?'traffic' as const:'shoppable' as const,product_id:product?.id,prompt:prompt.trim(),model:video.upstream,mode:video.mode,ratio:video.ratio,resolution:video.resolution,duration:video.duration,
        assets:delivery.map((a,i)=>({kind:a.kind,url:a.archived?'studio-object:'+a.archived.id:a.file?'upload:'+i:a.url}))};
      const signature=JSON.stringify([input,delivery.map(a=>a.url)]);
      const lastAttemptFailed = tasks.some(t => t.id === genKey.current.id && t.status === 'failed' && !t.submission_uncertain);
      if(genKey.current.payload!==signature || lastAttemptFailed) genKey.current={payload:signature,id:crypto.randomUUID()};
      const metadata={...input,request_id:genKey.current.id};
      const form=new FormData();
      delivery.forEach((a,i)=>{if(a.file)form.append('file-'+i,a.file);});
      form.append('metadata',JSON.stringify(metadata));
      // Keep the durable request ID selected even if the HTTP acknowledgement is lost.
      setTaskId(metadata.request_id);
      const r=delivery.some(a=>a.file) ? await api.generateVideoWithFiles(form) : await api.generateVideo(metadata);
      setTaskId(r.id);await refresh();
      genKey.current.payload='';
    } catch(e){setRemixNotice('');setMaterialError(errorMessage(e));await refresh();} finally{setBusy('');}
  }
  async function submit(){
    if((!traffic && (!product || !anchor.trim())) || !caption.trim()){setSubmitError(traffic?'请填写流量作品文案。':'请选择关联商品，并填写锚点和发布文案。');return;}
    if(mode==='ai' && !finishedVideo(task) || mode==='upload' && !file){setSubmitError('请先生成并选择视频，或上传视频文件。');return;}
    setBusy('submit');setSubmitError('');setSuccess('');
    try {
      const form=new FormData();
      form.append('metadata',JSON.stringify({request_id:requestId.current,...(trendIds.length?{trend_refs:trendIds}:{}),flow:traffic?'traffic':'shoppable',product_id:product?.id,creator_id:traffic?null:creator || null,business_account_id:traffic?creator || null:null,allow_comment:allow,mode,
        title:caption.trim(),anchor:traffic?'':anchor.trim(),precheck:!traffic && precheck,ai_task_id:mode==='ai'?taskId:null}));
      if(mode==='upload' && file)form.append('file',file);
      if(mode==='ai' && task)form.append('file',await generatedFile(task,undefined,archive?.id),'generated.mp4');
      const r=await api.studioSubmit(form);setSubmitted(r.id);
      setSuccess(r.warning?'已提交运营。预检提示：'+r.warning:'已提交运营，任务已进入待发布列表。');await refresh();
    }catch(e){setSubmitError(errorMessage(e));}finally{setBusy('');}
  }
  const locked = !!busy || !!submitted;
  useEffect(()=>setEditorBusy(locked),[locked,setEditorBusy]);
  const generating = !!task && !finishedVideo(task) && task.status !== 'failed';

  const [adopting,setAdopting]=useState(false);
  async function remixTrend(w:Work){
    if(locked||adopting||trendIds.length>=12)return;
    if(trendIds.some(id=>selectedWorks.current.get(id)===w.video_id)){remix(clipFor(w));return;}
    setAdopting(true);
    try{
      const adoption=await trendSend<Adoption>('/works/'+w.video_id,'POST',{market:w.market,action:'adopt',reason:'创作发布复刻参考',product_terms:w.matched_terms?.join('|')||''});
      selectTrends([...trendIds,adoption.id]);remix(clipFor(w));
    }catch(e){setMaterialError(errorMessage(e));}finally{setAdopting(false);}
  }
  function remix(ref:StudioReference,focus=true) {
    if (locked) return;
    const plan=video.planReference(ref);
    const instructions=ref.prompt?.trim();
    const page=playbackPage(ref);
    if(!plan.videoKey&&plan.mode){setRemixNotice(plan.notice);return;}
    const nextPrefix=remixPrefix(videoNumber(plan.assets ?? [],plan.videoKey),instructions,
      plan.assets?.find(a=>a.key===plan.videoKey)?.lookup==='extracted'?'':page,traffic);
    let tail=scriptBody;
    if (!remixSource && scriptBody) tail=scriptBody.startsWith(nextPrefix) ? scriptBody.slice(nextPrefix.length) : '\n\n'+scriptBody;
    setMode('ai');
    if(focus)requestAnimationFrame(()=>writing.current?.focus());
    if(nextPrefix.length+tail.length>4000){setRemixNotice('加入复刻提示后超出 4000 字，请缩短脚本后再复刻。');return;}
    if(plan.mode)video.setMode(plan.mode);
    video.setDraft(plan.assets);
    setCustomScript(false);
    setSmart(!plan.videoKey);
    setRemixSource({key:plan.videoKey,instructions,page,ref});setScriptBody(tail);setTaskId('');setMaterialError('');setSubmitError('');
    setRemixNotice(plan.videoKey?'':plan.notice+' 将使用智能复刻。');
  }
  async function saveTemplate(ref:StudioReference){
    if(!ref.videoId||savingTemplate)return;
    setSavingTemplate(true);
    try{
      const existing=await api.oppFavorites('trend_videos');
      if(!existing.items.some(f=>f.item_key===ref.videoId)){
        await api.oppFavoriteAdd({kind:'trend_videos',item_key:ref.videoId,payload:{
          title:ref.title,image:ref.image,raw:{video_id:ref.videoId,market:targetMarket,author:ref.author}
        }});
      }
      setRemixNotice('已存入爆款模板库');
    }catch(e){setMaterialError(errorMessage(e))}
    finally{setSavingTemplate(false)}
  }
  function editPrompt(value:string) {
    setRemixNotice('');
    if(remixSource && !customScript && value.startsWith(prefix)){setScriptBody(value.slice(prefix.length));return;}
    setCustomScript(!!remixSource);setScriptBody(value);
  }

  const captionSource: CaptionSource = {kind:'video',identity:mode+taskId,file:mode==='upload'?file:undefined,
    load:mode==='ai' && task && finishedVideo(task)?signal=>generatedFile(task,signal,archive?.id):undefined};
  const copyContext = {...(traffic?{创作模式:'自然流量'}:{商品:product?.title,商品锚点:anchor}),复刻要求:prefix,视频脚本:scriptBody,发布文案:caption};
  function selectFile(input: HTMLInputElement) {
    const next = input.files?.[0];
    if (!next) return;
    if (next.size > 100 * 1024 * 1024) {
      setMaterialError('视频超过 100 MB');
      input.value = '';
      return;
    }
    setFile(next);
    setMaterialError('');setSubmitError('');
  }

  const candidates=<PotentialContent key={product?.id || 'traffic'} compact productTitle={product?.title}
    market={shops.find(s=>s.id===product?.shop_id)?.region} account={traffic?creator:''}
    onRemix={remixTrend} adoptionLocked={locked||adopting||trendIds.length>=12}
    onAdopt={a=>selectTrends([...new Set([...trendIds,a.id])])}/>;
  const potential=<>
    {trendIds.map(id=><SelectedTrend key={id} id={id} locked={locked} onReady={a=>{
      selectedWorks.current.set(id,a.item.video_id);
      if(id!==params.get('remix') || !settingsReady || (syncing && !models.length) || appliedRemix.current===id || locked)return;
      appliedRemix.current=id;remix(clipFor(a.item),false);
    }} onRemove={()=>selectTrends(trendIds.filter(v=>v!==id))} onMaterial={a=>remix(clipFor(a.item))} onScript={a=>{
      const text=[a.item.title,a.reason,workUrl(a.item)].filter(Boolean).join(' · ');
      if(prompt.length+text.length+2>4000){setMaterialError('加入参考将超出 4000 字，请先缩短脚本。');return;}
      setScriptBody(old=>[old,text].filter(Boolean).join('\n\n'));setMode('ai');
    }}/>)}
    {trendIds.length ? <details className="studio-reference-filters"><summary>浏览其他潜力作品</summary>{candidates}</details> : candidates}
  </>;
  return <div className="studio-layout">
    {library==='people'&&<PeopleLibrary people={people} selected={person} account={creator} close={()=>setLibrary(undefined)} refresh={()=>bump(n=>n+1)} onChange={id=>setOverride({account:creator,id})}/>}
    {library==='templates'&&<TemplateLibrary close={()=>setLibrary(undefined)} useTemplate={ref=>{setLibrary(undefined);remix(ref)}}/>}
    <section className="studio-card studio-sources">
      <button type="button" className="studio-sources-head" aria-expanded={sourcesOpen} aria-controls="studio-sources-body" onClick={()=>setSourcesOpen(!sourcesOpen)}>
        <strong>商品与参考视频</strong><span>{traffic?'流量作品':'带货作品'}</span><b aria-hidden="true">{sourcesOpen?'⌃':'⌄'}</b>
      </button>
      <div className="studio-sources-body" id="studio-sources-body" hidden={!sourcesOpen}>
        <div className="studio-source-product"><ProductPicker current={product} shops={shops} associated={!traffic} locked={locked} onSelect={onSelect}/>
          <small className="studio-product-hint">{traffic?'可选。关联商品后按带货作品创作。':'移除商品可切换为流量作品。'}</small></div>
        <div className="studio-source-references"><h2>推荐参考视频</h2>
          <References potential={potential} traffic={traffic} accounts={accounts}
            marketShop={traffic?(shops.find(s=>s.status==='authorized') || shops[0])?.id:undefined} product={product} locked={locked} onRemix={remix}/>
        </div>
      </div>
    </section>
    <div className="studio-main">
      <section className="studio-card studio-editor" aria-labelledby="studio-editor-title">
        <header className="studio-section-head">
          <h2 id="studio-editor-title">创作编辑器</h2>
          {mode === 'ai' && <Link className="studio-settings-link" to="/ai-settings">AI 设置 <span aria-hidden="true">↗</span></Link>}
        </header>
        <fieldset className="studio-form" disabled={locked} aria-label="创作方式与素材">
          <div className="studio-modes" role="group" aria-label="创作方式">
            {modes.map(([key,label]) => <button key={key} type="button" aria-pressed={mode === key}
              onClick={() => { setMode(key); setMaterialError(''); setSubmitError(''); }}>
              <i aria-hidden="true" className={'studio-mode-icon icon-' + key}/>{label}
            </button>)}
          </div>

          {mode === 'ai' && <>
            <ErrorBox message={daily.error||cast.error||templates.error||''}/>
            {remixSource&&<div className="sl-remix">
              <div className="sl-tabs">{[['original','原片复刻'],['smart','智能复刻']].map(([id,label])=>
                <button type="button" key={id} disabled={id==='original'&&smartOnly} aria-pressed={useSmart===(id==='smart')} onClick={()=>{setSmart(id==='smart');setTaskId('')}}>{label}</button>)}</div>
              <small>{useSmart?'按分镜重构动作与节奏，原片仅用于分析':'原片校验或生成失败时，自动尝试一次智能复刻'}</small>
              <label>市场<input className="input" value={targetMarket} placeholder="自动" maxLength={32} onChange={e=>setMarket(e.target.value)}/></label>
              <label>语言<input className="input" value={language} placeholder="随市场" maxLength={32} onChange={e=>setLanguage(e.target.value)}/></label>
              {remixSource.ref?.videoId&&<button type="button" className="sl-link" disabled={savingTemplate} onClick={()=>void saveTemplate(remixSource.ref!)}>{savingTemplate?'正在保存…':'存入模板库'}</button>}
              <button type="button" className="sl-link" onClick={()=>{video.setDraft(video.assets.filter(a=>a.key!==remixSource.key));setRemixSource(null);setSmart(false);setRemixNotice('')}}>退出复刻</button>
            </div>}
            <div className="studio-compose">
              <div className="studio-writing">
                <div className="studio-field-head">
                  <AiCopyLabel id="studio-prompt" label="视频脚本" scope={product?.id} value={scriptBody} onApply={setScriptBody} context={copyContext} limit={Math.max(1,4000-prefix.length)} disabled={locked || prefix.length >= 4000}/>
                  <small className="studio-count">{prompt.length} / 4000</small>
                </div>
                <textarea ref={writing} id="studio-prompt" className="input studio-script" maxLength={4000} value={prompt}
                  onChange={e => editPrompt(e.target.value)} placeholder={traffic?"描述视频主题、镜头动作和旁白…":"描述商品的使用场景、镜头动作和旁白…"}/>
                {prompt.length>4000 && <small role="status">脚本超出 4000 字，请缩短后生成。</small>}
                {remixNotice && <small className="studio-remix-notice" role="status">{remixNotice}</small>}
              </div>
              <VideoParameters sync={sync} syncing={syncing} v={video} models={models} defaultId={model} onModelChange={()=>{setTaskId('');setMaterialError('');setRemixNotice('');}}/>
            </div>
            {catalogStatus && <small className="muted" role="status">{catalogStatus}</small>}
            <div className="sl-cast">
              {person&&<img src={person.portrait} alt={person.name+'三视图'}/>}
              <div><strong>{person?.name||'出镜人物'}</strong>
                <small>{person?[selectedOverride===undefined?'账号默认':'本次选用',usePortrait?'三视图':'仅人物描述',useVoice?'音色音频':person.voice?'音色未附加':''].filter(Boolean).join(' · '):'可选用人物库中的模特与音色'}</small>
              </div>
              {useVoice&&<audio controls src={person?.voice} preload="none"/>}
              {selectedOverride!==undefined&&<button type="button" className="sl-link" onClick={()=>setOverride(undefined)}>跟随账号</button>}
              {person&&<button type="button" className="sl-link" onClick={()=>setOverride({account:creator,id:''})}>移除</button>}
              <button type="button" className="btn small" onClick={()=>setLibrary('people')}>{person?'更换人物':'选择人物'}</button>
            </div>
            {video.mode && video.mode!=='text' && <VideoMaterials productImages={!traffic} key={video.id+video.mode} v={video}/>}
            <ReferenceJobs disabled={locked} onRetry={id=>video.setDraft(items=>items?.map(a=>a.job?.id===id?{...a,failedCap:undefined,lookupError:undefined}:a)??null)} onUse={(result,title)=>remix({url:result.url,embedded:false,title,image:'',boardId:result.id})}/>
            <div className="studio-generation-bar">
              {catalogSource==='presets' && configured && <small className="muted">尚未取得此网关的模型目录，当前显示预设。</small>}
              {task?.submission_uncertain ? <small role="status">提交待核对</small> : taskId && <StatusBadge status={task?.status || 'queued'}/>}
              {task?.remix_stage&&<small>{task.remix_stage==='smart'?(task.remix_error?'原片失败，已转智能复刻':'智能复刻'):task.remix_stage==='retry'?'上游暂不可用，延迟重试':'原片复刻'}</small>}
              {missingEdit && <small id="studio-edit-images" role="status">请添加参考图后生成视频。</small>}
              {video.missingMinimum && <small id="studio-minimum-materials" role="status">请补充参考素材（{video.missingMinimum}）。</small>}
              {needsMaterial && !video.missingMinimum && <small id="studio-empty-materials" className="muted" role="status">请先添加{video.mode==='frames'?'首帧图片':'参考素材'}，再生成视频。</small>}
              <button className="btn teal" disabled={catalogSource==='presets' || !configured || !video.profile || (!traffic && !product) || !prompt.trim() || prompt.length>4000 || generating || task?.submission_uncertain || !!pendingSource || missingEdit || !!video.missingMinimum || needsMaterial}
                aria-describedby={video.pending ? 'studio-missing-original' : video.missingEditImage ? 'studio-edit-images' : video.missingMinimum ? 'studio-minimum-materials' : needsMaterial ? 'studio-empty-materials' : undefined}
                onClick={() => void generate()}>{busy === 'generate' ? '正在创建…' : '生成视频'}</button>
            </div>
            {!configured && <p className="studio-notice">请在 AI 设置中配置网关和 API Key。</p>}
            {task?.error && <ErrorBox message={task.error}/>}
            {task?.submission_uncertain && <div className="studio-notice">确认上游没有创建任务后，可重新创建。
              <button type="button" className="btn small" onClick={()=>{genKey.current={payload:'',id:crypto.randomUUID()};setTaskId('');setMaterialError('');}}>已核对，重新创建</button>
            </div>}
            {task && finishedVideo(task) && <VideoPlayer post={archive} task={task}/>}
          </>}

          {mode === 'upload' && <div className="studio-fields">
            <label className="studio-upload">
              <i className="studio-upload-icon" aria-hidden="true">↑</i>
              <strong>{file ? file.name : '选择或拖入本地视频'}</strong>
              <small>{file ? (file.size / 1024 / 1024).toFixed(1) + ' MB' : 'MP4、MOV 或 WebM · 最大 100 MB'}</small>
              <span className="btn">{file ? '更换视频' : '选择文件'}</span>
              <input type="file" aria-label="选择本地视频" accept=".mp4,.mov,.webm,video/mp4,video/quicktime,video/webm"
                onChange={e => selectFile(e.currentTarget)}/>
            </label>
            {file && <VideoPlayer file={file}/>}
          </div>}

          <ErrorBox message={materialError}/>
        </fieldset>
      </section>

      <section className="studio-card studio-publish" aria-labelledby="studio-publish-title">
        <header className="studio-section-head"><h2 id="studio-publish-title">{traffic?'预发流量作品信息':'预发带货作品信息'}</h2></header>
        <fieldset className="studio-form" disabled={locked} aria-label="发布预选">
          <div className="studio-publish-grid">
            <div className="studio-publish-copy">
              <div className="studio-field-head"><AiCopyLabel id="studio-caption" label="发布标题 / 文案" scope={product?.id} value={caption} onApply={setCaption} context={copyContext} limit={2200} disabled={locked} captionSource={captionSource}/>
                <small className="studio-count">{Array.from(caption).length} / 2200</small></div>
              <textarea id="studio-caption" className="input" value={caption} onChange={e => setCaption(clip(e.target.value,2200))}
                placeholder="填写发布时展示的标题和文案"/>
            </div>
            <div className="studio-publish-account">
              <label htmlFor="studio-account">发布账号</label>
              <AccountPicker id="studio-account" label="发布账号" value={creator} onChange={setCreator} empty="由运营分配"
                options={options}/>
              {!traffic && <><div className="studio-field-head"><AiCopyLabel id="studio-anchor" label="商品锚点" scope={product?.id} value={anchor} onApply={setAnchor} context={copyContext} limit={30} disabled={locked}/>
                <small className="studio-count">{Array.from(anchor).length} / 30</small></div>
              <input id="studio-anchor" className="input" value={anchor} onChange={e => setAnchor(clip(e.target.value,30))}/></>}
            </div>
          </div>
          {traffic ? <label className="studio-check"><strong>允许评论</strong><input type="checkbox" checked={allow} onChange={e=>setAllow(e.target.checked)}/></label> : <label className="studio-check" htmlFor="studio-precheck">
            <span><strong>提交后进行视频预检</strong>
              {precheck && !creator && <small>运营分配达人账号后即可发起平台预检。</small>}</span>
            <input id="studio-precheck" type="checkbox" aria-label="提交后进行视频预检" checked={precheck} onChange={e => setPrecheck(e.target.checked)}/>
          </label>}
          {product && !product.tiktok_product_id && <p className="studio-notice">此商品尚未取得平台商品 ID，可先提交创作，待商品上架后进行预检和发布。</p>}
        </fieldset>
        <ErrorBox message={submitError}/>
        <footer className="studio-submit">
          {submitted ? <>
            <div role="status">{success}</div>
            <button className="btn" onClick={() => {
              setSubmitted(''); setSuccess(''); setFile(undefined);setManualAccount(undefined);setOverride(undefined);bump(n=>n+1); setTaskId(''); requestId.current=crypto.randomUUID();
            }}>继续创作</button>
            <Link className="btn primary" to={traffic?'/content-ops?flow=traffic#tasks':'/content-ops#tasks'}>查看运营任务</Link>
          </> : <>
            <small>提交后由运营人员确认发布。</small>
            <button className="btn primary" disabled={!!busy || (!traffic && !product)} onClick={() => void submit()}>{busy === 'submit' ? '正在提交…' : '提交运营'}</button>
          </>}
        </footer>
      </section>
    </div>
    <MaterialHistory traffic={traffic} posts={posts} tasks={tasks} product={product} onUse={pickTask} error={historyError} scope={scope} onRefresh={() => void refresh()}/>
  </div>;
}
