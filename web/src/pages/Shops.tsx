import { useCallback, useEffect, useState } from 'react';
import { api, formatTime } from '../api';
import type { AuthorizeApp, Shop } from '../api';
import { ErrorBox, Loading, StatusBadge } from '../components';
import { openAuthorization } from '../browser';

export default function Shops() {
  const [shops, setShops] = useState<Shop[]>([]);
  const [apps, setApps] = useState<AuthorizeApp[]>([]);
  const [appId, setAppId] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string>('');
  const [refreshing, setRefreshing] = useState(false);
  const [authUrl, setAuthUrl] = useState('');

  const load = useCallback(async () => {
    const [s, a] = await Promise.all([api.shops(), api.authorizeApps()]);
    setShops(s);
    setApps(a);
    if (a.length > 0) setAppId((prev) => prev || a[0].id);
  }, []);

  useEffect(() => {
    if (busyId || loading || refreshing) return;
    let active = false;
    const timer = window.setInterval(async () => {
      if (document.hidden || active) return;
      active = true;
      try { setShops(await api.shops()); }
      catch { /* Keep the last visible status; manual refresh exposes errors. */ }
      finally { active = false; }
    }, 15000);
    return () => window.clearInterval(timer);
  }, [busyId, loading, refreshing]);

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
    if (busyId) return;
    if (!appId) {
      setError('请先选择平台应用');
      return;
    }
    setError('');
    setSuccess('');
    setAuthUrl('');
    setBusyId('authorize');
    try {
      const { url, opened } = await openAuthorization(() => api.tiktokAuthorizeUrl(appId));
      setAuthUrl(url);
      setSuccess(opened ? '已打开 TikTok 授权页面，完成后刷新店铺列表。' : '浏览器拦截了新窗口，请点击下方链接继续授权。');
    } catch (err) {
      setError(err instanceof Error ? err.message : '获取授权链接失败');
    } finally {
      setBusyId('');
    }
  }

  async function refreshList() {
    setRefreshing(true);
    setError('');
    try { await load(); }
    catch (err) { setError(err instanceof Error ? err.message : '刷新列表失败，请重试'); }
    finally { setRefreshing(false); }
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
      {authUrl && <p><a href={authUrl} target="_blank" rel="noopener noreferrer">继续 TikTok 店铺授权 ↗</a></p>}
      <div className="card">
        <h3>授权新店铺（TikTok Shop）</h3>
        <div className="toolbar" style={{ marginBottom: 0 }}>
          <select
            className="input"
            aria-label="店铺授权区域"
            value={appId}
            onChange={(e) => setAppId(e.target.value)}
            style={{ minWidth: 320 }}
          >
            {apps.length === 0 && <option value="">暂无可用平台应用</option>}
            {apps.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name || a.platform_code} · {a.region}
              </option>
            ))}
          </select>
          <button className="btn primary" onClick={authorize} disabled={!appId || !!busyId}>
            {busyId === 'authorize' ? '准备授权…' : '授权 TikTok 店铺'}
          </button>
          <button className="btn" disabled={refreshing || !!busyId} onClick={() => void refreshList()}>
            {refreshing ? '刷新中…' : '刷新列表'}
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
              <th>实时同步</th>
              <th>授权时间</th>
              <th>Token 到期</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {shops.length === 0 && (
              <tr>
                <td colSpan={8}>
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
                <td style={{ maxWidth: 250 }}>
                  <span className={s.webhook_status === 'ready' ? 'badge green' : s.webhook_status === 'failed' || s.webhook_status === 'conflict' ? 'badge red' : 'badge gray'}>
                    {s.webhook_status === 'ready' ? '订阅已就绪' : s.webhook_status === 'conflict' ? '回调待核对' : s.webhook_status === 'failed' ? '订阅异常' : '等待检查'}
                  </span>
                  {s.webhook_error && <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>{s.webhook_error}</div>}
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
