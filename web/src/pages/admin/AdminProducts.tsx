import { useCallback, useEffect, useState } from 'react';
import { api, formatTime, imgSrc } from '../../api';
import type { AdminProduct } from '../../api';
import { ErrorBox, Loading, StatusBadge, SafeImg } from '../../components';

export default function AdminProducts() {
  const [items, setItems] = useState<AdminProduct[]>([]);
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.adminProducts({
        status: status || undefined,
        q: q || undefined,
      });
      setItems(res.items);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [status, q]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <h1 className="page-title">全部产品</h1>
      <ErrorBox message={error} />
      <div className="toolbar">
        <select className="input" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">全部状态</option>
          <option value="draft">草稿产品</option>
          <option value="pending_publish">待发布</option>
          <option value="site_product">站点产品</option>
        </select>
        <input
          className="input"
          placeholder="搜索商品标题"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={{ width: 280 }}
        />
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
                <th>租户</th>
                <th>店铺</th>
                <th>价格</th>
                <th>库存</th>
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
                <tr key={p.id}>
                  <td>
                    <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                      {p.main_image_url ? (
                        <SafeImg className="thumb" src={imgSrc(p.main_image_url)} alt="" />
                      ) : (
                        <div className="thumb" />
                      )}
                      <div>{p.title}</div>
                    </div>
                  </td>
                  <td>{p.tenant_name}</td>
                  <td>{p.shop_name}</td>
                  <td>
                    {p.price_min === null
                      ? '-'
                      : p.price_max !== null && p.price_max !== p.price_min
                        ? `${p.price_min} ~ ${p.price_max}`
                        : p.price_min}
                  </td>
                  <td>{p.stock_total}</td>
                  <td>{p.source}</td>
                  <td>
                    <StatusBadge status={p.status} />
                  </td>
                  <td>{formatTime(p.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
