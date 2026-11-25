import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, formatDateTime, imgSrc } from '../api';
import type { OppFavorite, Shop } from '../api';
import { ErrorBox, Loading } from '../components';

type Kind = 'videos' | 'creators' | 'products' | 'lives';

const KIND_TABS: [Kind, string][] = [
  ['videos', '带货视频'],
  ['creators', '带货达人'],
  ['products', '热卖商品'],
  ['lives', '热门直播'],
];

interface TrendItem {
  key: string;
  title: string;
  image: string;
  stats: { label: string; value: string }[];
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

function firstStr(o: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = o[k];
    if (typeof v === 'string' && v) return v;
    if (typeof v === 'number') return String(v);
  }
  return '';
}

const STAT_LABELS: Record<string, string> = {
  gmv: 'GMV',
  sales_amount: '销售额',
  amount: '销售额',
  sold_count: '销量',
  sales_count: '销量',
  units_sold: '销量',
  order_count: '订单数',
  orders: '订单数',
  play_count: '播放量',
  view_count: '观看量',
  views: '观看量',
  like_count: '点赞',
  likes: '点赞',
  follower_count: '粉丝数',
  followers: '粉丝数',
  price: '价格',
};

function toItem(o: Record<string, unknown>, kind: Kind, idx: number): TrendItem {
  const key =
    firstStr(o, ['video_id', 'creator_id', 'product_id', 'live_id', 'room_id', 'id']) ||
    `${kind}-${idx}`;
  const title =
    firstStr(o, [
      'title',
      'video_title',
      'name',
      'creator_name',
      'nickname',
      'product_name',
      'room_title',
      'live_title',
    ]) || '(无标题)';
  let image = firstStr(o, [
    'cover_url',
    'cover',
    'image_url',
    'main_image_url',
    'avatar_url',
    'avatar',
    'thumbnail_url',
    'product_image_url',
    'image',
  ]);
  if (!image) {
    const imgs = o['images'];
    if (Array.isArray(imgs) && typeof imgs[0] === 'string') image = imgs[0];
  }
  const stats: { label: string; value: string }[] = [];
  for (const [k, label] of Object.entries(STAT_LABELS)) {
    const v = o[k];
    if (typeof v === 'number') stats.push({ label, value: String(v) });
    else if (typeof v === 'string' && v && !Number.isNaN(Number(v)))
      stats.push({ label, value: v });
    if (stats.length >= 4) break;
  }
  return { key, title, image, stats, raw: o };
}

function scalarText(v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
    return String(v);
  return '';
}

function todayStr(): string {
  // 畅销榜数据约滞后 2 天，平台拒绝更新的日期（28001022）；默认取最新可用日。
  return new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
}

