import { useCallback, useEffect, useState } from 'react';
import { api, formatDateTime, imgSrc } from '../api';
import type { OppFavorite, OppKeyword, Shop, SiteProductItem } from '../api';
import { ErrorBox, Loading } from '../components';

type Tab = 'hot' | 'keywords' | 'rankings' | 'favorites' | 'submissions';

interface OppItem {
  key: string;
  title: string;
  image: string;
  stats: string;
  raw: Record<string, unknown>;
}

function findArray(v: unknown, depth: number): Record<string, unknown>[] | null {
  if (Array.isArray(v)) {
    const objs = v.filter(
      (x) => x !== null && typeof x === 'object' && !Array.isArray(x),
    ) as Record<string, unknown>[];
    return objs.length > 0 ? objs : null;
  }
  if (v !== null && typeof v === 'object' && depth > 0) {
    for (const val of Object.values(v as Record<string, unknown>)) {
      const found = findArray(val, depth - 1);
      if (found) return found;
    }
  }
  return null;
}

function strOf(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function firstStr(o: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = o[k];
    if (typeof v === 'string' && v) return v;
    if (typeof v === 'number') return String(v);
  }
  return '';
}

const STAT_LABELS: Record<string, string> = {
  sold_count: '销量',
  sales_count: '销量',
  units_sold: '销量',
  gmv: 'GMV',
  sales_amount: '销售额',
  amount: '销售额',
  orders: '订单数',
  order_count: '订单数',
  competitors: '个竞争对手',
  competitor_count: '个竞争对手',
};

function toOppItem(o: Record<string, unknown>, idx: number): OppItem {
  const key =
    firstStr(o, ['product_id', 'id', 'item_id']) || `row-${idx}`;
  const title =
    firstStr(o, ['title', 'product_name', 'name', 'product_title']) || '(无标题)';
  let image = firstStr(o, [
    'image_url',
    'main_image_url',
    'cover_url',
    'cover',
    'product_image_url',
    'image',
  ]);
  if (!image) {
    const imgs = o['images'];
    if (Array.isArray(imgs) && typeof imgs[0] === 'string') image = imgs[0];
  }
  const parts: string[] = [];
  for (const [k, label] of Object.entries(STAT_LABELS)) {
    const v = o[k];
    if (typeof v === 'number') parts.push(`${v} ${label}`);
    else if (typeof v === 'string' && v && !Number.isNaN(Number(v)))
      parts.push(`${v} ${label}`);
    if (parts.length >= 3) break;
  }
  const price = firstStr(o, ['price', 'sale_price', 'min_price']);
  if (price) parts.unshift(`$${price}`);
  return { key, title, image, stats: parts.join(' | '), raw: o };
}

function todayStr(): string {
  return new Date().toISOString().slice(0, 10);
}

