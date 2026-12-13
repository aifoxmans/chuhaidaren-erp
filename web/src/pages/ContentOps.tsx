import { CopyWorkLink, DeleteAction, sourceWorkLink } from '../WorkActions';
import { rankedAccounts, type DailyAccounts } from '../studioCasting';
import { AccountAvatar, AccountPicker, businessOption, creatorOption } from '../AccountPicker';
import { shortVideoTime } from '../videoTime';
import { ShopVideoPerformance } from '../ShopVideoPerformance';
import { MaterialIcon } from '../StudioMaterialTile';
import { AiCopyLabel } from '../AiCopyLabel';
import type { CaptionSource } from '../captionMedia';
import PublishLibraryPicker from '../PublishLibraryPicker';
import '../publishLibrary.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BusinessAccounts, accountPath, useRemote, type Registry } from '../BusinessAccounts';
import { BusinessHistory } from '../BusinessHistory';
import { BusinessContent } from '../BusinessContent';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api, extractImageUrl, formatTime, imgSrc } from '../api';
import type { ContentPost, Creator, PublishMaterial } from '../api';
import { ErrorBox, Loading, SafeImg, StatusBadge } from '../components';
import { ContentPhonePreview } from '../PhonePreview';
import { PostMedia, errorMessage } from '../StudioMedia';
import { useDialog, useLatestRequest } from '../hooks';


type Tab = 'publish' | 'perf' | 'comments' | 'accounts';
type FlowType = 'shoppable' | 'traffic';

/** Local (browser) calendar day of an ISO timestamp, YYYY-MM-DD. */
function localDay(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function creatorName(c?: Creator | null): string {
  if (!c) return '';
  return c.nickname || c.username || '未命名达人';
}

interface ShopProduct extends Record<string, unknown> {
  id?: string;
  product_id?: string;
  title?: string;
  name?: string;
}
const spId = (p: ShopProduct) => String(p.product_id ?? p.id ?? '');
const spTitle = (p: ShopProduct) => p.title ?? p.name ?? spId(p);

function ProductThumb({product,enlarge}:{product:ShopProduct;enlarge:(p:ShopProduct)=>void}) {
  const url = extractImageUrl(product);
  return url ? <button type="button" className="co-product-thumb" aria-label={'放大商品图片 · ' + spTitle(product)} onClick={() => enlarge(product)}>
    <SafeImg src={imgSrc(url)} alt="" loading="lazy"/></button> : <span className="co-product-thumb" aria-label="暂无商品图">无图</span>;
}

function ProductName({product}:{product:ShopProduct}) {
  return <span className="co-product-copy"><strong title={spTitle(product)}>{spTitle(product)}</strong>
    {spTitle(product) !== spId(product) && <small>{spId(product)}</small>}</span>;
}

const STATUS_OPTIONS: [string, string][] = [
  ['pending_publish', '待发布'],
  ['', '全部状态'],
  ['posting', '发布中'],
  ['processing', '处理中'],
  ['success', '成功'],
  ['failed', '失败'],
  ['draft', '草稿'],
];

export default function ContentOps() {
  const navigate = useNavigate();
  const {search,state} = useLocation();
  const params = new URLSearchParams(search);
  const source = params.get('source') || '';
  const id = params.get('material') || '';
  const [selection,setSelection] = useState<{key:string;value:PublishMaterial}>();
  const key=source+'/'+id;
  const material=selection?.key===key ? selection.value : undefined;
  const [materialError,setMaterialError] = useState('');
  const [attempt,setAttempt] = useState(0);
  useEffect(()=>{
    const controller = new AbortController();
    setMaterialError('');
    if(id && !source)setMaterialError('素材来源缺失，请返回素材库重新选择');
    if(source && id) void (async()=>{
      const info=await api.materialSelection(source,id,controller.signal);
      if(controller.signal.aborted)return;
      setSelection({key,value:{...info,urls:[],expires_at:null}});
      const original=await api.material(source,id,controller.signal);
      if(!controller.signal.aborted)setSelection({key,value:{...original,...info}});
    })().catch(e=>{if(!controller.signal.aborted)setMaterialError(errorMessage(e));});
    return ()=>controller.abort();
  },[source,id,key,attempt]);
  const [tab, setTab] = useState<Tab>(()=>location.hash==='#accounts'?'accounts':'publish');
  useEffect(()=>{ const sync=()=>{if(location.hash==='#accounts')setTab('accounts');}; window.addEventListener('hashchange',sync);return ()=>window.removeEventListener('hashchange',sync); },[]);
  useEffect(() => { setError(''); }, [tab]);
  useEffect(()=>{if(tab!=='accounts' && location.hash==='#accounts') history.replaceState(null,'',location.pathname+location.search);},[tab]);
  const [creators, setCreators] = useState<Creator[]>([]);
  const [posts, setPosts] = useState<ContentPost[]>([]);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');

  const loadPosts = useCallback(async () => {
    try { setPosts(await api.contentPosts()); }
    catch (err) { setError(err instanceof Error ? err.message : '刷新任务失败，请重试'); }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const [c] = await Promise.all([api.creators(), loadPosts()]);
        setCreators(c);
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载失败');
      } finally {
        setLoading(false);
      }
    })();
  }, [loadPosts]);

  const creatorById = useMemo(() => {
    const m = new Map<string, Creator>();
    for (const c of creators) m.set(c.id, c);
    return m;
  }, [creators]);

  if (loading) return <Loading />;

  return (
    <div>
      <div className="co-head">
        <div className="seg-ctrl co-tabs">
          <button className={tab === 'publish' ? 'active' : ''} onClick={() => setTab('publish')}>内容发布</button>
          <button className={tab === 'perf' ? 'active' : ''} onClick={() => setTab('perf')}>内容表现</button>
          <button className={tab === 'comments' ? 'active' : ''} onClick={() => setTab('comments')}>评论互动</button>
          <button className={tab === 'accounts' ? 'active' : ''} onClick={() => setTab('accounts')}>账号管理</button>
        </div>
        <div className="co-head-actions">
          <button className="btn" onClick={() => setTab('accounts')}>＋ 添加账号</button>
          <button className="btn teal" onClick={() => navigate('/content')}>＋ 新建创作</button>
        </div>
      </div>
      <ErrorBox message={error} />
      {success && <div className="alert success">{success}</div>}

      {tab === 'publish' && id && !material && (materialError ? <div className="card"><ErrorBox message={materialError}/><button className="btn" onClick={()=>setAttempt(v=>v+1)}>重试</button> <Link to="/assets">返回素材库</Link> · <Link to={params.get('flow')==='traffic'?'/content-ops?flow=traffic':'/content-ops'}>使用其他原片</Link></div> : <Loading/>)}
      {tab === 'publish' && (!id || material?.id===id) && (
        <PublishTab key={search} material={material} thumbnail={state?.workId===key ? state.thumbnail : undefined}
          materialError={materialError} retryMaterial={()=>setAttempt(v=>v+1)}
          creators={creators}
          posts={posts}
          creatorById={creatorById}
          reload={loadPosts}
          setError={setError}
          setSuccess={setSuccess}
          busy={busy}
          setBusy={setBusy}
          goAccounts={() => setTab('accounts')}
        />
      )}
      {tab === 'perf' && <ShopVideoPerformance posts={posts.filter(p=>p.kind==='video' && p.payload?.flow!=='traffic')} />}
      {tab === 'comments' && (
        <BusinessContent mode="comments"/>
      )}
      {tab === 'accounts' && (
        <><BusinessAccounts/><AccountsTab
          creators={creators}
          onPublish={(cid) => {
            setTab('publish');
            sessionStorage.setItem('co_preset_creator', cid);
          }}
        /></>
      )}
    </div>
  );
}