export default function Trending() {
  const [shops, setShops] = useState<Shop[]>([]);
  const [shopId, setShopId] = useState('');
  const [kind, setKind] = useState<Kind>('videos');
  const [date, setDate] = useState(todayStr());
  const [slot, setSlot] = useState('7D');
  const [authorType, setAuthorType] = useState('ALL');
  const [filter, setFilter] = useState('');
  const [items, setItems] = useState<TrendItem[]>([]);
  const [note, setNote] = useState('');
  const [favorites, setFavorites] = useState<OppFavorite[]>([]);
  const [detail, setDetail] = useState<TrendItem | null>(null);
  const [showFavs, setShowFavs] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const favKind = `trend_${kind}`;
  const favKeys = useMemo(
    () =>
      new Set(
        favorites.filter((f) => f.kind === favKind).map((f) => f.item_key),
      ),
    [favorites, favKind],
  );
  const trendFavs = useMemo(
    () => favorites.filter((f) => f.kind.startsWith('trend_')),
    [favorites],
  );

  const loadFavorites = useCallback(async () => {
    try {
      const r = await api.oppFavorites();
      setFavorites(r.items.filter((f) => f.kind.startsWith('trend_')));
    } catch {
      /* auxiliary */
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

  const load = useCallback(async () => {
    if (!shopId) return;
    setBusy(true);
    setError('');
    try {
      const data = await api.analyticsBestselling(
        shopId,
        kind,
        date,
        slot,
        kind === 'creators' ? authorType : undefined,
      );
      const arr = findArray(data, 3);
      setItems((arr ?? []).map((o, i) => toItem(o, kind, i)));
      setNote(
        arr
          ? ''
          : '榜单接口未返回可识别的列表（原始数据可在 数据中心 查看）',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载榜单失败');
      setItems([]);
    } finally {
      setBusy(false);
    }
  }, [shopId, kind, date, slot, authorType]);

  useEffect(() => {
    if (shopId) void load();
  }, [load, shopId]);

  const visible = useMemo(() => {
    const f = filter.trim().toLowerCase();
    if (!f) return items;
    return items.filter(
      (i) =>
        i.title.toLowerCase().includes(f) || i.key.toLowerCase().includes(f),
    );
  }, [items, filter]);

  async function toggleFav(item: TrendItem) {
    try {
      if (favKeys.has(item.key)) {
        await api.oppFavoriteRemove(favKind, item.key);
      } else {
        await api.oppFavoriteAdd({
          kind: favKind,
          item_key: item.key,
          payload: {
            title: item.title,
            image: item.image,
            stats: item.stats,
            raw: item.raw,
          },
        });
      }
      await loadFavorites();
    } catch (err) {
      setError(err instanceof Error ? err.message : '收藏操作失败');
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

  function openFavDetail(f: OppFavorite) {
    const p = f.payload as {
      title?: string;
      image?: string;
      stats?: { label: string; value: string }[];
      raw?: Record<string, unknown>;
    };
    setDetail({
      key: f.item_key,
      title: p.title ?? f.item_key,
      image: p.image ?? '',
      stats: p.stats ?? [],
      raw: p.raw ?? (f.payload as Record<string, unknown>),
    });
  }

  if (loading) return <Loading />;

  return (
    <div>
      <div className="toolbar" style={{ marginBottom: 6 }}>
        <h1 className="page-title" style={{ margin: 0 }}>
          带货热榜
        </h1>
        <span className="spacer" />
        <button
          className={`btn${showFavs ? ' teal' : ''}`}
          onClick={() => setShowFavs((v) => !v)}
        >
          我的收藏（{trendFavs.length}）
        </button>
      </div>
      <p className="page-desc">
        数据来自官方畅销分析接口（bestselling）：视频 / 达人 / 商品 /
        直播四类榜单；条件筛选后点「详情」看完整记录，收藏为 ERP 本地记录。
      </p>
      <ErrorBox message={error} />

      {showFavs ? (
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
            {trendFavs.map((f) => (
              <tr key={f.id}>
                <td>
                  {f.kind === 'trend_videos'
                    ? '带货视频'
                    : f.kind === 'trend_creators'
                      ? '带货达人'
                      : f.kind === 'trend_products'
                        ? '热卖商品'
                        : '热门直播'}
                </td>
                <td>
                  {typeof f.payload.title === 'string'
                    ? f.payload.title
                    : f.item_key}
                </td>
                <td>{formatDateTime(f.created_at)}</td>
                <td>
                  <button className="btn" onClick={() => openFavDetail(f)}>
                    详情
                  </button>{' '}
                  <button className="btn" onClick={() => void removeFav(f)}>
                    取消收藏
                  </button>
                </td>
              </tr>
            ))}
            {trendFavs.length === 0 && (
              <tr>
                <td colSpan={4} className="muted" style={{ textAlign: 'center' }}>
                  暂无收藏
                </td>
              </tr>
            )}
          </tbody>
        </table>
      ) : (
        <>
          <div className="tabs sc-tabs">
            {KIND_TABS.map(([k, label]) => (
              <button
                key={k}
                className={kind === k ? 'active' : ''}
                onClick={() => setKind(k)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="toolbar">
            <select className="input" value={shopId} onChange={(e) => setShopId(e.target.value)}>
              {shops.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.shop_name}
                </option>
              ))}
            </select>
            <input className="input"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
            <select className="input" value={slot} onChange={(e) => setSlot(e.target.value)}>
              <option value="1D">近 1 天</option>
              <option value="7D">近 7 天</option>
              <option value="30D">近 30 天</option>
            </select>
            {kind === 'creators' && (
              <select className="input"
                value={authorType}
                onChange={(e) => setAuthorType(e.target.value)}
                title="达人类型（随榜单请求提交，接口侧生效）"
              >
                <option value="ALL">全部达人</option>
                <option value="CREATOR">达人</option>
                <option value="SELLER">商家</option>
              </select>
            )}
            <input className="input"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="在结果中搜索标题 / ID"
              style={{ width: 220 }}
            />
            <button className="btn" onClick={() => void load()} disabled={busy}>
              ⟳ 刷新
            </button>
          </div>

          {busy ? (
            <Loading />
          ) : visible.length === 0 ? (
            <div className="empty">{note || '暂无数据'}</div>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>排名</th>
                  <th>内容</th>
                  <th>关键指标</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((item, i) => (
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
                          <div className="sub-text mono">{item.key}</div>
                        </div>
                      </div>
                    </td>
                    <td>
                      {item.stats.length === 0
                        ? '—'
                        : item.stats
                            .map((s) => `${s.label} ${s.value}`)
                            .join(' · ')}
                    </td>
                    <td>
                      <button className="btn" onClick={() => setDetail(item)}>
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

      {detail && (
        <>
          <div className="sc-drawer-mask" onClick={() => setDetail(null)} />
          <div className="sc-drawer" style={{ width: 440 }}>
            <div className="sc-drawer-head">
              <span>详情</span>
              <button className="btn" onClick={() => setDetail(null)}>
                ×
              </button>
            </div>
            <div className="sc-drawer-body">
              {detail.image && (
                <img
                  src={imgSrc(detail.image)}
                  alt=""
                  style={{
                    width: '100%',
                    borderRadius: 8,
                    marginBottom: 12,
                    background: '#f3f4f6',
                  }}
                />
              )}
              <div style={{ fontWeight: 600, lineHeight: 1.5 }}>
                {detail.title}
              </div>
              <div className="sub-text mono" style={{ marginBottom: 12 }}>
                {detail.key}
              </div>
              <table className="table">
                <tbody>
                  {Object.entries(detail.raw).map(([k, v]) => {
                    const t = scalarText(v);
                    if (!t) return null;
                    return (
                      <tr key={k}>
                        <td className="muted" style={{ width: 130 }}>
                          {STAT_LABELS[k] ?? k}
                        </td>
                        <td>{t}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <details style={{ marginTop: 12 }}>
                <summary className="muted" style={{ cursor: 'pointer' }}>
                  原始数据
                </summary>
                <pre className="raw-json">
                  {JSON.stringify(detail.raw, null, 2)}
                </pre>
              </details>
            </div>
            <div className="sc-drawer-foot">
              <button className="btn" onClick={() => setDetail(null)}>
                关闭
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
