import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, attrValsText, formatPrice, formatTime, imgSrc } from '../api';
import type { ProductDetail as ProductDetailType, ProductStatus } from '../api';
import { ErrorBox, Loading, StatusBadge, SafeImg } from '../components';
import { ProductPhonePreview } from '../PhonePreview';

const NEXT: Record<ProductStatus, { to: ProductStatus; label: string } | null> = {
  draft: { to: 'pending_publish', label: '提交为待发布' },
  pending_publish: null,
  site_product: null,
};
const BACK: Record<ProductStatus, { to: ProductStatus; label: string } | null> = {
  draft: null,
  pending_publish: { to: 'draft', label: '退回草稿' },
  site_product: null,
};

export default function ProductDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [product, setProduct] = useState<ProductDetailType | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      setProduct(await api.product(id));
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function changeStatus(to: ProductStatus) {
    if (!id) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const updated = await api.setProductStatus(id, to);
      setProduct((prev) => (prev ? { ...prev, ...updated, skus: updated.skus ?? prev.skus } : updated));
      setSuccess('状态已更新');
    } catch (err) {
      setError(err instanceof Error ? err.message : '状态更新失败');
    } finally {
      setBusy(false);
    }
  }

  async function publish() {
    if (!id || !window.confirm('确认将此商品发布到 TikTok 店铺？成功后将取得平台商品 ID。')) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const result = await api.publishProduct(id);
      await load();
      setSuccess(`已发布到 TikTok，商品 ID：${result.tiktok_product_id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '发布失败');
    } finally { setBusy(false); }
  }

  if (loading) return <Loading />;
  if (!product) {
    return (
      <div>
        <ErrorBox message={error || '商品不存在'} />
        <Link to="/products">← 返回商品列表</Link>
      </div>
    );
  }

  const next = NEXT[product.status];
  const back = BACK[product.status];
  const images =
    product.images && product.images.length > 0
      ? product.images
      : product.main_image_url
        ? [product.main_image_url]
        : [];

  return (
    <div>
      <p>
        <Link to={product.status === 'site_product' ? '/products' : `/products?status=${product.status}`}>← 返回商品列表</Link>
      </p>
      <h1 className="page-title" style={{ fontSize: 18 }}>
        {product.title}{' '}
        <button className="btn small" onClick={() => navigate(`/products/${id}/edit`)}>编辑商品</button>{' '}
        <button className="btn small" onClick={() => navigate(`/products/${id}/optimize`)}>
          AI 优化
        </button>
      </h1>
      <ErrorBox message={error} />
      {success && <div className="alert success">{success}</div>}
      <div style={{ display: 'flex', gap: 18, alignItems: 'flex-start', flexWrap: 'wrap' }}>
      <div className="card" style={{ flex: '1 1 380px' }}>
        <dl className="kv">
          <dt>状态</dt>
          <dd>
            <StatusBadge status={product.status} />
          </dd>
          <dt>店铺</dt>
          <dd>{product.shop_name}</dd>
          <dt>价格</dt>
          <dd>{formatPrice(product.currency, product.price_min, product.price_max)}</dd>
          <dt>总库存</dt>
          <dd>{product.stock_total}</dd>
          <dt>来源</dt>
          <dd>
            {product.source}
            {product.from_plat ? ` · ${product.from_plat}` : ''}
          </dd>
          <dt>外部编码</dt>
          <dd className="mono">{product.ext_code ?? '-'}</dd>
          <dt>更新时间</dt>
          <dd>{formatTime(product.updated_at)}</dd>
        </dl>
        <div className="toolbar" style={{ marginBottom: 0 }}>
          {product.status === 'pending_publish' && <>
            <button className="btn primary" disabled={busy || !product.shop_id || !product.raw_payload?.tiktok_create} onClick={() => void publish()}>{busy ? '发布中…' : '发布到 TikTok'}</button>
            {(!product.shop_id || !product.raw_payload?.tiktok_create) && <span className="muted">发布资料待完善：需要目标店铺及平台类目、属性、图片资料。可退回草稿继续整理。</span>}
          </>}
          {back && (
            <button className="btn" disabled={busy} onClick={() => void changeStatus(back.to)}>
              {back.label}
            </button>
          )}
          {next && (
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => void changeStatus(next.to)}
            >
              {next.label}
            </button>
          )}
        </div>
      </div>
      <div>
        <div className="sub-text" style={{ textAlign: 'center', marginBottom: 8 }}>手机端展示效果</div>
        <ProductPhonePreview
          images={images}
          title={product.title}
          priceText={formatPrice(product.currency, product.price_min, product.price_max)}
          shopName={product.shop_name}
          descriptionHtml={product.desc_html || undefined}
        />
      </div>
      </div>

      {images.length > 0 && (
        <div className="card">
          <h3>商品图片</h3>
          <div className="img-grid">
            {images.map((src, i) => (
              <SafeImg key={i} src={imgSrc(src)} alt={`商品图 ${i + 1}`} />
            ))}
          </div>
        </div>
      )}

      {product.description && (
        <div className="card">
          <h3>商品描述</h3>
          <div style={{ whiteSpace: 'pre-wrap' }}>{product.description}</div>
        </div>
      )}

      <div className="card">
        <h3>SKU 列表（{product.skus?.length ?? 0}）</h3>
        {!product.skus || product.skus.length === 0 ? (
          <div className="empty">暂无 SKU</div>
        ) : (
          <div className="tbl-wrap"><table className="tbl">
            <thead>
              <tr>
                <th>图片</th>
                <th>SKU 编码</th>
                <th>规格</th>
                <th>售价</th>
                <th>成本价</th>
                <th>库存</th>
              </tr>
            </thead>
            <tbody>
              {product.skus.map((sku, i) => (
                <tr key={`${sku.sku_code}-${i}`}>
                  <td>
                    {sku.image_url ? <SafeImg className="thumb" src={imgSrc(sku.image_url)} alt="" /> : '-'}
                  </td>
                  <td className="mono">{sku.sku_code}</td>
                  <td>{attrValsText(sku.attr_vals)}</td>
                  <td>{sku.price_sale ?? '-'}</td>
                  <td>{sku.price_cost ?? '-'}</td>
                  <td>{sku.stock}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </div>
    </div>
  );
}
