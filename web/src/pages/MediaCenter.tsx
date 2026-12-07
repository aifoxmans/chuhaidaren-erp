import { WorkPreview, WorkPreviewButton } from '../WorkPreview';
import { MaterialActions } from '../MaterialActions';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, imgSrc } from '../api';
import type { Shop, WorkAsset } from '../api';
import { ErrorBox, Loading, SafeImg } from '../components';

interface MediaItem {
  url: string;
  productId: string;
  title: string;
}

export default function MediaCenter() {
  const [shops, setShops] = useState<Shop[]>([]);
  useEffect(() => {
    api.shops().then(setShops).catch(() => setShops([]));
  }, []);
  const navigate = useNavigate();
  const [shopId, setShopId] = useState('');
  const [media, setMedia] = useState<MediaItem[]>([]);
  const [preview, setPreview] = useState<WorkAsset | null>(null);
  const [works, setWorks] = useState<WorkAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [res, w] = await Promise.all([
        api.productsOfficial({ tab: 'live', shop_id: shopId || undefined, page: 1, page_size: 100 }),
        api.assetWorks(),
      ]);
      const out: MediaItem[] = [];
      for (const p of res.items) {
        const urls = new Set<string>();
        if (p.main_image_url) urls.add(p.main_image_url);
        for (const s of p.skus) if (s.image_url) urls.add(s.image_url);
        for (const u of urls) out.push({ url: u, productId: p.id, title: p.title });
      }
      setMedia(out);
      setWorks(w.items);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [shopId]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <h1 className="page-title">媒体中心</h1>
      <div className="sub-text" style={{ marginBottom: 12 }}>
        查看同步到 ERP 的商品图片，以及可用于发布的创作素材。
      </div>
      <ErrorBox message={error} />
      {preview && <WorkPreview key={preview.source + preview.id} work={preview} onClose={() => setPreview(null)}/>}
      <div className="toolbar">
        <select value={shopId} onChange={(e) => setShopId(e.target.value)}>
          <option value="">全部店铺</option>
          {shops.map((s) => (
            <option key={s.id} value={s.id}>{s.shop_name || s.shop_id_external}</option>
          ))}
        </select>
        <span className="muted">商品图片 {media.length} 张</span>
        <div className="spacer" />
        <button className="btn" onClick={() => void load()}>刷新</button>
      </div>
      {loading ? (
        <Loading />
      ) : (
        <>
          <div className="card">
            <h3 style={{ marginTop: 0 }}>商品图片</h3>
            {media.length === 0 ? (
              <div className="empty">暂无图片（先在商品管理点「同步产品」）</div>
            ) : (
              <div className="media-grid">
                {media.map((m, i) => (
                  <button
                    key={`${m.productId}-${i}`}
                    onClick={() => navigate(`/products/${m.productId}/edit`)}
                    title={m.title}
                    style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer' }}
                  >
                    <SafeImg src={imgSrc(m.url)} alt={m.title} />
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="card">
            <h3 style={{ marginTop: 0 }}>创作素材 <Link className="btn small" to="/assets">查看全部素材</Link></h3>
            {works.length === 0 ? (
              <div className="empty">暂无创作资产（发布内容/AI 产出后在此沉淀，详见「资产资料」）</div>
            ) : (
              <table className="table">
                <thead>
                  <tr><th>来源</th><th>标题</th><th>类型</th><th>状态</th><th>时间</th><th>素材操作</th></tr>
                </thead>
                <tbody>
                  {works.slice(0, 50).map((w) => (
                    <tr key={`${w.source}-${w.id}`}>
                      <td>{w.source === 'post' ? '创作发布' : w.source === 'upload' ? '上传素材' : 'AI 任务'}</td>
                      <td><WorkPreviewButton work={w} onOpen={setPreview}/></td>
                      <td>{w.kind==='video'?'视频':w.kind==='photo'?'图文':w.kind==='image'?'图片':w.kind}</td>
                      <td>{w.status}</td>
                      <td>{new Date(w.created_at).toLocaleString()}</td>
                      <td>{w.publishable && <MaterialActions source={w.source} id={w.id} kind={w.kind}/>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </div>
  );
}
