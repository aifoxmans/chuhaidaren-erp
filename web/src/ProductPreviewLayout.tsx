import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { productImageVariants } from './imageSources';
import { api, formatPrice } from './api';
import type { ProductDetail } from './api';
import { ProductPhonePreview } from './PhonePreview';
import { usePreviewSkus } from './previewSkus';

interface PreviewProps {
  product: ProductDetail;
  title: string;
  description: string;
  imageIndex?: number;
  onImageIndex?: (index: number) => void;
}

export function ProductPreview({ product, title, description, imageIndex, onImageIndex }: PreviewProps) {
  const images = product.images?.length ? product.images : product.main_image_url ? [product.main_image_url] : [];
  const variants = useMemo(() => productImageVariants(product.raw_payload), [product.raw_payload]);
  const { attrGroups, pvSku, pvSel, setPvSel } = usePreviewSkus(product);
  const price = pvSku?.price_sale;
  const priceText = price == null
    ? formatPrice(product.currency, product.price_min, product.price_max)
    : formatPrice(product.currency, price);
  return <ProductPhonePreview images={images} imageVariants={variants} title={title} priceText={priceText} shopName={product.shop_name}
    descriptionHtml={description} imageIndex={imageIndex} onImageIndex={onImageIndex}
    attrGroups={attrGroups} selected={pvSel} onSelect={(name, value) => setPvSel(prev => ({ ...prev, [name]: value }))} />;
}

// Optimization context contains the editable copy; the catalog supplies the gallery and SKUs.
export function useOptimizationPhonePreview(id: string, title?: string, description?: string) {
  const [product, setProduct] = useState<ProductDetail | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setError(false);
    api.product(id).then(value => { if (active) setProduct(value); })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [id, attempt]);
  if (error) return <div className="empty">商品预览加载失败 <button className="btn small" onClick={() => setAttempt(n => n + 1)}>重试</button></div>;
  if (!product || product.id !== id) return <div className="empty" role="status">正在加载商品预览…</div>;
  return <ProductPreview key={id} product={product} title={title ?? product.title}
    description={description ?? product.desc_html ?? product.description ?? ''} />;
}

export function ProductPreviewLayout({ children, preview, version }: { children: ReactNode; preview: ReactNode; version?: string }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const panelId = useId();
  const rail = useRef<HTMLElement>(null);
  function scrollPhone(toDescription: boolean) {
    const scroller = rail.current?.querySelector('.phone-scroll');
    if (!scroller) return;
    const detail = toDescription && scroller.querySelector('.pp-detail');
    scroller.scrollTop = detail
      ? scroller.scrollTop + detail.getBoundingClientRect().top - scroller.getBoundingClientRect().top
      : 0;
  }
  return <div className="product-preview-layout">
    <div className="product-preview-main">{children}</div>
    <aside ref={rail} className="product-phone-rail" aria-label="手机预览">
      <div className="product-phone-heading">
        <h2>手机预览</h2>
        {version && <span className="sub-text">{version}</span>}
        <button type="button" className="btn small phone-rail-toggle" aria-expanded={mobileOpen}
          aria-controls={panelId} onClick={() => setMobileOpen(open => !open)}>{mobileOpen ? '收起预览' : '展开预览'}</button>
      </div>
      <div id={panelId} className={'product-phone-content' + (mobileOpen ? ' expanded' : '')}>
        {preview}
        <div className="phone-preview-navigation">
          <button className="btn small" onClick={() => scrollPhone(false)}>商品首屏</button>
          <button className="btn small" onClick={() => scrollPhone(true)}>详情描述</button>
        </div>
      </div>
    </aside>
  </div>;
}
