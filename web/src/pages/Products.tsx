import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, formatPrice, formatTime } from '../api';
import type { ProductListItem, ProductStatus, Shop } from '../api';
import { ErrorBox, Loading, Pagination, StatusBadge } from '../components';

const TABS: { key: ProductStatus; label: string }[] = [
  { key: 'draft', label: '草稿产品' },
  { key: 'pending_publish', label: '待发布' },
  { key: 'site_product', label: '站点产品' },
];
const PAGE_SIZE = 20;

function isStatus(v: string | null): v is ProductStatus {
  return v === 'draft' || v === 'pending_publish' || v === 'site_product';
}

export default function Products() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const statusParam = searchParams.get('status');
  const status: ProductStatus = isStatus(statusParam) ? statusParam : 'draft';

  const [items, setItems] = useState<ProductListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [shopId, setShopId] = useState('');
  const [shops, setShops] = useState<Shop[]>([]);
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

  useEffect(() => {
    api
      .shops()
      .then(setShops)
      .catch(() => setShops([]));
  }, []);

  function changeTab(key: ProductStatus) {
    setPage(1);
    setSearchParams({ status: key });
  }

  return (
    <div>
      <h1 className="page-title">商品列表</h1>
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
                    <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                      {p.main_image_url ? (
                        <img className="thumb" src={p.main_image_url} alt="" />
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
