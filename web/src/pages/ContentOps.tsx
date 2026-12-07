import { AiCopyLabel } from '../AiCopyLabel';
import { useCaptionAssist } from '../CaptionAssist';
import { materialInfo } from '../MaterialActions';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BusinessAccounts, useRemote } from '../BusinessAccounts';
import { BusinessContent } from '../BusinessContent';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api, extractImageUrl, formatTime, imgSrc } from '../api';
import type { ContentPost, Creator, Shop, PublishMaterial } from '../api';
import { ErrorBox, GenericData, Loading, SafeImg, StatusBadge } from '../components';
import { ContentPhonePreview } from '../PhonePreview';
import { PostMedia, errorMessage } from '../StudioMedia';
import { useDialog, useLatestRequest } from '../hooks';
import { csvText, dateRangeError, isHttpUrl, localDate } from '../validation';

type Tab = 'publish' | 'perf' | 'comments' | 'accounts';
type FlowType = 'shoppable' | 'traffic';

function isoDaysAgo(n: number): string {
  return localDate(new Date(Date.now() - n * 86400000));
}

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

/** Mirror GenericData's heuristic: first array of objects within depth 2. */
function extractRows(data: unknown): Record<string, unknown>[] {
  const isRowArray = (v: unknown): v is Record<string, unknown>[] =>
    Array.isArray(v) && v.length > 0 && typeof v[0] === 'object' && v[0] !== null;
  if (isRowArray(data)) return data;
  if (data && typeof data === 'object') {
    for (const v of Object.values(data as Record<string, unknown>)) {
      if (isRowArray(v)) return v;
      if (v && typeof v === 'object') {
        for (const v2 of Object.values(v as Record<string, unknown>)) {
          if (isRowArray(v2)) return v2;
        }
      }
    }
  }
  return [];
}