export default function Opportunities() {
  const [shops, setShops] = useState<Shop[]>([]);
  const [shopId, setShopId] = useState('');
  const [tab, setTab] = useState<Tab>('hot');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [items, setItems] = useState<OppItem[]>([]);
  const [rawNote, setRawNote] = useState('');
  const [keywords, setKeywords] = useState<OppKeyword[]>([]);
  const [kwNote, setKwNote] = useState('');
  const [favorites, setFavorites] = useState<OppFavorite[]>([]);
  const [ownProducts, setOwnProducts] = useState<SiteProductItem[]>([]);
  const [submitFor, setSubmitFor] = useState('');
  const [submitPick, setSubmitPick] = useState('');

  const favKeys = new Set(
    favorites.filter((f) => f.kind === 'product').map((f) => f.item_key),
  );
  const kwFavKeys = new Set(
    favorites.filter((f) => f.kind === 'keyword').map((f) => f.item_key),
  );
  const submissions = favorites.filter((f) => f.kind === 'submission');
  const submittedKeys = new Set(submissions.map((f) => f.item_key));

  const loadFavorites = useCallback(async () => {
    try {
      const r = await api.oppFavorites();
      setFavorites(r.items);
    } catch {
      /* favorites are auxiliary */
    }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const s = await api.shops();
        setShops(s);
        if (s.length > 0) setShopId((p) => p || s[0].id);
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载失败');
      } finally {
        setLoading(false);
      }
      void loadFavorites();
    })();
  }, [loadFavorites]);

  const loadBestselling = useCallback(async () => {
    if (!shopId) return;
    setBusy(true);
    setError('');
    try {
      const data = await api.analyticsBestselling(shopId, 'products', todayStr(), '7D');
      const arr = findArray(data, 3);
      setItems((arr ?? []).map(toOppItem));
      setRawNote(
        arr
          ? ''
          : '畅销榜接口未返回可识别的商品列表（原始数据可在 数据中心 查看）',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载畅销榜失败');
      setItems([]);
    } finally {
      setBusy(false);
    }
  }, [shopId]);

  const loadKeywords = useCallback(async () => {
    if (!shopId) return;
    setBusy(true);
    setError('');
    try {
      const r = await api.oppKeywords(shopId);
      setKeywords(r.keywords);
      setKwNote(r.note ?? '');
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载关键词失败');
      setKeywords([]);
    } finally {
      setBusy(false);
    }
  }, [shopId]);

  useEffect(() => {
    if (!shopId) return;
    if (tab === 'hot' || tab === 'rankings') void loadBestselling();
    if (tab === 'keywords') void loadKeywords();
  }, [tab, shopId, loadBestselling, loadKeywords]);

  async function toggleFav(item: OppItem) {
    try {
      if (favKeys.has(item.key)) {
        await api.oppFavoriteRemove('product', item.key);
      } else {
        await api.oppFavoriteAdd({
          kind: 'product',
          item_key: item.key,
          payload: { title: item.title, image: item.image, stats: item.stats },
        });
      }
      await loadFavorites();
    } catch (err) {
      setError(err instanceof Error ? err.message : '收藏操作失败');
    }
  }

  async function toggleKwFav(kw: OppKeyword) {
    try {
      if (kwFavKeys.has(kw.text)) {
        await api.oppFavoriteRemove('keyword', kw.text);
      } else {
        await api.oppFavoriteAdd({
          kind: 'keyword',
          item_key: kw.text,
          payload: { product_count: kw.product_count },
        });
      }
      await loadFavorites();
    } catch (err) {
      setError(err instanceof Error ? err.message : '收藏操作失败');
    }
  }

  async function openSubmit(item: OppItem) {
    setSubmitFor(item.key);
    setSubmitPick('');
    if (ownProducts.length === 0 && shopId) {
      try {
        const r = await api.productsOfficial({
          tab: 'live',
          shop_id: shopId,
          page: 1,
          page_size: 100,
        });
        setOwnProducts(r.items);
      } catch {
        /* picker stays empty */
      }
    }
  }

  async function doSubmit(item: OppItem) {
    const own = ownProducts.find((p) => p.id === submitPick);
    if (!own) {
      setError('先选择要绑定的本店商品');
      return;
    }
    try {
      await api.oppFavoriteAdd({
        kind: 'submission',
        item_key: item.key,
        status: '审核中',
        payload: {
          opp_title: item.title,
          opp_image: item.image,
          own_product_id: own.id,
          own_title: own.title,
        },
      });
      setSubmitFor('');
      await loadFavorites();
    } catch (err) {
      setError(err instanceof Error ? err.message : '提报失败');
    }
  }

  async function removeFav(f: OppFavorite) {
    try {
      await api.oppFavoriteRemove(f.kind, f.item_key);
      await loadFavorites();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    }
  }

  if (loading) return <Loading />;

  return (
    <div>
      <div className="toolbar" style={{ marginBottom: 6 }}>
        <h1 className="page-title" style={{ margin: 0 }}>
          商机中心
        </h1>
        <span className="spacer" />
        <select value={shopId} onChange={(e) => setShopId(e.target.value)}>
          {shops.map((s) => (
            <option key={s.id} value={s.id}>
              {s.shop_name}
            </option>
          ))}
        </select>
        <button className="btn" onClick={() => setTab('favorites')}>
          我的收藏（{favKeys.size + kwFavKeys.size}）
        </button>
        <button className="btn" onClick={() => setTab('submissions')}>
          我的提报（{submissions.length}）
        </button>
      </div>
      <p className="page-desc">
        数据说明：官方未开放商机中心 API。高潜力商品 / 同行热卖来自官方畅销商品分析接口；
        热门关键词为本店在售商品的官方 SEO 词聚合；收藏与提报为 ERP 本地记录。
      </p>
      <ErrorBox message={error} />

      <div className="tabs sc-tabs">
        {(
          [
            ['hot', '高潜力商品'],
            ['keywords', '热门关键词'],
            ['rankings', '同行热卖'],
            ['favorites', '我的收藏'],
            ['submissions', '我的提报'],
          ] as [Tab, string][]
        ).map(([t, label]) => (
          <button
            key={t}
            className={`tab${tab === t ? ' active' : ''}`}
            onClick={() => setTab(t)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'hot' && (
        <>
          <div className="card opp-strip">
            通过上架市场热销同款商品，可获得更多曝光与达人匹配机会。以下为官方畅销商品榜（近
            7 天，{todayStr()}）。
          </div>
          {busy ? (
            <Loading />
          ) : items.length === 0 ? (
            <div className="empty">{rawNote || '暂无数据'}</div>
          ) : (
            <div className="opp-grid">
              {items.map((item, i) => (
                <div className="opp-card" key={item.key}>
                  <div className="opp-card-main">
                    {item.image ? (
                      <img
                        className="opp-img"
                        src={imgSrc(item.image)}
                        alt=""
                      />
                    ) : (
                      <div className="opp-img" />
                    )}
                    <div className="opp-body">
                      <div className="opp-tags">
                        {i < 3 && <span className="opp-tag">需求量大</span>}
                        <span className="opp-tag plain">畅销榜 TOP {i + 1}</span>
                      </div>
                      <div className="opp-title" title={item.title}>
                        {item.title}
                      </div>
                      <div className="sub-text">{item.stats || '—'}</div>
                      <div className="opp-actions">
                        <button
                          className={`btn${favKeys.has(item.key) ? ' teal' : ''}`}
                          onClick={() => void toggleFav(item)}
                        >
                          {favKeys.has(item.key) ? '已收藏' : '收藏'}
                        </button>
                        {submittedKeys.has(item.key) ? (
                          <span className="sub-text dark">已提报（审核中）</span>
                        ) : (
                          <button
                            className="btn teal"
                            onClick={() => void openSubmit(item)}
                          >
                            绑定现有商品提报
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                  {submitFor === item.key && (
                    <div className="opp-submit">
                      <select
                        value={submitPick}
                        onChange={(e) => setSubmitPick(e.target.value)}
                      >
                        <option value="">选择本店在售商品…</option>
                        {ownProducts.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.title}
                          </option>
                        ))}
                      </select>
                      <button
                        className="btn teal"
                        onClick={() => void doSubmit(item)}
                      >
                        提交提报
                      </button>
                      <button className="btn" onClick={() => setSubmitFor('')}>
                        取消
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {tab === 'keywords' && (
        <>
          {kwNote && <div className="card opp-strip">{kwNote}</div>}
          {busy ? (
            <Loading />
          ) : keywords.length === 0 ? (
            <div className="empty">暂无关键词数据</div>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>关键词</th>
                  <th>覆盖在售商品</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {keywords.map((kw) => (
                  <tr key={kw.text}>
                    <td>
                      <button
                        className="link-btn"
                        onClick={() => void toggleKwFav(kw)}
                        title={kwFavKeys.has(kw.text) ? '取消收藏' : '收藏'}
                      >
                        {kwFavKeys.has(kw.text) ? '★' : '☆'}
                      </button>{' '}
                      # {kw.text}
                    </td>
                    <td>{kw.product_count} 个</td>
                    <td>
                      <button
                        className="btn"
                        onClick={() => void toggleKwFav(kw)}
                      >
                        {kwFavKeys.has(kw.text) ? '取消收藏' : '收藏'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}

      {tab === 'rankings' && (
        <>
          <div className="card opp-strip">
            TikTok Shop 畅销商品（每日更新，官方分析接口）· 数据日期 {todayStr()}
          </div>
          {busy ? (
            <Loading />
          ) : items.length === 0 ? (
            <div className="empty">{rawNote || '暂无数据'}</div>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>排名</th>
                  <th>商品</th>
                  <th>统计</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item, i) => (
                  <tr key={item.key}>
                    <td>
                      <span className={`rank-badge${i < 3 ? ' top' : ''}`}>
                        TOP {i + 1}
                      </span>
                    </td>
                    <td>
                      <div className="cell-flex">
                        {item.image ? (
                          <img
                            className="thumb"
                            src={imgSrc(item.image)}
                            alt=""
                          />
                        ) : (
                          <div className="thumb" />
                        )}
                        <div className="title-cell">
                          <div className="truncate-line" title={item.title}>
                            {item.title}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td>{item.stats || '—'}</td>
                    <td>
                      <button
                        className={`btn${favKeys.has(item.key) ? ' teal' : ''}`}
                        onClick={() => void toggleFav(item)}
                      >
                        {favKeys.has(item.key) ? '已收藏' : '收藏'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}

      {tab === 'favorites' && (
        <table className="table">
          <thead>
            <tr>
              <th>类型</th>
              <th>内容</th>
              <th>收藏时间</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {favorites
              .filter((f) => f.kind === 'product' || f.kind === 'keyword')
              .map((f) => (
                <tr key={f.id}>
                  <td>{f.kind === 'product' ? '商品' : '关键词'}</td>
                  <td>
                    {f.kind === 'product'
                      ? strOf(f.payload.title) || f.item_key
                      : `# ${f.item_key}`}
                  </td>
                  <td>{formatDateTime(f.created_at)}</td>
                  <td>
                    <button className="btn" onClick={() => void removeFav(f)}>
                      取消收藏
                    </button>
                  </td>
                </tr>
              ))}
            {favorites.filter((f) => f.kind === 'product' || f.kind === 'keyword')
              .length === 0 && (
              <tr>
                <td colSpan={4} className="muted" style={{ textAlign: 'center' }}>
                  暂无收藏
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}

      {tab === 'submissions' && (
        <table className="table">
          <thead>
            <tr>
              <th>机会商品</th>
              <th>绑定商品</th>
              <th>状态</th>
              <th>提报时间</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {submissions.map((f) => (
              <tr key={f.id}>
                <td>{strOf(f.payload.opp_title) || f.item_key}</td>
                <td>{strOf(f.payload.own_title) || '—'}</td>
                <td>{f.status ?? '审核中'}</td>
                <td>{formatDateTime(f.created_at)}</td>
                <td>
                  <button className="btn" onClick={() => void removeFav(f)}>
                    撤销
                  </button>
                </td>
              </tr>
            ))}
            {submissions.length === 0 && (
              <tr>
                <td colSpan={5} className="muted" style={{ textAlign: 'center' }}>
                  暂无提报（在「高潜力商品」里绑定本店商品提报）
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </div>
  );
}
