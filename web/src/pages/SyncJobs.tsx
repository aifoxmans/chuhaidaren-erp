import { useCallback, useEffect, useState } from 'react';
import { api, formatTime } from '../api';
import type { AdminSyncJob, SyncJob } from '../api';
import { ErrorBox, Loading, StatusBadge, triggerLabel } from '../components';

interface Row {
  id: string;
  tenant_name?: string;
  shop_id?: string | null;
  shop_name?: string;
  kind: string;
  trigger?: string | null;
  status: string;
  fetched_count?: number;
  upserted_count?: number;
  error?: string | null;
  created_at?: string;
}

function toRow(job: SyncJob | AdminSyncJob): Row {
  const adminJob = job as AdminSyncJob;
  const tenantJob = job as SyncJob;
  return {
    id: job.id ?? tenantJob.job_id ?? '',
    tenant_name: adminJob.tenant_name,
    shop_id: job.shop_id,
    shop_name: tenantJob.shop_name,
    kind: tenantJob.kind ?? tenantJob.type ?? tenantJob.job_type ?? adminJob.kind ?? '-',
    trigger: job.trigger,
    status: job.status,
    fetched_count: job.fetched_count,
    upserted_count: job.upserted_count,
    error: job.error,
    created_at: job.created_at,
  };
}

export default function SyncJobs({ admin = false }: { admin?: boolean }) {
  const [items, setItems] = useState<Row[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      if (admin) {
        const res = await api.adminSyncJobs();
        setItems(res.items.map(toRow));
      } else {
        const res = await api.syncJobs();
        const list = Array.isArray(res) ? res : res.items;
        setItems(list.map(toRow));
      }
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [admin]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <h1 className="page-title">{admin ? '同步任务（平台）' : '同步任务'}</h1>
      <p className="page-desc">商品 / 订单同步任务记录，含手动、定时与 Webhook 触发来源。</p>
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
                <th>任务 ID</th>
                {admin && <th>租户</th>}
                <th>店铺</th>
                <th>类型</th>
                <th>触发</th>
                <th>状态</th>
                <th>拉取</th>
                <th>写入</th>
                <th>错误</th>
                <th>创建时间</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && (
                <tr>
                  <td colSpan={admin ? 10 : 9}>
                    <div className="empty">暂无同步任务</div>
                  </td>
                </tr>
              )}
              {items.map((job, i) => (
                <tr key={job.id || i}>
                  <td className="mono">{job.id || '-'}</td>
                  {admin && <td>{job.tenant_name ?? '-'}</td>}
                  <td>{job.shop_name ?? job.shop_id ?? '-'}</td>
                  <td>{job.kind}</td>
                  <td>{triggerLabel(job.trigger)}</td>
                  <td>
                    <StatusBadge status={job.status} />
                  </td>
                  <td>{job.fetched_count ?? '-'}</td>
                  <td>{job.upserted_count ?? '-'}</td>
                  <td className="mono">{job.error ?? ''}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{formatTime(job.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
