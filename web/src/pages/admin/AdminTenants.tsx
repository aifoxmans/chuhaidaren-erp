import { useCallback, useEffect, useState } from 'react';
import { api, formatTime } from '../../api';
import type { AdminTenant } from '../../api';
import { ErrorBox, Loading, StatusBadge } from '../../components';

export default function AdminTenants() {
  const [items, setItems] = useState<AdminTenant[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setItems(await api.adminTenants());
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
      <h1 className="page-title">全部租户</h1>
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
                <th>租户名称</th>
                <th>Slug</th>
                <th>状态</th>
                <th>用户数</th>
                <th>店铺数</th>
                <th>创建时间</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && (
                <tr>
                  <td colSpan={6}>
                    <div className="empty">暂无租户</div>
                  </td>
                </tr>
              )}
              {items.map((t) => (
                <tr key={t.id}>
                  <td>{t.name}</td>
                  <td className="mono">{t.slug}</td>
                  <td>
                    <StatusBadge status={t.status} />
                  </td>
                  <td>{t.user_count}</td>
                  <td>{t.shop_count}</td>
                  <td>{formatTime(t.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
