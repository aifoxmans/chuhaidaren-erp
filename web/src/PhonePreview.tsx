import DOMPurify from 'dompurify';
import { useMemo, useState } from 'react';
import { SafeImg } from './components';
import { extractImageUrl, imgSrc, type ShowcaseProduct } from './api';

/**
 * 手机端展示效果预览：模拟 TikTok App 内的商品详情 / 带货内容 / 达人主页。
 * 只用真实字段渲染，缺失的字段直接不展示（不编造销量、点赞等数字；
 * 调用方有真实指标时通过 props 传入）。
 */

export function PhoneFrame({ children, dark }: { children: React.ReactNode; dark?: boolean }) {
  return (
    <div className={`phone-frame${dark ? ' dark' : ''}`}>
      <div className="phone-notch" />
      <div className="phone-statusbar">
        <span>9:41</span>
        <span className="phone-status-icons">5G ▰▰▰</span>
      </div>
      {children}
    </div>
  );
}

export interface PhoneAttrGroup {
  name: string;
  options: string[];
}

export function ProductPhonePreview({
  images,
  imageVariants,
  title,
  priceText,
  originalPriceText,
  soldText,
  shopName,
  attrGroups,
  selected,
  onSelect,
  descriptionHtml,
  imageIndex,
  onImageIndex,
}: {
  images: string[];
  imageVariants?: Map<string, string[]>;
  title: string;
  priceText: string;
  originalPriceText?: string;
  soldText?: string;
  shopName?: string;
  attrGroups?: PhoneAttrGroup[];
  selected?: Record<string, string>;
  onSelect?: (group: string, value: string) => void;
  descriptionHtml?: string;
  imageIndex?: number;
  onImageIndex?: (i: number) => void;
}) {
  const [innerIdx, setInnerIdx] = useState(0);
  const markup = useMemo(() => {
    if (!descriptionHtml || !/<\/?[a-z][^>]*>/i.test(descriptionHtml)) return null;
    return { __html: DOMPurify.sanitize(descriptionHtml, {
      ALLOWED_TAGS: ['p', 'br', 'div', 'span', 'b', 'strong', 'i', 'em', 'u', 's', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
        'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'blockquote', 'img', 'hr', 'sub', 'sup'],
      ALLOWED_ATTR: ['src', 'alt', 'colspan', 'rowspan'],
      ALLOW_DATA_ATTR: false,
    }) };
  }, [descriptionHtml]);
  const idx = imageIndex ?? innerIdx;
  const setIdx = onImageIndex ?? setInnerIdx;
  const imgs = images.length > 0 ? images : [''];
  const currentImage = imgs[Math.min(idx, imgs.length - 1)];
  return (
    <PhoneFrame>
      <div className="phone-scroll">
        <div className="pp-imgwrap">
          <SafeImg src={imgSrc(currentImage)} fallbackSrcs={imageVariants?.get(currentImage)?.map(imgSrc)} alt="" />
          <div className="pp-topbar">
            <span className="pp-circle">‹</span>
            <span className="pp-topbar-right">
              <span className="pp-circle">⌕</span>
              <span className="pp-circle">🛒</span>
              <span className="pp-circle">···</span>
            </span>
          </div>
          {imgs.length > 1 && (
            <>
              <div className="pp-counter">
                {Math.min(idx, imgs.length - 1) + 1}/{imgs.length}
              </div>
              <div className="pp-dots">
                {imgs.map((_, i) => (
                  <button
                    key={i}
                    className={i === idx ? 'on' : ''}
                    onClick={() => setIdx(i)}
                    aria-label={`图片 ${i + 1}`}
                  />
                ))}
              </div>
            </>
          )}
        </div>
        <div className="pp-body">
          {priceText && (
            <div className="pp-price-row">
              <span className="pp-price">{priceText}</span>
              {originalPriceText && <span className="pp-price-orig">{originalPriceText}</span>}
              {soldText && <span className="pp-sold">{soldText}</span>}
            </div>
          )}
          <div className="pp-title">{title}</div>
          {(attrGroups ?? []).map((g) => (
            <div key={g.name} className="pp-attr">
              <div className="pp-attr-name">
                {g.name}
                {selected?.[g.name] ? <span className="pp-attr-sel">：{selected[g.name]}</span> : null}
              </div>
              <div className="pp-pills">
                {g.options.map((o) => (
                  <button
                    key={o}
                    className={selected?.[g.name] === o ? 'active' : ''}
                    onClick={() => onSelect?.(g.name, o)}
                  >
                    {o}
                  </button>
                ))}
              </div>
            </div>
          ))}
          {shopName && (
            <div className="pp-shop">
              <div className="pp-shop-avatar">{shopName.slice(0, 1)}</div>
              <div className="pp-shop-info">
                <div className="pp-shop-name">{shopName}</div>
                <div className="pp-shop-sub">TikTok Shop 店铺</div>
              </div>
              <span className="pp-shop-btn">进店</span>
            </div>
          )}
          {descriptionHtml !== undefined && (
            <div className="pp-detail">
              <div className="pp-detail-head">商品详情</div>
              {markup
                ? <div className="pp-detail-html" dangerouslySetInnerHTML={markup} />
                : <div className="pp-detail-text">{descriptionHtml || '暂无商品描述'}</div>}
            </div>
          )}
        </div>
      </div>
      <div className="pp-actionbar">
        <div className="pp-action-icons">
          <span>🏠<em>店铺</em></span>
          <span>💬<em>客服</em></span>
        </div>
        <button className="pp-btn cart">加入购物车</button>
        <button className="pp-btn buy">立即购买</button>
      </div>
    </PhoneFrame>
  );
}

export function ContentPhonePreview({
  coverUrl,
  images,
  caption,
  authorName,
  authorAvatar,
  product,
  likesText,
  commentsText,
  sharesText,
  isPhoto,
}: {
  coverUrl?: string;
  images?: string[];
  caption: string;
  authorName?: string;
  authorAvatar?: string;
  product?: { image?: string; title: string; priceText?: string };
  likesText?: string;
  commentsText?: string;
  sharesText?: string;
  isPhoto?: boolean;
}) {
  const [idx, setIdx] = useState(0);
  const gallery = images && images.length > 0 ? images : coverUrl ? [coverUrl] : [''];
  return (
    <PhoneFrame dark>
      <div className="cp-stage">
        <SafeImg src={imgSrc(gallery[Math.min(idx, gallery.length - 1)])} alt="" />
        <div className="cp-topbar">
          <span>关注</span>
          <span className="on">推荐</span>
          <span>⌕</span>
        </div>
        {isPhoto && gallery.length > 1 && (
          <div className="pp-dots cp-dots">
            {gallery.map((_, i) => (
              <button
                key={i}
                className={i === idx ? 'on' : ''}
                onClick={() => setIdx(i)}
                aria-label={`图片 ${i + 1}`}
              />
            ))}
          </div>
        )}
        {!isPhoto && <div className="cp-play">▶</div>}
        <div className="cp-rail">
          <div className="cp-avatar">
            <SafeImg src={imgSrc(authorAvatar)} alt="" />
            <span className="cp-plus">+</span>
          </div>
          {likesText && (
            <div className="cp-act">
              <span className="cp-ico">♥</span>
              <span>{likesText}</span>
            </div>
          )}
          {commentsText && (
            <div className="cp-act">
              <span className="cp-ico">💬</span>
              <span>{commentsText}</span>
            </div>
          )}
          {sharesText && (
            <div className="cp-act">
              <span className="cp-ico">↗</span>
              <span>{sharesText}</span>
            </div>
          )}
        </div>
        <div className="cp-bottom">
          {authorName && <div className="cp-author">@{authorName}</div>}
          <div className="cp-caption">{caption}</div>
          <div className="cp-music">♪ 原创音乐 · {authorName ?? 'TikTok'}</div>
          {product && (
            <div className="cp-anchor">
              <SafeImg src={imgSrc(product.image)} alt="" />
              <div className="cp-anchor-info">
                <div className="cp-anchor-title">{product.title}</div>
                {product.priceText && <div className="cp-anchor-price">{product.priceText}</div>}
              </div>
              <span className="cp-anchor-btn">抢购</span>
            </div>
          )}
        </div>
        <div className="cp-progress">
          <span />
        </div>
      </div>
    </PhoneFrame>
  );
}

export function CreatorPhonePreview({
  name,
  avatarUrl,
  openId,
  products,
  children,
}: {
  name: string;
  avatarUrl?: string;
  openId?: string;
  products: ShowcaseProduct[];
  children: React.ReactNode;
}) {
  return (
    <PhoneFrame>
      <div className="phone-scroll">
        <div className="cr-head">
          <div className="cr-topbar">
            <span>‹</span>
            <span className="cr-name">{name}</span>
            <span>···</span>
          </div>
          <div className="cr-avatar">
            <SafeImg src={imgSrc(avatarUrl)} alt="" />
          </div>
          <div className="cr-id">{openId ? `@${openId}` : `@${name}`}</div>
          <div className="cr-actions">
            <button className="cr-follow">关注</button>
            <button className="cr-msg">私信</button>
          </div>
        </div>
        <div className="cr-tabs">
          <span>作品</span>
          <span className="on">橱窗</span>
          <span>喜欢</span>
        </div>
        {products.length > 0 && (
          <div className="cr-grid">
            {products.map(product => {
              const custom = extractImageUrl({ image: product.addition?.customized_main_images });
              const main = extractImageUrl({ image: product.main_images }) || extractImageUrl(product);
              return <div className="cr-product" key={product.id}>
                <SafeImg src={imgSrc(custom || main)} fallbackSrcs={custom && main ? [imgSrc(main)] : []}
                  alt={product.title || '橱窗商品'} loading="lazy" />
                {product.title && <span>{product.title}</span>}
              </div>;
            })}
          </div>
        )}
        <div className="cr-pagination">{children}</div>
      </div>
    </PhoneFrame>
  );
}
