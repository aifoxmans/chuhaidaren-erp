import { useCallback, useEffect, useState } from 'react';
import { api, formatTime } from '../../api';
import type { AdminOrder } from '../../api';
import { ErrorBox, Loading, StatusBadge } from '../../components';

export default function AdminOrders() {
  const [items, setItems] = useState<AdminOrder[]>([]);
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.adminOrders({ q: q || undefined });
      setItems(res.items);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [q]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <h1 className="page-title">全部订单</h1>
      <ErrorBox message={error} />
      <div className="toolbar">
        <input
          className="input"
          placeholder="搜索订单号"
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
                <th>TikTok 订单号</th>
                <th>租户</th>
                <th>店铺</th>
                <th>状态</th>
                <th>金额</th>
                <th>下单时间</th>
                <th>平台更新时间</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && (
                <tr>
                  <td colSpan={7}>
                    <div className="empty">暂无订单</div>
                  </td>
                </tr>
              )}
              {items.map((o) => (
                <tr key={o.id}>
                  <td className="mono">{o.tiktok_order_id}</td>
                  <td>{o.tenant_name}</td>
                  <td>{o.shop_name}</td>
                  <td>
                    <StatusBadge status={o.status} />
                  </td>
                  <td>
                    {o.currency} {o.total_amount}
                  </td>
                  <td>{formatTime(o.platform_create_time)}</td>
                  <td>{formatTime(o.platform_update_time)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
