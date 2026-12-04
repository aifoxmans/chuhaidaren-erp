import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, imgSrc } from '../api';
import type { AiTask, ContentPost, Creator, ProductDetail, ProductListItem, Shop } from '../api';
import { ErrorBox, SafeImg, StatusBadge } from '../components';
import { HistoryPhone, References, VideoPlayer, errorMessage, finishedVideo, generatedFile } from '../StudioMedia';
import { isHttpUrl } from '../validation';
import '../studio.css';

type Mode = 'ai' | 'upload' | 'photo';
const modes: [Mode,string][] = [['ai','AI 视频'],['upload','上传视频'],['photo','图文编辑']];
const clip = (s: string, length: number) => Array.from(s).slice(0,length).join('');

function ProductPicker({ current,shops,onSelect }: {current:ProductDetail|null;shops:Shop[];onSelect:(id:string)=>void}) {
  const [open,setOpen] = useState(!current);
  const [shop,setShop] = useState(current?.shop_id || '');
  const [query,setQuery] = useState('');
  const [items,setItems] = useState<ProductListItem[]>([]);
  const [error,setError] = useState('');
  const [loading,setLoading] = useState(false);
  const [page,setPage] = useState(1);
  const [total,setTotal] = useState(0);
  useEffect(()=>{
    if (!open) return;
    let active = true;
    setLoading(true); setError('');
    const timer = setTimeout(()=>api.products({shop_id:shop,q:query,page,page_size:12}).then(r=>{
      if(active){setItems(r.items);setTotal(r.total);}
    }).catch(e=>{if(active)setError(errorMessage(e));}).finally(()=>{if(active)setLoading(false);}),200);
    return ()=>{active=false;clearTimeout(timer);};
  },[open,shop,query,page]);
  return <div className="studio-product">
    {current && <SafeImg className="studio-product-photo" src={imgSrc(current.main_image_url)} alt=""/>}
    <div className="studio-product-name"><small>{shops.find(s=>s.id===current?.shop_id)?.shop_name || current?.shop_name || '关联商品'}</small>
      <strong>{current?.title || '选择创作商品'}</strong>
      {current && <small>商品 ID · {current.tiktok_product_id || '待关联平台'}</small>}</div>
    <button className="btn small" onClick={()=>setOpen(!open)}>{open?'收起':current?'更换商品':'选择商品'}</button>
    {open && <div className="studio-picker"><div className="studio-inputs"><label>店铺<select className="input" value={shop} onChange={e=>{setShop(e.target.value);setPage(1);}}>
      <option value="">全部店铺</option>{shops.map(s=><option key={s.id} value={s.id}>{s.shop_name}</option>)}</select></label>
      <label>查找商品<input className="input" value={query} onChange={e=>{setQuery(e.target.value);setPage(1);}} placeholder="输入商品名称"/></label></div>
      <ErrorBox message={error}/>{loading ? <p role="status">正在查询商品…</p> : <div className="studio-picker-list">{!items.length && '没有匹配的商品'}
        {items.map(p=><button key={p.id} onClick={()=>{onSelect(p.id);setOpen(false);}}><strong>{p.title}</strong><small>{p.shop_name}</small></button>)}</div>}
      {total>12 && <div className="studio-page-controls"><button disabled={page<=1} onClick={()=>setPage(n=>n-1)}>上一页</button>{page} / {Math.ceil(total/12)}<button disabled={page*12>=total} onClick={()=>setPage(n=>n+1)}>下一页</button></div>}
    </div>}
  </div>;
}

