import { DeleteAction } from '../WorkActions';
import { AiCopyLabel } from '../AiCopyLabel';
import { WorkPreview, WorkPreviewButton } from '../WorkPreview';
import { MaterialActions } from '../MaterialActions';
import { useCallback, useEffect, useState } from 'react';
import { api, formatDateTime, formatTime, imgSrc } from '../api';
import type {
  BrandBody,
  BrandProfile,
  ProductKnowledge,
  Shop,
  SiteProductItem,
  WorkAsset,
} from '../api';
import { ErrorBox, Loading, StatusBadge, SafeImg } from '../components';
import { useLatestRequest } from '../hooks';
import { isHttpUrl } from '../validation';

type Tab = 'works' | 'brands' | 'knowledge';

const EMPTY_BRAND: BrandBody = {
  name: '',
  logo_url: '',
  primary_color: '',
  visual_keywords: '',
  positioning: '',
  tone: '',
  audience: '',
  banned_words: '',
  notes: '',
};

export default function Assets() {
  const [tab, setTab] = useState<Tab>('works');
  const [preview, setPreview] = useState<WorkAsset | null>(null);
  const [works, setWorks] = useState<WorkAsset[]>([]);
  const [moreWorks,setMoreWorks] = useState(false);
  const [brands, setBrands] = useState<BrandProfile[]>([]);
  const [shops, setShops] = useState<Shop[]>([]);
  const [brandForm, setBrandForm] = useState<BrandBody>(EMPTY_BRAND);
  const [editingBrand, setEditingBrand] = useState('');

  const [products, setProducts] = useState<SiteProductItem[]>([]);
  const [productId, setProductId] = useState('');
  const [knowledge, setKnowledge] = useState<ProductKnowledge | null>(null);
  const [knowledgeLoading, setKnowledgeLoading] = useState(false);
  const [knowledgeError, setKnowledgeError] = useState('');
  const [knowledgeRetry, setKnowledgeRetry] = useState(0);
  const beginKnowledge = useLatestRequest();

  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  useEffect(() => { setError(''); setSuccess(''); }, [tab]);

  const loadWorks = useCallback(async (offset = 0) => {
    const r = await api.assetWorks(offset);
    setWorks(prev => offset ? [...prev,...r.items] : r.items);
    setMoreWorks(r.more);
  }, []);
  const loadBrands = useCallback(async () => {
    const r = await api.brands();
    setBrands(r.items);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const [s] = await Promise.all([api.shops(), loadWorks(), loadBrands()]);
        setShops(s);
        const r = await api.productsOfficial({ tab: 'live', page: 1, page_size: 100 });
        setProducts(r.items);
        if (r.items.length > 0) setProductId((p) => p || r.items[0].id);
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载失败');
      } finally {
        setLoading(false);
      }
    })();
  }, [loadWorks, loadBrands]);

  useEffect(() => {
    const isCurrent = beginKnowledge();
    setKnowledge(null);
    setKnowledgeError('');
    if (!productId) { setKnowledgeLoading(false); return; }
    setKnowledgeLoading(true);
    (async () => {
      try {
        const result = await api.knowledgeGet(productId);
        if (isCurrent()) setKnowledge(result);
      } catch (err) {
        if (isCurrent()) setKnowledgeError(err instanceof Error ? err.message : '加载商品知识档案失败');
      } finally {
        if (isCurrent()) setKnowledgeLoading(false);
      }
    })();
  }, [productId, knowledgeRetry, beginKnowledge]);

  async function saveBrand() {
    if (!brandForm.name.trim()) {
      setError('品牌名称不能为空');
      return;
    }
    if (brandForm.logo_url && !isHttpUrl(brandForm.logo_url)) { setError('Logo URL 须为有效的 HTTP 或 HTTPS 链接'); return; }
    if (brandForm.primary_color && !CSS.supports('color', brandForm.primary_color)) { setError('请填写有效的品牌颜色，例如 #009995'); return; }
    setBusy('brand');
    setError('');
    setSuccess('');
    try {
      if (editingBrand) {
        await api.brandUpdate(editingBrand, brandForm);
        setSuccess('品牌资料已更新。');
      } else {
        await api.brandCreate(brandForm);
        setSuccess('品牌资料已创建。');
      }
      setBrandForm(EMPTY_BRAND);
      setEditingBrand('');
      await loadBrands();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存品牌资料失败');
    } finally {
      setBusy('');
    }
  }

  async function deleteBrand(b: BrandProfile) {
    if (busy) return;

    setBusy('brand');
    setError('');
    setSuccess('');
    try {
      await api.brandDelete(b.id);
      if (editingBrand === b.id) { setEditingBrand(''); setBrandForm(EMPTY_BRAND); }
      await loadBrands();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除失败');
    } finally {
      setBusy('');
    }
  }

  async function saveKnowledge() {
    if (!productId || !knowledge || knowledgeLoading || knowledge.product_id !== productId) return;
    setBusy('knowledge');
    setError('');
    setSuccess('');
    try {
      await api.knowledgePut(productId, {
        selling_points: knowledge.selling_points,
        scenarios: knowledge.scenarios,
        audience: knowledge.audience,
        faq: knowledge.faq,
        materials: knowledge.materials,
      });
      setSuccess('商品知识档案已保存，创作与 AI 优化时可引用。');
      setKnowledge(await api.knowledgeGet(productId));
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存知识档案失败');
    } finally {
      setBusy('');
    }
  }

  const brandContext = {品牌:brandForm.name,视觉关键词:brandForm.visual_keywords,定位:brandForm.positioning,语气:brandForm.tone,受众:brandForm.audience,禁用词:brandForm.banned_words,备注:brandForm.notes};
  const knowledgeContext = {商品:products.find(p => p.id===productId)?.title,卖点:knowledge?.selling_points,场景:knowledge?.scenarios,人群:knowledge?.audience,常见问题:knowledge?.faq,拍摄要点:knowledge?.materials};
  if (loading) return <Loading />;

  return (
    <div>
      <h1 className="page-title">资产资料</h1>
      <p className="page-desc">创作作品沉淀为资产；品牌资料集中管理视觉、定位与沟通表达（与 AI 风格档案共用）；商品知识档案供创作与优化引用。</p>
      <ErrorBox message={error} />
      {preview && <WorkPreview key={preview.source + preview.id} work={preview} onClose={() => setPreview(null)}/>}
      {success && <div className="alert success">{success}</div>}

      <div className="tabs sc-tabs">
        <button className={tab === 'works' ? 'active' : ''} onClick={() => setTab('works')}>
          创作素材库
        </button>
        <button className={tab === 'brands' ? 'active' : ''} onClick={() => setTab('brands')}>
          品牌资料
        </button>
        <button className={tab === 'knowledge' ? 'active' : ''} onClick={() => setTab('knowledge')}>
          商品知识档案
        </button>
      </div>

      {tab === 'works' && (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>来源</th>
                <th>标题</th>
                <th>类型</th>
                <th>状态</th>
                <th>素材链接 / 发布</th>
                <th>时间</th><th aria-label="删除素材"/>
              </tr>
            </thead>
            <tbody>
              {works.length === 0 && (
                <tr>
                  <td colSpan={7}>
                    <div className="empty">暂无创作素材。完成创作或上传发布素材后可在这里查看。</div>
                  </td>
                </tr>
              )}
              {works.map((w) => (
                <tr key={`${w.source}-${w.id}`}>
                  <td>{w.source === 'post' ? '内容发布' : w.source === 'upload' ? '上传素材' : 'AI 生成'}</td>
                  <td>
                    <WorkPreviewButton work={w} onOpen={setPreview}/>
                  </td>
                  <td>{w.kind==='video'?'视频':w.kind==='photo'?'图文':w.kind==='image'?'图片':w.kind}</td>
                  <td>
                    <StatusBadge status={w.status} />
                  </td>
                  <td className="mono muted">
                    {w.publishable ? <MaterialActions source={w.source} id={w.id} kind={w.kind}/> : w.url ? (
                      w.url.startsWith('http') ? (
                        <a href={w.url} target="_blank" rel="noreferrer">
                          打开
                        </a>
                      ) : (
                        w.url
                      )
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>{formatTime(w.created_at)}</td>
                  <td><DeleteAction label="删除创作素材" confirmText={'从素材库和历史创作删除「'+(w.title || '无标题素材')+'」？已创建的运营任务将保留。'} disabled={!!busy} onError={setError}
                    remove={async()=>{setError('');await api.deleteWork(w.source,w.id);await loadWorks();setSuccess('素材已删除。');}}/></td>
                </tr>
              ))}
            </tbody>
          </table>
          {moreWorks && <button className="btn" disabled={!!busy} onClick={async()=>{
            setBusy('works');try{await loadWorks(works.length);}catch(e){setError(e instanceof Error?e.message:'加载失败');}finally{setBusy('');}
          }}>加载更多素材</button>}
        </div>
      )}

      {tab === 'brands' && (
        <>
          <div className="opp-grid" style={{ marginBottom: 16 }}>
            {brands.map((b) => (
              <div className="opp-card" key={b.id}>
                <div className="opp-card-main">
                  {b.logo_url ? (
                    <SafeImg className="opp-img" src={imgSrc(b.logo_url)} alt="" style={{ width: 72, height: 72 }} />
                  ) : (
                    <div className="opp-img" style={{ width: 72, height: 72 }} />
                  )}
                  <div className="opp-body">
                    <div className="opp-title">{b.name}</div>
                    {b.primary_color && (
                      <div className="sub-text">
                        主色：
                        <span
                          style={{
                            display: 'inline-block',
                            width: 12,
                            height: 12,
                            borderRadius: 3,
                            background: b.primary_color,
                            verticalAlign: -1,
                            margin: '0 4px',
                            border: '1px solid #e5e7eb',
                          }}
                        />
                        {b.primary_color}
                      </div>
                    )}
                    {b.positioning && <div className="sub-text">定位：{b.positioning}</div>}
                    {b.visual_keywords && <div className="sub-text">视觉：{b.visual_keywords}</div>}
                    {b.tone && <div className="sub-text">语气：{b.tone}</div>}
                    <div className="opp-actions">
                      <button
                        className="btn"
                        disabled={!!busy}
                        onClick={() => {
                          setEditingBrand(b.id);
                          setBrandForm({
                            shop_id: b.shop_id,
                            name: b.name,
                            logo_url: b.logo_url,
                            primary_color: b.primary_color,
                            visual_keywords: b.visual_keywords,
                            positioning: b.positioning,
                            tone: b.tone,
                            audience: b.audience,
                            banned_words: b.banned_words,
                            notes: b.notes,
                          });
                        }}
                      >
                        编辑
                      </button>
                      <DeleteAction label="删除品牌资料" confirmText={'删除品牌资料「'+b.name+'」？'} disabled={!!busy} onError={setError} remove={()=>deleteBrand(b)}/>
                      <span className="muted">更新于 {formatDateTime(b.updated_at)}</span>
                    </div>
                  </div>
                </div>
              </div>
            ))}
            {brands.length === 0 && <div className="empty">暂无品牌资料，用下方表单创建第一份。</div>}
          </div>

          <div className="card">
            <h3>{editingBrand ? '编辑品牌资料' : '新建品牌资料'}</h3>
            <div className="form-grid">
              <div className="copy-field">
                <AiCopyLabel id="brand-name" label="品牌名称" scope={editingBrand} value={brandForm.name} onApply={v => setBrandForm({ ...brandForm, name:v })} context={brandContext} disabled={!!busy} required/>
                <input id="brand-name" className="input" value={brandForm.name} onChange={(e) => setBrandForm({ ...brandForm, name: e.target.value })} />
              </div>
              <label>
                关联店铺
                <select
                  className="input"
                  value={brandForm.shop_id ?? ''}
                  onChange={(e) => setBrandForm({ ...brandForm, shop_id: e.target.value || null })}
                >
                  <option value="">不关联（租户级）</option>
                  {shops.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.shop_name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Logo URL
                <input className="input" value={brandForm.logo_url ?? ''} onChange={(e) => setBrandForm({ ...brandForm, logo_url: e.target.value })} />
              </label>
              <label>
                品牌主色
                <input className="input" placeholder="#009995" value={brandForm.primary_color ?? ''} onChange={(e) => setBrandForm({ ...brandForm, primary_color: e.target.value })} />
              </label>
              <div className="copy-field">
                <AiCopyLabel id="brand-visual_keywords" label="视觉关键词" scope={editingBrand} value={brandForm.visual_keywords ?? ''} onApply={v => setBrandForm({ ...brandForm, visual_keywords:v })} context={brandContext} disabled={!!busy}/>
                <input id="brand-visual_keywords" className="input" placeholder="如：极简、冷色调、留白" value={brandForm.visual_keywords ?? ''} onChange={(e) => setBrandForm({ ...brandForm, visual_keywords: e.target.value })} />
              </div>
              <div className="copy-field">
                <AiCopyLabel id="brand-audience" label="目标人群" scope={editingBrand} value={brandForm.audience ?? ''} onApply={v => setBrandForm({ ...brandForm, audience:v })} context={brandContext} disabled={!!busy}/>
                <input id="brand-audience" className="input" value={brandForm.audience ?? ''} onChange={(e) => setBrandForm({ ...brandForm, audience: e.target.value })} />
              </div>
            </div>
            <div className="form-block copy-field">
              <AiCopyLabel id="brand-positioning" label="品牌定位" scope={editingBrand} value={brandForm.positioning ?? ''} onApply={v => setBrandForm({ ...brandForm, positioning:v })} context={brandContext} disabled={!!busy}/>
              <textarea id="brand-positioning" className="input" rows={2} value={brandForm.positioning ?? ''} onChange={(e) => setBrandForm({ ...brandForm, positioning: e.target.value })} />
            </div>
            <div className="form-block copy-field">
              <AiCopyLabel id="brand-tone" label="沟通语气 / 表达风格" scope={editingBrand} value={brandForm.tone ?? ''} onApply={v => setBrandForm({ ...brandForm, tone:v })} context={brandContext} disabled={!!busy}/>
              <textarea id="brand-tone" className="input" rows={2} value={brandForm.tone ?? ''} onChange={(e) => setBrandForm({ ...brandForm, tone: e.target.value })} />
            </div>
            <div className="form-block copy-field">
              <AiCopyLabel id="brand-banned_words" label="禁用词（逗号分隔）" scope={editingBrand} value={brandForm.banned_words ?? ''} onApply={v => setBrandForm({ ...brandForm, banned_words:v })} context={brandContext} disabled={!!busy}/>
              <input id="brand-banned_words" className="input" value={brandForm.banned_words ?? ''} onChange={(e) => setBrandForm({ ...brandForm, banned_words: e.target.value })} />
            </div>
            <div className="form-block copy-field">
              <AiCopyLabel id="brand-notes" label="备注" scope={editingBrand} value={brandForm.notes ?? ''} onApply={v => setBrandForm({ ...brandForm, notes:v })} context={brandContext} disabled={!!busy}/>
              <textarea id="brand-notes" className="input" rows={2} value={brandForm.notes ?? ''} onChange={(e) => setBrandForm({ ...brandForm, notes: e.target.value })} />
            </div>
            <div className="toolbar" style={{ marginBottom: 0 }}>
              <button className="btn teal" onClick={() => void saveBrand()} disabled={busy !== ''}>
                {busy === 'brand' ? '保存中…' : editingBrand ? '保存修改' : '创建品牌资料'}
              </button>
              {editingBrand && (
                <button
                  className="btn"
                  onClick={() => {
                    setEditingBrand('');
                    setBrandForm(EMPTY_BRAND);
                  }}
                >
                  取消编辑
                </button>
              )}
            </div>
          </div>
        </>
      )}

      {tab === 'knowledge' && (
        <div className="card">
          <h3>商品知识档案</h3>
          <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
            <select className="input" aria-label="知识档案商品" disabled={busy === 'knowledge'} value={productId} onChange={(e) => setProductId(e.target.value)} style={{ minWidth: 340 }}>
              {products.length === 0 && <option value="">暂无在售商品</option>}
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
            {knowledge?.updated_at && <DeleteAction label="删除商品知识档案" confirmText="删除该商品的知识档案？商品本身将保留。" disabled={!!busy} onError={setKnowledgeError}
              remove={async()=>{setBusy('knowledge');try{await api.deleteKnowledge(productId);setKnowledgeRetry(n=>n+1);setSuccess('知识档案已删除。');}finally{setBusy('');}}}/>}
            {knowledge?.updated_at && <span className="muted">上次保存：{formatDateTime(knowledge.updated_at)}</span>}
          </div>
          <ErrorBox message={knowledgeError} />
          {knowledgeError && <button className="btn" disabled={knowledgeLoading} onClick={() => setKnowledgeRetry((v) => v + 1)}>重试加载</button>}
          {knowledgeLoading && <Loading />}
          {knowledge && !knowledgeLoading && knowledge.product_id === productId && (
            <>
              <div className="form-block copy-field">
                <AiCopyLabel id="knowledge-selling_points" label="核心卖点" scope={productId} value={knowledge.selling_points} onApply={v => setKnowledge({ ...knowledge, selling_points:v })} context={knowledgeContext} disabled={!!busy}/>
                <textarea id="knowledge-selling_points" className="input" rows={3} value={knowledge.selling_points} onChange={(e) => setKnowledge({ ...knowledge, selling_points: e.target.value })} />
              </div>
              <div className="form-block copy-field">
                <AiCopyLabel id="knowledge-scenarios" label="使用场景" scope={productId} value={knowledge.scenarios} onApply={v => setKnowledge({ ...knowledge, scenarios:v })} context={knowledgeContext} disabled={!!busy}/>
                <textarea id="knowledge-scenarios" className="input" rows={3} value={knowledge.scenarios} onChange={(e) => setKnowledge({ ...knowledge, scenarios: e.target.value })} />
              </div>
              <div className="form-block copy-field">
                <AiCopyLabel id="knowledge-audience" label="适合人群" scope={productId} value={knowledge.audience} onApply={v => setKnowledge({ ...knowledge, audience:v })} context={knowledgeContext} disabled={!!busy}/>
                <textarea id="knowledge-audience" className="input" rows={2} value={knowledge.audience} onChange={(e) => setKnowledge({ ...knowledge, audience: e.target.value })} />
              </div>
              <div className="form-block copy-field">
                <AiCopyLabel id="knowledge-faq" label="常见问题（FAQ)" scope={productId} value={knowledge.faq} onApply={v => setKnowledge({ ...knowledge, faq:v })} context={knowledgeContext} disabled={!!busy}/>
                <textarea id="knowledge-faq" className="input" rows={3} value={knowledge.faq} onChange={(e) => setKnowledge({ ...knowledge, faq: e.target.value })} />
              </div>
              <div className="form-block copy-field">
                <AiCopyLabel id="knowledge-materials" label="素材与拍摄要点" scope={productId} value={knowledge.materials} onApply={v => setKnowledge({ ...knowledge, materials:v })} context={knowledgeContext} disabled={!!busy}/>
                <textarea id="knowledge-materials" className="input" rows={3} value={knowledge.materials} onChange={(e) => setKnowledge({ ...knowledge, materials: e.target.value })} />
              </div>
              <button className="btn teal" onClick={() => void saveKnowledge()} disabled={busy !== ''}>
                {busy === 'knowledge' ? '保存中…' : '保存知识档案'}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
