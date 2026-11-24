import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, formatTime } from '../api';
import type { ContentPost, Creator, Shop } from '../api';
import { ErrorBox, GenericData, Loading, StatusBadge } from '../components';

const STATUS_FILTERS: [string, string][] = [
  ['', '全部'],
  ['posting', '发布中'],
  ['processing', '处理中'],
  ['success', '成功'],
  ['failed', '失败'],
  ['draft', '草稿'],
];

function isoDaysAgo(n: number): string {
  return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
}

export default function ContentOps() {
  const [creators, setCreators] = useState<Creator[]>([]);
  const [shops, setShops] = useState<Shop[]>([]);
  const [creatorId, setCreatorId] = useState('');
  const [shopId, setShopId] = useState('');
  const [posts, setPosts] = useState<ContentPost[]>([]);
  const [statusFilter, setStatusFilter] = useState('');

  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [productId, setProductId] = useState('');
  const [anchorTitle, setAnchorTitle] = useState('');
  const [precheck, setPrecheck] = useState(true);

  const [start, setStart] = useState(isoDaysAgo(7));
  const [end, setEnd] = useState(isoDaysAgo(0));
  const [perf, setPerf] = useState<unknown>(null);

  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');

  const loadPosts = useCallback(async () => {
    setPosts(await api.contentPosts());
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const [c, s] = await Promise.all([api.creators(), api.shops(), loadPosts()]);
        setCreators(c);
        setShops(s);
        if (c.length > 0) setCreatorId((p) => p || c[0].id);
        if (s.length > 0) setShopId((p) => p || s[0].id);
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载失败');
      } finally {
        setLoading(false);
      }
    })();
  }, [loadPosts]);

  const counts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const p of posts) m[p.status] = (m[p.status] ?? 0) + 1;
    return m;
  }, [posts]);

  const visiblePosts = useMemo(
    () => (statusFilter ? posts.filter((p) => p.status === statusFilter) : posts),
    [posts, statusFilter],
  );

  async function publishFromLink() {
    if (!creatorId || !url.trim() || !productId) {
      setError('达人、视频链接、商品 ID 都不能为空');
      return;
    }
    if (!window.confirm('确认用该链接发布带货视频？服务器会先下载视频再走平台发布链路。')) return;
    setBusy('link');
    setError('');
    setSuccess('');
    try {
      await api.createContentPostFromLink({
        creator_id: creatorId,
        url: url.trim(),
        title,
        product_id: productId,
        anchor_title: anchorTitle,
        precheck,
      });
      setSuccess('链接发布已提交，任务进入队列处理中。');
      setUrl('');
      await loadPosts();
    } catch (err) {
      setError(err instanceof Error ? err.message : '链接发布失败');
      await loadPosts();
    } finally {
      setBusy('');
    }
  }

  async function loadPerf() {
    if (!shopId) return;
    setBusy('perf');
    setError('');
    try {
      setPerf(await api.analyticsShopVideos(shopId, start, end));
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载数据表现失败');
    } finally {
      setBusy('');
    }
  }

  async function refreshStatus(id: string) {
    setBusy(`status:${id}`);
    try {
      await api.refreshContentPostStatus(id);
      await loadPosts();
    } catch (err) {
      setError(err instanceof Error ? err.message : '刷新状态失败');
    } finally {
      setBusy('');
    }
  }

  if (loading) return <Loading />;

  return (
    <div>
      <h1 className="page-title">内容运营</h1>
      <p className="page-desc">链接发布、数据表现、任务队列与评论互动（评论暂无官方接口，见下方说明）。</p>
      <ErrorBox message={error} />
      {success && <div className="alert success">{success}</div>}

      <div className="card">
        <h3>链接发布带货视频</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          填视频文件链接（http/https，≤100MB），服务器下载后走与本地上传相同的发布链路（含可选预检）。
        </p>
        <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
          <select className="input" value={creatorId} onChange={(e) => setCreatorId(e.target.value)} style={{ minWidth: 220 }}>
            {creators.length === 0 && <option value="">暂无已授权达人</option>}
            {creators.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nickname || c.username || c.creator_open_id}
              </option>
            ))}
          </select>
          <input className="input" placeholder="商品 ID" value={productId} onChange={(e) => setProductId(e.target.value)} style={{ minWidth: 200 }} />
          <input className="input" placeholder="锚点标题（≤30 字）" value={anchorTitle} onChange={(e) => setAnchorTitle(e.target.value)} style={{ minWidth: 200 }} />
        </div>
        <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
          <input className="input" placeholder="视频链接 https://…" value={url} onChange={(e) => setUrl(e.target.value)} style={{ minWidth: 420 }} />
          <input className="input" placeholder="视频标题/文案" value={title} onChange={(e) => setTitle(e.target.value)} style={{ minWidth: 260 }} />
          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input type="checkbox" checked={precheck} onChange={(e) => setPrecheck(e.target.checked)} />
            发布前内容预检
          </label>
          <button className="btn teal" onClick={() => void publishFromLink()} disabled={busy !== ''}>
            {busy === 'link' ? '提交中…' : '链接发布'}
          </button>
        </div>
      </div>

      <div className="card">
        <h3>数据表现</h3>
        <div className="opt-stats-grid" style={{ marginBottom: 14 }}>
          <div>
            <div className="opt-stat-num">{posts.length}</div>
            <div className="muted">发布任务总数</div>
          </div>
          <div>
            <div className="opt-stat-num">{counts['success'] ?? 0}</div>
            <div className="muted">发布成功</div>
          </div>
          <div>
            <div className="opt-stat-num">{(counts['posting'] ?? 0) + (counts['processing'] ?? 0)}</div>
            <div className="muted">进行中</div>
          </div>
          <div>
            <div className="opt-stat-num">{counts['failed'] ?? 0}</div>
            <div className="muted">失败</div>
          </div>
        </div>
        <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
          <select className="input" value={shopId} onChange={(e) => setShopId(e.target.value)} style={{ minWidth: 200 }}>
            {shops.map((s) => (
              <option key={s.id} value={s.id}>
                {s.shop_name}
              </option>
            ))}
          </select>
          <input type="date" className="input" value={start} onChange={(e) => setStart(e.target.value)} />
          <input type="date" className="input" value={end} onChange={(e) => setEnd(e.target.value)} />
          <button className="btn" onClick={() => void loadPerf()} disabled={busy !== '' || !shopId}>
            {busy === 'perf' ? '加载中…' : '查看店铺视频表现'}
          </button>
        </div>
        {perf !== null && <GenericData data={perf} />}
      </div>

      <div className="card">
        <h3>任务队列</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          后台每 60 秒自动同步处理中任务的平台状态；也可手动刷新。图文草稿任务在接入
          TikTok API for Business 前只保存在本地队列。
        </p>
        <div className="toolbar" style={{ gap: 6 }}>
          {STATUS_FILTERS.map(([v, label]) => (
            <button
              key={v}
              className={`sc-chip${statusFilter === v ? ' active' : ''}`}
              onClick={() => setStatusFilter(v)}
            >
              {label}
              {v && counts[v] ? <span className="chip-num"> {counts[v]}</span> : null}
            </button>
          ))}
          <span className="spacer" />
          <button className="btn" onClick={() => void loadPosts()}>
            ⟳ 刷新列表
          </button>
        </div>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>类型</th>
                <th>标题</th>
                <th>商品</th>
                <th>状态</th>
                <th>预检</th>
                <th>创建时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {visiblePosts.length === 0 && (
                <tr>
                  <td colSpan={7}>
                    <div className="empty">暂无任务</div>
                  </td>
                </tr>
              )}
              {visiblePosts.map((p) => (
                <tr key={p.id}>
                  <td>{p.kind === 'photo' ? '图文' : '视频'}</td>
                  <td>
                    {p.caption || '（无标题）'}
                    {p.payload?.source_url && <div className="muted">链接发布</div>}
                    {p.error && <div className="muted" style={{ maxWidth: 260 }}>{p.error}</div>}
                  </td>
                  <td className="mono muted">{p.product_id_external}</td>
                  <td>
                    <StatusBadge status={p.status} />
                  </td>
                  <td>{p.precheck_status ?? ''}</td>
                  <td>{formatTime(p.created_at)}</td>
                  <td>
                    {p.kind === 'video' && p.status !== 'draft' ? (
                      <button className="btn small" disabled={busy !== ''} onClick={() => void refreshStatus(p.id)}>
                        {busy === `status:${p.id}` ? '刷新中…' : '刷新状态'}
                      </button>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <h3>评论互动</h3>
        <p className="muted" style={{ margin: 0, lineHeight: 1.7 }}>
          TikTok Shop 开放平台没有评论读取/回复接口（31 个权限里无评论类目）；评论能力在另一套
          TikTok API for Business（需单独的应用与授权）。在你决定接入方式前，这里不放假数据：
          可选方案 —— ① 本地评论待办/记录（人工在 TikTok
          里回复，ERP 只做登记跟踪）；② 另行接入 TikTok API for Business；③ 先跳过本模块。
        </p>
      </div>
    </div>
  );
}
