import { Fragment, useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, attrValsText, currencySymbol, formatDateTime, formatPrice, formatTime, imgSrc } from '../api';
import type {
  ProductListItem,
  ProductStatus,
  ProductTab,
  ProductTabCounts,
  Shop,
  SiteProductItem,
  SiteProductSku,
} from '../api';
import { ErrorBox, Loading, Pagination, StatusBadge } from '../components';

const PAGE_SIZE = 100;

export default function Products() {
  const [searchParams] = useSearchParams();
  // 带 ?status= 的旧入口（工作台跳转）直达草稿流；无参数时默认站点商品模式
  const [mode, setMode] = useState<'site' | 'draft'>(() =>
    searchParams.get('status') ? 'draft' : 'site',
  );
  const [shops, setShops] = useState<Shop[]>([]);

  useEffect(() => {
    api
      .shops()
      .then(setShops)
      .catch(() => setShops([]));
  }, []);

  return (
    <div>
      <h1 className="page-title">商品列表</h1>
      <div className="seg">
        <button className={mode === 'site' ? 'active' : ''} onClick={() => setMode('site')}>
          站点商品
        </button>
        <button className={mode === 'draft' ? 'active' : ''} onClick={() => setMode('draft')}>
          草稿/待发布
        </button>
      </div>
      {mode === 'site' ? <SiteProducts shops={shops} /> : <DraftProducts shops={shops} />}
    </div>
  );
}

/* ================= 站点商品（官方卖家中心风格） ================= */

const SITE_TABS: { key: ProductTab; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'live', label: '在售' },
  { key: 'review', label: '审核中' },
  { key: 'attention', label: '需要关注' },
  { key: 'deactivated', label: '已下架' },
  { key: 'tikdraft', label: '草稿' },
  { key: 'deleted', label: '已删除' },
];

const EMPTY_TAB_COUNTS: ProductTabCounts = {
  all: 0,
  live: 0,
  review: 0,
  attention: 0,
  deactivated: 0,
  tikdraft: 0,
  deleted: 0,
};

const TT_STATUS_LABEL: Record<string, string> = {
  ACTIVATE: '在售',
  PENDING: '审核中',
  FAILED: '需要关注',
  FREEZE: '需要关注',
  SELLER_DEACTIVATED: '已下架',
  PLATFORM_DEACTIVATED: '已下架',
  DRAFT: '草稿',
  DELETED: '已删除',
};

/** SKU 规格文本：attr_vals 数组拼「{attrName}: {attrVal}」，以 / 连接；为空回退 sku_code */
function skuSpecText(sku: SiteProductSku): string {
  const av = sku.attr_vals;
  if (Array.isArray(av) && av.length > 0) {
    const parts = av
      .map((a) => {
        if (a && typeof a === 'object') {
          const o = a as Record<string, unknown>;
          const name = o.attrName ?? o.name ?? '';
          const val = o.attrVal ?? o.value ?? '';
          if (name || val) return `${String(name)}: ${String(val)}`;
        }
        const t = attrValsText(a);
        return t === '-' ? '' : t;
      })
      .filter(Boolean);
    if (parts.length > 0) return parts.join(' / ');
  } else if (av !== null && av !== undefined) {
    const t = attrValsText(av);
    if (t && t !== '-') return t;
  }
  return sku.sku_code || '-';
}

function sitePriceText(p: SiteProductItem): string {
  if (p.price_min === null || p.price_min === undefined) return '-';
  const sym = currencySymbol(p.currency);
  if (p.price_max !== null && p.price_max !== undefined && p.price_max !== p.price_min) {
    return `${sym}${p.price_min.toFixed(2)} ~ ${sym}${p.price_max.toFixed(2)}`;
  }
  return `${sym}${p.price_min.toFixed(2)}`;
}

