import { BusinessConfig } from '../BusinessAccounts';
import { useEffect, useState } from 'react';
import { api, formatTime } from '../api';
import type { Platform, PlatformApp } from '../api';
import { ErrorBox, Loading, StatusBadge } from '../components';

export default function Platforms() {
  const [platforms, setPlatforms] = useState<Platform[]>([]);
  const [apps, setApps] = useState<PlatformApp[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const platformName = (id: string) =>
    platforms.find((p) => p.id === id)?.name ?? id;

  useEffect(() => {
    (async () => {
      try {
        const [p, a] = await Promise.all([api.platforms(), api.platformApps()]);
        setPlatforms(p);
        setApps(a);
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
      <h1 className="page-title">平台管理</h1>
      <p className="page-desc">当前已接入平台与平台应用（应用密钥不在页面展示）。</p>
      <ErrorBox message={error} />
      <BusinessConfig/>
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
      <div className="card">
        <h3>平台应用</h3>
        {apps.length === 0 ? (
          <div className="empty">暂无平台应用，请联系平台管理员配置</div>
        ) : (
          <table className="tbl">
            <thead>
              <tr>
                <th>平台</th>
                <th>区域</th>
                <th>App Key</th>
                <th>Service ID</th>
                <th>API 地址</th>
                <th>授权回调</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {apps.map((a) => (
                <tr key={a.id}>
                  <td>{platformName(a.platform_id)}</td>
                  <td>{a.region}</td>
                  <td className="mono">{a.app_key}</td>
                  <td className="mono">{a.service_id}</td>
                  <td className="mono">{a.api_base_url}</td>
                  <td className="mono">{a.redirect_url}</td>
                  <td>
                    <StatusBadge status={a.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
