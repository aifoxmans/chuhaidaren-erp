import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { productImageVariants } from '../imageSources';
import { api, attrValsText, formatPrice, formatTime, imgSrc } from '../api';
import type { ProductDetail as Product, ProductStatus } from '../api';
import { ErrorBox, Loading, StatusBadge, SafeImg } from '../components';
import { ProductPreview, ProductPreviewLayout } from '../ProductPreviewLayout';
import { RichDescription } from '../RichDescription';
import { useDialog, useLatestRequest } from '../hooks';

export default function ProductDetail() {
  const { id = '' } = useParams<{ id: string }>();
  const [product, setProduct] = useState<Product | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [imageIndex, setImageIndex] = useState(0);
  const [zoomOpen, setZoomOpen] = useState(false);
  const [tab, setTab] = useState<'description' | 'skus' | 'attributes'>('description');
  const beginRequest = useLatestRequest();
  const dialogRef = useDialog(zoomOpen, () => setZoomOpen(false));
  const load = useCallback(async () => {
    const current = beginRequest();
    setLoading(true);
    try { const p = await api.product(id); if (current()) { setProduct(p); setError(''); } }
    catch (e) { if (current()) setError(e instanceof Error ? e.message : '加载失败'); }
    finally { if (current()) setLoading(false); }
  }, [id, beginRequest]);
  useEffect(() => { setProduct(null); setImageIndex(0); setZoomOpen(false); void load(); }, [load]);
  async function changeStatus(to: ProductStatus) {
    setBusy(true); setError(''); setSuccess('');
    try { await api.setProductStatus(id, to); await load(); setSuccess('状态已更新'); }
    catch (e) { setError(e instanceof Error ? e.message : '状态更新失败'); }
    finally { setBusy(false); }
  }
  async function publish() {
    if (!window.confirm('确认发布到 TikTok 店铺？成功后将取得平台商品 ID。')) return;
    setBusy(true); setError(''); setSuccess('');
    try { const r = await api.publishProduct(id); await load(); setSuccess('已发布，平台商品 ID：' + r.tiktok_product_id); }
    catch (e) { setError(e instanceof Error ? e.message : '发布失败'); }
    finally { setBusy(false); }
  }
  const variants = useMemo(() => productImageVariants(product?.raw_payload), [product?.raw_payload]);
  if (loading && !product) return <Loading />;
  if (!product) return <><ErrorBox message={error || '商品不存在'} /><button className="btn" onClick={() => void load()}>重试</button> <Link to="/products">返回商品列表</Link></>;
  const p = product, raw = p.raw_payload ?? {};
  const images = p.images?.length ? p.images : p.main_image_url ? [p.main_image_url] : [];
  const description = p.desc_html || p.description || (typeof raw.description === 'string' ? raw.description : '');
  const chains = (Array.isArray(raw.category_chains) ? raw.category_chains : []) as { local_name?: string; name?: string }[];
  const category = chains.map(c => c.local_name || c.name).filter(Boolean).join(' / ') || p.category_name || '未填写';
  const attributes = (Array.isArray(raw.product_attributes) ? raw.product_attributes : []) as { name?: string; values?: { name?: string }[] }[];
  const weight = raw.package_weight as { value?: string; unit?: string } | undefined;
  const dimensions = raw.package_dimensions as { length?: string; width?: string; height?: string; unit?: string } | undefined;
  const brand = p.brand || (raw.brand as { name?: string } | undefined)?.name || '未填写';
  const platformId = p.tiktok_product_id || (typeof raw.id === 'string' ? raw.id : '');
  const price = formatPrice(p.currency, p.price_min, p.price_max);
  const skus = p.skus ?? [];
  return <div className="product-workspace">
    <Link className="workspace-back" to={p.status === 'site_product' ? '/products' : '/products?status=' + p.status}>← 返回商品列表</Link>
    <header className="workspace-heading">
      <div><div className="workspace-eyebrow">商品管理 / 商品详情</div><h1>{p.title}</h1><div className="workspace-meta"><StatusBadge status={p.status} /><span>{p.shop_name || '未关联店铺'}</span>{platformId && <span className="mono">ID {platformId}</span>}</div></div>
      <div className="workspace-actions"><Link className="btn" to={'/products/' + id + '/edit'}>编辑商品</Link><Link className="btn primary" to={'/products/' + id + '/optimize'}>AI 优化</Link></div>
    </header>
    <ErrorBox message={error} />{success && <div className="alert success">{success}</div>}
    <ProductPreviewLayout preview={<ProductPreview key={id} product={p} title={p.title} description={description}
      imageIndex={imageIndex} onImageIndex={setImageIndex} />}>
    <div className="product-overview">
      <section className="card product-gallery" aria-label="商品图片">
        <button className="product-hero-image" disabled={!images.length} onClick={() => setZoomOpen(true)} aria-label="放大商品图片"><SafeImg src={imgSrc(images[imageIndex])} fallbackSrcs={variants.get(images[imageIndex])?.map(imgSrc)} alt={p.title} /></button>
        <div className="product-thumbnails">{images.map((src, i) => <button key={i} className={i === imageIndex ? 'active' : ''} onClick={() => setImageIndex(i)} aria-label={'查看商品图 ' + (i + 1)} aria-pressed={i === imageIndex}><SafeImg src={imgSrc(src)} fallbackSrcs={variants.get(src)?.map(imgSrc)} alt="" /></button>)}</div>
        <span className="sub-text">{images.length ? (imageIndex + 1) + ' / ' + images.length + ' · 点击主图放大' : '暂无图片，前往编辑商品补充'}</span>
      </section>
      <section className="card product-summary">
        <div className="product-metrics"><div><span>销售价格</span><strong>{price}</strong></div><div><span>总库存</span><strong>{p.stock_total}</strong></div><div><span>SKU 数量</span><strong>{skus.length}</strong></div></div>
        <h2>商品资料</h2>
        <dl className="kv">
          <dt>类目</dt><dd>{category}</dd><dt>品牌</dt><dd>{brand}</dd>
          <dt>来源</dt><dd>{p.source === 'tiktok_sync' ? 'TikTok 同步' : p.source}{p.from_plat ? ' · ' + p.from_plat : ''}</dd>
          <dt>外部编码</dt><dd className="mono">{p.ext_code || '—'}</dd>
          <dt>包裹重量</dt><dd>{weight?.value ? weight.value + ' ' + (weight.unit || '') : p.package?.weight != null ? p.package.weight + ' g' : '未填写'}</dd>
          <dt>包裹尺寸</dt><dd>{dimensions?.length ? [dimensions.length, dimensions.width, dimensions.height].join(' × ') + ' ' + (dimensions.unit || '') : p.package?.length != null ? [p.package.length, p.package.width, p.package.height].join(' × ') + ' cm' : '未填写'}</dd>
          <dt>更新时间</dt><dd>{formatTime(p.updated_at)}</dd>
        </dl>
        {p.status !== 'site_product' && <div className="product-publish-actions">
          {p.status === 'draft' && <button className="btn primary" disabled={busy} onClick={() => void changeStatus('pending_publish')}>提交为待发布</button>}
          {p.status === 'pending_publish' && <><button className="btn" disabled={busy} onClick={() => void changeStatus('draft')}>退回草稿</button><button className="btn primary" disabled={busy || !p.shop_id || !raw.tiktok_create} onClick={() => void publish()}>{busy ? '处理中…' : '发布到 TikTok'}</button>{(!p.shop_id || !raw.tiktok_create) && <p className="field-hint">发布资料待完善：需要目标店铺及平台类目、属性、图片资料。请退回草稿并编辑商品。</p>}</>}
        </div>}
      </section>
    </div>
    <section className="card product-sections">
      <div className="tabs" role="tablist" aria-label="商品资料分区">{([['description', '商品描述'], ['skus', 'SKU 与库存（' + skus.length + '）'], ['attributes', '商品属性']] as const).map(([key, label]) => <button key={key} role="tab" aria-selected={tab === key} aria-controls={'product-panel-' + key} id={'product-tab-' + key} className={tab === key ? 'active' : ''} onClick={() => setTab(key)}>{label}</button>)}</div>
      <div role="tabpanel" id={'product-panel-' + tab} aria-labelledby={'product-tab-' + tab}>
        {tab === 'description' && <RichDescription html={description} />}
        {tab === 'skus' && <><div className="workspace-section-heading"><p className="muted">价格单位：{p.currency || '商品币种'}</p><Link className="btn small" to={'/products/' + id + '/edit'}>编辑价格与库存</Link></div>{skus.length ? <div className="tbl-wrap"><table className="tbl"><thead><tr><th>图片</th><th>SKU 编码</th><th>规格</th><th>售价</th><th>成本价</th><th>库存</th></tr></thead><tbody>{skus.map(s => <tr key={s.id}><td><SafeImg className="thumb" src={imgSrc(s.image_url)} alt="" /></td><td className="mono">{s.sku_code || '—'}</td><td>{attrValsText(s.attr_vals)}</td><td>{s.price_sale ?? '—'}</td><td>{s.price_cost ?? '—'}</td><td>{s.stock}</td></tr>)}</tbody></table></div> : <div className="empty">暂无 SKU</div>}</>}
        {tab === 'attributes' && (attributes.length ? <dl className="kv">{attributes.map((a, i) => <div className="attribute-pair" key={i}><dt>{a.name || '属性'}</dt><dd>{a.values?.map(v => v.name).filter(Boolean).join('、') || '—'}</dd></div>)}</dl> : <div className="empty">暂无商品属性，可在编辑商品中补充。</div>)}
      </div>
    </section>
    </ProductPreviewLayout>
    {zoomOpen && <>
      <div className="modal-mask" onClick={() => setZoomOpen(false)} />
      <div ref={dialogRef} className="modal product-preview-modal" aria-label="商品图片预览">
        <div className="workspace-section-heading">
          <h2>商品图片</h2>
          <button className="btn" onClick={() => setZoomOpen(false)} aria-label="关闭预览">关闭</button>
        </div>
        <SafeImg className="product-zoom" src={imgSrc(images[imageIndex])} fallbackSrcs={variants.get(images[imageIndex])?.map(imgSrc)} alt={'商品图 ' + (imageIndex + 1)} />
        <div className="workspace-actions">
          <button className="btn" disabled={imageIndex === 0} onClick={() => setImageIndex(i => i - 1)}>上一张</button>
          <span>{imageIndex + 1} / {images.length}</span>
          <button className="btn" disabled={imageIndex === images.length - 1} onClick={() => setImageIndex(i => i + 1)}>下一张</button>
        </div>
      </div>
    </>}
  </div>;
}
