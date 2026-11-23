import { useCallback, useEffect, useState } from 'react';
import { api, formatTime } from '../api';
import type { AdminApiLog, ApiLog } from '../api';
import { directionLabel, ErrorBox, Loading, StatusBadge, triggerLabel } from '../components';

type Row = ApiLog & { tenant_name?: string };

export default function ApiLogs({ admin = false }: { admin?: boolean }) {
  const [items, setItems] = useState<Row[]>([]);
  const [success, setSuccess] = useState('');
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = { success: success || undefined, q: q || undefined };
      const res = admin ? await api.adminApiLogs(params) : await api.apiLogs(params);
      setItems(res.items as Row[]);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [admin, success, q]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <h1 className="page-title">{admin ? 'API 日志（平台）' : 'API 日志'}</h1>
      <p className="page-desc">与第三方平台的接口调用记录，用于审计与排障。</p>
      <ErrorBox message={error} />
      <div className="toolbar">
        <select
          className="input"
          value={success}
          onChange={(e) => setSuccess(e.target.value)}
        >
          <option value="">全部结果</option>
          <option value="true">成功</option>
          <option value="false">失败</option>
        </select>
        <input
          className="input"
          placeholder="搜索接口路径"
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
                <th>时间</th>
                {admin && <th>租户</th>}
                <th>平台</th>
                <th>方向</th>
                <th>接口</th>
                <th>触发</th>
                <th>店铺 ID</th>
                <th>HTTP</th>
                <th>结果</th>
                <th>耗时</th>
                <th>错误</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && (
                <tr>
                  <td colSpan={admin ? 11 : 10}>
                    <div className="empty">暂无 API 调用记录</div>
                  </td>
                </tr>
              )}
              {items.map((log: AdminApiLog | ApiLog) => (
                <tr key={log.id}>
                  <td style={{ whiteSpace: 'nowrap' }}>{formatTime(log.created_at)}</td>
                  {admin && <td>{(log as AdminApiLog).tenant_name}</td>}
                  <td>{log.platform_code}</td>
                  <td>{directionLabel(log.direction)}</td>
                  <td>
                    <span className="mono">
                      {log.method} {log.endpoint}
                    </span>
                  </td>
                  <td>{triggerLabel(log.trigger)}</td>
                  <td className="mono">{log.shop_id ?? '-'}</td>
                  <td>{log.http_status ?? '-'}</td>
                  <td>
                    <StatusBadge status={log.success ? 'success' : 'failed'} />
                  </td>
                  <td>{log.duration_ms !== null ? `${log.duration_ms} ms` : '-'}</td>
                  <td className="mono">{log.error ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
