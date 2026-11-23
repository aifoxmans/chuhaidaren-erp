import { useCallback, useEffect, useState } from 'react';
import { api, formatTime } from '../api';
import type { PlatformApp, Shop } from '../api';
import { ErrorBox, Loading, StatusBadge } from '../components';

export default function Shops() {
  const [shops, setShops] = useState<Shop[]>([]);
  const [apps, setApps] = useState<PlatformApp[]>([]);
  const [appId, setAppId] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string>('');

  const load = useCallback(async () => {
    const [s, a] = await Promise.all([api.shops(), api.platformApps()]);
    setShops(s);
    setApps(a);
    if (a.length > 0) setAppId((prev) => prev || a[0].id);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载失败');
      } finally {
        setLoading(false);
      }
    })();
  }, [load]);

  async function authorize() {
    if (!appId) {
      setError('请先选择平台应用');
      return;
    }
    setError('');
    setSuccess('');
    try {
      const { url } = await api.tiktokAuthorizeUrl(appId);
      window.open(url, '_blank', 'noopener,noreferrer');
      setSuccess('已打开 TikTok 授权页面，在新窗口完成授权后回到本页刷新店铺列表。');
    } catch (err) {
      setError(err instanceof Error ? err.message : '获取授权链接失败');
    }
  }

  async function runAction(id: string, action: 'refresh' | 'products' | 'orders') {
    setBusyId(`${id}:${action}`);
    setError('');
    setSuccess('');
    try {
      if (action === 'refresh') {
        await api.refreshShopToken(id);
        setSuccess('Token 已刷新');
      } else if (action === 'products') {
        const job = await api.syncProducts(id);
        setSuccess(`商品同步任务已创建（${job.job_id}，状态：${job.status}）`);
      } else {
        const job = await api.syncOrders(id);
        setSuccess(`订单同步任务已创建（${job.job_id}，状态：${job.status}）`);
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusyId('');
    }
  }

  if (loading) return <Loading />;

  return (
    <div>
      <h1 className="page-title">店铺授权</h1>
      <p className="page-desc">目前支持 TikTok Shop 店铺授权，授权后可同步商品与订单。</p>
      <ErrorBox message={error} />
      {success && <div className="alert success">{success}</div>}
      <div className="card">
        <h3>授权新店铺（TikTok Shop）</h3>
        <div className="toolbar" style={{ marginBottom: 0 }}>
          <select
            className="input"
            value={appId}
            onChange={(e) => setAppId(e.target.value)}
            style={{ minWidth: 320 }}
          >
            {apps.length === 0 && <option value="">暂无可用平台应用</option>}
            {apps.map((a) => (
              <option key={a.id} value={a.id}>
                {a.region} · App Key {a.app_key} · {a.status}
              </option>
            ))}
          </select>
          <button className="btn primary" onClick={authorize} disabled={!appId}>
            授权 TikTok 店铺
          </button>
          <button className="btn" onClick={() => void load()}>
            刷新列表
          </button>
        </div>
      </div>
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>店铺</th>
              <th>平台</th>
              <th>区域</th>
              <th>状态</th>
              <th>授权时间</th>
              <th>Token 到期</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {shops.length === 0 && (
              <tr>
                <td colSpan={7}>
                  <div className="empty">暂无店铺，先完成上方授权</div>
                </td>
              </tr>
            )}
            {shops.map((s) => (
              <tr key={s.id}>
                <td>
                  <div>{s.shop_name || s.shop_id_external}</div>
                  <div className="mono muted">{s.shop_id_external}</div>
                </td>
                <td>{s.platform_code}</td>
                <td>{s.region}</td>
                <td>
                  <StatusBadge status={s.status} />
                </td>
                <td>{formatTime(s.authorized_at)}</td>
                <td>{formatTime(s.token_expires_at)}</td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <button
                    className="btn small"
                    disabled={busyId !== ''}
                    onClick={() => void runAction(s.id, 'refresh')}
                  >
                    {busyId === `${s.id}:refresh` ? '刷新中…' : '刷新 Token'}
                  </button>
                  <button
                    className="btn small"
                    disabled={busyId !== ''}
                    onClick={() => void runAction(s.id, 'products')}
                  >
                    {busyId === `${s.id}:products` ? '提交中…' : '同步商品'}
                  </button>
                  <button
                    className="btn small"
                    disabled={busyId !== ''}
                    onClick={() => void runAction(s.id, 'orders')}
                  >
                    {busyId === `${s.id}:orders` ? '提交中…' : '同步订单'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
