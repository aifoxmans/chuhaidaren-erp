import { useEffect, useRef, useState } from 'react';
import { api, extractImageUrl, formatTime, imgSrc, studioVideo } from './api';
import type { AiTask, ContentPost, ProductDetail } from './api';
import { ErrorBox, SafeImg, StatusBadge } from './components';
import { rankingItems, rankingSourceUrl, rankingTitle, recentRankingDate } from './ranking';
import { imageVariants } from './imageSources';
import { ownedMedia } from './businessMedia';
import { MaterialIcon } from './StudioMaterialTile';
import { findShopOriginal, isTikTokPage, referenceSource, type StudioReference } from './studioReference';

export const finishedVideo = (task?: AiTask) => !!task && ['completed','succeeded'].includes(task.status);
export const errorMessage = (e: unknown) => e instanceof Error ? e.message : '请求失败，请重试';

export async function generatedFile(task: AiTask, signal?: AbortSignal, archivedPostId?:string): Promise<Blob> {
  if(archivedPostId){
    try{return await studioVideo(archivedPostId,false,signal);}
    catch(e){if(signal?.aborted)throw e;}
  }
  try { return await studioVideo(task.id, true, signal); }
  catch (error) {
    if (!task.result_url || signal?.aborted) throw error;
    const r = await fetch(task.result_url, { signal, credentials: 'omit' });
    if (!r.ok) throw error;
    return r.blob();
  }
}