export default function Content() {
  const [params,setParams] = useSearchParams();
  const id = params.get('product') || '';
  const [product,setProduct] = useState<ProductDetail|null>(null);
  const [shops,setShops] = useState<Shop[]>([]);
  const [creators,setCreators] = useState<Creator[]>([]);
  const [model,setModel] = useState('');
  const [configured,setConfigured] = useState(false);
  const [posts,setPosts] = useState<ContentPost[]>([]);
  const [tasks,setTasks] = useState<AiTask[]>([]);
  const [error,setError] = useState('');
  const [historyError,setHistoryError] = useState('');
  const [reload,setReload] = useState(0);
  const refresh = useCallback(async ()=>{
    const [p,t] = await Promise.allSettled([api.contentPosts(),api.aiTasks()]);
    if(p.status==='fulfilled') setPosts(p.value);
    if(t.status==='fulfilled') setTasks(t.value.items);
    setHistoryError([p,t].flatMap(r=>r.status==='rejected'?[errorMessage(r.reason)]:[]).join(' · '));
  },[]);
  useEffect(()=>{void refresh();},[refresh]);
  useEffect(()=>{
    setError('');let active=true;
    const onError = (e:unknown)=>{if(active)setError(errorMessage(e));};
    api.shops().then(s=>{if(active)setShops(s);}).catch(onError);
    api.creators().then(c=>{if(active)setCreators(c);}).catch(onError);
    api.aiSettings().then(s=>{if(active){setModel(s.video_model);setConfigured(!!(s.has_api_key && s.base_url && s.video_model));}}).catch(onError);
    return ()=>{active=false;};
  },[reload]);
  const [productError,setProductError] = useState('');
  useEffect(()=>{
    let active=true;setProduct(null);setProductError('');
    if(id) api.product(id).then(p=>{if(active)setProduct(p);}).catch(e=>{if(active)setProductError(errorMessage(e));});
    return ()=>{active=false;};
  },[id,reload]);
  const pending = tasks.some(t=>t.studio_input && !finishedVideo(t) && t.status!=='failed');
  useEffect(()=>{
    if(!pending)return;
    const timer=setInterval(()=>void refresh(),7000);
    return ()=>clearInterval(timer);
  },[pending,refresh]);
  const activeProduct=product?.id===id ? product : null;
  return <main className="creation-studio">
    <div className="studio-heading"><div><small>内容 / 创作发布</small><h1>带货创作</h1></div><Link className="btn" to="/content-ops#tasks">查看运营任务 →</Link></div>
    {(error || productError) && <div><ErrorBox message={[error,productError].filter(Boolean).join(' · ')}/><button className="btn small" onClick={()=>setReload(n=>n+1)}>重新加载</button></div>}
    {id && !activeProduct && !productError ? <p role="status">正在加载关联商品…</p> :
      <Studio key={activeProduct?.id || 'new'} product={activeProduct} shops={shops} creators={creators} model={model} configured={configured}
        posts={posts} tasks={tasks} onSelect={product=>setParams({product})} refresh={refresh} historyError={historyError}/>}
  </main>;
}

