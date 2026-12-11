import { useDockedPreview } from './PreviewDock';
import { CopyWorkLink, DeleteAction, sourceWorkLink } from './WorkActions';
import { AccountPicker, businessOption } from './AccountPicker';
import { accountName, accountPath, type BusinessAccount } from './BusinessAccounts';
import { PhoneFrame } from './PhonePreview';
import { MaterialActions } from './MaterialActions';
import { Link as MaterialLink } from 'react-router-dom';
import { useEffect, useRef, useState } from 'react';
import { api, extractImageUrl, formatTime, imgSrc, request, studioVideo } from './api';
import type { AiTask, ContentPost, ProductDetail } from './api';
import type { VideoPage } from './shopVideoMetrics';
import { ErrorBox, SafeImg, StatusBadge } from './components';
import { rankingItems, rankingSourceUrl, rankingTitle, recentRankingDate } from './ranking';
import { imageVariants } from './imageSources';
import { ownedMedia } from './businessMedia';
import { MaterialIcon } from './StudioMaterialTile';
import { extractedOriginal, findShopOriginal, isTikTokPage, referenceSource, shopVideoMedia, shopVideoReference, type StudioReference } from './studioReference';
import { VideoPlayer } from './StudioVideoPlayer';
export { VideoPlayer };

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

export function TikTokPlayer({ url,title,reference }:{url:string;title:string;reference?:StudioReference}) {
  const frame=useRef<HTMLIFrameElement>(null);
  const ready=useRef(false);
  const connecting='正在连接 TikTok 播放器…';
  const [attempt,setAttempt]=useState(0);
  const [notice,setNotice]=useState(connecting);
  const [unavailable,setUnavailable]=useState(false);
  useEffect(()=>{
    const timer=setTimeout(()=>{
      if(!ready.current)setNotice('TikTok 尚未确认可以播放。可重新加载或在 TikTok 查看。');
    },12000);
    function receive(e:MessageEvent) {
      if(e.source!==frame.current?.contentWindow || e.origin!=='https://www.tiktok.com' || !e.data?.['x-tiktok-player'])return;
      if(e.data.type==='onPlayerReady' || e.data.type==='onStateChange' && e.data.value===1 || e.data.type==='onCurrentTime' && e.data.value?.currentTime>0){
        ready.current=true;clearTimeout(timer);setNotice(e.data.type==='onPlayerReady'?'播放器已就绪，点击播放。':'');setUnavailable(false);
      }
      if(e.data.type==='onPlayerError'){
        clearTimeout(timer);setUnavailable(e.data.value?.errorCode!==3002);
        const code=e.data.value?.errorCode;
        setNotice(code===1001?'TikTok 已无法提供此视频。':code===2001?'TikTok 服务暂未返回此作品，可重试或打开详情页。':code===3001?'播放器读取视频失败，请重试。':code===3002?'请点击播放器开始播放。':'TikTok 播放器返回错误，可重试或打开原视频。');
      }
    }
    window.addEventListener('message',receive);
    return ()=>{clearTimeout(timer);window.removeEventListener('message',receive);};
  },[url,attempt]);
  function retry() {ready.current=false;setUnavailable(false);setNotice(connecting);setAttempt(n=>n+1);}
  return <div><div className="studio-embed-stage"><iframe key={attempt} ref={frame} className="studio-embed" title={title} src={url}
     allow="fullscreen; autoplay" allowFullScreen/>
    {reference && unavailable && <div className="studio-player-fallback">
      {reference.image && <SafeImg src={imgSrc(reference.image)} fallbackSrcs={reference.alternatives?.map(imgSrc)} alt={reference.productImage?'关联商品图':'视频封面'}/>}
      {reference.productImage && <small className="studio-art-source">关联商品图</small>}
      <div className="studio-fallback-message"><strong>预览暂不可用</strong><button type="button" onClick={()=>setUnavailable(false)}>显示播放器</button></div>
    </div>}</div>
    <div className="studio-player-actions"><span role="status">{notice}</span><button className="btn small" onClick={retry}>重新加载</button>
      <a href={reference?.shareUrl || url} target="_blank" rel="noreferrer">在 TikTok 查看 ↗</a></div></div>;
}

