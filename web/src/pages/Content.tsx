import { useCallback, useEffect, useRef, useState } from 'react';
import { api, formatTime } from '../api';
import type { ContentPost, Creator } from '../api';
import { ErrorBox, Loading, StatusBadge } from '../components';

interface ShopProduct {
  id?: string;
  product_id?: string;
  title?: string;
  name?: string;
}

function productIdOf(p: ShopProduct): string {
  return String(p.product_id ?? p.id ?? '');
}
function productTitleOf(p: ShopProduct): string {
  return p.title ?? p.name ?? productIdOf(p);
}

export default function Content() {
  const [creators, setCreators] = useState<Creator[]>([]);
  const [creatorId, setCreatorId] = useState('');
  const [posts, setPosts] = useState<ContentPost[]>([]);
  const [shopProducts, setShopProducts] = useState<ShopProduct[]>([]);
  const [productId, setProductId] = useState('');
  const [fileId, setFileId] = useState('');
  const [fileName, setFileName] = useState('');
  const [title, setTitle] = useState('');
  const [anchorTitle, setAnchorTitle] = useState('');
  const [precheck, setPrecheck] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const loadPosts = useCallback(async () => {
    setPosts(await api.contentPosts());
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const [c] = await Promise.all([api.creators(), loadPosts()]);
        setCreators(c);
        if (c.length > 0) setCreatorId((prev) => prev || c[0].id);
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载失败');
      } finally {
        setLoading(false);
      }
    })();
  }, [loadPosts]);

  async function loadShopProducts() {
    if (!creatorId) return;
    setBusy('products');
    setError('');
    try {
      const data = await api.creatorShopProducts(creatorId);
      const list =
        (data as { products?: ShopProduct[]; list?: ShopProduct[] })?.products ??
        (data as { list?: ShopProduct[] })?.list ??
        (Array.isArray(data) ? (data as ShopProduct[]) : []);
      setShopProducts(list);
      if (list.length > 0) setProductId((prev) => prev || productIdOf(list[0]));
    } catch (err) {
      setError(err instanceof Error ? err.message : '拉取绑定店铺商品失败');
    } finally {
      setBusy('');
    }
  }

  async function upload() {
    const f = fileRef.current?.files?.[0];
    if (!f || !creatorId) {
      setError('先选达人和视频文件');
      return;
    }
    setBusy('upload');
    setError('');
    setSuccess('');
    try {
      const r = await api.uploadContentVideo(creatorId, f);
      setFileId(r.file_id);
      setFileName(f.name);
      setSuccess(`视频已上传到 TikTok（file_id: ${r.file_id}），可以发布了。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '上传失败');
    } finally {
      setBusy('');
    }
  }

  async function publish() {
    if (!creatorId || !fileId || !productId) {
      setError('达人、已上传视频、商品三项都不能为空');
      return;
    }
    if (!window.confirm('确认向该达人账号发布这条带货视频？发布后将进入平台审核/处理流程。')) return;
    setBusy('publish');
    setError('');
    setSuccess('');
    try {
      await api.createContentPost({
        creator_id: creatorId,
        file_id: fileId,
        title,
        product_id: productId,
        anchor_title: anchorTitle,
        precheck,
      });
      setSuccess('已提交发布，状态处理中，可在下方记录里刷新状态。');
      setFileId('');
      setFileName('');
      await loadPosts();
    } catch (err) {
      setError(err instanceof Error ? err.message : '发布失败');
      await loadPosts();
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
      <h1 className="page-title">内容发布</h1>
      <p className="page-desc">向已授权的达人账号发布带商品链接的带货视频：上传视频 → 选商品 → 发布 → 跟踪状态。</p>
      <ErrorBox message={error} />
      {success && <div className="alert success">{success}</div>}
      <div className="card">
        <h3>发布带货视频</h3>
        <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
          <select className="input" value={creatorId} onChange={(e) => setCreatorId(e.target.value)} style={{ minWidth: 220 }}>
            {creators.length === 0 && <option value="">暂无已授权达人</option>}
            {creators.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nickname || c.username || c.creator_open_id}
              </option>
            ))}
          </select>
          <button className="btn" onClick={() => void loadShopProducts()} disabled={!creatorId || busy !== ''}>
            {busy === 'products' ? '拉取中…' : '拉取绑定店铺商品'}
          </button>
          <select className="input" value={productId} onChange={(e) => setProductId(e.target.value)} style={{ minWidth: 260 }}>
            {shopProducts.length === 0 && <option value="">先拉取商品或手动填商品ID</option>}
            {shopProducts.map((p) => (
              <option key={productIdOf(p)} value={productIdOf(p)}>
                {productTitleOf(p)}
              </option>
            ))}
          </select>
          <input
            className="input"
            placeholder="商品 ID（可手动填）"
            value={productId}
            onChange={(e) => setProductId(e.target.value)}
            style={{ minWidth: 200 }}
          />
        </div>
        <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
          <input ref={fileRef} type="file" accept="video/*" className="input" style={{ minWidth: 240 }} />
          <button className="btn" onClick={() => void upload()} disabled={!creatorId || busy !== ''}>
            {busy === 'upload' ? '上传中…' : '上传视频到 TikTok'}
          </button>
          {fileId && <span className="muted">已上传：{fileName}（{fileId}）</span>}
        </div>
        <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
          <input className="input" placeholder="视频标题/文案" value={title} onChange={(e) => setTitle(e.target.value)} style={{ minWidth: 300 }} />
          <input
            className="input"
            placeholder="锚点标题（≤30 字）"
            value={anchorTitle}
            onChange={(e) => setAnchorTitle(e.target.value)}
            style={{ minWidth: 200 }}
          />
          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input type="checkbox" checked={precheck} onChange={(e) => setPrecheck(e.target.checked)} />
            发布前内容预检
          </label>
          <button className="btn primary" onClick={() => void publish()} disabled={busy !== '' || !fileId}>
            {busy === 'publish' ? '发布中…' : '发布带货视频'}
          </button>
        </div>
      </div>
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>标题</th>
              <th>商品</th>
              <th>锚点</th>
              <th>视频 ID</th>
              <th>状态</th>
              <th>预检</th>
              <th>创建时间</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {posts.length === 0 && (
              <tr>
                <td colSpan={8}>
                  <div className="empty">暂无发布记录</div>
                </td>
              </tr>
            )}
            {posts.map((p) => (
              <tr key={p.id}>
                <td>{p.caption || '（无标题）'}</td>
                <td className="mono muted">{p.product_id_external}</td>
                <td>{p.anchor_title}</td>
                <td className="mono muted">{p.tiktok_video_id ?? ''}</td>
                <td>
                  <StatusBadge status={p.status} />
                  {p.error && <div className="muted" style={{ maxWidth: 260 }}>{p.error}</div>}
                </td>
                <td>{p.precheck_status ?? ''}</td>
                <td>{formatTime(p.created_at)}</td>
                <td>
                  <button className="btn small" disabled={busy !== ''} onClick={() => void refreshStatus(p.id)}>
                    {busy === `status:${p.id}` ? '刷新中…' : '刷新状态'}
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
