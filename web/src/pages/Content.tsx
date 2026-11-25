import { useCallback, useEffect, useRef, useState } from 'react';
import { api, formatTime } from '../api';
import type { ContentPost, Creator } from '../api';
import { ErrorBox, Loading, StatusBadge } from '../components';
import { ContentPhonePreview } from '../PhonePreview';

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
  const [previewPost, setPreviewPost] = useState<ContentPost | null>(null);
  const [shopProducts, setShopProducts] = useState<ShopProduct[]>([]);
  const [productId, setProductId] = useState('');
  const [fileId, setFileId] = useState('');
  const [fileName, setFileName] = useState('');
  const [title, setTitle] = useState('');
  const [anchorTitle, setAnchorTitle] = useState('');
  const [precheck, setPrecheck] = useState(true);
  const [mode, setMode] = useState<'video' | 'photo'>('video');
  const [imageUrls, setImageUrls] = useState('');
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

  async function createPhoto() {
    const urls = imageUrls
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!creatorId) {
      setError('先选达人');
      return;
    }
    if (urls.length === 0) {
      setError('至少填 1 个图片 URL');
      return;
    }
    setBusy('photo');
    setError('');
    setSuccess('');
    try {
      await api.createPhotoTask({
        creator_id: creatorId,
        image_urls: urls,
        caption: title,
        product_id: productId,
        anchor_title: anchorTitle,
      });
      setSuccess(
        '图文任务已保存为草稿。说明：TikTok Shop 达人接口没有图文发布端点（图文发布在 TikTok API for Business），任务先在 ERP 队列里待命，不会假装已发布。',
      );
      setImageUrls('');
      await loadPosts();
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建图文任务失败');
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
      <h1 className="page-title">创作发布</h1>
      <p className="page-desc">向已授权的达人账号发布带货内容：视频走平台发布链路（含预检）；图文因官方达人接口无发布端点，先建草稿任务待命。</p>
      <ErrorBox message={error} />
      {success && <div className="alert success">{success}</div>}
      <div className="tabs sc-tabs">
        <button className={mode === 'video' ? 'active' : ''} onClick={() => setMode('video')}>
          带货视频
        </button>
        <button className={mode === 'photo' ? 'active' : ''} onClick={() => setMode('photo')}>
          带货图文
        </button>
      </div>
      {mode === 'photo' && (
        <div className="card">
          <h3>新建图文任务（草稿）</h3>
          <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
            <select className="input" value={creatorId} onChange={(e) => setCreatorId(e.target.value)} style={{ minWidth: 220 }}>
              {creators.length === 0 && <option value="">暂无已授权达人</option>}
              {creators.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nickname || c.username || c.creator_open_id}
                </option>
              ))}
            </select>
            <input
              className="input"
              placeholder="商品 ID"
              value={productId}
              onChange={(e) => setProductId(e.target.value)}
              style={{ minWidth: 200 }}
            />
            <input
              className="input"
              placeholder="锚点标题（≤30 字）"
              value={anchorTitle}
              onChange={(e) => setAnchorTitle(e.target.value)}
              style={{ minWidth: 200 }}
            />
          </div>
          <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
            <input className="input" placeholder="图文文案" value={title} onChange={(e) => setTitle(e.target.value)} style={{ minWidth: 300 }} />
          </div>
          <textarea
            className="input"
            placeholder={'图片 URL，每行一个（1–35 张，需公网可访问）'}
            value={imageUrls}
            onChange={(e) => setImageUrls(e.target.value)}
            rows={5}
            style={{ width: '100%', marginBottom: 10 }}
          />
          <div>
            <button className="btn teal" onClick={() => void createPhoto()} disabled={busy !== ''}>
              {busy === 'photo' ? '保存中…' : '保存图文任务'}
            </button>
            <span className="muted" style={{ marginLeft: 10 }}>
              图文发布在 TikTok API for Business，Shop 达人接口无此端点；任务存为草稿，不会上架。
            </span>
          </div>
        </div>
      )}
      {mode === 'video' && (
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
      )}
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>类型</th>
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
                <td colSpan={9}>
                  <div className="empty">暂无发布记录</div>
                </td>
              </tr>
            )}
            {posts.map((p) => (
              <tr key={p.id}>
                <td>{p.kind === 'photo' ? '图文' : '视频'}</td>
                <td>
                  {p.caption || '（无标题）'}
                  {p.kind === 'photo' && p.payload?.image_urls && (
                    <div className="muted">{p.payload.image_urls.length} 张图片</div>
                  )}
                  {p.payload?.source_url && (
                    <div className="muted">链接发布</div>
                  )}
                </td>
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
                  <button className="btn small" onClick={() => setPreviewPost(p)}>
                    手机预览
                  </button>{' '}
                  {p.kind === 'video' ? (
                    <button className="btn small" disabled={busy !== ''} onClick={() => void refreshStatus(p.id)}>
                      {busy === `status:${p.id}` ? '刷新中…' : '刷新状态'}
                    </button>
                  ) : (
                    <span className="muted">草稿待命</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {previewPost && (
        <>
          <div className="sc-drawer-mask" onClick={() => setPreviewPost(null)} />
          <div className="sc-drawer" style={{ width: 400 }}>
            <div className="sc-drawer-head">
              <span>手机端展示效果</span>
              <button className="btn" onClick={() => setPreviewPost(null)}>
                ×
              </button>
            </div>
            <div className="sc-drawer-body">
              <ContentPhonePreview
                coverUrl={previewPost.kind !== 'photo' ? (previewPost.cover_url ?? undefined) : undefined}
                images={previewPost.kind === 'photo' ? previewPost.payload?.image_urls : undefined}
                caption={previewPost.caption || previewPost.anchor_title || ''}
                authorName={
                  creators.find((c) => c.id === previewPost.creator_id)?.nickname ||
                  creators.find((c) => c.id === previewPost.creator_id)?.username
                }
                authorAvatar={creators.find((c) => c.id === previewPost.creator_id)?.avatar_url}
                product={
                  previewPost.anchor_title
                    ? { title: previewPost.anchor_title }
                    : undefined
                }
                isPhoto={previewPost.kind === 'photo'}
              />
              <div className="sub-text" style={{ marginTop: 10, textAlign: 'center' }}>
                {previewPost.kind === 'photo'
                  ? '图文在 TikTok App 内的展示效果（图片可点选切换）'
                  : previewPost.cover_url
                    ? '视频在 TikTok App 内的展示效果（封面来自平台状态同步）'
                    : '视频在 TikTok App 内的展示效果（平台未回封面，封面为示意；点「刷新状态」后如平台返回封面将自动显示）'}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