type PreviewProps={item:StudioReference;onClose:()=>void;onRemix?:()=>void;locked?:boolean};
export function ReferencePreview({item,onClose,onRemix,locked}:PreviewProps) {
  const action=useRef(onRemix);action.current=onRemix;
  const mounted=useDockedPreview(item.url,<ReferencePlayer key={item.url} item={item} locked={locked}
    onRemix={onRemix?()=>{if(mounted.current)action.current?.();}:undefined}/>,onClose,onRemix?"参考视频预览":"视频手机预览",locked);
  return null;
}

function ReferencePlayer({item,onRemix,locked}:Omit<PreviewProps,'onClose'>) {
  const [failed,setFailed] = useState(false);
  const [original,setOriginal] = useState('');
  const [loading,setLoading] = useState(!!item.shopId && item.embedded && !!item.videoId);
  useEffect(()=>{
    if (!item.embedded || !item.videoId) return;
    const controller=new AbortController();
    const timer=window.setTimeout(()=>{controller.abort();setLoading(false);},25000);
    let objectUrl='';
    void findShopOriginal(item.videoId,controller.signal,item.shopId,true).then(source=>{
      if (!source || controller.signal.aborted) return;
      if (typeof source==='string') setOriginal(source);
      else {objectUrl=URL.createObjectURL(source);setOriginal(objectUrl);}
    }).catch(()=>{}).finally(()=>{clearTimeout(timer);if(!controller.signal.aborted)setLoading(false);});
    return ()=>{clearTimeout(timer);controller.abort();if(objectUrl)URL.revokeObjectURL(objectUrl);};
  },[item.embedded,item.videoId,item.shopId]);
  const manual=useRef<AbortController>();
  const [originalError,setOriginalError]=useState('');
  useEffect(()=>()=>manual.current?.abort(),[]);
  async function loadOriginal(){
    manual.current?.abort();
    const controller=new AbortController();manual.current=controller;setOriginalError('');setLoading(true);
    try{
      const url=await extractedOriginal(item,controller.signal);
      if(!url)throw Error('未取得可播放的原片。');
      if(!controller.signal.aborted){setOriginal(url);setFailed(false);}
    }catch(e){if(!controller.signal.aborted)setOriginalError(errorMessage(e));}
    finally{if(!controller.signal.aborted)setLoading(false);}
  }
  const src=original || (!item.embedded ? item.url : '');
  const embed = item.videoId ? rankingSourceUrl({video_id:item.videoId},'videos') : '';
  const player = loading ? <div className="studio-unavailable-clip" role="status">正在读取视频…</div> :
    src && !failed ? <video controls autoPlay muted playsInline poster={item.image ? imgSrc(item.image) : undefined} src={src} onError={()=>setFailed(true)}/> :
    embed ? <TikTokPlayer url={embed.replace('autoplay=0','autoplay=1')} title={item.title} reference={item}/> :
      <div className="studio-unavailable-clip"><span>{failed?'视频暂时无法播放':'此视频需在 TikTok 查看'}</span>
        <a href={item.shareUrl || item.url} target="_blank" rel="noreferrer">打开原视频 ↗</a></div>;
  return <div className="studio-reference-view">
      <header><h3 id="studio-preview-title">{onRemix ? '参考视频预览' : '视频手机预览'}</h3>
        <CopyWorkLink url={sourceWorkLink(item.url,item.videoId,item.shareUrl) || item.sourceLink || ''}/></header>
      {onRemix ? player : <PhoneFrame dark>{player}</PhoneFrame>}
      {item.embedded && !loading && (!original||failed) && <button className="btn small" type="button" onClick={loadOriginal}>读取原片预览</button>}
      {originalError && <small role="status">{originalError}</small>}
      <footer><div><strong title={item.title}>{item.title}</strong>{item.author && <small>{item.author}</small>}</div>
        {onRemix && <button type="button" className="btn teal" disabled={locked} onClick={onRemix}><MaterialIcon name="remix"/>复刻</button>}</footer>
  </div>;
}

type ReferenceProps = {potential:React.ReactNode; traffic:boolean; marketShop?:string; accounts:BusinessAccount[]; product: ProductDetail | null; onRemix:(r:StudioReference)=>void; locked:boolean};
type ReferenceGroup = 'product' | 'market' | 'account';

