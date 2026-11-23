import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';
import type { AdminOverview as Overview } from '../../api';
import { ErrorBox, Loading } from '../../components';

export default function AdminOverview() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        setData(await api.adminOverview());
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载失败');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  if (loading) return <Loading />;

  const cards: { label: string; num: number; to?: string }[] = data
    ? [
        { label: '租户总数', num: data.tenants, to: '/admin/tenants' },
        { label: '店铺总数', num: data.shops, to: '/admin/shops' },
        { label: '产品总数', num: data.products, to: '/admin/products' },
        { label: '订单总数', num: data.orders, to: '/admin/orders' },
        { label: '近 24h API 调用', num: data.api_logs_24h, to: '/admin/api-logs' },
        { label: '近 24h API 失败', num: data.api_log_failures_24h, to: '/admin/api-logs' },
        { label: '近 24h Webhook 事件', num: data.webhook_events_24h, to: '/admin/webhooks' },
        { label: '待处理同步任务', num: data.pending_jobs, to: '/admin/sync-jobs' },
        { label: '近 24h 失败任务', num: data.failed_jobs_24h, to: '/admin/sync-jobs' },
      ]
    : [];

  return (
    <div>
      <h1 className="page-title">平台总览</h1>
      <ErrorBox message={error} />
      {data && (
        <div className="stat-grid">
          {cards.map((c) => (
            <div className="stat-card" key={c.label}>
              <div className="label">{c.label}</div>
              <div className="num">{c.num}</div>
              {c.to && <Link to={c.to}>查看明细 →</Link>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
