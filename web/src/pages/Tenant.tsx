import { useEffect, useState } from 'react';
import { api, formatTime } from '../api';
import type { TenantMe } from '../api';
import { ErrorBox, Loading } from '../components';

export default function TenantPage() {
  const [data, setData] = useState<TenantMe | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [newKey, setNewKey] = useState('');
  const [rotating, setRotating] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        setData(await api.tenantMe());
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载失败');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  async function rotate() {
    if (!window.confirm('重新生成后，旧的插件 API Key 将立即失效，确认继续？')) return;
    setRotating(true);
    setError('');
    setCopied(false);
    try {
      const res = await api.rotatePluginKey();
      setNewKey(res.plugin_api_key);
      const me = await api.tenantMe();
      setData(me);
    } catch (err) {
      setError(err instanceof Error ? err.message : '重新生成失败');
    } finally {
      setRotating(false);
    }
  }

  async function copyKey() {
    try {
      await navigator.clipboard.writeText(newKey);
      setCopied(true);
    } catch {
      setError('复制失败，请手动选中复制');
    }
  }

  if (loading) return <Loading />;
  if (!data) return <ErrorBox message={error || '加载失败'} />;

  const { tenant, users } = data;

  return (
    <div>
      <h1 className="page-title">租户设置</h1>
      <ErrorBox message={error} />
      <div className="card">
        <h3>租户信息</h3>
        <dl className="kv" style={{ marginBottom: 0 }}>
          <dt>租户名称</dt>
          <dd>{tenant.name}</dd>
          <dt>租户标识</dt>
          <dd className="mono">{tenant.slug}</dd>
          <dt>租户 ID</dt>
          <dd className="mono">{tenant.id}</dd>
          <dt>创建时间</dt>
          <dd>{formatTime(tenant.created_at)}</dd>
        </dl>
      </div>

      <div className="card">
        <h3>成员列表</h3>
        {users.length === 0 ? (
          <div className="empty">暂无成员</div>
        ) : (
          <table className="tbl">
            <thead>
              <tr>
                <th>邮箱</th>
                <th>角色</th>
                <th>用户 ID</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td>{u.email}</td>
                  <td>{u.role}</td>
                  <td className="mono">{u.id}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card">
        <h3>插件 API Key</h3>
        <p className="muted">
          出海达人插件使用此 Key 向本 ERP 提交商品草稿。页面只显示 Key 前缀，完整 Key
          仅在重新生成时显示一次。
        </p>
        <dl className="kv">
          <dt>当前 Key 前缀</dt>
          <dd className="mono">{tenant.plugin_api_key_prefix || '尚未生成'}</dd>
        </dl>
        {newKey && (
          <div className="alert warn">
            <div style={{ marginBottom: 8 }}>
              <strong>新的插件 API Key（只显示这一次，请立即保存到安全位置）：</strong>
            </div>
            <div className="mono" style={{ marginBottom: 10 }}>
              {newKey}
            </div>
            <button className="btn small" onClick={() => void copyKey()}>
              {copied ? '已复制' : '复制 Key'}
            </button>
          </div>
        )}
        <button className="btn danger" onClick={() => void rotate()} disabled={rotating}>
          {rotating ? '生成中…' : '重新生成插件 API Key'}
        </button>
      </div>
    </div>
  );
}
