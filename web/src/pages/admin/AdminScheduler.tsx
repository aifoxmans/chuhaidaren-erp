import { useCallback, useEffect, useState } from 'react';
import { api, formatTime } from '../../api';
import type { SchedulerItem } from '../../api';
import { ErrorBox, Loading, StatusBadge } from '../../components';

export default function AdminScheduler() {
  const [items, setItems] = useState<SchedulerItem[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.adminScheduler();
      setItems(res.items);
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
      <h1 className="page-title">调度状态</h1>
      <p className="page-desc">每个店铺的最近同步时间与待处理任务数，用于巡检定时调度是否正常。</p>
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
                <th>状态</th>
                <th>上次产品同步</th>
                <th>上次订单同步</th>
                <th>待处理任务</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && (
                <tr>
                  <td colSpan={6}>
                    <div className="empty">暂无店铺调度数据</div>
                  </td>
                </tr>
              )}
              {items.map((s) => (
                <tr key={s.shop_id}>
                  <td>{s.shop_name || s.shop_id}</td>
                  <td>{s.tenant_name}</td>
                  <td>
                    <StatusBadge status={s.status} />
                  </td>
                  <td>{formatTime(s.last_product_sync_at)}</td>
                  <td>{formatTime(s.last_order_sync_at)}</td>
                  <td>{s.pending_jobs}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
