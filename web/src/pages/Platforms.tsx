import { PlatformAppManager } from '../PlatformAppManager';
import { PotentialSettings } from '../PotentialSettings';
import { StorageSettings } from '../StorageSettings';
import { useEffect, useState } from 'react';
import { api, formatTime, getStoredUser } from '../api';
import type { Platform } from '../api';
import { ErrorBox, Loading, StatusBadge } from '../components';

export default function Platforms() {
  const [platforms, setPlatforms] = useState<Platform[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!getStoredUser()?.is_platform_admin) return;
    (async () => {
      try {
        setPlatforms(await api.platforms());
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载失败');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  if (!getStoredUser()?.is_platform_admin) return <ErrorBox message="仅平台管理员可管理应用"/>;
  if (loading) return <Loading />;

  return (
    <div>
      <h1 className="page-title">平台管理</h1>
      <p className="page-desc">当前已接入平台与平台应用（应用密钥不在页面展示）。</p>
      <ErrorBox message={error} />
      <PlatformAppManager platforms={platforms}/>
      <StorageSettings/>
      <PotentialSettings/>
      <div className="card">
        <h3>平台列表</h3>
        {platforms.length === 0 ? (
          <div className="empty">暂无平台</div>
        ) : (
          <table className="tbl">
            <thead>
              <tr>
                <th>平台代码</th>
                <th>平台名称</th>
                <th>状态</th>
                <th>创建时间</th>
              </tr>
            </thead>
            <tbody>
              {platforms.map((p) => (
                <tr key={p.id}>
                  <td className="mono">{p.code}</td>
                  <td>{p.name}</td>
                  <td>
                    <StatusBadge status={p.enabled ? 'enabled' : 'disabled'} />
                  </td>
                  <td>{formatTime(p.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