function downloadCsv(filename: string, rows: Record<string, unknown>[]) {
  if (rows.length === 0) return;
  const csv = csvText(rows);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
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
  const search = useLocation().search;
  const params = new URLSearchParams(search);
  const source = params.get('source') || '';
  const id = params.get('material') || '';
  const [material,setMaterial] = useState<PublishMaterial>();
  const [materialError,setMaterialError] = useState('');
  const [attempt,setAttempt] = useState(0);
  useEffect(()=>{
    const controller = new AbortController();
    setMaterial(undefined);setMaterialError('');
    if(id && !source)setMaterialError('素材来源缺失，请返回素材库重新选择');
    if(source && id) api.material(source,id,controller.signal).then(m=>{
      if(!controller.signal.aborted)setMaterial(m);
    }).catch(e=>{if(!controller.signal.aborted)setMaterialError(errorMessage(e));});
    return ()=>controller.abort();
  },[source,id,attempt]);
  const [tab, setTab] = useState<Tab>(()=>location.hash==='#accounts'?'accounts':'publish');
  useEffect(()=>{ const sync=()=>{if(location.hash==='#accounts')setTab('accounts');}; window.addEventListener('hashchange',sync);return ()=>window.removeEventListener('hashchange',sync); },[]);
  useEffect(() => { setError(''); }, [tab]);
  useEffect(()=>{if(tab!=='accounts' && location.hash==='#accounts') history.replaceState(null,'',location.pathname+location.search);},[tab]);
  const [creators, setCreators] = useState<Creator[]>([]);
  const [shops, setShops] = useState<Shop[]>([]);
  const [posts, setPosts] = useState<ContentPost[]>([]);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');

  const loadPosts = useCallback(async () => {
    try { setPosts(await api.contentPosts({kind:'video'})); }
    catch (err) { setError(err instanceof Error ? err.message : '刷新任务失败，请重试'); }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const [c, s] = await Promise.all([api.creators(), api.shops(), loadPosts()]);
        setCreators(c);
        setShops(s);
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
        <PublishTab key={search} material={material}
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
      {tab === 'perf' && <PerfTab shops={shops} posts={posts} setError={setError} />}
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
  const archive = useRemote<ContentPost[]>(flow === 'traffic' ? '/api/content/posts?kind=photo' : '');
  const [naturalSource,setNaturalSource]=useState<PublishMaterial | undefined>(material);
  const [creatorId, setCreatorId] = useState('');
  const [selectedProduct, setSelectedProduct] = useState<ShopProduct | null>(null);
  const [manualId, setManualId] = useState('');
  const [zoom, setZoom] = useState<ShopProduct | null>(null);
  const zoomRef = useDialog(!!zoom, () => setZoom(null));
  const productId = selectedProduct ? spId(selectedProduct) : '';
  const productName = selectedProduct?.title || selectedProduct?.name || '';
  useEffect(() => {
    if (!productId || productName) return;
    let current = true;
    api.productsOfficial({ q: productId, page_size: 10 }).then(({items}) => {
      const item = items.find(p => p.tiktok_product_id === productId);
      if (current && item) setSelectedProduct({ id: productId, title: item.title, main_image_url: item.main_image_url });
    }).catch(() => {});
    return () => { current = false; };
  }, [productId, productName]);
  const [anchorTitle, setAnchorTitle] = useState('');
  const [title, setTitle] = useState(material?.caption || '');
  const [fileId, setFileId] = useState('');
  const [fileName, setFileName] = useState('');
  const [linkMode, setLinkMode] = useState(material?.kind==='video');
  const [linkUrl, setLinkUrl] = useState(material?.kind==='video' ? material.urls[0] : '');
  const usedProductPreset = useRef(false);
  const [precheck, setPrecheck] = useState(true);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [shopProducts, setShopProducts] = useState<ShopProduct[]>([]);
  const [productCursor, setProductCursor] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const [localFile,setLocalFile]=useState<File>();

  const copyContext = {商品:productName,商品锚点:anchorTitle,视频标题:title,素材文案:material?.caption};
  const assist = useCaptionAssist({source:{kind:'video',identity:productId,file:linkMode?undefined:localFile,urls:linkMode&&linkUrl.trim()?[linkUrl.trim()]:[]},
    context:[productName,anchorTitle,title].filter(Boolean).join('\n'),disabled:!!busy,onApply:setTitle});

  // task list state
  const [view, setView] = useState<'list' | 'calendar'>('list');
  const [acctScope, setAcctScope] = useState<'all' | 'current'>('all');
  const [statusFilter, setStatusFilter] = useState('');
  const [assignees,setAssignees] = useState<Record<string,string>>({});
  useEffect(()=>{ if(location.hash==='#tasks')document.getElementById('tasks')?.scrollIntoView(); },[]);
  const checking = posts.some(p=>p.status==='pending_publish' && p.precheck_status==='checking');
  useEffect(()=>{if(!checking)return;const timer=setInterval(()=>void reload(),15000);return ()=>clearInterval(timer);},[checking,reload]);
  async function operate(p:ContentPost,action:'precheck'|'publish') {
    if(action==='publish' && !window.confirm('确认将这条带货视频发布到所选达人账号？'))return;
    setBusy(p.id);setError('');setSuccess('');
    try {
      await api.studioAction(p.id,action,p.creator_id || assignees[p.id]);
      setSuccess(action==='publish'?'视频已提交平台处理。':'已更新平台预检状态。');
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
    const usePreset = !!creatorId && !usedProductPreset.current && !!material;
    if(creatorId) usedProductPreset.current = true;
    setSelectedProduct(usePreset && material.product_id ? { id: material.product_id } : null);
    setManualId('');
    setZoom(null);
    setAnchorTitle(usePreset ? material.anchor || '' : '');
    setFileId('');
    setFileName('');
    setPickerError('');
    setLocalFile(undefined);
    if (fileRef.current) fileRef.current.value = '';
    return () => setBusy(previous => previous === 'products' ? '' : previous);
  }, [creatorId, beginProducts, material, setBusy]);

  useEffect(() => {
    const preset = sessionStorage.getItem('co_preset_creator');
    if (preset) {
      setCreatorId(preset);
      sessionStorage.removeItem('co_preset_creator');
    } else if (creators.length > 0) {
      setCreatorId((p) => p || creators[0].id);
    }
  }, [creators]);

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

  async function upload() {
    const f = fileRef.current?.files?.[0];
    if (!f || !creatorId) {
      setError('先选账号和视频文件');
      return;
    }
    if (f.size > 100 * 1024 * 1024) { setError('视频文件不能超过 100 MB'); return; }
    setBusy('upload');
    setError('');
    setSuccess('');
    try {
      const r = await api.uploadContentVideo(creatorId, f);
      setFileId(r.file_id);
      setFileName(f.name);
      setSuccess(`视频已上传到 TikTok（file_id: ${r.file_id}），可以创建发布任务了。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '上传失败');
    } finally {
      setBusy('');
    }
  }

  async function createTask() {
    setError('');
    setSuccess('');
    if (!creatorId) {
      setError('先选择授权账号');
      return;
    }
    if (anchorTitle.trim().length > 30) { setError('商品锚点标题不能超过 30 字'); return; }
    if (!productId) {
      setError('带货视频必须选择商品');
      return;
    }
    if (linkMode) {
      if (!isHttpUrl(linkUrl.trim())) {
        setError('请输入有效的 HTTP 或 HTTPS 视频链接');
        return;
      }
      if (!window.confirm('确认用该链接发布带货视频？服务器会先下载视频再走平台发布链路。')) return;
      setBusy('create');
      try {
        await api.createContentPostFromLink({
          creator_id: creatorId,
          url: linkUrl.trim(),
          title,
          product_id: productId,
          anchor_title: anchorTitle,
          precheck,
        });
        setSuccess('链接发布任务已提交，进入队列处理中。');
        setLinkUrl('');
        await reload();
      } catch (err) {
        setError(err instanceof Error ? err.message : '链接发布失败');
        await reload().catch(() => {});
      } finally {
        setBusy('');
      }
      return;
    }
    if (!fileId) {
      setError('先上传视频文件（或切换到链接发布）');
      return;
    }
    if (!window.confirm('确认向该账号发布这条带货视频？发布后将进入平台审核/处理流程。')) return;
    setBusy('create');
    try {
      await api.createContentPost({
        creator_id: creatorId,
        file_id: fileId,
        title,
        product_id: productId,
        anchor_title: anchorTitle,
        precheck,
      });
      setSuccess('发布任务已提交，状态处理中，可在右侧任务列表刷新状态。');
      setFileId('');
      setFileName('');
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : '发布失败');
      await reload().catch(() => {});
    } finally {
      setBusy('');
    }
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
      if (acctScope === 'current' && creatorId && p.creator_id !== creatorId) return false;
      if (statusFilter && p.status !== statusFilter) return false;
      if (dateFilter && localDay(p.created_at) !== dateFilter) return false;
      if (search && !p.product_id_external.includes(search) && !(p.caption || '').includes(search)) return false;
      return true;
    });
  }, [posts, acctScope, creatorId, statusFilter, dateFilter, search]);

  if (flow === 'traffic') return <div>
    <div className="toolbar">
      <div className="seg-ctrl"><button onClick={() => setFlow('shoppable')}>带货视频</button><button className="active">流量内容</button></div>
      {!!archive.data?.length && <label>历史图文草稿 <select className="input" value={archive.data?.some(p=>p.id===naturalSource?.id)?naturalSource?.id:''}
        onChange={e => {
          const p=archive.data?.find(p => p.id === e.target.value);
          setNaturalSource(p ? {id:p.id,kind:'photo',caption:p.caption,urls:p.payload?.image_urls || [],expires_at:null} : material);
        }}>
        <option value="">选择草稿带入图片和文案</option>
        {archive.data.map(p => <option key={p.id} value={p.id}>{p.caption || '无标题'} · {formatTime(p.created_at)}</option>)}
      </select></label>}
    </div>
    {archive.error && <ErrorBox message={archive.error}/>}
    <BusinessContent mode="publish" source={naturalSource}/>
  </div>;

  return (
    <div className="co-publish-grid">
      {/* left: create form */}
      <div className="card co-form">
        <div className="seg-ctrl" style={{ width: '100%' }}>
          <button className={flow === 'shoppable' ? 'active' : ''} onClick={() => setFlow('shoppable')}>带货视频</button>
          <button onClick={() => {setLocalFile(undefined);setFileId('');setFileName('');setNaturalSource(material);setFlow('traffic');}}>流量内容</button>
        </div>

            <div className="co-field">
              <label>选择账号</label>
              <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>
                管理授权账号{' '}
                <a href="#" onClick={(e) => { e.preventDefault(); props.goAccounts(); }}>去账号管理</a>
              </div>
              <select className="input" aria-label="发布账号" disabled={!!busy} value={creatorId} onChange={(e) => setCreatorId(e.target.value)} style={{ width: '100%' }}>
                {creators.length === 0 && <option value="">暂无已授权账号</option>}
                {creators.map((c) => (
                  <option key={c.id} value={c.id}>{creatorName(c)}</option>
                ))}
              </select>
            </div>

            <div className="co-field">
              <label className="req">选择商品</label>
              <div className="co-picked-product">
                {selectedProduct && <ProductThumb product={selectedProduct} enlarge={setZoom}/>}
                <button type="button" className="co-picker-btn" disabled={!creatorId || !!busy}
                  onClick={() => { setManualId(productId); setPickerOpen(true); void loadShopProducts(); }}>
                  {selectedProduct ? <ProductName product={selectedProduct}/> : '＋ 选择商品'}
                </button>
              </div>
              {productId && (
                <button className="btn small" style={{ marginTop: 6 }} onClick={() => setSelectedProduct(null)}>
                  清除
                </button>
              )}
            </div>

            <div className="co-field">
              <AiCopyLabel id="post-anchor" label="商品标题（锚点，≤30 字）" required scope={creatorId+productId} value={anchorTitle} onApply={setAnchorTitle} context={copyContext} limit={30} disabled={!!busy}/>
              <div className="co-count-wrap">
                <input id="post-anchor" className="input" value={anchorTitle} maxLength={30} onChange={(e) => setAnchorTitle(e.target.value)} placeholder="请输入商品标题" style={{ width: '100%' }} />
                <span className="co-count">{anchorTitle.length} / 30</span>
              </div>
            </div>

            <div className="co-field">
              <AiCopyLabel id="post-caption" label="视频标题 / 文案" scope={creatorId+productId} value={title} onApply={setTitle} context={copyContext} limit={2200} disabled={!!busy} extra={assist.trigger}/>
              <textarea id="post-caption" className="input" rows={3} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="请输入标题或文案" style={{ width: '100%' }} />
              {assist.feedback}
            </div>

            <div className="co-field">
              <label className="req">选择视频</label>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <button className={`sc-chip${!linkMode ? ' active' : ''}`} onClick={() => setLinkMode(false)}>本地上传</button>
                <button className={`sc-chip${linkMode ? ' active' : ''}`} onClick={() => {setLocalFile(undefined);setFileId('');setFileName('');setLinkMode(true);}}>链接发布</button>
              </div>
              {!linkMode ? (
                <div style={{ marginTop: 8, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <input ref={fileRef} type="file" aria-label="选择视频文件" accept="video/*" disabled={!!busy} onChange={e => {setLocalFile(e.target.files?.[0]);setFileId(''); setFileName(''); }} className="input" style={{ flex: 1, minWidth: 160 }} />
                  <button className="btn" onClick={() => void upload()} disabled={!creatorId || busy !== ''}>
                    {busy === 'upload' ? '上传中…' : '上传到 TikTok'}
                  </button>
                  {fileId && <span className="muted">已上传：{fileName}</span>}
                </div>
              ) : (
                <><small className="muted">ERP 读取原片后上传到 TikTok Shop，再关联所选商品。{material && materialInfo(material)}</small>
                <input className="input" value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} placeholder="视频文件链接 https://…（≤100MB）" style={{ width: '100%', marginTop: 8 }} /></>
              )}
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 8 }}>
                <input type="checkbox" checked={precheck} onChange={(e) => setPrecheck(e.target.checked)} />
                发布前内容预检
              </label>
            </div>

            <button className="btn teal co-submit" onClick={() => void createTask()} disabled={busy !== ''}>
              {busy === 'create' ? '提交中…' : '创建发布任务'}
            </button>
      </div>

      {/* right: task list */}
      <div className="card">
        <div className="co-card-head">
          <h3 id="tasks" style={{ margin: 0, scrollMarginTop: 80 }}>带货视频发布任务</h3>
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
          <input className="input" placeholder="搜索产品 ID" value={search} onChange={(e) => setSearch(e.target.value)} style={{ minWidth: 160 }} />
          <span className="spacer" />
          <button className="btn" onClick={() => void reload()}>⟳</button>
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
            <div className="co-empty-title">暂无带货视频任务</div>
          </div>
        ) : (
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>内容</th>
                  <th>账号</th>
                  <th>商品</th>
                  <th>状态</th>
                  <th>预检</th>
                  <th>创建时间</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <SafeImg src={p.cover_url ?? undefined} style={{ width: 36, height: 48, objectFit: 'cover', borderRadius: 4 }} />
                        <div>
                          {p.caption || p.anchor_title || '（无标题）'}
                          {p.payload?.source_url && <div className="muted">链接发布</div>}
                          {p.error && <div className="muted" style={{ maxWidth: 240 }}>{p.error}</div>}
                        </div>
                      </div>
                    </td>
                    <td>{!p.creator_id && p.payload?.studio ? <select className="input" aria-label="分配发布账号" value={assignees[p.id] || ''} onChange={e=>setAssignees(s=>({...s,[p.id]:e.target.value}))}>
                      <option value="">选择达人账号</option>{creators.map(c=><option key={c.id} value={c.id}>{creatorName(c)}</option>)}</select> : creatorName(creatorById.get(p.creator_id || '')) || '待分配'}</td>
                    <td className="mono muted">{p.product_id_external}</td>
                    <td><StatusBadge status={p.status} /></td>
                    <td>{({pending:'待预检',checking:'平台预检中',passed:'通过',rejected:'未通过',precheck_error:'预检出错'} as Record<string,string>)[p.precheck_status || ''] || p.precheck_status || '—'}</td>
                    <td>{formatTime(p.created_at)}</td>
                    <td>
                      <button className="btn small" onClick={() => setPreviewPost(p)}>手机预览</button>{' '}
                      {p.payload?.studio && p.status==='pending_publish' && <>
                        {p.payload.precheck && p.precheck_status!=='passed' ? <button className="btn small" disabled={!!busy || !(p.creator_id || assignees[p.id]) || p.precheck_status==='rejected'} onClick={()=>void operate(p,'precheck')}>
                          {p.precheck_status==='checking'?'查询预检':'发起预检'}</button> : <button className="btn small teal" disabled={!!busy || !(p.creator_id || assignees[p.id])} onClick={()=>void operate(p,'publish')}>确认发布</button>}
                      </>}
                      {p.tiktok_video_id && (
                        <button className="btn small" disabled={busy !== ''} onClick={() => void refreshStatus(p.id)}>
                          {busy === `status:${p.id}` ? '刷新中…' : '刷新状态'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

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
              <span>手机端展示效果</span>
              <button className="btn" onClick={() => setPreviewPost(null)}>×</button>
            </div>
            <div className="sc-drawer-body">
              {previewPost.payload?.studio ? <><PostMedia key={previewPost.id} post={previewPost}/><h3>{previewPost.caption}</h3><p>{previewPost.payload.shop_name} · {previewPost.anchor_title}</p></> : <ContentPhonePreview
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

function PerfTab(props: { shops: Shop[]; posts: ContentPost[]; setError: (s: string) => void }) {
  const { shops, posts, setError } = props;
  const [flow, setFlow] = useState<FlowType>('shoppable');
  const [range, setRange] = useState<'7' | '30' | 'custom'>('7');
  const [start, setStart] = useState(isoDaysAgo(7));
  const [end, setEnd] = useState(isoDaysAgo(1));
  const [shopId, setShopId] = useState('');
  const [perf, setPerf] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const beginRequest = useLatestRequest();
  useEffect(() => {
    beginRequest();
    setPerf(null);
    setBusy(false);
  }, [shopId, start, end, flow, beginRequest]);
  const rangePosts = useMemo(() => posts.filter((post) => {
    const day = localDay(post.created_at);
    return day >= start && day <= end;
  }), [posts, start, end]);

  useEffect(() => {
    if (shops.length > 0) setShopId((p) => p || shops[0].id);
  }, [shops]);

  useEffect(() => {
    if (range === '7') { setStart(isoDaysAgo(7)); setEnd(isoDaysAgo(1)); }
    if (range === '30') { setStart(isoDaysAgo(30)); setEnd(isoDaysAgo(1)); }
  }, [range]);

  const counts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const p of rangePosts) m[p.status] = (m[p.status] ?? 0) + 1;
    return m;
  }, [rangePosts]);

  async function load() {
    if (!shopId) return;
    const message = dateRangeError(start, end);
    if (message) { setError(message); return; }
    const isCurrent = beginRequest();
    setBusy(true);
    setError('');
    try {
      const result = await api.analyticsShopVideos(shopId, start, end);
      if (isCurrent()) setPerf(result);
    } catch (err) {
      if (isCurrent()) setError(err instanceof Error ? err.message : '加载数据表现失败');
    } finally {
      if (isCurrent()) setBusy(false);
    }
  }

  function exportExcel() {
    const rows = extractRows(perf);
    if (rows.length > 0) {
      downloadCsv(`内容表现-${start}-${end}.csv`, rows);
    } else {
      downloadCsv(`发布任务汇总-${start}-${end}.csv`, rangePosts.map((p) => ({
        类型: p.kind, 标题: p.caption, 商品ID: p.product_id_external, 状态: p.status, 创建时间: p.created_at,
      })));
    }
  }

  return (
    <div>
      <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
        <div className="seg-ctrl">
          <button className={flow === 'shoppable' ? 'active' : ''} onClick={() => setFlow('shoppable')}>带货视频</button>
          <button className={flow === 'traffic' ? 'active' : ''} onClick={() => setFlow('traffic')}>流量内容</button>
        </div>
        {flow==='shoppable' && <>        <div className="seg-ctrl">
          <button className={range === '7' ? 'active' : ''} onClick={() => setRange('7')}>近 7 天</button>
          <button className={range === '30' ? 'active' : ''} onClick={() => setRange('30')}>近 30 天</button>
          <button className={range === 'custom' ? 'active' : ''} onClick={() => setRange('custom')}>自定义</button>
        </div>
        {range === 'custom' && (
          <>
            <input type="date" className="input" value={start} onChange={(e) => setStart(e.target.value)} />
            <input type="date" className="input" value={end} onChange={(e) => setEnd(e.target.value)} />
          </>
        )}
        <button className="btn" onClick={() => void load()} disabled={busy || !shopId}>⟳ 刷新</button>
        <span className="spacer" />
        <button className="btn" disabled={busy || (extractRows(perf).length === 0 && rangePosts.length === 0)} onClick={exportExcel}>⭳ 导出 CSV</button></>}
      </div>

      {flow === 'traffic' ? (
        <BusinessContent mode="perf"/>
      ) : (
        <>
          <div className="opt-stats-grid" style={{ margin: '14px 0' }}>
            <div><div className="opt-stat-num">{rangePosts.length}</div><div className="muted">所选日期发布任务数</div></div>
            <div><div className="opt-stat-num">{counts['success'] ?? 0}</div><div className="muted">发布成功</div></div>
            <div><div className="opt-stat-num">{(counts['posting'] ?? 0) + (counts['processing'] ?? 0)}</div><div className="muted">进行中</div></div>
            <div><div className="opt-stat-num">{counts['failed'] ?? 0}</div><div className="muted">失败</div></div>
          </div>
          <div className="card">
            <div className="toolbar" style={{ gap: 8 }}>
              <select className="input" value={shopId} onChange={(e) => setShopId(e.target.value)} style={{ minWidth: 200 }}>
                {shops.map((s) => (
                  <option key={s.id} value={s.id}>{s.shop_name}</option>
                ))}
              </select>
              <span className="muted">{start} 至 {end} 的店铺视频表现（官方 analytics 接口，日期已按平台可得范围收敛）</span>
              <button className="btn teal" onClick={() => void load()} disabled={busy || !shopId}>
                {busy ? '加载中…' : '查看店铺视频表现'}
              </button>
            </div>
            {perf === null ? (
              <div className="co-empty">
                <div className="co-empty-title">暂无数据</div>
                <div className="muted">选择店铺后点「查看店铺视频表现」拉取官方数据</div>
              </div>
            ) : (
              <GenericData data={perf} />
            )}
          </div>
        </>
      )}
    </div>
  );
}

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