export function References(props: ReferenceProps) {
  return <ReferenceGroups key={props.product?.id || (props.traffic?'traffic':'loading')} {...props}/>;
}

function ReferenceGroups(props: ReferenceProps) {
  const [group,setGroup] = useState<ReferenceGroup | 'potential'>('potential');
  return <div className="studio-shelf">
    <div className="seg-ctrl studio-reference-groups" aria-label="参考视频来源">
      <button type="button" aria-pressed={group==='potential'} className={group==='potential'?'active':''} onClick={()=>setGroup('potential')}>潜力内容参考</button>
      {props.traffic ? <button type="button" aria-pressed={group==='account'} className={group==='account'?'active':''} onClick={()=>setGroup('account')}>账号热门作品</button> : <button type="button" aria-pressed={group==='product'} className={group==='product'?'active':''} onClick={()=>setGroup('product')}>当前商品</button>}
      <button type="button" aria-pressed={group==='market'} className={group==='market'?'active':''} disabled={!props.product?.shop_id && !props.marketShop} onClick={()=>setGroup('market')}>市场热榜</button>
    </div>
    {group==='potential'?props.potential:<ReferenceShelf key={group} {...props} group={group}/>}
  </div>;
}

function ReferenceShelf({product,onRemix,locked,group,marketShop,accounts}: ReferenceProps & {
  group: ReferenceGroup;
}) {
  const [accountId,setAccountId]=useState('');
  const eligible=accounts.filter(a=>a.ready && a.scopes.includes('video.list'));
  const account=eligible.find(a=>a.id===accountId) || eligible[0];
  const [cursor,setCursor] = useState('');
  const [nextPage,setNextPage] = useState('');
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
    if (!cursor) setRefs(group === 'product' ? own : []);
    if(group==='account') {
      if(!account){setLoading(false);return;}
      const controller=new AbortController();
      setLoading(true);
      request<{videos?:{item_id:string;caption?:string;thumbnail_url?:string;poster_url?:string;video_views?:number;share_url?:string}[]}>(accountPath(account.id)+'/videos',{signal:controller.signal})
        .then(data=>{if(active)setRefs([...(data.videos || [])].sort((a,b)=>(b.video_views || 0)-(a.video_views || 0)).slice(0,16)
          .map(v=>({...referenceSource(v.share_url,rankingSourceUrl({video_id:v.item_id},'videos')),shareUrl:v.share_url,title:v.caption || '账号作品',image:v.poster_url || v.thumbnail_url || '',alternatives:v.thumbnail_url?[v.thumbnail_url]:[],author:accountName(account)})).filter(v=>v.url));})
        .catch(e=>{if(active)setError(errorMessage(e));}).finally(()=>{if(active)setLoading(false);});
      return ()=>{active=false;controller.abort();};
    }
    const shop=product?.shop_id || marketShop || '', date=recentRankingDate();
    if(!shop){setLoading(false);return;}
    setLoading(true);
    if (group === 'product') {
      const id = product?.tiktok_product_id;
      if (!id) {setLoading(false);return;}
      const controller = new AbortController();
      async function loadMatches() {
        let token = cursor;
        const previous = cursor ? refs : own;
        const found = new Map(previous.map(r=>[r.videoId || r.url,r]));
        const day = (n:number) => new Date(Date.now()-n*86400000).toISOString().slice(0,10);
        const params = new URLSearchParams({shop_id:shop, product_id:id!, start_date:day(30), end_date:day(1), page_size:'100'});
        const visited = new Set<string>();
        for (let i=0; i<3 && found.size<16; i++) {
          visited.add(token);
          if (token) params.set('page_token',token);
          const page = await request<VideoPage>('/api/analytics/shop-videos?' + params,{signal:controller.signal});
          for (const video of page.videos || []) {
            if (!video.products?.some(p=>p.id===id)) continue;
            const item = shopVideoReference(video,shop);
            if (!item.url || !item.videoId || found.has(item.videoId)) continue;
            found.set(item.videoId,{...item,image:product?.main_image_url || '',productImage:true});
            if (found.size === 16) break;
          }
          token = page.next_page_token || '';
          if (!token || visited.has(token)) {token='';break;}
        }
        if (!active) return;
        const cards = [...found.values()];
        setRefs(cards); setNextPage(found.size<16 ? token : '');
        const missing = cards.filter(r=>r.shopId && r.videoId && (!r.image || r.productImage));
        if (!missing.length) return;
        const media = await shopVideoMedia(shop,missing.map(r=>r.videoId!),controller.signal).catch(()=>null);
        if (!active || !media) return;
        setRefs(cards.map(r=>{
          const item = r.videoId ? media[r.videoId] : undefined;
          const url = item?.poster_url || item?.thumbnail_url;
          return url ? {...r,image:url,alternatives:item?.thumbnail_url ? [item.thumbnail_url] : [],productImage:false} : r;
        }));
      }
      void loadMatches().catch(e=>{if(active)setError(errorMessage(e));}).finally(()=>{if(active)setLoading(false);});
      return ()=>{active=false;controller.abort();};
    }
    api.analyticsBestselling(shop,'videos',date,'7D').then(async data => {
      const rows = rankingItems(data,'videos') || [];
      const ranked:StudioReference[] = rows.map(row => {
        const linked=Array.isArray(row.product_infos)?row.product_infos:[];
        const links=[row.play_url,row.video_url].filter((v):v is string=>typeof v==='string' && /^https?:\/\//.test(v));
        const source=referenceSource(links.find(url=>!isTikTokPage(url)) || links[0],rankingSourceUrl(row,'videos'));
        return {...source,videoId:source.videoId || (typeof row.video_id==='string'?row.video_id:undefined),shareUrl:typeof row.share_url==='string'?row.share_url:links.find(isTikTokPage),title:String(row.video_title || row.title || linked[0]?.product_name || rankingTitle(row)),
          prompt:typeof row.remix_prompt==='string'?row.remix_prompt:undefined,
          image:extractImageUrl({cover_url:row.cover_url || row.video_cover}),
          author:typeof row.nick_name==='string'?row.nick_name:undefined,
          productIds:linked.map(p=>String(p?.product_id || ''))};
      }).filter(r=>r.url);
      const cards=[...new Map(ranked.map(r=>[r.url,r])).values()].slice(0,16);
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
  }, [product,retry,group,cursor,marketShop,account]);
  const current = refs.find(r=>r.url===selected);
  function remix(item:StudioReference) {onRemix(item);}
  return <div className="studio-shelf">
    <header className="studio-section-head">
      <div><small>{group==='account'?'近期账号作品，按观看次数排序':group === 'product' ? '商品自带视频及近 30 天挂载该商品的店铺视频' : '授权市场近 7 天 GMV 热榜，展示前 16 条'}</small></div>
      {refs.length > 1 && <div className="studio-arrows">{([-1,1] as const).map(dir =>
        <button key={dir} aria-label={dir === 1 ? '向右浏览参考视频' : '向左浏览参考视频'} disabled={dir === 1 ? !scrollable.right : !scrollable.left}
          onClick={() => rail.current?.scrollBy({left:dir * rail.current.clientWidth * .8, behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'})}>
          {dir === 1 ? '→' : '←'}
        </button>)}</div>}
    </header>
    {group==='account' && eligible.length>0 && <div><label htmlFor="studio-reference-account">参考账号 </label><AccountPicker id="studio-reference-account" label="参考账号" value={account?.id || ''} onChange={setAccountId} options={eligible.map(businessOption)}/></div>}
    {refs.length > 0 && <div ref={rail} className="studio-references">{refs.map(r =>
      <article className="studio-reference-card" key={r.url}>
      <button type="button" className="studio-reference" title={r.title} aria-label={'预览 '+r.title} aria-haspopup="dialog" onClick={() => setSelected(r.url)}>
        <span className="studio-poster">
          {r.image && <SafeImg src={imgSrc(r.image)} fallbackSrcs={r.alternatives?.map(imgSrc)} loading="lazy" alt=""/>}
          {r.productImage && <small className="studio-art-source">关联商品图</small>}
          <i className="studio-play" aria-hidden="true"/>
          <span className="studio-overlay"><strong>{r.title}</strong>
            <small>{r.author || (r.embedded ? '带货视频榜' : '商品素材')}</small>
          </span>
        </span>
      </button>
      <button type="button" className="studio-remix-action" aria-label={'复刻 '+r.title} disabled={locked} onClick={()=>remix(r)}><MaterialIcon name="remix"/>复刻</button>
      </article>)}</div>}
    {loading && <p className="muted" role="status">{group==='product'?'正在查找同商品视频…':'正在读取市场热榜…'}</p>}
    {!refs.length && !loading && !error && <p className="studio-notice">{group==='account' ? account?'该账号暂无公开作品。':'暂无可读取作品的授权账号。' : group==='market' ? '所选市场暂无热榜视频。' : !product ? '选择商品后可浏览参考视频。' : nextPage ? '已查询的记录中暂无同商品视频。' : '该商品暂无自带视频，近 30 天也未找到挂载该商品的店铺视频。'}</p>}
    {error && <p className="studio-notice">参考视频加载失败 · {error} <button className="btn small" onClick={()=>setRetry(n=>n+1)}>重试</button></p>}
    {nextPage && !loading && !error && <button type="button" className="btn small" onClick={()=>setCursor(nextPage)}>继续查找同商品视频</button>}
    {current && <ReferencePreview key={current.url} item={current} locked={locked} onClose={()=>setSelected('')} onRemix={()=>remix(current)}/>}
  </div>;
}

export function PostMedia({ post, task=false }: { post: ContentPost; task?:boolean }) {
  const [index,setIndex] = useState(0);
  const [fresh,setFresh]=useState<ReadonlyArray<string>>([]);
  const [error,setError]=useState('');
  const storedPhoto=!!post.payload?.photo_object;
  useEffect(()=>{
    if(!storedPhoto)return;
    const controller=new AbortController();
    setFresh([]);setError('');
    (task?api.taskMaterial(post.id,controller.signal):api.material('post',post.id,controller.signal)).then(m=>{if(!controller.signal.aborted)setFresh(m.urls);}).catch(e=>{if(!controller.signal.aborted)setError(errorMessage(e));});
    return ()=>controller.abort();
  },[post.id,storedPhoto,task]);
  const photos=storedPhoto?fresh:post.payload?.image_urls || [];
  if(storedPhoto && !photos.length)return error?<ErrorBox message={error}/>:<p role="status">正在读取图片…</p>;
  const external = rankingSourceUrl({video_id:post.tiktok_video_id},'videos');
  if (post.kind === 'photo' && photos.length) return <div><SafeImg className="studio-photo" src={imgSrc(photos[Math.min(index,photos.length-1)])} alt={'图文第 '+(index+1)+' 张'} />
    {photos.length>1 && <div className="studio-page-controls"><button disabled={!index} onClick={()=>setIndex(i=>i-1)}>上一张</button>{index+1} / {photos.length}<button disabled={index+1===photos.length} onClick={()=>setIndex(i=>i+1)}>下一张</button></div>}</div>;
  if (post.kind==='video' && (post.payload?.studio || post.payload?.stored_media || post.payload?.source_url)) return <VideoPlayer post={post} />;
  if (external) return <TikTokPlayer key={external} url={external} title="已发布的带货视频"/>;
  return <p className="studio-notice">此历史记录没有可播放的素材。</p>;
}

export function MaterialHistory({ posts,tasks,product,onUse,error,onRefresh,scope,traffic }: {
  traffic:boolean;
  posts:ContentPost[];tasks:AiTask[];product:ProductDetail|null;onUse:(t:AiTask)=>void;error:string;onRefresh:()=>void;
  scope:{all:boolean;setAll:(all:boolean)=>void;more:boolean;loadMore:()=>void;reset:()=>Promise<void>};
}) {
  const {all,setAll}=scope;
  const [failure,setFailure]=useState(''),[removeError,setRemoveError]=useState('');
  const [selected,setSelected] = useState('');
  const postsHere = posts.filter(p=>p.payload?.studio && (p.payload.flow==='traffic')===traffic && (all || !product || p.payload.catalog_id===product.id || (!!p.product_id_external && p.product_id_external===product.tiktok_product_id)));
  const tasksHere = tasks.filter(t=>t.studio_input && (t.studio_input.flow==='traffic')===traffic && (all || !product || t.input_ref===product.id));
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
  function deleteAction(e:Entry){
    return <DeleteAction label="删除创作素材" confirmText={'从历史创作和素材库删除「'+(e.title || '无标题素材')+'」？已创建的运营任务将保留。'} onError={setRemoveError}
      remove={async()=>{setRemoveError('');await api.deleteWork(e.task?'ai_task':'post',e.task?.id || e.post!.id);setSelected('');setFailure('');await scope.reset();}}/>;
  }
  const reason=(e:Entry)=>e.task?.error || e.post?.error || '平台未提供具体的失败原因。';
  return <aside className="studio-history" aria-label="历史创作素材"><div className="studio-section-head"><h2>历史创作素材</h2><MaterialLink to="/assets">素材库</MaterialLink><button className="btn small" onClick={onRefresh}>刷新</button></div>
    <div className="studio-history-toolbar">{entry ? <button className="btn small" onClick={()=>setSelected('')}>返回素材列表</button>
      : traffic ? <span>流量创作素材</span> : <label>素材范围<select className="input" value={all || !product?'all':'product'} onChange={e=>setAll(e.target.value==='all')}><option value="product" disabled={!product}>当前商品</option><option value="all">全部商品</option></select></label>}</div>
    <div className="studio-history-scroll">
      <ErrorBox message={removeError || error} />
      {entry ? <article className="studio-history-detail">
        {entry.task && finishedVideo(entry.task) ? <VideoPlayer key={entry.id} post={entry.post} task={entry.task}/> : entry.post ? <PostMedia key={entry.id} post={entry.post}/> : null}
        <div className="history-detail-actions">{entry.task && <StatusBadge status={entry.status}/>}<CopyWorkLink url={sourceWorkLink(entry.post?.payload?.source_url,entry.post?.tiktok_video_id)}/>{deleteAction(entry)}</div><h3>{entry.title}</h3><p>{formatTime(entry.at)}</p>
        {entry.task && <p>视频模型 · {entry.task.model}</p>}
        {entry.post && !traffic && <p>{entry.post.payload?.shop_name} · {entry.post.anchor_title}</p>}
        <ErrorBox message={entry.post?.error || entry.task?.error || ''}/>
        {(entry.post || (entry.task && finishedVideo(entry.task))) && <MaterialActions publishLinks={false}
          source={entry.post?'post':'ai_task'} id={entry.post?.id || entry.task!.id} kind={entry.post?.kind || 'video'}/>}
        {entry.task && finishedVideo(entry.task) && (traffic?!entry.task.input_ref:!!product && entry.task.input_ref===product.id) && <button className="btn teal" onClick={()=>onUse(entry.task!)}>使用这个视频</button>}
      </article> : entries.length ? <div className="studio-history-list">{entries.map(e=><div className="history-row" key={e.id}><button type="button" className="history-open" onClick={()=>setSelected(e.id)}>
        <span className="studio-history-icon">{(e.post?.payload?.image_urls?.[0] || e.post?.cover_url) ? <SafeImg src={imgSrc(e.post.payload?.image_urls?.[0] || e.post.cover_url)} alt=""/> : (e.task?'AI':e.post?.kind==='photo'?'图':'▶')}</span>
        <span><strong>{e.title || '无标题'}</strong><small>{e.task || e.post?.payload?.mode==='ai'?'AI 视频':e.post?.kind==='photo'?'图文素材':'上传视频'} · {formatTime(e.at)}</small>{e.task && e.status!=='failed' && <StatusBadge status={e.status}/>}</span></button>
        <div className="history-row-actions">{e.task && e.status==='failed' && <button className="failure-trigger" type="button" title={reason(e)} aria-expanded={failure===e.id} onClick={()=>setFailure(failure===e.id?'':e.id)}><StatusBadge status="failed"/></button>}{deleteAction(e)}</div>
        {failure===e.id && <div className="history-reason" role="status">{reason(e)}</div>}</div>)}</div>
        : <div className="studio-material-empty"><i className="studio-empty-film" aria-hidden="true"/><strong>暂无创作素材</strong><p>生成的视频和提交运营的素材会显示在这里。</p></div>}
      {!entry && scope.more && <button className="btn small" onClick={scope.loadMore}>加载更早记录</button>}
    </div>
  </aside>;
}