function SiteProducts({ shops }: { shops: Shop[] }) {
  const navigate = useNavigate();
  const [items, setItems] = useState<SiteProductItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [tab, setTab] = useState<ProductTab>('live');
  const [tabCounts, setTabCounts] = useState<ProductTabCounts>(EMPTY_TAB_COUNTS);
  const [q, setQ] = useState('');
  const [shopId, setShopId] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [opsBusy, setOpsBusy] = useState('');

  async function toggleDelete(p: SiteProductItem) {
    const isDeleted = p.tiktok_status === 'DELETED';
    if (!window.confirm(isDeleted ? `确认在 TikTok 恢复商品「${p.title}」？` : `确认在 TikTok 删除商品「${p.title}」？删除后可在已删除页签恢复。`)) return;
    setOpsBusy(p.id);
    setError('');
    try {
      if (isDeleted) {
        await api.opsRecoverProduct(p.id);
      } else {
        await api.opsDeleteProduct(p.id);
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setOpsBusy('');
    }
  }

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.productsOfficial({
        tab,
        shop_id: shopId || undefined,
        q: q || undefined,
        page,
        page_size: PAGE_SIZE,
      });
      setItems(res.items);
      setTotal(res.total);
      setTabCounts(res.tab_counts);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [tab, shopId, q, page]);

  useEffect(() => {
    void load();
  }, [load]);

  function changeTab(key: ProductTab) {
    setTab(key);
    setPage(1);
    setExpanded(new Set());
  }

  function toggleExpand(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div>
      <div className="tabs">
        {SITE_TABS.map((t) => (
          <button
            key={t.key}
            className={tab === t.key ? 'active' : ''}
            onClick={() => changeTab(t.key)}
          >
            {t.label}
            {t.key !== 'all' && tabCounts[t.key] > 0 ? (
              <span className="tab-num">{tabCounts[t.key]}</span>
            ) : null}
          </button>
        ))}
      </div>
      <ErrorBox message={error} />
      <div className="toolbar">
        <input
          className="input"
          placeholder="商品名称、ID 或 SKU"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
          style={{ width: 280 }}
        />
        <select
          className="input"
          value={shopId}
          onChange={(e) => {
            setShopId(e.target.value);
            setPage(1);
          }}
        >
          <option value="">全部店铺</option>
          {shops.map((s) => (
            <option key={s.id} value={s.id}>
              {s.shop_name || s.shop_id_external}
            </option>
          ))}
        </select>
        <button className="btn" onClick={() => void load()}>
          刷新
        </button>
      </div>
      {loading ? (
        <Loading />
      ) : (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>商品</th>
                <th>表现</th>
                <th>状态</th>
                <th>库存</th>
                <th>价格</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && (
                <tr>
                  <td colSpan={6}>
                    <div className="empty">暂无商品</div>
                  </td>
                </tr>
              )}
              {items.map((p) => {
                const isLive = p.tiktok_status === 'ACTIVATE';
                const statusText = p.tiktok_status
                  ? (TT_STATUS_LABEL[p.tiktok_status] ?? p.tiktok_status)
                  : '--';
                const isExpanded = expanded.has(p.id);
                return (
                  <Fragment key={p.id}>
                    <tr>
                      <td>
                        <div className="cell-flex">
                          {p.main_image_url ? (
                            <img className="thumb" src={imgSrc(p.main_image_url)} alt="" />
                          ) : (
                            <div className="thumb" />
                          )}
                          <div className="title-cell">
                            <div className="truncate-line" title={p.title}>{p.title}</div>
                            <div className="sub-text">ID:{p.tiktok_product_id ?? '--'}</div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <div className="sub-text dark">已售出 {p.sold_count} 件</div>
                        <div className="sub-text">
                          销售额：
                          {p.sales_amount !== null && p.sales_amount !== undefined
                            ? `${currencySymbol(p.currency)}${p.sales_amount.toFixed(2)}`
                            : '--'}
                        </div>
                      </td>
                      <td>
                        <div>
                          {isLive ? <span className="dot green" /> : null}
                          {statusText}
                        </div>
                        <div className="sub-text">{formatDateTime(p.updated_at)}</div>
                      </td>
                      <td>{p.stock_total}</td>
                      <td>
                        <div>{sitePriceText(p)}</div>
                        {p.promo_price !== null && p.promo_price !== undefined ? (
                          <div className="sub-text">
                            促销价：{currencySymbol(p.currency)}
                            {p.promo_price.toFixed(2)}
                          </div>
                        ) : null}
                      </td>
                      <td>
                        <button
                          className="btn small"
                          onClick={() => navigate(`/products/${p.id}`)}
                        >
                          详情
                        </button>{' '}
                        <button
                          className="btn small"
                          onClick={() => navigate(`/products/${p.id}/optimize`)}
                        >
                          AI 优化
                        </button>{' '}
                        <button
                          className="btn small"
                          disabled={opsBusy !== ''}
                          onClick={() => void toggleDelete(p)}
                        >
                          {opsBusy === p.id ? '处理中…' : p.tiktok_status === 'DELETED' ? '恢复' : '删除'}
                        </button>
                      </td>
                    </tr>
                    {p.sku_count > 0 && (
                      <tr className="sku-toggle-row">
                        <td colSpan={6}>
                          <div className="sku-toggle-bar">
                            <span className="muted">{p.sku_count} 个库存单位</span>
                            <button
                              className="link-btn"
                              onClick={() => toggleExpand(p.id)}
                            >
                              {isExpanded ? '收起' : '展开'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    )}
                    {p.sku_count > 0 && isExpanded && (
                      <tr className="sku-sub-row">
                        <td colSpan={6}>
                          <table className="tbl sub">
                            <thead>
                              <tr>
                                <th>图片</th>
                                <th>规格</th>
                                <th>价格</th>
                                <th>库存</th>
                              </tr>
                            </thead>
                            <tbody>
                              {p.skus.map((sku, i) => (
                                <tr key={sku.tiktok_sku_id ?? sku.sku_code ?? i}>
                                  <td>
                                    {sku.image_url ? (
                                      <img className="thumb small" src={imgSrc(sku.image_url)} alt="" />
                                    ) : (
                                      <div className="thumb small" />
                                    )}
                                  </td>
                                  <td>{skuSpecText(sku)}</td>
                                  <td>
                                    {sku.price_sale !== null && sku.price_sale !== undefined
                                      ? `${currencySymbol(p.currency)}${sku.price_sale.toFixed(2)}`
                                      : '-'}
                                  </td>
                                  <td>{sku.stock}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          <Pagination page={page} pageSize={PAGE_SIZE} total={total} onChange={setPage} />
        </div>
      )}
    </div>
  );
}

/* ================= 草稿 / 待发布（原有实现，保持不变） ================= */

const TABS: { key: ProductStatus; label: string }[] = [
  { key: 'draft', label: '草稿产品' },
  { key: 'pending_publish', label: '待发布' },
  { key: 'site_product', label: '站点产品' },
];

function isStatus(v: string | null): v is ProductStatus {
  return v === 'draft' || v === 'pending_publish' || v === 'site_product';
}

function DraftProducts({ shops }: { shops: Shop[] }) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const statusParam = searchParams.get('status');
  const status: ProductStatus = isStatus(statusParam) ? statusParam : 'draft';

  const [items, setItems] = useState<ProductListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [shopId, setShopId] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.products({
        status,
        shop_id: shopId || undefined,
        q: q || undefined,
        page,
        page_size: PAGE_SIZE,
      });
      setItems(res.items);
      setTotal(res.total);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [status, shopId, q, page]);

  useEffect(() => {
    void load();
  }, [load]);

  function changeTab(key: ProductStatus) {
    setPage(1);
    setSearchParams({ status: key });
  }

  return (
    <div>
      <div className="tabs">
        {TABS.map((t) => (
          <button
            key={t.key}
            className={status === t.key ? 'active' : ''}
            onClick={() => changeTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <ErrorBox message={error} />
      <div className="toolbar">
        <input
          className="input"
          placeholder="搜索商品标题 / 编码"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
          style={{ width: 280 }}
        />
        <select
          className="input"
          value={shopId}
          onChange={(e) => {
            setShopId(e.target.value);
            setPage(1);
          }}
        >
          <option value="">全部店铺</option>
          {shops.map((s) => (
            <option key={s.id} value={s.id}>
              {s.shop_name || s.shop_id_external}
            </option>
          ))}
        </select>
        <button className="btn" onClick={() => void load()}>
          刷新
        </button>
      </div>
      {loading ? (
        <Loading />
      ) : (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>商品</th>
                <th>店铺</th>
                <th>价格</th>
                <th>库存</th>
                <th>SKU 数</th>
                <th>来源</th>
                <th>状态</th>
                <th>更新时间</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && (
                <tr>
                  <td colSpan={8}>
                    <div className="empty">暂无商品</div>
                  </td>
                </tr>
              )}
              {items.map((p) => (
                <tr key={p.id} className="clickable" onClick={() => navigate(`/products/${p.id}`)}>
                  <td>
                    <div className="cell-flex">
                      {p.main_image_url ? (
                        <img className="thumb" src={imgSrc(p.main_image_url)} alt="" />
                      ) : (
                        <div className="thumb" />
                      )}
                      <div>
                        <div>{p.title}</div>
                        <div className="mono muted">{p.ext_code ?? p.id}</div>
                      </div>
                    </div>
                  </td>
                  <td>{p.shop_name}</td>
                  <td>{formatPrice(p.currency, p.price_min, p.price_max)}</td>
                  <td>{p.stock_total}</td>
                  <td>{p.sku_count}</td>
                  <td>
                    {p.source}
                    {p.from_plat ? <span className="muted"> · {p.from_plat}</span> : null}
                  </td>
                  <td>
                    <StatusBadge status={p.status} />
                  </td>
                  <td>{formatTime(p.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pagination page={page} pageSize={PAGE_SIZE} total={total} onChange={setPage} />
        </div>
      )}
    </div>
  );
}
