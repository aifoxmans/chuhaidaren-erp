import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import type { Shop, SiteProductItem } from '../api';
import { ErrorBox, Loading } from '../components';

/** Defensively pull SEO word strings out of the official seo_words payload. */
function extractWords(v: unknown): string[] {
  const out: string[] = [];
  const walk = (x: unknown, depth: number) => {
    if (depth > 4 || out.length > 200) return;
    if (typeof x === 'string') {
      if (x.trim()) out.push(x.trim());
      return;
    }
    if (Array.isArray(x)) {
      for (const el of x) walk(el, depth + 1);
      return;
    }
    if (x && typeof x === 'object') {
      const r = x as Record<string, unknown>;
      for (const k of ['word', 'keyword', 'text', 'seo_word']) {
        if (typeof r[k] === 'string') out.push((r[k] as string).trim());
      }
      for (const k of ['words', 'seo_words', 'keywords', 'list', 'items']) {
        if (r[k] !== undefined) walk(r[k], depth + 1);
      }
    }
  };
  walk(v, 0);
  return [...new Set(out)].filter(Boolean);
}

export default function SearchOpt() {
  const [shops, setShops] = useState<Shop[]>([]);
  useEffect(() => {
    api.shops().then(setShops).catch(() => setShops([]));
  }, []);
  const navigate = useNavigate();
  const [shopId, setShopId] = useState('');
  const [products, setProducts] = useState<SiteProductItem[]>([]);
  const [productId, setProductId] = useState('');
  const [words, setWords] = useState<string[]>([]);
  const [ctxError, setCtxError] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const loadProducts = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.productsOfficial({
        tab: 'live',
        shop_id: shopId || undefined,
        page: 1,
        page_size: 100,
      });
      setProducts(res.items);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [shopId]);

  useEffect(() => {
    void loadProducts();
  }, [loadProducts]);

  async function loadWords(id: string) {
    setProductId(id);
    setWords([]);
    setCtxError('');
    if (!id) return;
    setBusy(true);
    try {
      const ctx = await api.optimizeContext(id);
      const official = ctx.official as Record<string, unknown>;
      setWords(extractWords(official['seo_words']));
      const errs = official['errors'] as Record<string, unknown> | undefined;
      if (errs && typeof errs['seo_words'] === 'string') setCtxError(errs['seo_words'] as string);
    } catch (err) {
      setCtxError(err instanceof Error ? err.message : '获取失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h1 className="page-title">搜索优化</h1>
      <div className="sub-text" style={{ marginBottom: 12 }}>
        查看单个在售商品的官方 SEO 词（来自平台 SEO 词接口，仅 ACTIVATE 商品返回）。批量关键词视图见「商品机会 · 热门关键词」；结合 SEO 词生成优化标题见「商品优化工具」。
      </div>
      <ErrorBox message={error} />
      <div className="toolbar">
        <select value={shopId} onChange={(e) => { setShopId(e.target.value); setProductId(''); setWords([]); }}>
          <option value="">全部店铺</option>
          {shops.map((s) => (
            <option key={s.id} value={s.id}>{s.shop_name || s.shop_id_external}</option>
          ))}
        </select>
        <select value={productId} onChange={(e) => void loadWords(e.target.value)} style={{ minWidth: 320 }}>
          <option value="">选择在售商品查看 SEO 词</option>
          {products.map((p) => (
            <option key={p.id} value={p.id}>{p.title}</option>
          ))}
        </select>
        {productId && (
          <button className="btn teal" onClick={() => navigate(`/products/${productId}/optimize`)}>
            去 AI 优化
          </button>
        )}
      </div>
      <div className="card">
        {loading || busy ? (
          <Loading />
        ) : !productId ? (
          <div className="empty">先选择一个在售商品</div>
        ) : ctxError ? (
          <div className="empty">官方 SEO 词获取失败：{ctxError}</div>
        ) : words.length === 0 ? (
          <div className="empty">该商品暂无官方 SEO 词返回</div>
        ) : (
          <>
            <div className="sub-text" style={{ marginBottom: 10 }}>官方 SEO 词（{words.length}）</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {words.map((w) => (
                <span key={w} className="badge" style={{ background: '#e6f5f4', color: '#009995', fontSize: 13, padding: '4px 10px' }}>
                  {w}
                </span>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
