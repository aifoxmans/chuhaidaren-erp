import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, extractImageUrl, formatDateTime, imgSrc } from '../api';
import type { OppFavorite, OppKeyword, Shop, SiteProductItem } from '../api';
import { ErrorBox, Loading, SafeImg } from '../components';
import { useDialog, useLatestRequest } from '../hooks';
import { rankingItems, rankingKey, rankingTitle } from '../ranking';

type Tab = 'hot' | 'keywords' | 'rankings' | 'favorites' | 'submissions';

interface OppItem {
  key: string;
  title: string;
  image: string;
  stats: string;
  price: string;
  metrics: { label: string; value: string }[];
  raw: Record<string, unknown>;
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

function toOppItem(o: Record<string, unknown>): OppItem {
  const key = rankingKey(o, 'products');
  const title = rankingTitle(o);
  const image = extractImageUrl(o);
  const parts: string[] = [];
  const metrics: { label: string; value: string }[] = [];
  for (const [k, label] of Object.entries(STAT_LABELS)) {
    const v = o[k];
    if (typeof v === 'number') {
      parts.push(`${v} ${label}`);
      metrics.push({ label, value: String(v) });
    } else if (typeof v === 'string' && v && !Number.isNaN(Number(v))) {
      parts.push(`${v} ${label}`);
      metrics.push({ label, value: v });
    }
    if (parts.length >= 3) break;
  }
  const price = firstStr(o, ['price', 'sale_price', 'min_price']);
  if (price) parts.unshift(`$${price}`);
  const rating = firstStr(o, ['rating', 'star_rating', 'score']);
  if (rating) metrics.push({ label: '评分', value: rating });
  if (typeof o['gmv_range'] === 'string' && o['gmv_range']) {
    metrics.unshift({ label: 'GMV', value: o['gmv_range'] });
  }
  const reviews = firstStr(o, ['review_count', 'reviews', 'comment_count']);
  if (reviews) metrics.push({ label: '评价数', value: reviews });
  const shopName = firstStr(o, ['shop_name', 'seller_name', 'store_name']);
  if (shopName) metrics.push({ label: '店铺', value: shopName });
  return {
    key,
    title,
    image,
    stats: parts.join(' | '),
    price,
    metrics,
    raw: o,
  };
}

function todayStr(): string {
  // 畅销榜数据约滞后 2 天，平台拒绝更新的日期（28001022）；默认取最新可用日。
  return new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
}

const SUBMIT_GUIDE = [
  '绑定的本店商品须为在售（ACTIVATE）状态，下架或草稿商品无法通过提报审核。',
  '库存需大于 0，且提报后保持可售，避免因缺货被驳回。',
  '商品图片应为机会商品的同款或同类实拍/白底图，不要盗用他人图片。',
  '本页仅登记选品计划；正式提报与审核结果请在 TikTok 卖家中心查看。',
];

function OppDetailDrawer({
  item,
  rank,
  isFav,
  isSubmitted,
  ownProducts,
  ownLoading,
  error,
  actionBusy,
  onClose,
  onToggleFav,
  onEnsureOwnProducts,
  onSubmit,
}: {
  item: OppItem;
  rank: number;
  isFav: boolean;
  isSubmitted: boolean;
  ownProducts: SiteProductItem[];
  ownLoading: boolean;
  error: string;
  actionBusy: boolean;
  onClose: () => void;
  onToggleFav: (item: OppItem) => void;
  onEnsureOwnProducts: () => void;
  onSubmit: (item: OppItem, ownId: string) => void;
}) {
  const [pick, setPick] = useState('');
  const [showRaw, setShowRaw] = useState(false);
  const drawerRef = useDialog(true, onClose);
  useEffect(() => {
    onEnsureOwnProducts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <>
      <div className="sc-drawer-mask" onClick={onClose} />
      <div ref={drawerRef} aria-label="商品机会详情" className="sc-drawer" style={{ width: 560 }}>
        <div className="sc-drawer-head">
          <span>机会详情</span>
          <button className="btn" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="sc-drawer-body">
          <ErrorBox message={error} />
          <div className="cell-flex" style={{ alignItems: 'flex-start' }}>
            {item.image ? (
              <SafeImg
                src={imgSrc(item.image)}
                alt=""
                style={{ width: 120, height: 120, objectFit: 'cover', borderRadius: 8 }}
              />
            ) : (
              <div className="opp-img" style={{ width: 120, height: 120 }} />
            )}
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600, lineHeight: 1.5 }}>{item.title}</div>
              <div style={{ marginTop: 6 }}>
                <span className="sc-chip">ID: {item.key}</span>{' '}
                <span className="sc-chip">畅销榜 TOP {rank + 1}</span>{' '}
                {rank < 3 && <span className="opp-tag">需求量大</span>}
              </div>
              <div style={{ marginTop: 10 }}>
                参考价：
                <span style={{ fontWeight: 600 }}>
                  {item.price ? `$${item.price}` : '—'}
                </span>
              </div>
            </div>
          </div>

          {item.metrics.length > 0 && (
            <div className="opt-sec" style={{ marginTop: 14 }}>
              <div className="opt-sec-title">关键指标（官方畅销榜数据）</div>
              <div className="opt-stats-grid" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
                {item.metrics.map((m) => (
                  <div key={m.label}>
                    <div className="opt-stat-num" style={{ fontSize: 17 }}>
                      {m.value}
                    </div>
                    <div className="muted">{m.label}</div>
                  </div>
                ))}
              </div>
              <div className="field-hint">
                官方详情的趋势图（市场 GMV / 销量 / 库存可用性）为平台内部数据，无开放接口；
                此处展示榜单接口实际返回的指标。
              </div>
            </div>
          )}

          <div className="opt-sec">
            <div className="opt-sec-title">发布前检查（具体要求以卖家中心为准）</div>
            <table className="table">
              <tbody>
                <tr>
                  <td className="muted" style={{ width: 90 }}>品牌</td>
                  <td>按商品类目要求补充</td>
                </tr>
                <tr>
                  <td className="muted">商品状态</td>
                  <td>
                    <span className="status-dot" /> 可售
                  </td>
                </tr>
                <tr>
                  <td className="muted">库存</td>
                  <td>&gt; 0</td>
                </tr>
                <tr>
                  <td className="muted">商品图片</td>
                  <td>是机会的同款商品</td>
                </tr>
                <tr>
                  <td className="muted">类目</td>
                  <td>榜单接口未返回类目（以提报时平台校验为准）</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="opt-sec">
            <div className="opt-sec-title">提报指南</div>
            <ol style={{ margin: 0, paddingLeft: 20, lineHeight: 1.9 }}>
              {SUBMIT_GUIDE.map((g) => (
                <li key={g}>{g}</li>
              ))}
            </ol>
          </div>

          {!isSubmitted && (
            <div className="opt-sec">
              <div className="opt-sec-title">绑定现有商品（本地登记）</div>
              <p className="field-hint">此操作保存选品计划，不会提交至 TikTok 审核。正式提报请前往卖家中心。</p>
              {ownLoading && <Loading />}
              <div style={{ display: 'flex', gap: 8 }}>
                <select className="input"
                  value={pick}
                  onChange={(e) => setPick(e.target.value)}
                  style={{ flex: 1 }}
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
                  disabled={!pick || ownLoading || actionBusy}
                  onClick={() => onSubmit(item, pick)}
                >
                  提交提报
                </button>
              </div>
            </div>
          )}
          {isSubmitted && <div className="alert success">已登记（本地），可在「我的提报」查看；尚未提交平台审核。</div>}

          <button className="link-btn" onClick={() => setShowRaw((s) => !s)}>
            {showRaw ? '收起原始数据' : '查看原始数据'}
          </button>
          {showRaw && (
            <pre className="raw-json">{JSON.stringify(item.raw, null, 2)}</pre>
          )}
          <div className="field-hint" style={{ marginTop: 8 }}>
            「一键发品」：ERP 的发品链路是插件采集 → 草稿 → 发布，暂不在此页直接发品。
          </div>
        </div>
        <div className="sc-drawer-foot">
          <button className="btn" onClick={onClose}>
            关闭
          </button>
          <button
            className={`btn${isFav ? '' : ' teal'}`}
            disabled={actionBusy}
            onClick={() => onToggleFav(item)}
          >
            {isFav ? '取消收藏' : '收藏'}
          </button>
        </div>
      </div>
    </>
  );
}