export function VideoPlayer({ file, post, task }: { file?: File; post?: ContentPost; task?: AiTask }) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const direct = post?.payload?.stored_media ? undefined : post?.payload?.source_url;
  const [attempt,setAttempt] = useState(0);
  const taskId = task?.id, resultUrl = task?.result_url, postId = post?.id;
  useEffect(() => {
    setUrl(''); setError('');
    const abort = new AbortController();
    let objectUrl = '';
    async function load() {
      if (direct) { setUrl(direct); return; }
      let blob: Blob;
      if (file) blob = file;
      else if (task) blob = await generatedFile(task, abort.signal, postId);
      else if (postId) blob = await studioVideo(postId,false,abort.signal);
      else return;
      if (!abort.signal.aborted) { objectUrl = URL.createObjectURL(blob); setUrl(objectUrl); }
    }
    load().catch(e => { if (!abort.signal.aborted) setError(errorMessage(e)); });
    return () => { abort.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [file,postId,taskId,resultUrl,direct,attempt]);
  return error ? <div className="studio-notice" role="status">{error} <button className="btn small" onClick={()=>setAttempt(n=>n+1)}>重试</button></div>
    : url ? <video className="studio-video" controls playsInline preload="metadata" src={url} onError={()=>setError('浏览器无法播放此视频')} />
    : <p className="muted" role="status">正在读取视频…</p>;
}

function TikTokPlayer({ url,title,reference }:{url:string;title:string;reference?:StudioReference}) {
  const frame=useRef<HTMLIFrameElement>(null);
  const loaded=useRef(false);
  const connecting='正在连接 TikTok 播放器…';
  const [attempt,setAttempt]=useState(0);
  const [notice,setNotice]=useState(connecting);
  const [unavailable,setUnavailable]=useState(false);
  useEffect(()=>{
    const timer=setTimeout(()=>{
      if(!loaded.current)setNotice('播放器载入较慢，可重试或打开原视频。');
    },12000);
    function receive(e:MessageEvent) {
      if(e.source!==frame.current?.contentWindow || e.origin!=='https://www.tiktok.com' || !e.data?.['x-tiktok-player'])return;
      if(['onPlayerReady','onStateChange','onCurrentTime'].includes(e.data.type)){clearTimeout(timer);setNotice('');setUnavailable(false);}
      if(e.data.type==='onPlayerError'){
        clearTimeout(timer);setUnavailable(e.data.value?.errorCode!==3002);
        const code=e.data.value?.errorCode;
        setNotice(code===1001?'TikTok 已无法提供此视频。':code===3002?'请点击播放器开始播放。':'TikTok 播放器返回错误，可重试或打开原视频。');
      }
    }
    window.addEventListener('message',receive);
    return ()=>{clearTimeout(timer);window.removeEventListener('message',receive);};
  },[url,attempt]);
  function retry() {loaded.current=false;setUnavailable(false);setNotice(connecting);setAttempt(n=>n+1);}
  return <div><div className="studio-embed-stage"><iframe key={attempt} ref={frame} className="studio-embed" title={title} src={url}
    onLoad={()=>{loaded.current=true;setNotice(n=>n===connecting || n.startsWith('播放器载入较慢')?'':n);}} allow="fullscreen; autoplay" allowFullScreen/>
    {reference && unavailable && <div className="studio-player-fallback">
      {reference.image && <SafeImg src={imgSrc(reference.image)} fallbackSrcs={reference.alternatives?.map(imgSrc)} alt={reference.productImage?'关联商品图':'视频封面'}/>}
      {reference.productImage && <small className="studio-art-source">关联商品图</small>}
      <div className="studio-fallback-message"><strong>预览暂不可用</strong><button type="button" onClick={()=>setUnavailable(false)}>显示播放器</button></div>
    </div>}</div>
    <div className="studio-player-actions"><span role="status">{notice}</span><button className="btn small" onClick={retry}>重新加载</button>
      <a href={url} target="_blank" rel="noreferrer">在 TikTok 查看 ↗</a></div></div>;
}

function ReferencePreview({item,onClose,onRemix,locked}:{item:StudioReference;onClose:()=>void;onRemix:()=>void;locked:boolean}) {
  const panel = useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const dialog=panel.current;
    if(!dialog)return;
    const previous=document.activeElement as HTMLElement|null;
    const overflow=document.body.style.overflow;
    document.body.style.overflow='hidden';
    dialog.showModal();
    return ()=>{dialog.close();document.body.style.overflow=overflow;if(previous?.isConnected)previous.focus();};
  },[]);
  const [failed,setFailed] = useState(false);
  const [original,setOriginal] = useState('');
  useEffect(()=>{
    if (!item.embedded || !item.videoId) return;
    const controller=new AbortController();
    let objectUrl='';
    void findShopOriginal(item.videoId,controller.signal).then(source=>{
      if (!source || controller.signal.aborted) return;
      if (typeof source==='string') setOriginal(source);
      else {objectUrl=URL.createObjectURL(source);setOriginal(objectUrl);}
    }).catch(()=>{});
    return ()=>{controller.abort();if(objectUrl)URL.revokeObjectURL(objectUrl);};
  },[item.embedded,item.videoId]);
  const src=original || (!item.embedded ? item.url : '');
  return <dialog ref={panel} className="modal studio-reference-view" aria-labelledby="studio-preview-title"
    onCancel={e=>{e.preventDefault();onClose();}} onClick={e=>{
      if(e.target!==e.currentTarget)return;
      const r=e.currentTarget.getBoundingClientRect();
      if(e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom)onClose();
    }}>
      <header><h3 id="studio-preview-title">参考视频预览</h3>
        <button className="studio-dialog-close" type="button" aria-label="关闭预览" onClick={onClose}><MaterialIcon name="close"/></button></header>
      {src && !failed ? <video controls autoPlay playsInline poster={item.image ? imgSrc(item.image) : undefined} src={src} onError={()=>setFailed(true)}/> :
        item.embedded && item.url.startsWith('https://www.tiktok.com/player/v1/') ? <TikTokPlayer url={item.url.replace('autoplay=0','autoplay=1')} title={item.title} reference={item}/> :
        <div className="studio-unavailable-clip"><span>{failed?'视频暂时无法播放':'此视频需在 TikTok 查看'}</span>
          <a href={item.url} target="_blank" rel="noreferrer">打开原视频 ↗</a></div>}
      <footer><div><strong title={item.title}>{item.title}</strong>{item.author && <small>{item.author}</small>}</div>
        <button type="button" className="btn teal" disabled={locked} onClick={onRemix}><MaterialIcon name="remix"/>复刻</button></footer>
  </dialog>;
}

