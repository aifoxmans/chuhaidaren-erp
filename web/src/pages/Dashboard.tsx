import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, formatTime } from '../api';
import type { SyncJob } from '../api';
import { ErrorBox, Loading, StatusBadge, triggerLabel } from '../components';

interface Stats {
  shops: number;
  draft: number;
  pending: number;
  site: number;
  orders: number;
}

export default function Dashboard() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [jobs, setJobs] = useState<SyncJob[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const [shops, draft, pending, site, orders, jobsRes] = await Promise.all([
          api.shops(),
          api.products({ status: 'draft', page: 1, page_size: 1 }),
          api.products({ status: 'pending_publish', page: 1, page_size: 1 }),
          api.products({ status: 'site_product', page: 1, page_size: 1 }),
          api.orders({ page: 1, page_size: 1 }),
          api.syncJobs().catch(() => [] as SyncJob[]),
        ]);
        setStats({
          shops: shops.length,
          draft: draft.total,
          pending: pending.total,
          site: site.total,
          orders: orders.total,
        });
        const list = Array.isArray(jobsRes) ? jobsRes : jobsRes.items;
        setJobs(list.slice(0, 10));
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载失败');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  if (loading) return <Loading />;

  return (
    <div>
      <h1 className="page-title">概览</h1>
      <ErrorBox message={error} />
      {stats && (
        <div className="stat-grid">
          <div className="stat-card">
            <div className="label">已授权店铺</div>
            <div className="num">{stats.shops}</div>
            <Link to="/shops">去管理店铺 →</Link>
          </div>
          <div className="stat-card">
            <div className="label">草稿产品</div>
            <div className="num">{stats.draft}</div>
            <Link to="/products?status=draft">查看草稿 →</Link>
          </div>
          <div className="stat-card">
            <div className="label">待发布产品</div>
            <div className="num">{stats.pending}</div>
            <Link to="/products?status=pending_publish">查看待发布 →</Link>
          </div>
          <div className="stat-card">
            <div className="label">站点产品</div>
            <div className="num">{stats.site}</div>
            <Link to="/products?status=site_product">查看站点产品 →</Link>
          </div>
          <div className="stat-card">
            <div className="label">订单总数</div>
            <div className="num">{stats.orders}</div>
            <Link to="/orders">查看订单 →</Link>
          </div>
        </div>
      )}
      <div className="card">
        <h3>最近同步任务</h3>
        {jobs.length === 0 ? (
          <div className="empty">暂无同步任务，去店铺页发起商品 / 订单同步</div>
        ) : (
          <table className="tbl">
            <thead>
              <tr>
                <th>任务 ID</th>
                <th>类型</th>
                <th>触发</th>
                <th>店铺</th>
                <th>状态</th>
                <th>创建时间</th>
                <th>完成时间</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((job, i) => (
                <tr key={job.id ?? job.job_id ?? i}>
                  <td className="mono">{job.id ?? job.job_id ?? '-'}</td>
                  <td>{job.type ?? job.job_type ?? job.kind ?? '-'}</td>
                  <td>{triggerLabel(job.trigger)}</td>
                  <td>{job.shop_name ?? job.shop_id ?? '-'}</td>
                  <td>
                    <StatusBadge status={job.status} />
                  </td>
                  <td>{formatTime(job.created_at ?? job.started_at)}</td>
                  <td>{formatTime(job.finished_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