/* ---------------- 内容发布 ---------------- */

function PublishTab(props: {
  material?: PublishMaterial;
  thumbnail?: string;
  materialError: string;
  retryMaterial: () => void;
  creators: Creator[];
  posts: ContentPost[];
  creatorById: Map<string, Creator>;
  reload: () => Promise<void>;
  setError: (s: string) => void;
  setSuccess: (s: string) => void;
  busy: string;
  setBusy: React.Dispatch<React.SetStateAction<string>>;
  goAccounts: () => void;
}) {
  const { creators, posts, creatorById, reload, setError, setSuccess, busy, setBusy } = props;
  const { material } = props;
  const params = new URLSearchParams(location.search);
  const [flow, setFlow] = useState<FlowType>(() => params.get('kind') === 'photo' || params.get('flow') === 'traffic' || material?.kind==='photo' ? 'traffic' : 'shoppable');
  const navigate=useNavigate();
  const shop=flow==='shoppable';
  const photo=material?.kind==='photo';
  const published=useRemote<Registry>('/api/business/accounts');
  const accounts=(published.data?.accounts || []).filter(a=>a.ready && a.scopes.includes('video.publish'));
  const daily=useRemote<DailyAccounts>('/api/studio/accounts',posts.length);
  const businessChoices=rankedAccounts(accounts.map(businessOption),daily.data), creatorChoices=rankedAccounts(creators.map(creatorOption),daily.data);
  const taskAccounts=new Map(published.data?.accounts?.map(a=>[a.id,businessOption(a)]));
  const [business,setBusiness]=useState<string|null>(null);
  const businessId=business ?? businessChoices[0]?.id ?? '';
  const policy=useRemote<{privacy_level_options?:string[];comment_disabled?:boolean}>(!shop && businessId?accountPath(businessId)+'/privacy':'');
  const [photoTitle,setPhotoTitle]=useState(''),[level,setLevel]=useState('');
  const [allow,setAllow]=useState(true),[aiOverride,setAi]=useState<boolean>(),[brand,setBrand]=useState(false),[branded,setBranded]=useState(false);
  const ai=aiOverride ?? !!material?.ai_generated;
  const [sent,setSent]=useState(false);
  const retry=useRef({signature:'',id:''});
  const [creatorId, setCreatorId] = useState('');
  const [selectedProduct, setSelectedProduct] = useState<ShopProduct | null>(
    () => material?.product ?? (material?.product_id ? {id:material.product_id} : null)
  );
  const pickerButton = useRef<HTMLButtonElement>(null);
  const [manualId, setManualId] = useState('');
  const [zoom, setZoom] = useState<ShopProduct | null>(null);
  const zoomRef = useDialog(!!zoom, () => setZoom(null));
  const productId = selectedProduct ? spId(selectedProduct) : '';
  const productName = selectedProduct?.title || selectedProduct?.name || '';
  useEffect(() => {
    if (!productId || productName || productId===material?.product_id) return;
    let current = true;
    api.productsOfficial({ q: productId, page_size: 10 }).then(({items}) => {
      const item = items.find(p => p.tiktok_product_id === productId);
      if (current && item) setSelectedProduct({ id: productId, title: item.title, main_image_url: item.main_image_url });
    }).catch(() => {});
    return () => { current = false; };
  }, [productId, productName, material?.product_id]);
  const [anchorTitle, setAnchorTitle] = useState(material?.anchor || '');
  const [title, setTitle] = useState(material?.caption || '');
  const [precheck, setPrecheck] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [shopProducts, setShopProducts] = useState<ShopProduct[]>([]);
  const [productCursor, setProductCursor] = useState('');
  const copyContext = {商品:productName,商品锚点:anchorTitle,视频标题:title,素材文案:material?.caption};
  const captionSource: CaptionSource = {kind:photo?'photo':'video',urls:material?.urls || []};
  // task list state
  const [view, setView] = useState<'list' | 'calendar'>('list');
  const [acctScope, setAcctScope] = useState<'all' | 'current'>('all');
  const [statusFilter, setStatusFilter] = useState('');
  const [assignees,setAssignees] = useState<Record<string,string>>({});
  useEffect(()=>{ if(location.hash==='#tasks')document.getElementById('tasks')?.scrollIntoView(); },[]);
  const checking = posts.some(p=>p.status==='processing' || p.status==='posting' || (p.status==='pending_publish' && p.precheck_status==='checking'));
  useEffect(()=>{if(!checking)return;const timer=setInterval(()=>void reload(),15000);return ()=>clearInterval(timer);},[checking,reload]);
  async function operate(p:ContentPost,action:'precheck'|'publish') {
    const traffic=p.payload?.flow==='traffic';
    if(action==='publish' && !window.confirm(traffic?'确认将流量作品发布到所选 TikTok 账号？':'确认将这条带货视频发布到所选达人账号？'))return;
    setBusy(p.id);setError('');setSuccess('');
    try {
      await api.studioAction(p.id,action,traffic?undefined:p.creator_id || assignees[p.id],traffic?(assignees[p.id] ?? p.payload?.business_account_id) || undefined:undefined);
      setSuccess(action==='publish'?'作品已提交平台处理。':'已更新平台预检状态。');
    }catch(e){setError(errorMessage(e));}finally{await reload();setBusy('');}
  }
  const [search, setSearch] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [previewPost, setPreviewPost] = useState<ContentPost | null>(null);
  const [pickerError, setPickerError] = useState('');
  const pickerRef = useDialog(pickerOpen, () => setPickerOpen(false));
  const previewRef = useDialog(!!previewPost, () => setPreviewPost(null));
  const beginProducts = useLatestRequest();

  useEffect(() => {
    beginProducts();
    setShopProducts([]);
    setProductCursor('');
    setManualId('');
    setZoom(null);
    setPickerError('');
    return () => setBusy(previous => previous === 'products' ? '' : previous);
  }, [creatorId, beginProducts, setBusy]);

  useEffect(() => {
    const preset = sessionStorage.getItem('co_preset_creator');
    if (preset) {
      setCreatorId(preset);
      sessionStorage.removeItem('co_preset_creator');
    } else if ((daily.data || daily.error) && creatorChoices.length > 0) {
      setCreatorId((p) => p || creatorChoices[0].id);
    }
  }, [creators,daily.data,daily.error]);

  async function loadShopProducts(cursor = '') {
    if (!creatorId) return;
    const isCurrent = beginProducts();
    if (!cursor) {
      setShopProducts([]);
      setProductCursor('');
    }
    setBusy('products');
    setPickerError('');
    try {
      const data = await api.creatorShopProducts(creatorId, '', cursor);
      const list =
        (data as { products?: ShopProduct[] })?.products ??
        (data as { list?: ShopProduct[] })?.list ??
        (Array.isArray(data) ? (data as ShopProduct[]) : []);
      if (!isCurrent()) return;
      setShopProducts(previous => {
        const byId = new Map(previous.map(product => [spId(product), product]));
        for (const product of list) byId.set(spId(product), product);
        return Array.from(byId.values());
      });
      const next = (data as { next_page_token?: string })?.next_page_token;
      setProductCursor(next && next !== cursor ? next : '');
    } catch (err) {
      if (isCurrent()) setPickerError(err instanceof Error ? err.message : '拉取绑定店铺商品失败');
    } finally {
      if (isCurrent()) setBusy('');
    }
  }

  const visibility=policy.data?.privacy_level_options || [];
  const privacy=visibility.includes(level)?level:visibility[0] || '';
  const ready=!!material?.urls.length && !!title.trim() && (!shop || (!!productId && !!anchorTitle.trim()));
  const canDirect=ready && (shop?!!creatorId && !precheck:!!businessId && (photo?!!privacy:visibility.includes('PUBLIC_TO_EVERYONE')));
  async function submitPlan(intent:'queue'|'publish') {
    if(!ready || !material || busy || sent || (intent==='publish' && !canDirect))return;
    if(intent==='publish' && !window.confirm(shop?'确认向所选达人账号发布这条带货视频？':'确认向所选 TikTok 账号发布这条流量作品？'))return;
    const body={source:params.get('source'),material_id:material.id,intent,flow,caption:title.trim(),
      creator_id:shop?creatorId || null:null,business_account_id:shop?null:businessId || null,
      product_id:shop?productId:'',anchor:shop?anchorTitle.trim():'',precheck:shop && precheck,
      options:shop?{}:{title:photo?photoTitle:'',privacy_level:photo?privacy:'PUBLIC_TO_EVERYONE',brand,branded,ai,allow_comment:allow}};
    const signature=JSON.stringify(body);
    if(signature!==retry.current.signature)retry.current={signature,id:crypto.randomUUID()};
    setBusy(intent);setError('');setSuccess('');
    try {
      const r=await api.post<{status:string;warning?:string}>('/api/content/plans',{...body,request_id:retry.current.id});
      setSent(true);
      setSuccess(r.warning?'任务已保存。'+r.warning:intent==='queue'?'作品已预发到运营任务。':r.status==='pending_publish'?'任务已保存，请到任务列表继续处理。':'已提交发布，可在运营任务查看状态。');
      await reload();
    }catch(e){setError(errorMessage(e));}finally{setBusy('');}
  }

  async function refreshStatus(id: string) {
    setBusy(`status:${id}`);
    try {
      await api.refreshContentPostStatus(id);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : '刷新状态失败');
    } finally {
      setBusy('');
    }
  }

  const visible = useMemo(() => {
    return posts.filter((p) => {
      if(p.kind==='photo' && p.payload?.flow!=='traffic')return false;
      if (acctScope==='current' && (shop ? p.creator_id!==creatorId : p.payload?.business_account_id!==businessId)) return false;
      if (statusFilter && p.status !== statusFilter) return false;
      if (dateFilter && localDay(p.created_at) !== dateFilter) return false;
      if (search && ![p.product_id_external,p.caption,p.linked_product?.title,p.payload?.product_title,p.anchor_title].some(v=>v?.toLowerCase().includes(search.trim().toLowerCase()))) return false;
      return true;
    });
  }, [posts, acctScope, creatorId, statusFilter, dateFilter, search,shop,businessId]);

  return (
    <div className="co-publish-grid">
      <div className="card co-form library-publish-form">
        <PublishLibraryPicker material={material} thumbnail={props.thumbnail} disabled={!!busy} onPick={(w,thumbnail)=>{
          const next=new URLSearchParams({source:w.source,material:w.id,flow:w.kind==='photo'?'traffic':flow});
          navigate('/content-ops?'+next,{state:{workId:w.source+'/'+w.id,thumbnail}});setSent(false);retry.current={signature:'',id:''};
        }}/>
        {material && !material.urls.length && (props.materialError
          ? <div className="library-origin-status" role="alert">{props.materialError} <button type="button" className="btn small" onClick={props.retryMaterial}>重试读取原片</button></div>
          : <small className="library-origin-status" role="status">正在准备发布原片…</small>)}
        <label className="publish-flow-check"><input type="checkbox" checked={shop} disabled={photo || !!busy}
          onChange={e=>{setFlow(e.target.checked?'shoppable':'traffic');setError('');}}/>
          <span><strong>带货作品</strong><small>{photo?'图文使用自然流量发布':shop?'关联商品并使用达人账号':'自然流量 · 使用 TikTok 运营账号'}</small></span></label>
        {shop ? <>
            <div className="co-field">
              <label>选择账号</label>
              <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>
                管理授权账号{' '}
                <a href="#" onClick={(e) => { e.preventDefault(); props.goAccounts(); }}>去账号管理</a>
              </div>
              <AccountPicker label="发布账号" value={creatorId} options={creatorChoices} onChange={id=>{
                if(id===creatorId)return;
                setCreatorId(id);setSelectedProduct(null);setAnchorTitle('');
              }} disabled={!!busy}/>
            </div>

            <div className="co-field">
              <label className="req">选择商品</label>
              <div className={selectedProduct ? "co-picked-product has-product" : "co-picked-product"}>
                {selectedProduct && <ProductThumb product={selectedProduct} enlarge={setZoom}/>}
                <button ref={pickerButton} type="button" className="co-picker-btn" disabled={!creatorId || !!busy}
                  onClick={() => { setManualId(productId); setPickerOpen(true); void loadShopProducts(); }}>
                  {selectedProduct ? <ProductName product={selectedProduct}/> : '＋ 选择商品'}
                </button>
                {selectedProduct && <button type="button" className="co-remove-product" title="移除已选商品" aria-label="移除已选商品"
                  disabled={!!busy} onClick={() => { setSelectedProduct(null); pickerButton.current?.focus(); }}>
                  <MaterialIcon name="remove"/>
                </button>}
              </div>
            </div>

            <div className="co-field">
              <AiCopyLabel id="post-anchor" label="商品标题（锚点，≤30 字）" required scope={creatorId+productId} value={anchorTitle} onApply={setAnchorTitle} context={copyContext} limit={30} disabled={!!busy}/>
              <div className="co-count-wrap">
                <input id="post-anchor" className="input" value={anchorTitle} maxLength={30} onChange={(e) => setAnchorTitle(e.target.value)} placeholder="请输入商品标题" style={{ width: '100%' }} />
                <span className="co-count">{anchorTitle.length} / 30</span>
              </div>
            </div>

          </> : <>
            <div className="co-field ops-account-field"><label htmlFor="ops-account">TikTok 运营账号</label><AccountPicker id="ops-account" label="TikTok 运营账号" value={businessId} options={businessChoices} onChange={id=>{setBusiness(id);setLevel('');}} empty="由运营分配"/></div>
            <ErrorBox message={published.error || policy.error || ''}/>
            {photo && <div className="co-field"><AiCopyLabel id="ops-photo-title" label="图文标题" value={photoTitle} onApply={setPhotoTitle} limit={90} context={{作品文案:title}}/>
              <input id="ops-photo-title" className="input" maxLength={90} value={photoTitle} onChange={e=>setPhotoTitle(e.target.value)}/>
              <label className="ops-privacy-field">可见范围<select className="input" value={privacy} onChange={e=>setLevel(e.target.value)}>{!visibility.length && <option value="">由运营确认</option>}{visibility.map(v=><option key={v} value={v}>{{PUBLIC_TO_EVERYONE:'所有人',SELF_ONLY:'仅自己',FOLLOWER_OF_CREATOR:'关注者',MUTUAL_FOLLOW_FRIENDS:'互关好友'}[v] || v}</option>)}</select></label></div>}
            <div className="biz-checks"><label><input type="checkbox" checked={allow && policy.data?.comment_disabled!==true} disabled={policy.data?.comment_disabled===true} onChange={e=>setAllow(e.target.checked)}/>允许评论</label>
              <label><input type="checkbox" checked={ai} onChange={e=>setAi(e.target.checked)}/>含 AI 生成内容</label>
              <label><input type="checkbox" checked={brand} onChange={e=>setBrand(e.target.checked)}/>推广自有品牌</label><label><input type="checkbox" checked={branded} onChange={e=>setBranded(e.target.checked)}/>品牌合作</label></div>
          </>}
          <div className="co-field"><AiCopyLabel id="post-caption" label="作品文案" scope={material?.id} value={title} onApply={setTitle} context={shop?copyContext:{图文标题:photoTitle,素材文案:material?.caption}} limit={photo?4000:2200} disabled={!!busy} captionSource={captionSource}/>
            <textarea id="post-caption" className="input" rows={3} maxLength={photo?4000:2200} value={title} onChange={e=>setTitle(e.target.value)}/></div>
          {shop && <label><input type="checkbox" checked={precheck} onChange={e=>setPrecheck(e.target.checked)}/> 预发后进行带货视频预检</label>}
          {shop && precheck && <small>预检通过后，可在运营任务中确认发布。</small>}
          <div className="library-form-actions"><button className="btn teal" disabled={!!busy || sent || !ready} onClick={()=>void submitPlan('queue')}>预发到运营任务</button>
            <button className="btn" disabled={!!busy || sent || !canDirect} onClick={()=>void submitPlan('publish')}>直接发布</button></div>
      </div>
      {/* right: task list */}
      <div className="card">
        <div className="co-card-head">
          <h3 id="tasks" style={{ margin: 0, scrollMarginTop: 80 }}>运营任务</h3>
          <div className="seg-ctrl small">
            <button className={view === 'list' ? 'active' : ''} onClick={() => setView('list')}>列表</button>
            <button className={view === 'calendar' ? 'active' : ''} onClick={() => setView('calendar')}>日历</button>
          </div>
        </div>
        <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div className="seg-ctrl small">
            <button className={acctScope === 'all' ? 'active' : ''} onClick={() => setAcctScope('all')}>全部账号</button>
            <button className={acctScope === 'current' ? 'active' : ''} onClick={() => setAcctScope('current')}>当前账号</button>
          </div>
          <select className="input" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            {STATUS_OPTIONS.map(([v, l]) => (
              <option key={v} value={v}>{l}</option>
            ))}
          </select>
          <input className="input" placeholder="搜索文案、商品名称或 ID" value={search} onChange={(e) => setSearch(e.target.value)} style={{ minWidth: 160 }} />
          <span className="spacer" />
          <button className="btn" aria-label="刷新运营任务" onClick={() => void reload()}>⟳</button>
        </div>
        {dateFilter && (
          <div className="muted" style={{ marginBottom: 8 }}>
            仅看 {dateFilter} 的任务{' '}
            <a href="#" onClick={(e) => { e.preventDefault(); setDateFilter(''); }}>清除</a>
          </div>
        )}

        {view === 'calendar' ? (
          <TaskCalendar posts={visible} onPickDay={(d) => { setDateFilter(d); setView('list'); }} />
        ) : visible.length === 0 ? (
          <div className="co-empty">
            <div className="co-empty-title">暂无匹配的运营任务</div>
          </div>
        ) : (
          <div className="task-table-wrap">
            <table className="task-table">
              <thead><tr><th>作品与商品</th><th>发布账号</th><th>任务状态</th><th>操作</th></tr></thead>
              <tbody>
                {visible.map(p => {
                  const traffic=p.payload?.flow==='traffic';
                  const account=traffic?taskAccounts.get(p.payload?.business_account_id || ''):creatorChoices.find(a=>a.id===p.creator_id);
                  const assign=traffic?p.status==='pending_publish':!p.creator_id && p.payload?.studio;
                  const product=p.linked_product, productName=product?.title || p.payload?.product_title || p.anchor_title || p.product_id_external;
                  const title=p.caption || p.anchor_title || '无标题作品';
                  const created=shortVideoTime(p.created_at);
                  const precheck=({pending:'待预检',checking:'预检中',passed:'预检通过',rejected:'预检未通过',precheck_error:'预检出错'} as Record<string,string>)[p.precheck_status || ''] || p.precheck_status;
                  return <tr key={p.id}>
                    <td><div className="task-work">
                      <button type="button" className="task-preview" aria-label={'手机预览 · '+title} onClick={()=>setPreviewPost(p)}>
                        {p.cover_url ? <SafeImg src={imgSrc(p.cover_url)} alt=""/> : <MaterialIcon name={p.kind==='photo'?'gallery':'film'}/>}</button>
                      <div className="task-copy"><div className="task-meta"><span>{traffic?'自然流量':'带货视频'}</span>{created && <time dateTime={created.iso} title={created.full}>{created.label}</time>}</div>
                        <button type="button" className="task-title" title={title} onClick={()=>setPreviewPost(p)}>{title}</button>
                        {!traffic && productName && <div className="task-product"><MaterialIcon name="link"/>
                          {product ? <Link title={productName} to={'/products/'+product.id}>{productName}</Link> :
                            /^\d+$/.test(p.product_id_external)?<a title={productName} href={'https://shop.tiktok.com/view/product/'+p.product_id_external} target="_blank" rel="noreferrer">{productName} ↗</a>:<span>{productName}</span>}</div>}
                      </div></div></td>
                    <td>{assign ? <AccountPicker label={traffic?'分配 TikTok 运营账号':'分配发布账号'} value={assignees[p.id] ?? account?.id ?? ''} empty="选择账号"
                      options={traffic?businessChoices:creatorChoices} disabled={!!busy} onChange={id=>setAssignees(s=>({...s,[p.id]:id}))}/> :
                      account?<span className="task-account" title={account.name}><AccountAvatar account={account}/><span className="acct-name">{account.name}</span></span>:<small>待分配</small>}</td>
                    <td><StatusBadge status={p.status}/>{precheck && <small className="task-substatus">{precheck}</small>}
                      {p.error && <details className="task-error"><summary>查看原因</summary><p>{p.error}</p></details>}</td>
                    <td><div className="task-actions">
                      {p.payload?.studio && p.status==='pending_publish' && <>
                        {p.payload.precheck && p.precheck_status!=='passed' ? <button className="btn small" disabled={!!busy || !(assignees[p.id] ?? (traffic?p.payload?.business_account_id:p.creator_id)) || p.precheck_status==='rejected'} onClick={()=>void operate(p,'precheck')}>
                          {p.precheck_status==='checking'?'查询预检':'发起预检'}</button> : <button className="btn small teal" disabled={!!busy || !(assignees[p.id] ?? (traffic?p.payload?.business_account_id:p.creator_id))} onClick={()=>void operate(p,'publish')}>确认发布</button>}
                      </>}
                      {p.tiktok_video_id && (
                        <button className="btn small" disabled={busy !== ''} onClick={() => void refreshStatus(p.id)}>
                          {busy === `status:${p.id}` ? '刷新中…' : '刷新状态'}
                        </button>
                      )}
                      {!p.tiktok_video_id && !(p.payload?.studio && p.status==='pending_publish') && <button className="btn small" onClick={()=>setPreviewPost(p)}>预览</button>}
                      <DeleteAction label="删除运营任务" confirmText={'删除运营任务「'+title+'」？创作素材和已提交到平台的作品将保留。'} disabled={!!busy} onError={setError}
                        remove={async()=>{setBusy(p.id);setError('');try{await api.deleteTask(p.id);await reload();setSuccess('运营任务已删除。');}finally{setBusy('');}}}/>
                    </div></td>
                  </tr>;
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {!shop && businessId && <div className="card"><BusinessHistory key={businessId} account={businessId}/></div>}
      {/* product picker drawer */}
      {pickerOpen && (
        <>
          <div className="sc-drawer-mask" onClick={() => setPickerOpen(false)} />
          <div ref={pickerRef} aria-label="选择商品" className="sc-drawer" style={{ width: 480 }}>
            <div className="sc-drawer-head">
              <span>选择商品</span>
              <button className="btn" aria-label="关闭商品选择" onClick={() => setPickerOpen(false)}>×</button>
            </div>
            <div className="sc-drawer-body">
              <ErrorBox message={pickerError} />
              <div className="toolbar" style={{ gap: 8 }}>
                <input
                  className="input"
                  placeholder="手动填商品 ID"
                  value={manualId}
                  onChange={(e) => setManualId(e.target.value)}
                  style={{ flex: 1 }}
                />
                <button className="btn teal" disabled={!manualId.trim()} onClick={() => { const id = manualId.trim(); setSelectedProduct(shopProducts.find(p => spId(p) === id) || (id === productId ? selectedProduct : { id })); setPickerOpen(false); }}>确定</button>
              </div>
              <p className="muted">以下为该账号绑定店铺的商品（来自平台接口），点选即填入：</p>
              {busy === 'products' && <div className="muted">拉取中…</div>}
              {shopProducts.length === 0 && !productCursor && !pickerError && busy !== 'products' && <div className="empty">该账号暂无可绑定的店铺商品，可手动填商品 ID</div>}
              {shopProducts.map((p) => (
                <div key={spId(p)} className="co-product-option">
                  <ProductThumb product={p} enlarge={setZoom}/>
                  <button type="button" className="co-pick-row" onClick={() => { setSelectedProduct(p); setPickerOpen(false); }}>
                    <ProductName product={p}/>
                  </button>
                </div>
              ))}
              {(productCursor || pickerError) && <button className="btn small" disabled={!!busy}
                onClick={() => void loadShopProducts(productCursor)}>{pickerError ? '重新加载' : '加载更多商品'}</button>}
            </div>
          </div>
        </>
      )}

      {zoom && <><div className="modal-mask" onClick={() => setZoom(null)}/>
        <div ref={zoomRef} className="modal product-preview-modal" aria-label="商品图片预览">
          <header className="workspace-section-heading"><h2>商品图片</h2><button className="btn" onClick={() => setZoom(null)}>关闭</button></header>
          <SafeImg className="product-zoom" src={imgSrc(extractImageUrl(zoom))} alt={spTitle(zoom)}/>
          <p className="co-zoom-title">{spTitle(zoom)}</p>
        </div></>}
      {/* phone preview drawer */}
      {previewPost && (
        <>
          <div className="sc-drawer-mask" onClick={() => setPreviewPost(null)} />
          <div ref={previewRef} aria-label="内容手机预览" className="sc-drawer" style={{ width: 400 }}>
            <div className="sc-drawer-head">
              <span>手机端展示效果</span><CopyWorkLink url={sourceWorkLink(previewPost.payload?.source_url,previewPost.tiktok_video_id)}/>
              <button className="btn" onClick={() => setPreviewPost(null)}>×</button>
            </div>
            <div className="sc-drawer-body">
              {previewPost.payload?.studio ? <><PostMedia key={previewPost.id} post={previewPost} task/><h3>{previewPost.caption}</h3><p>{previewPost.payload.flow==='traffic'?'自然流量作品':[previewPost.payload.shop_name,previewPost.anchor_title].filter(Boolean).join(' · ')}</p></> : <ContentPhonePreview
                coverUrl={previewPost.cover_url ?? undefined}
                caption={previewPost.caption || previewPost.anchor_title || ''}
                authorName={creatorName(creatorById.get(previewPost.creator_id || ''))}
                authorAvatar={creatorById.get(previewPost.creator_id || '')?.avatar_url}
                product={previewPost.anchor_title ? { title: previewPost.anchor_title } : undefined}
              />}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function TaskCalendar(props: { posts: ContentPost[]; onPickDay: (d: string) => void }) {
  const [cursor, setCursor] = useState(() => {
    const n = new Date();
    return new Date(n.getFullYear(), n.getMonth(), 1);
  });
  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const firstDow = (new Date(year, month, 1).getDay() + 6) % 7; // Monday start
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const byDay = useMemo(() => {
    const m = new Map<string, ContentPost[]>();
    for (const p of props.posts) {
      const d = localDay(p.created_at);
      const arr = m.get(d) ?? [];
      arr.push(p);
      m.set(d, arr);
    }
    return m;
  }, [props.posts]);
  const cells: (string | null)[] = [
    ...Array.from({ length: firstDow }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => {
      const d = new Date(year, month, i + 1);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }),
  ];
  return (
    <div>
      <div className="toolbar" style={{ gap: 8 }}>
        <button className="btn small" onClick={() => setCursor(new Date(year, month - 1, 1))}>‹ 上月</button>
        <strong>{year} 年 {month + 1} 月</strong>
        <button className="btn small" onClick={() => setCursor(new Date(year, month + 1, 1))}>下月 ›</button>
        <span className="muted">点某天查看当天任务</span>
      </div>
      <div className="cal-grid">
        {['一', '二', '三', '四', '五', '六', '日'].map((d) => (
          <div key={d} className="cal-dow">周{d}</div>
        ))}
        {cells.map((d, i) => (
          <div key={i} className={`cal-cell${d ? '' : ' blank'}`} onClick={() => d && props.onPickDay(d)}>
            {d && (
              <>
                <div className="cal-daynum">{Number(d.slice(8))}</div>
                {(byDay.get(d) ?? []).slice(0, 2).map((p) => (
                  <div key={p.id} className="cal-chip">{p.caption || p.anchor_title || p.product_id_external}</div>
                ))}
                {(byDay.get(d) ?? []).length > 2 && <div className="cal-more">+{(byDay.get(d) ?? []).length - 2} 条</div>}
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------------- 内容表现 ---------------- */

/* ---------------- 评论互动 ---------------- */

/* ---------------- 账号管理 ---------------- */

function AccountsTab(props: { creators: Creator[]; onPublish: (creatorId: string) => void }) {
  const navigate = useNavigate();
  const { creators, onPublish } = props;
  return (
    <div className="card">
      <div className="co-card-head">
        <h3 style={{ margin: 0 }}>已授权账号（达人授权）</h3>
        <button className="btn teal" onClick={() => navigate('/creators')}>＋ 添加账号（去授权）</button>
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        TikTok Shop 达人账号用于挂商品锚点的带货内容发布。
      </p>
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>账号</th>
              <th>Open ID</th>
              <th>地区</th>
              <th>状态</th>
              <th>授权时间</th>
              <th>令牌到期</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {creators.length === 0 && (
              <tr>
                <td colSpan={7}><div className="empty">暂无已授权账号，点右上角「添加账号」去授权</div></td>
              </tr>
            )}
            {creators.map((c) => (
              <tr key={c.id}>
                <td>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <SafeImg src={c.avatar_url || undefined} style={{ width: 32, height: 32, borderRadius: '50%', objectFit: 'cover' }} />
                    <div>
                      <div>{creatorName(c)}</div>
                      <div className="muted">{c.username}</div>
                    </div>
                  </div>
                </td>
                <td className="mono muted">{c.creator_open_id}</td>
                <td>{c.selection_region}</td>
                <td><StatusBadge status={c.status} /></td>
                <td>{c.authorized_at ? formatTime(c.authorized_at) : ''}</td>
                <td>{c.token_expires_at ? formatTime(c.token_expires_at) : ''}</td>
                <td>
                  <button className="btn small" onClick={() => onPublish(c.id)}>去发布</button>{' '}
                  <button className="btn small" onClick={() => navigate('/creators')}>管理</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
