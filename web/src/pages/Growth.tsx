import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, currencySymbol, imgSrc } from '../api';
import type { Shop, SiteProductItem } from '../api';
import { ErrorBox, Loading, SafeImg } from '../components';

export default function Growth() {
  const [shops, setShops] = useState<Shop[]>([]);
  useEffect(() => {
    api.shops().then(setShops).catch(() => setShops([]));
  }, []);
  const navigate = useNavigate();
  const [shopId, setShopId] = useState('');
  const [items, setItems] = useState<SiteProductItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.productsOfficial({
        tab: 'live',
        shop_id: shopId || undefined,
        page: 1,
        page_size: 100,
        sort: 'sold_desc',
      });
      setItems(res.items);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [shopId]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <h1 className="page-title">商品成长</h1>
      <div className="sub-text" style={{ marginBottom: 12 }}>
        官方「商品成长状态」为平台内部评估（本店在官方页实测全部为 --），无开放接口；ERP 此处展示本地订单聚合的真实销售表现（已售/销售额）作为成长参考，成长状态列保持 —，不编造。
      </div>
      <ErrorBox message={error} />
      <div className="toolbar">
        <select value={shopId} onChange={(e) => setShopId(e.target.value)}>
          <option value="">全部店铺</option>
          {shops.map((s) => (
            <option key={s.id} value={s.id}>{s.shop_name || s.shop_id_external}</option>
          ))}
        </select>
        <div className="spacer" />
        <button className="btn" onClick={() => void load()}>刷新</button>
      </div>
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        {loading ? (
          <Loading />
        ) : items.length === 0 ? (
          <div className="empty">暂无在售商品</div>
        ) : (
          <table className="table">
            <thead>
              <tr><th>商品</th><th>已售出</th><th>销售额</th><th>商品成长状态</th><th>操作</th></tr>
            </thead>
            <tbody>
              {items.map((p) => (
                <tr key={p.id}>
                  <td>
                    <div className="cell-flex">
                      <SafeImg className="thumb" src={imgSrc(p.main_image_url)} alt="" />
                      <span className="truncate-line" title={p.title}>{p.title}</span>
                    </div>
                  </td>
                  <td>{p.sold_count} 件</td>
                  <td>{p.sales_amount !== null ? `${currencySymbol(p.currency)}${p.sales_amount.toFixed(2)}` : '—'}</td>
                  <td className="muted">—（官方未开放）</td>
                  <td>
                    <button className="btn small" onClick={() => navigate(`/products/${p.id}/optimize`)}>
                      去优化
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
