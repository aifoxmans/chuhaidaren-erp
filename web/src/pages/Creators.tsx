import { useCallback, useEffect, useState } from 'react';
import { api, formatTime, imgSrc } from '../api';
import type { AuthorizeApp, Creator, ShowcaseProduct } from '../api';
import { ErrorBox, Loading, StatusBadge, SafeImg } from '../components';
import { CreatorPhonePreview } from '../PhonePreview';
import { openAuthorization } from '../browser';
import { useDialog, useLatestRequest } from '../hooks';

export default function Creators() {
  const [creators, setCreators] = useState<Creator[]>([]);
  const [apps, setApps] = useState<AuthorizeApp[]>([]);
  const [appId, setAppId] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string>('');
  const [preview, setPreview] = useState<Creator | null>(null);
  const [products, setProducts] = useState<ShowcaseProduct[]>([]);
  const [nextPage, setNextPage] = useState('');
  const [previewError, setPreviewError] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [authUrl, setAuthUrl] = useState('');
  const beginPreview = useLatestRequest();
  function closePreview() { beginPreview(); setPreview(null); }
  const previewRef = useDialog(!!preview, closePreview);

  async function loadShowcase(c: Creator, token = '') {
    const isCurrent = beginPreview();
    if (!token) {
      setPreview(c);
      setProducts([]);
      setNextPage('');
    }
    setPreviewError('');
    setPreviewLoading(true);
    try {
      const data = await api.creatorShowcase(c.id, token);
      if (!isCurrent()) return;
      setProducts(previous => {
        const byId = new Map(previous.map(product => [product.id, product]));
        for (const product of data.products ?? []) byId.set(product.id, product);
        return Array.from(byId.values());
      });
      setNextPage(data.next_page_token === token ? '' : data.next_page_token || '');
    } catch (err) {
      if (isCurrent()) setPreviewError(err instanceof Error ? err.message : '橱窗暂时不可用');
    } finally {
      if (isCurrent()) setPreviewLoading(false);
    }
  }

  const load = useCallback(async () => {
    const [c, a] = await Promise.all([api.creators(), api.authorizeApps('creator')]);
    setCreators(c);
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
      const { url, opened } = await openAuthorization(() => api.creatorAuthorizeUrl(appId));
      setAuthUrl(url);
      setSuccess(opened ? '已打开 TikTok 达人授权页面，完成后刷新达人列表。' : '浏览器拦截了新窗口，请点击下方链接继续授权。');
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

  async function refresh(id: string) {
    setBusyId(id);
    setError('');
    setSuccess('');
    try {
      await api.refreshCreatorToken(id);
      setSuccess('Token 已刷新');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '刷新失败');
    } finally {
      setBusyId('');
    }
  }

  async function refreshProfile(id: string) {
    setBusyId(id);
    setError('');
    setSuccess('');
    try {
      const r = await api.refreshCreatorProfile(id);
      setSuccess(
        r.username || r.avatar_url
          ? `资料已更新：${r.username ? '@' + r.username : ''}${r.avatar_url ? '（含头像）' : ''}`
          : '平台资料接口未返回名称/头像，记录保持不变',
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '刷新资料失败');
    } finally {
      setBusyId('');
    }
  }

  if (loading) return <Loading />;

  return (
    <div>
      <h1 className="page-title">达人账号</h1>
      <p className="page-desc">
        授权 TikTok 达人账号（店铺官方号、渠道号或合作达人均以达人身份授权），授权后可向该账号发布带货视频，并查看其橱窗与直播数据。
      </p>
      <ErrorBox message={error} />
      {success && <div className="alert success">{success}</div>}
      {authUrl && <p><a href={authUrl} target="_blank" rel="noopener noreferrer">继续 TikTok 达人授权 ↗</a></p>}
      <div className="card">
        <h3>授权新达人（TikTok Shop Creator）</h3>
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
                {a.name || a.platform_code} · {a.region}
              </option>
            ))}
          </select>
          <button className="btn primary" onClick={authorize} disabled={!appId || !!busyId}>
            {busyId === 'authorize' ? '准备授权…' : '授权 TikTok 达人'}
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
              <th>达人</th>
              <th>Open ID</th>
              <th>选品区域</th>
              <th>状态</th>
              <th>授权时间</th>
              <th>Token 到期</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {creators.length === 0 && (
              <tr>
                <td colSpan={7}>
                  <div className="empty">暂无达人，先完成上方授权</div>
                </td>
              </tr>
            )}
            {creators.map((c) => (
              <tr key={c.id}>
                <td>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {c.avatar_url && (
                      <SafeImg
                        src={imgSrc(c.avatar_url)}
                        alt=""
                        style={{ width: 28, height: 28, borderRadius: '50%' }}
                      />
                    )}
                    <span>{c.nickname || c.username || '未命名达人'}</span>
                  </div>
                  {c.username && <div className="mono muted">@{c.username}</div>}
                </td>
                <td className="mono muted">{c.creator_open_id}</td>
                <td>{c.selection_region}</td>
                <td>
                  <StatusBadge status={c.status} />
                </td>
                <td>{formatTime(c.authorized_at)}</td>
                <td>{formatTime(c.token_expires_at)}</td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <button className="btn small" onClick={() => void loadShowcase(c)}>
                    手机预览
                  </button>{' '}
                  <button
                    className="btn small"
                    disabled={busyId !== ''}
                    onClick={() => void refreshProfile(c.id)}
                  >
                    刷新资料
                  </button>{' '}
                  <button
                    className="btn small"
                    disabled={busyId !== ''}
                    onClick={() => void refresh(c.id)}
                  >
                    {busyId === c.id ? '刷新中…' : '刷新 Token'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {preview && (
        <>
          <div className="sc-drawer-mask" onClick={closePreview} />
          <div ref={previewRef} aria-label="达人手机预览" className="sc-drawer" style={{ width: 400 }}>
            <div className="sc-drawer-head">
              <span>手机端展示效果 · 达人主页</span>
              <button className="btn" aria-label="关闭达人预览" onClick={closePreview}>
                ×
              </button>
            </div>
            <div className="sc-drawer-body">
              <CreatorPhonePreview
                name={preview.nickname || preview.username || '未命名达人'}
                avatarUrl={preview.avatar_url}
                openId={preview.username}
                products={products}
              >
                {previewLoading && <p role="status">正在读取橱窗商品…</p>}
                <ErrorBox message={previewError} />
                {!previewLoading && (nextPage || previewError) &&
                  <button className="btn small" onClick={() => void loadShowcase(preview, nextPage)}>
                    {previewError ? '重新加载' : '加载更多商品'}
                  </button>}
                {!previewLoading && !previewError && !nextPage && !products.length && '暂无橱窗商品'}
              </CreatorPhonePreview>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
