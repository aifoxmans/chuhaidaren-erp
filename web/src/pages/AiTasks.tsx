import { useEffect, useState } from 'react';
import { api } from '../api';
import type { AiTask } from '../api';
import { ErrorBox, Loading } from '../components';

const STATUS_LABEL: Record<string, string> = {
  queued: '排队中',
  running: '生成中',
  in_progress: '生成中',
  succeeded: '已完成',
  completed: '已完成',
  failed: '失败',
};

export default function AiTasks() {
  const [items, setItems] = useState<AiTask[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  async function load() {
    try {
      const r = await api.aiTasks();
      setItems(r.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 15000);
    return () => clearInterval(t);
  }, []);

  if (loading) return <Loading />;

  return (
    <div>
      <h1 className="page-title">AI 任务</h1>
      <p className="page-desc">图片/视频异步生成任务，每 15 秒自动刷新；后台每 30 秒向网关轮询结果。</p>
      <ErrorBox message={error} />
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>创建时间</th>
              <th>类型</th>
              <th>模型</th>
              <th>关联</th>
              <th>状态</th>
              <th>结果</th>
            </tr>
          </thead>
          <tbody>
            {items.map((t) => (
              <tr key={t.id}>
                <td>{new Date(t.created_at).toLocaleString('zh-CN', { hour12: false })}</td>
                <td>{t.kind === 'image' ? '图片' : '视频'}</td>
                <td>{t.model}</td>
                <td>{t.input_ref ?? '-'}</td>
                <td>
                  {STATUS_LABEL[t.status] ?? t.status}
                  {t.error && <div className="sub-text" style={{ color: '#991b1b' }}>{t.error}</div>}
                </td>
                <td>
                  {t.result_url ? (
                    <a href={t.result_url} target="_blank" rel="noreferrer">
                      查看结果
                    </a>
                  ) : (
                    '-'
                  )}
                </td>
              </tr>
            ))}
            {items.length === 0 && (
              <tr>
                <td colSpan={6} className="empty">
                  暂无任务
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
