import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, imgSrc } from '../api';
import type { Shop, SiteProductItem } from '../api';
import { ErrorBox, Loading, SafeImg } from '../components';

export default function Ratings() {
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
      <h1 className="page-title">商品评分</h1>
      <div className="sub-text" style={{ marginBottom: 12 }}>
        官方商品评分（买家评价/星级）为平台内部数据：本应用已核查的 31 个 scope 中无商品评价接口，商品同步数据也不含评分字段，因此下列评分/评价数暂无法获取（显示 —），不编造。买家评价请在官方 Seller Center 的商品评分页查看。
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
              <tr><th>商品</th><th>评分</th><th>评价数</th><th>已售</th></tr>
            </thead>
            <tbody>
              {items.map((p) => (
                <tr key={p.id}>
                  <td>
                    <div className="cell-flex">
                      <SafeImg className="thumb" src={imgSrc(p.main_image_url)} alt="" />
                      <button className="link-btn" style={{ textAlign: 'left' }} onClick={() => navigate(`/products/${p.id}`)}>
                        <span className="truncate-line" title={p.title}>{p.title}</span>
                      </button>
                    </div>
                  </td>
                  <td className="muted">—</td>
                  <td className="muted">—</td>
                  <td>{p.sold_count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
