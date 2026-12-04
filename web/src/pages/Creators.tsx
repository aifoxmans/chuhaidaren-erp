import { useCallback, useEffect, useState } from 'react';
import { api, extractImageUrl, formatTime, imgSrc } from '../api';
import type { AuthorizeApp, Creator } from '../api';
import { ErrorBox, Loading, StatusBadge, SafeImg } from '../components';
import { CreatorPhonePreview } from '../PhonePreview';

export default function Creators() {
  const [creators, setCreators] = useState<Creator[]>([]);
  const [apps, setApps] = useState<AuthorizeApp[]>([]);
  const [appId, setAppId] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string>('');
  const [preview, setPreview] = useState<Creator | null>(null);
  const [previewImgs, setPreviewImgs] = useState<string[]>([]);

  async function openPreview(c: Creator) {
    setPreview(c);
    setPreviewImgs([]);
    try {
      const data = (await api.creatorShowcase(c.id)) as {
        products?: Record<string, unknown>[];
      } | null;
      const imgs = (data?.products ?? []).map((p) => extractImageUrl(p)).filter(Boolean);
      setPreviewImgs(imgs);
    } catch {
      /* 橱窗拉取失败时预览只显示主页头部 */
    }
  }

  const load = useCallback(async () => {
    const [c, a] = await Promise.all([api.creators(), api.authorizeApps()]);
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
    if (!appId) {
      setError('请先选择平台应用');
      return;
    }
    setError('');
    setSuccess('');
    try {
      const { url } = await api.creatorAuthorizeUrl(appId);
      window.open(url, '_blank', 'noopener,noreferrer');
      setSuccess('已打开 TikTok 达人授权页面，在新窗口完成授权后回到本页刷新达人列表。');
    } catch (err) {
      setError(err instanceof Error ? err.message : '获取授权链接失败');
    }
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
        授权 TikTok 达人账号（店铺官方号、渠道号或合作达人均以达人身份授权），授权后可向该账号发布带货视频/图文，并查看其橱窗与直播数据。
      </p>
      <ErrorBox message={error} />
      {success && <div className="alert success">{success}</div>}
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
                {a.region} · {a.platform_code}
              </option>
            ))}
          </select>
          <button className="btn primary" onClick={authorize} disabled={!appId}>
            授权 TikTok 达人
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
                  <button className="btn small" onClick={() => void openPreview(c)}>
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
          <div className="sc-drawer-mask" onClick={() => setPreview(null)} />
          <div className="sc-drawer" style={{ width: 400 }}>
            <div className="sc-drawer-head">
              <span>手机端展示效果 · 达人主页</span>
              <button className="btn" onClick={() => setPreview(null)}>
                ×
              </button>
            </div>
            <div className="sc-drawer-body">
              <CreatorPhonePreview
                name={preview.nickname || preview.username || '未命名达人'}
                avatarUrl={preview.avatar_url}
                openId={preview.username}
                productImages={previewImgs}
              />
              <div className="sub-text" style={{ marginTop: 10, textAlign: 'center' }}>
                橱窗商品封面来自达人橱窗接口；拉取失败或为空时只展示主页头部。
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