interface StudioProps {
  product:ProductDetail|null; shops:Shop[]; creators:Creator[]; model:string; configured:boolean; posts:ContentPost[]; tasks:AiTask[];
  onSelect:(id:string)=>void; refresh:()=>Promise<void>; historyError:string;
}
function Studio({product,shops,creators,model,configured,posts,tasks,onSelect,refresh,historyError}:StudioProps) {
  const [mode,setMode] = useState<Mode>('ai');
  const [prompt,setPrompt] = useState('');
  const [ratio,setRatio] = useState('9:16');
  const [resolution,setResolution] = useState('720p');
  const [duration,setDuration] = useState(5);
  const [first,setFirst] = useState('');
  const [last,setLast] = useState('');
  const [taskId,setTaskId] = useState('');
  const [file,setFile] = useState<File>();
  const [images,setImages] = useState<string[]>([]);
  const [imageInput,setImageInput] = useState('');
  const [caption,setCaption] = useState(product ? clip(product.title,2200) : '');
  const [anchor,setAnchor] = useState(product ? clip(product.title,30) : '');
  const [creator,setCreator] = useState('');
  const [precheck,setPrecheck] = useState(true);
  const [error,setError] = useState('');
  const [busy,setBusy] = useState('');
  const [success,setSuccess] = useState('');
  const [submitted,setSubmitted] = useState('');
  const requestId = useRef(crypto.randomUUID());
  const genKey = useRef({payload:'',id:crypto.randomUUID()});
  const task = tasks.find(t=>t.id===taskId);
  const gallery = product?.images?.length ? product.images : product?.main_image_url ? [product.main_image_url] : [];
  const pickTask = (t:AiTask)=>{setMode('ai');setTaskId(t.id);setError(''); if(t.studio_input){
    const g=t.studio_input;setPrompt(g.prompt);setRatio(g.ratio);setResolution(g.resolution);setDuration(g.duration);setFirst(g.first_frame || '');setLast(g.last_frame || '');
  }};
  async function generate() {
    if(!product || !prompt.trim()){setError('请先选择商品并填写视频脚本。');return;}
    if((first && !isHttpUrl(first)) || (last && (!first || !isHttpUrl(last)))){setError('请填写有效的首帧和尾帧图片地址，尾帧需要搭配首帧。');return;}
    setBusy('generate');setError('');setSuccess('');
    const input = {product_id:product.id,prompt:prompt.trim(),ratio,resolution,duration,first_frame:first || undefined,last_frame:last || undefined};
    const signature=JSON.stringify(input);
    if(genKey.current.payload!==signature) genKey.current={payload:signature,id:crypto.randomUUID()};
    try {
      const r=await api.generateVideo({...input,request_id:genKey.current.id});setTaskId(r.id);await refresh();
      genKey.current.payload='';
    } catch(e){setError(errorMessage(e));await refresh();} finally{setBusy('');}
  }
  function addImages(urls:string[]) {
    const next=[...new Set([...images,...urls])];
    if(!urls.length || urls.some(u=>!isHttpUrl(u)) || next.length>35){setError('请输入有效的图片网址，最多 35 张。');return;}
    setImages(next);setImageInput('');setError('');
  }
  async function submit(){
    if(!product || !anchor.trim() || !caption.trim()){setError('请选择关联商品，并填写锚点和发布文案。');return;}
    if(mode==='photo' && (imageInput.trim() || !images.length)){setError('请先将图片加入图文清单。');return;}
    if(mode==='ai' && !finishedVideo(task) || mode==='upload' && !file){setError('请先生成并选择视频，或上传视频文件。');return;}
    setBusy('submit');setError('');setSuccess('');
    try {
      const form=new FormData();
      form.append('metadata',JSON.stringify({request_id:requestId.current,product_id:product.id,creator_id:creator || null,mode,
        title:caption.trim(),anchor:anchor.trim(),precheck:mode!=='photo' && precheck,images:mode==='photo'?images:[],ai_task_id:mode==='ai'?taskId:null}));
      if(mode==='upload' && file)form.append('file',file);
      if(mode==='ai' && task)form.append('file',await generatedFile(task),'generated.mp4');
      const r=await api.studioSubmit(form);setSubmitted(r.id);
      setSuccess(r.warning?'已提交运营。预检提示：'+r.warning:'已提交运营，任务已进入待发布列表。');await refresh();
    }catch(e){setError(errorMessage(e));}finally{setBusy('');}
  }
  const options=(label:string,value:string,list:string[],change:(v:string)=>void)=><label>{label}<select className="input" value={value} onChange={e=>change(e.target.value)}>{list.map(v=><option key={v}>{v}</option>)}</select></label>;
  return <div className="studio-layout"><div className="studio-main">
    <ProductPicker current={product} shops={shops} onSelect={onSelect}/>
    <References product={product}/>
    <fieldset className="studio-form" disabled={!!busy || !!submitted}>
    <section className="studio-card"><div className="studio-section-head"><h2>创作编辑器</h2></div>
      <div className="studio-modes" aria-label="创作方式">{modes.map(([key,label])=><button key={key} aria-pressed={mode===key} onClick={()=>{setMode(key);setError('');}}>{label}</button>)}</div>
      {mode==='ai' && <div className="studio-fields"><div className="studio-section-head"><strong>{model || '视频模型未配置'}</strong><Link to="/ai-settings">AI 设置 ↗</Link></div>
        <label>视频脚本<textarea className="input studio-script" maxLength={4000} value={prompt} onChange={e=>setPrompt(e.target.value)} placeholder="描述镜头、商品使用场景、动作与旁白…"/></label>
        <div className="studio-inputs">{options('画面比例',ratio,['9:16','16:9','1:1'],setRatio)}{options('分辨率',resolution,['720p','1080p'],setResolution)}
        <label>时长<select className="input" value={duration} onChange={e=>setDuration(Number(e.target.value))}>{[4,5,6,8,10,12,15].map(n=><option value={n} key={n}>{n} 秒</option>)}</select></label></div>
        <details className="studio-frames"><summary>首尾帧参考图{first?' · 已选择首帧':'（可选）'}</summary><div className="studio-inputs">
          <label>首帧图片 URL<input className="input" type="url" value={first} onChange={e=>setFirst(e.target.value)}/></label>
          <label>尾帧图片 URL<input className="input" type="url" value={last} onChange={e=>setLast(e.target.value)}/></label></div>
          {!!gallery.length && <button className="btn small" onClick={()=>setFirst(gallery[0])}>用商品主图作首帧</button>}</details>
        <div className="studio-inline"><button className="btn teal" disabled={!configured || !product || !prompt.trim() || (!!task && !finishedVideo(task) && task.status!=='failed')} onClick={()=>void generate()}>{busy==='generate'?'正在创建…':'生成视频'}</button>
          {!configured && <span>请在 AI 设置中配置网关、API Key 和视频模型。</span>}{taskId && <StatusBadge status={task?.status || 'queued'}/>}</div>
        {task?.error && <ErrorBox message={task.error}/>}
        {task && finishedVideo(task) && <VideoPlayer task={task}/>}
      </div>}
      {mode==='upload' && <div className="studio-fields"><label className="studio-upload">选择本地视频 <small>MP4、MOV 或 WebM · 最大 100 MB</small>
        <input type="file" accept=".mp4,.mov,.webm,video/mp4,video/quicktime,video/webm" onChange={e=>{const f=e.target.files?.[0];if(f && f.size>100*1024*1024){setError('视频超过 100 MB');setFile(undefined);e.target.value='';}else{setFile(f);setError('');}}}/></label>
        {file && <VideoPlayer file={file}/>}</div>}
      {mode==='photo' && <div className="studio-fields"><label>图片网址<textarea className="input" rows={2} value={imageInput} onChange={e=>setImageInput(e.target.value)} placeholder="每行一张，可使用商品图库"/></label>
        <div className="studio-inline"><button className="btn" onClick={()=>addImages(imageInput.split(/\s+/).filter(Boolean))}>添加图片</button>
          {!!gallery.length && <button className="btn" onClick={()=>addImages(gallery)}>导入商品图库</button>}<small>{images.length} / 35 张</small></div>
        <div className="studio-photo-grid">{images.map((u,i)=><div key={u}><SafeImg src={imgSrc(u)} alt={'图文第 '+(i+1)+' 张'}/><div>
          <button disabled={!i} aria-label={'前移第 '+(i+1)+' 张'} onClick={()=>{const copy=[...images];[copy[i-1],copy[i]]=[copy[i],copy[i-1]];setImages(copy);}}>←</button>
          <button aria-label={'移除第 '+(i+1)+' 张'} onClick={()=>setImages(images.filter((_,j)=>j!==i))}>移除</button></div></div>)}</div></div>}
    </section>
    <section className="studio-card studio-fields"><h2>发布预选</h2><div className="studio-inputs"><label>发布账号<select className="input" value={creator} onChange={e=>setCreator(e.target.value)}>
      <option value="">由运营分配</option>{creators.map(c=><option key={c.id} value={c.id}>{c.nickname || c.username || c.creator_open_id}</option>)}</select></label>
      <label>商品锚点<input className="input" value={anchor} onChange={e=>setAnchor(clip(e.target.value,30))}/><small>{Array.from(anchor).length} / 30</small></label></div>
      <label>发布标题 / 文案<textarea className="input" rows={3} value={caption} onChange={e=>setCaption(clip(e.target.value,2200))}/></label>
      {mode!=='photo' ? <label className="studio-check"><input type="checkbox" checked={precheck} onChange={e=>setPrecheck(e.target.checked)}/> 提交后进行视频预检</label>
        : <p className="studio-notice">图文将进入运营任务列表，可预览图集并由运营人员手动发布。</p>}
      {precheck && !creator && mode!=='photo' && <small>运营分配达人账号后即可发起平台预检。</small>}
    </section></fieldset><ErrorBox message={error}/>
    <div className="studio-submit">{submitted ? <><div role="status">{success}</div><Link className="btn primary" to={'/content-ops?kind='+(mode==='photo'?'photo':'video')+'#tasks'}>查看运营任务</Link>
      <button className="btn" onClick={()=>{setSubmitted('');setSuccess('');setFile(undefined);setTaskId('');setImages([]);requestId.current=crypto.randomUUID();}}>继续创作</button></> :
      <><small>提交后由运营人员确认发布。</small><button className="btn primary" disabled={!!busy || !product} onClick={()=>void submit()}>{busy==='submit'?'正在提交…':'提交运营'}</button></>}</div>
  </div><HistoryPhone posts={posts} tasks={tasks} product={product} onUse={pickTask} error={historyError} onRefresh={()=>void refresh()}/></div>;
}
