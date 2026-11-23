import { useCallback, useEffect, useState } from 'react';
import { api, formatTime } from '../../api';
import type { AdminShop } from '../../api';
import { ErrorBox, Loading, StatusBadge } from '../../components';

export default function AdminShops() {
  const [items, setItems] = useState<AdminShop[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setItems(await api.adminShops());
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <h1 className="page-title">全部店铺</h1>
      <ErrorBox message={error} />
      <div className="toolbar">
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
                <th>店铺</th>
                <th>租户</th>
                <th>平台</th>
                <th>区域</th>
                <th>状态</th>
                <th>上次产品同步</th>
                <th>上次订单同步</th>
                <th>Token 到期</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && (
                <tr>
                  <td colSpan={8}>
                    <div className="empty">暂无店铺</div>
                  </td>
                </tr>
              )}
              {items.map((s) => (
                <tr key={s.id}>
                  <td>
                    <div>{s.shop_name || '-'}</div>
                    <div className="mono muted">{s.shop_id_external}</div>
                  </td>
                  <td>{s.tenant_name}</td>
                  <td>{s.platform_code}</td>
                  <td>{s.region}</td>
                  <td>
                    <StatusBadge status={s.status} />
                  </td>
                  <td>{formatTime(s.last_product_sync_at)}</td>
                  <td>{formatTime(s.last_order_sync_at)}</td>
                  <td>{formatTime(s.token_expires_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
