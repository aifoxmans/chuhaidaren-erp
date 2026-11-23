import { useCallback, useEffect, useState } from 'react';
import { api, formatTime } from '../api';
import type { AdminWebhookEvent, WebhookEvent } from '../api';
import { ErrorBox, Loading, PayloadView } from '../components';

type Row = WebhookEvent & { tenant_name?: string };

export default function WebhookEvents({ admin = false }: { admin?: boolean }) {
  const [items, setItems] = useState<Row[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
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
  }, [load]);

  return (
    <div>
      <h1 className="page-title">{admin ? 'Webhook 事件（平台）' : 'Webhook 事件'}</h1>
      <p className="page-desc">平台推送的 Webhook 事件记录，含验签与处理状态。</p>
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
                <th>已处理</th>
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
                    <span className={ev.processed ? 'badge green' : 'badge gray'}>
                      {ev.processed ? '已处理' : '未处理'}
                    </span>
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
