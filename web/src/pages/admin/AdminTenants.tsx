import { useCallback, useEffect, useState } from 'react';
import { api, formatTime } from '../../api';
import type { AdminTenant } from '../../api';
import { ErrorBox, Loading, StatusBadge } from '../../components';

interface RotatedKey {
  tenantName: string;
  key: string;
  prefix: string;
}

export default function AdminTenants() {
  const [items, setItems] = useState<AdminTenant[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [rotatingId, setRotatingId] = useState('');
  const [rotated, setRotated] = useState<RotatedKey | null>(null);
  const [copied, setCopied] = useState(false);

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

  async function rotateKey(t: AdminTenant) {
    if (
      !window.confirm(
        `确定要重置租户「${t.name}」的插件 API Key 吗？旧 Key 将立即失效，租户需用新 Key 更新插件设置。`,
      )
    ) {
      return;
    }
    setRotatingId(t.id);
    setError('');
    setCopied(false);
    try {
      const res = await api.adminRotateTenantPluginKey(t.id);
      setRotated({
        tenantName: t.name,
        key: res.plugin_api_key,
        prefix: res.plugin_api_key_prefix,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '重置插件 Key 失败');
    } finally {
      setRotatingId('');
    }
  }

  async function copyKey() {
    if (!rotated) return;
    try {
      await navigator.clipboard.writeText(rotated.key);
      setCopied(true);
    } catch {
      setError('复制失败，请手动选中复制');
    }
  }

  return (
    <div>
      <h1 className="page-title">全部租户</h1>
      <ErrorBox message={error} />
      {rotated && (
        <div className="alert warn">
          <div style={{ marginBottom: 8 }}>
            <strong>
              租户「{rotated.tenantName}」的新插件 API Key（只显示这一次，请复制给租户填入插件设置）：
            </strong>
          </div>
          <div className="mono" style={{ marginBottom: 6 }}>
            {rotated.key}
          </div>
          <div className="muted" style={{ marginBottom: 10 }}>
            Key 前缀：<span className="mono">{rotated.prefix}</span>
          </div>
          <button className="btn small" onClick={() => void copyKey()}>
            {copied ? '已复制' : '复制 Key'}
          </button>{' '}
          <button className="btn small" onClick={() => setRotated(null)}>
            关闭
          </button>
        </div>
      )}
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
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && (
                <tr>
                  <td colSpan={7}>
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
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <button
                      className="btn small danger"
                      disabled={rotatingId !== ''}
                      onClick={() => void rotateKey(t)}
                    >
                      {rotatingId === t.id ? '重置中…' : '重置插件 Key'}
                    </button>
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
