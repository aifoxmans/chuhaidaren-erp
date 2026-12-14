import { useCallback, useEffect, useState } from 'react';
import { api, formatTime } from '../api';
import type { AdminWebhookEvent, WebhookEvent } from '../api';
import { ErrorBox, Loading, PayloadView } from '../components';

type Row = WebhookEvent & { tenant_name?: string };

export default function WebhookEvents({ admin = false }: { admin?: boolean }) {
  const [items, setItems] = useState<Row[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const res = admin ? await api.adminWebhookEvents() : await api.webhookEvents();
      setItems(res.items as Row[]);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [admin]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(true); }, 5000);
    return () => window.clearInterval(timer);
  }, [load]);

  return (
    <div>
      <h1 className="page-title">{admin ? 'Webhook 事件（平台）' : 'Webhook 事件'}</h1>
      <p className="page-desc">商品与订单变更会在后台拉取上游最新详情。每 5 秒刷新处理状态，失败自动有限重试。</p>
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
                <th>时间</th>
                {admin && <th>租户</th>}
                <th>事件类型</th>
                <th>店铺外部 ID</th>
                <th>验签</th>
                <th>同步状态</th>
                <th>Payload</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && (
                <tr>
                  <td colSpan={admin ? 7 : 6}>
                    <div className="empty">暂无 Webhook 事件</div>
                  </td>
                </tr>
              )}
              {items.map((ev: AdminWebhookEvent | WebhookEvent) => (
                <tr key={ev.id}>
                  <td style={{ whiteSpace: 'nowrap' }}>{formatTime(ev.created_at)}</td>
                  {admin && <td>{(ev as AdminWebhookEvent).tenant_name}</td>}
                  <td className="mono">{ev.event_type}</td>
                  <td className="mono">{ev.shop_id_external ?? '-'}</td>
                  <td>
                    <span className={ev.signature_valid ? 'badge green' : 'badge red'}>
                      {ev.signature_valid ? '验签通过' : '验签失败'}
                    </span>
                  </td>
                  <td>
                    <span className={ev.processed ? 'badge green' : ev.sync_status === 'failed' ? 'badge red' : 'badge gray'}>
                      {ev.processed ? '已同步' : ev.sync_status === 'running' ? '同步中' : ev.sync_status === 'pending' ? (ev.attempts > 0 ? '等待重试' : '排队中') : ev.sync_status === 'failed' ? '同步失败' : '未同步'}
                    </span>
                    {ev.attempts > 0 && <div className="muted">已尝试 {ev.attempts} 次</div>}
                    {ev.sync_status === 'pending' && ev.attempts > 0 && <div className="muted">下次 {formatTime(ev.next_attempt_at)}</div>}
                    {ev.error && !ev.processed && <div className="muted" style={{ maxWidth: 280, fontSize: 12 }}>{ev.error}</div>}
                  </td>
                  <td>
                    <PayloadView payload={ev.payload} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