function KeywordDrawer({
  kw,
  error,
  actionBusy,
  isFav,
  onClose,
  onToggleFav,
}: {
  kw: OppKeyword;
  error: string;
  actionBusy: boolean;
  isFav: boolean;
  onClose: () => void;
  onToggleFav: (kw: OppKeyword) => void;
}) {
  const drawerRef = useDialog(true, onClose);
  return (
    <>
      <div className="sc-drawer-mask" onClick={onClose} />
      <div ref={drawerRef} aria-label="关键词详情" className="sc-drawer" style={{ width: 520 }}>
        <div className="sc-drawer-head">
          <span>关键词详情</span>
          <button className="btn" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="sc-drawer-body">
          <ErrorBox message={error} />
          <div style={{ fontSize: 18, fontWeight: 600 }}># {kw.text}</div>
          <div className="sub-text" style={{ marginTop: 4 }}>
            本店 {kw.product_count} 个在售商品的官方 SEO 词包含该词
          </div>
          <div className="field-hint" style={{ marginTop: 10 }}>
            官方关键词详情的搜索次数、参考图片、类目与线索来源来自平台搜索数据，无开放接口；
            ERP 详情以本店实际覆盖为准——覆盖商品越多，说明该词已在本店标题/属性中生效。
          </div>
          <div className="opt-sec" style={{ marginTop: 12 }}>
            <div className="opt-sec-title">覆盖商品（{(kw.products ?? []).length}）</div>
            {(kw.products ?? []).length === 0 ? (
              <div className="muted">
                未能定位到具体商品（官方 SEO 词响应未带商品 ID）。
              </div>
            ) : (
              <table className="table">
                <tbody>
                  {(kw.products ?? []).map((p) => (
                    <tr key={p.id}>
                      <td>
                        <div className="cell-flex">
                          {p.image ? (
                            <SafeImg className="thumb" src={imgSrc(p.image)} alt="" />
                          ) : (
                            <div className="thumb" />
                          )}
                          <div className="title-cell">
                            <div className="truncate-line" title={p.title}>
                              {p.title}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <Link className="link-btn teal" to={`/products/${p.id}/edit`}>
                          编辑
                        </Link>{' '}
                        <Link className="link-btn teal" to="/optimizer">
                          去优化
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
        <div className="sc-drawer-foot">
          <button className="btn" onClick={onClose}>
            关闭
          </button>
          <button
            className={`btn${isFav ? '' : ' teal'}`}
            disabled={actionBusy}
            onClick={() => onToggleFav(kw)}
          >
            {isFav ? '取消收藏' : '收藏'}
          </button>
        </div>
      </div>
    </>
  );
}

export default function Opportunities() {
  const [shops, setShops] = useState<Shop[]>([]);
  const [shopId, setShopId] = useState('');
  const [tab, setTab] = useState<Tab>('hot');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const beginRequest = useLatestRequest();
  const [items, setItems] = useState<OppItem[]>([]);
  const [rawNote, setRawNote] = useState('');
  const [keywords, setKeywords] = useState<OppKeyword[]>([]);
  const [kwNote, setKwNote] = useState('');
  const [favorites, setFavorites] = useState<OppFavorite[]>([]);
  const [ownProducts, setOwnProducts] = useState<SiteProductItem[]>([]);
  const [ownLoading, setOwnLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const beginOwnRequest = useLatestRequest();
  const [submitFor, setSubmitFor] = useState('');
  const [submitPick, setSubmitPick] = useState('');
  const [detail, setDetail] = useState<{ item: OppItem; rank: number } | null>(null);
  const [kwDetail, setKwDetail] = useState<OppKeyword | null>(null);

  useEffect(() => {
    beginOwnRequest();
    setOwnProducts([]);
    setOwnLoading(false);
    setSubmitFor('');
    setSubmitPick('');
    setDetail(null);
    setKwDetail(null);
  }, [shopId, beginOwnRequest]);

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
    } catch (err) {
      setError(err instanceof Error ? err.message : '刷新收藏失败，请重试');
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
    const isCurrent = beginRequest();
    setBusy(true);
    setError('');
    try {
      const data = await api.analyticsBestselling(shopId, 'products', todayStr(), '7D');
      if (!isCurrent()) return;
      const arr = rankingItems(data, 'products');
      setItems((arr ?? []).map(toOppItem));
      setRawNote(
        arr
          ? ''
          : '畅销榜接口未返回可识别的商品列表（原始数据可在 数据中心 查看）',
      );
    } catch (err) {
      if (!isCurrent()) return;
      setError(err instanceof Error ? err.message : '加载畅销榜失败');
      setItems([]);
    } finally {
      if (isCurrent()) setBusy(false);
    }
  }, [shopId, beginRequest]);

  const loadKeywords = useCallback(async () => {
    if (!shopId) return;
    const isCurrent = beginRequest();
    setBusy(true);
    setError('');
    try {
      const r = await api.oppKeywords(shopId);
      if (!isCurrent()) return;
      setKeywords(r.keywords);
      setKwNote(r.note ?? '');
    } catch (err) {
      if (!isCurrent()) return;
      setError(err instanceof Error ? err.message : '加载关键词失败');
      setKeywords([]);
    } finally {
      if (isCurrent()) setBusy(false);
    }
  }, [shopId, beginRequest]);

  useEffect(() => {
    if (!shopId) return;
    if (tab === 'hot' || tab === 'rankings') void loadBestselling();
    if (tab === 'keywords') void loadKeywords();
  }, [tab, shopId, loadBestselling, loadKeywords]);

  async function toggleFav(item: OppItem) {
    if (actionBusy) return;
    setActionBusy(true);
    setError('');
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
    } finally {
      setActionBusy(false);
    }
  }

  async function toggleKwFav(kw: OppKeyword) {
    if (actionBusy) return;
    setActionBusy(true);
    setError('');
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
    } finally {
      setActionBusy(false);
    }
  }

  const ensureOwnProducts = useCallback(async () => {
    if (shopId) {
      const isCurrent = beginOwnRequest();
      setOwnLoading(true);
      setError('');
      try {
        const r = await api.productsOfficial({
          tab: 'live',
          shop_id: shopId,
          page: 1,
          page_size: 100,
        });
        if (isCurrent()) setOwnProducts(r.items);
      } catch (err) {
        if (isCurrent()) { setOwnProducts([]); setError(err instanceof Error ? err.message : '加载本店商品失败'); }
      } finally {
        if (isCurrent()) setOwnLoading(false);
      }
    }
  }, [shopId, beginOwnRequest]);

  async function openSubmit(item: OppItem) {
    setSubmitFor(item.key);
    setSubmitPick('');
    await ensureOwnProducts();
  }

  async function submitWith(item: OppItem, ownId: string) {
    if (actionBusy || ownLoading) return;
    const own = ownProducts.find((p) => p.id === ownId);
    if (!own) {
      setError('先选择要绑定的本店商品');
      return;
    }
    setActionBusy(true);
    setError('');
    try {
      await api.oppFavoriteAdd({
        kind: 'submission',
        item_key: item.key,
        status: '已登记（本地）',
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
    } finally {
      setActionBusy(false);
    }
  }

  async function doSubmit(item: OppItem) {
    await submitWith(item, submitPick);
  }

  async function removeFav(f: OppFavorite) {
    if (actionBusy) return;
    setActionBusy(true);
    setError('');
    try {
      await api.oppFavoriteRemove(f.kind, f.item_key);
      await loadFavorites();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setActionBusy(false);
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
        <select className="input" value={shopId} onChange={(e) => setShopId(e.target.value)}>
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
                      <SafeImg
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
                      <div
                        className="opp-title"
                        title={item.title}
                        style={{ cursor: 'pointer' }}
                        onClick={() => setDetail({ item, rank: i })}
                      >
                        {item.title}
                      </div>
                      <div className="sub-text">{item.stats || '—'}</div>
                      <div className="opp-actions">
                        <button
                          className="btn"
                          onClick={() => setDetail({ item, rank: i })}
                        >
                          详情
                        </button>
                        <button
                          className={`btn${favKeys.has(item.key) ? ' teal' : ''}`}
                          onClick={() => void toggleFav(item)}
                        >
                          {favKeys.has(item.key) ? '已收藏' : '收藏'}
                        </button>
                        {submittedKeys.has(item.key) ? (
                          <span className="sub-text dark">已登记（本地）</span>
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
                      <span className="field-hint">仅保存本地计划，正式提报请前往卖家中心。</span>
                      <select className="input"
                        disabled={ownLoading || actionBusy}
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
                        disabled={!submitPick || ownLoading || actionBusy}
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
                      <button className="btn" onClick={() => setKwDetail(kw)}>
                        查看详情
                      </button>{' '}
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
                          <SafeImg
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
                        className="btn"
                        onClick={() => setDetail({ item, rank: i })}
                      >
                        详情
                      </button>{' '}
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
                <td>{!f.status || f.status === '审核中' ? '已登记（本地）' : f.status}</td>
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

      {detail && (
        <OppDetailDrawer
          item={detail.item}
          rank={detail.rank}
          isFav={favKeys.has(detail.item.key)}
          isSubmitted={submittedKeys.has(detail.item.key)}
          ownProducts={ownProducts}
          ownLoading={ownLoading}
          error={error}
          actionBusy={actionBusy}
          onClose={() => setDetail(null)}
          onToggleFav={(it) => void toggleFav(it)}
          onEnsureOwnProducts={() => void ensureOwnProducts()}
          onSubmit={(it, ownId) => void submitWith(it, ownId)}
        />
      )}
      {kwDetail && (
        <KeywordDrawer
          kw={kwDetail}
          error={error}
          actionBusy={actionBusy}
          isFav={kwFavKeys.has(kwDetail.text)}
          onClose={() => setKwDetail(null)}
          onToggleFav={(kw) => void toggleKwFav(kw)}
        />
      )}
    </div>
  );
}