export function References({ product,onRemix,locked }: { product: ProductDetail | null;onRemix:(r:StudioReference)=>void;locked:boolean }) {
  const rail = useRef<HTMLDivElement>(null);
  const [refs,setRefs] = useState<StudioReference[]>([]);
  const [selected,setSelected] = useState('');
  const [loading,setLoading] = useState(false);
  const [error,setError] = useState('');
  const [retry,setRetry] = useState(0);
  const [scrollable, setScrollable] = useState({ left: false, right: false });
  useEffect(() => {
    const list = rail.current;
    if (!list) return;
    function measure() {
      if (list) setScrollable({ left: list.scrollLeft > 2, right: list.scrollLeft + list.clientWidth < list.scrollWidth - 2 });
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    list.addEventListener('scroll', measure, { passive: true });
    return () => { observer.disconnect(); list.removeEventListener('scroll', measure); };
  }, [refs.length]);
  useEffect(() => {
    let active = true;
    setSelected(''); setError('');
    const ownSource = referenceSource(product?.video_url);
    const own: StudioReference[] = ownSource.url ? [{...ownSource,title:'当前商品视频',image:product?.main_image_url || ''}] : [];
    setRefs(own);
    if (!product?.shop_id) { setLoading(false); return; }
    setLoading(true);
    const shop=product.shop_id, date=recentRankingDate();
    api.analyticsBestselling(shop,'videos',date,'7D').then(async data => {
      const rows = rankingItems(data,'videos') || [];
      const ranked:StudioReference[] = rows.map(row => {
        const linked=Array.isArray(row.product_infos)?row.product_infos:[];
        const links=[row.play_url,row.video_url].filter((v):v is string=>typeof v==='string' && /^https?:\/\//.test(v));
        const source=referenceSource(links.find(url=>!isTikTokPage(url)) || links[0],rankingSourceUrl(row,'videos'));
        return {...source,title:String(row.video_title || row.title || linked[0]?.product_name || rankingTitle(row)),
          prompt:typeof row.remix_prompt==='string'?row.remix_prompt:undefined,
          image:extractImageUrl({cover_url:row.cover_url || row.video_cover}),
          author:typeof row.nick_name==='string'?row.nick_name:undefined,
          productIds:linked.map(p=>String(p?.product_id || ''))};
      }).filter(r=>r.url);
      ranked.sort((a,b)=>Number(b.productIds?.includes(product.tiktok_product_id || '') || false)-Number(a.productIds?.includes(product.tiktok_product_id || '') || false));
      const cards=[...new Map([...own,...ranked].map(r=>[r.url,r])).values()].slice(0,16);
      if(!active)return;
      setRefs(cards);
      const missing=cards.filter(c=>!c.image);
      if(!missing.length)return;
      // Link product art only by the exact platform ID and label it separately from video covers.
      const [media,products]=await Promise.all([
        ownedMedia(missing.flatMap(c=>c.videoId?[c.videoId]:[])).catch(()=>null),
        missing.some(c=>c.productIds?.length)?api.analyticsBestselling(shop,'products',date,'7D').catch(()=>null):null
      ]);
      if(!active)return;
      const art=new Map((rankingItems(products,'products') || []).map(p=>[String(p.id || p.product_id),imageVariants(p.product_image,true)]));
      setRefs(cards.map(card=>{
        const cover=card.videoId && media?.covers.get(card.videoId);
        if(!card.image && cover)return {...card,image:cover};
        const urls=card.productIds?.map(id=>art.get(id)).find(list=>list?.length);
        return !card.image && urls ? {...card,image:urls[0],alternatives:urls.slice(1),productImage:true} : card;
      }));
    }).catch(e=>{ if(active) setError(errorMessage(e)); }).finally(()=>{ if(active) setLoading(false); });
    return () => { active=false; };
  }, [product,retry]);
  const current = refs.find(r=>r.url===selected);
  function remix(item:StudioReference) {setSelected('');onRemix(item);}
  return <section className="studio-card studio-shelf" aria-labelledby="studio-shelf-title">
    <header className="studio-section-head">
      <div><h2 id="studio-shelf-title">推荐参考视频</h2><small>当前商品视频与店铺近 7 天带货视频榜</small></div>
      {refs.length > 1 && <div className="studio-arrows">{([-1,1] as const).map(dir =>
        <button key={dir} aria-label={dir === 1 ? '向右浏览参考视频' : '向左浏览参考视频'} disabled={dir === 1 ? !scrollable.right : !scrollable.left}
          onClick={() => rail.current?.scrollBy({left:dir * rail.current.clientWidth * .8, behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'})}>
          {dir === 1 ? '→' : '←'}
        </button>)}</div>}
    </header>
    {refs.length > 0 && <div ref={rail} className="studio-references">{refs.map(r =>
      <article className="studio-reference-card" key={r.url}>
      <button type="button" className="studio-reference" title={r.title} aria-label={'预览 '+r.title} aria-haspopup="dialog" onClick={() => setSelected(r.url)}>
        <span className="studio-poster">
          {r.image && <SafeImg src={imgSrc(r.image)} fallbackSrcs={r.alternatives?.map(imgSrc)} alt=""/>}
          {r.productImage && <small className="studio-art-source">关联商品图</small>}
          <i className="studio-play" aria-hidden="true"/>
          <span className="studio-overlay"><strong>{r.title}</strong>
            <small>{r.author || (r.embedded ? '带货视频榜' : '商品素材')}</small>
          </span>
        </span>
      </button>
      <button type="button" className="studio-remix-action" aria-label={'复刻 '+r.title} disabled={locked} onClick={()=>remix(r)}><MaterialIcon name="remix"/>复刻</button>
      </article>)}</div>}
    {loading && <p className="muted" role="status">正在读取店铺视频榜…</p>}
    {!refs.length && !loading && !error && <p className="studio-notice">{product?'当前店铺暂无可预览的参考视频。':'选择店铺商品后可浏览参考视频。'}</p>}
    {error && <p className="studio-notice">视频榜暂不可用 · {error} <button className="btn small" onClick={()=>setRetry(n=>n+1)}>重试</button></p>}
    {current && <ReferencePreview key={current.url} item={current} locked={locked} onClose={()=>setSelected('')} onRemix={()=>remix(current)}/>}
  </section>;
}

export function PostMedia({ post }: { post: ContentPost }) {
  const [index,setIndex] = useState(0);
  const photos = post.payload?.image_urls || [];
  const external = rankingSourceUrl({video_id:post.tiktok_video_id},'videos');
  if (post.kind === 'photo' && photos.length) return <div><SafeImg className="studio-photo" src={imgSrc(photos[Math.min(index,photos.length-1)])} alt={'图文第 '+(index+1)+' 张'} />
    {photos.length>1 && <div className="studio-page-controls"><button disabled={!index} onClick={()=>setIndex(i=>i-1)}>上一张</button>{index+1} / {photos.length}<button disabled={index+1===photos.length} onClick={()=>setIndex(i=>i+1)}>下一张</button></div>}</div>;
  if (post.kind==='video' && (post.payload?.studio || post.payload?.stored_media || post.payload?.source_url)) return <VideoPlayer post={post} />;
  if (external) return <TikTokPlayer key={external} url={external} title="已发布的带货视频"/>;
  return <p className="studio-notice">此历史记录没有可播放的素材。</p>;
}

export function MaterialHistory({ posts,tasks,product,onUse,error,onRefresh,scope }: {
  posts:ContentPost[];tasks:AiTask[];product:ProductDetail|null;onUse:(t:AiTask)=>void;error:string;onRefresh:()=>void;
  scope:{all:boolean;setAll:(all:boolean)=>void;more:boolean;loadMore:()=>void};
}) {
  const {all,setAll}=scope;
  const [selected,setSelected] = useState('');
  const postsHere = posts.filter(p=>p.payload?.studio && (all || !product || p.payload.catalog_id===product.id || (!!p.product_id_external && p.product_id_external===product.tiktok_product_id)));
  const tasksHere = tasks.filter(t=>t.studio_input && (all || !product || t.input_ref===product.id));
  type Entry={id:string; at:string; title:string; status:string; post?:ContentPost; task?:AiTask};
  const byMaterial=new Map<string,Entry>();
  for(const task of tasksHere){
    const id='ai:'+task.id;
    byMaterial.set(id,{id,task,at:task.created_at,title:task.studio_input?.prompt || task.model,status:task.status});
  }
  for(const post of postsHere){
    const generation=post.payload?.mode==='ai' && post.payload.ai_task_id;
    const id=generation?'ai:'+generation:'post:'+post.id;
    const entry=byMaterial.get(id);
    if(entry){
      if(!entry.post || entry.post.created_at<post.created_at){
        entry.post=post;
        if(!entry.task){
          entry.at=post.created_at;
          entry.title=post.caption;
          entry.status=post.status;
        }
      }
    }else{
      byMaterial.set(id,{id,post,at:post.created_at,title:post.caption,status:post.status});
    }
  }
  const entries=[...byMaterial.values()].sort((a,b)=>b.at.localeCompare(a.at));
  const entry = entries.find(e=>e.id===selected);
  return <aside className="studio-history" aria-label="历史创作素材"><div className="studio-section-head"><h2>历史创作素材</h2><button className="btn small" onClick={onRefresh}>刷新</button></div>
    <div className="studio-history-toolbar">{entry ? <button className="btn small" onClick={()=>setSelected('')}>返回素材列表</button>
      : <label>素材范围<select className="input" value={all || !product?'all':'product'} onChange={e=>setAll(e.target.value==='all')}><option value="product" disabled={!product}>当前商品</option><option value="all">全部商品</option></select></label>}</div>
    <div className="studio-history-scroll">
      <ErrorBox message={error} />
      {entry ? <article className="studio-history-detail">
        {entry.task && finishedVideo(entry.task) ? <VideoPlayer key={entry.id} post={entry.post} task={entry.task}/> : entry.post ? <PostMedia key={entry.id} post={entry.post}/> : null}
        {entry.task && <StatusBadge status={entry.status}/>}<h3>{entry.title}</h3><p>{formatTime(entry.at)}</p>
        {entry.task && <p>视频模型 · {entry.task.model}</p>}
        {entry.post && <p>{entry.post.payload?.shop_name} · {entry.post.anchor_title}</p>}
        <ErrorBox message={entry.post?.error || entry.task?.error || ''}/>
        {product && entry.task && finishedVideo(entry.task) && entry.task.input_ref===product.id && <button className="btn teal" onClick={()=>onUse(entry.task!)}>使用这个视频</button>}
      </article> : entries.length ? <div className="studio-history-list">{entries.map(e=><button key={e.id} onClick={()=>setSelected(e.id)}>
        <span className="studio-history-icon">{(e.post?.payload?.image_urls?.[0] || e.post?.cover_url) ? <SafeImg src={imgSrc(e.post.payload?.image_urls?.[0] || e.post.cover_url)} alt=""/> : (e.task?'AI':e.post?.kind==='photo'?'图':'▶')}</span>
        <span><strong>{e.title || '无标题'}</strong><small>{e.task || e.post?.payload?.mode==='ai'?'AI 视频':e.post?.kind==='photo'?'图文素材':'上传视频'} · {formatTime(e.at)}</small>{e.task && <StatusBadge status={e.status}/>}</span></button>)}</div>
        : <div className="studio-material-empty"><i className="studio-empty-film" aria-hidden="true"/><strong>暂无创作素材</strong><p>生成的视频和提交运营的素材会显示在这里。</p></div>}
      {!entry && scope.more && <button className="btn small" onClick={scope.loadMore}>加载更早记录</button>}
    </div>
  </aside>;
}
