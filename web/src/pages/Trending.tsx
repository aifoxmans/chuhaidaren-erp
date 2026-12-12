import { TemplateList } from '../StudioTemplates';
import { CopyWorkLink, sourceWorkLink } from '../WorkActions';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, extractImageUrl, formatDateTime, imgSrc } from '../api';
import type { OppFavorite, Shop } from '../api';
import { ErrorBox, Loading, SafeImg } from '../components';
import { ContentPhonePreview, ProductPhonePreview } from '../PhonePreview';
import { useDialog, useLatestRequest } from '../hooks';
import { rankingItems, rankingKey, rankingSourceUrl, rankingTitle, recentRankingDate } from '../ranking';
import { imageVariants } from '../imageSources';
import { PotentialContent } from '../PotentialContent';
import { TrendingReferences } from '../TrendingReferences';
import { referenceTabs, type ReferenceKind } from '../ReferenceResults';
import { businessHandle, ownedMedia } from '../businessMedia';

type Kind = 'videos' | 'creators' | 'products' | 'lives';

const KIND_TABS: [Kind, string][] = [
  ['videos', '带货视频'],
  ['creators', '带货达人'],
  ['products', '热卖商品'],
  ['lives', '热门直播'],
];

const rankingDescriptions: Record<Kind,string> = {
  videos:'TikTok Shop 畅销视频接口按所选店铺市场、榜单日期和周期返回带货视频排名。',
  creators:'TikTok Shop 畅销达人接口按店铺市场和周期返回带货达人排名，可筛选达人类型。',
  products:'TikTok Shop 畅销商品接口按店铺市场和周期返回热卖商品及平台披露的销售指标。',
  lives:'TikTok Shop 畅销直播接口按店铺市场和周期返回热门带货直播及主播信息。',
};

interface TrendItem {
  kind: Kind;
  key: string;
  title: string;
  image: string;
  stats: { label: string; value: string }[];
  raw: Record<string, unknown>;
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
  followers_count: '粉丝数',
  likes_count: '获赞',
  price: '价格',
};

function toItem(o: Record<string, unknown>, kind: Kind): TrendItem {
  const key = rankingKey(o, kind);
  const title = rankingTitle(o);
  const image = (kind === 'products' ? imageVariants(o.product_image, true)[0] : '') || extractImageUrl(o);
  const stats: { label: string; value: string }[] = [];
  for (const [k, label] of Object.entries(STAT_LABELS)) {
    const v = o[k];
    if (typeof v === 'number') stats.push({ label, value: String(v) });
    else if (typeof v === 'string' && v && !Number.isNaN(Number(v)))
      stats.push({ label, value: v });
    if (stats.length >= 4) break;
  }
  if (typeof o['gmv_range'] === 'string' && o['gmv_range']) {
    stats.unshift({ label: 'GMV', value: o['gmv_range'] });
  }
  return { kind, key, title, image, stats, raw: o };
}

function scalarText(v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
    return String(v);
  return '';
}


export default function Trending() {
  const [shops, setShops] = useState<Shop[]>([]);
  const [shopId, setShopId] = useState('');
  const [source,setSource] = useState<ReferenceKind | 'potential' | null>('potential');
  const [kind, setKind] = useState<Kind>('videos');
  const [date, setDate] = useState(recentRankingDate);
  const [slot, setSlot] = useState('7D');
  const [authorType, setAuthorType] = useState('ALL');
  const [filter, setFilter] = useState('');
  const [items, setItems] = useState<TrendItem[]>([]);
  const [owned,setOwned]=useState({covers:new Map<string,string>(),avatars:new Map<string,string>()});
  const [note, setNote] = useState('');
  const [favorites, setFavorites] = useState<OppFavorite[]>([]);
  const [detail, setDetail] = useState<TrendItem | null>(null);
  const [showFavs, setShowFavs] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [savingFavorite, setSavingFavorite] = useState(false);
  const [limit, setLimit] = useState(24);
  const [media, setMedia] = useState<Record<string, Awaited<ReturnType<typeof api.creatorMedia>>>>({});
  const [mediaPermissions, setMediaPermissions] = useState<Record<string, Awaited<ReturnType<typeof api.creatorMedia>>>>({});
  const mediaPermission = mediaPermissions[shopId];
  const [mediaLoading, setMediaLoading] = useState(false);
  const [resolvedImages, setResolvedImages] = useState<Record<string, string>>({});
  const beginRequest = useLatestRequest();
  const drawerRef = useDialog(!!detail, () => setDetail(null));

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

  const load = useCallback(async () => {
    const isCurrent = beginRequest();
    if (!shopId || source || showFavs) return;
    if (!date) { setError('请选择榜单日期'); setBusy(false); return; }
    setBusy(true);
    setItems([]);
    setDetail(null);
    setLimit(24);
    setMedia({});
    setResolvedImages({});
    setError('');
    try {
      const data = await api.analyticsBestselling(
        shopId,
        kind,
        date,
        slot,
        kind === 'creators' ? authorType : undefined,
      );
      if (!isCurrent()) return;
      const arr = rankingItems(data, kind);
      setItems((arr ?? []).map((o) => toItem(o, kind)));
      setNote(
        arr
          ? ''
          : '榜单接口未返回可识别的列表（原始数据可在 数据中心 查看）',
      );
    } catch (err) {
      if (!isCurrent()) return;
      setError(err instanceof Error ? err.message : '加载榜单失败');
      setItems([]);
    } finally {
      if (isCurrent()) setBusy(false);
    }
  }, [shopId, kind, date, slot, authorType, beginRequest, source, showFavs]);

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

  useEffect(()=>{
    if (source || showFavs) return;
    let active=true;
    const missing=visible.slice(0,limit).filter(i=>!i.image && kind!=='products');
    const ids=kind==='videos'?missing.map(i=>String(i.raw.video_id||i.raw.id||'')):[];
    void ownedMedia(ids,missing.map(i=>businessHandle(i.raw)).filter(Boolean))
      .then(value=>{if(active)setOwned(value);}).catch(()=>{});
    return ()=>{active=false;};
  },[visible,limit,kind,source,showFavs]);

  useEffect(() => {
    if (source || kind === 'products' || busy || showFavs || mediaPermission) { setMediaLoading(false); return; }
    let active = true, denied = false, cursor = 0;
    const pending = visible.slice(0, limit).filter(item => !item.image);
    if (!pending.length) { setMediaLoading(false); return; }
    setMediaLoading(true);
    const worker = async () => {
      while (active && !denied && cursor < pending.length) {
        const item = pending[cursor++];
        const raw = item.raw;
        const name = String(raw.user_name || raw.creator_name || raw.nick_name || '');
        const openId = typeof raw.open_id === 'string' ? raw.open_id : '';
        if (!name && !openId) continue;
        try {
          const value = await api.creatorMedia(shopId, openId, name);
          if (value.status === 'permission_required') {
            denied = true;
            if (active) setMediaPermissions(previous => ({ ...previous, [shopId]: value }));
          }
          if (active) setMedia(previous => ({ ...previous, [item.key]: value }));
        } catch (e) {
          if (active) setMedia(previous => ({ ...previous, [item.key]: { status: 'error', message: e instanceof Error ? e.message : '头像加载失败' } }));
        }
      }
    };
    void Promise.all(Array.from({ length: 4 }, worker)).finally(() => { if (active) setMediaLoading(false); });
    return () => { active = false; };
  }, [visible, limit, shopId, kind, busy, showFavs, mediaPermission, source]);

  const coverFor = (item:TrendItem)=>item.image || (item.kind==='videos'?owned.covers.get(String(item.raw.video_id||item.raw.id||'')):'');
  const displayImage = (item: TrendItem) => resolvedImages[item.key] || coverFor(item) || owned.avatars.get(businessHandle(item.raw)) || media[item.key]?.image_url || '';

  async function toggleFav(item: TrendItem) {
    if (savingFavorite) return;
    setSavingFavorite(true);
    setError('');
    try {
      if (favKeys.has(item.key)) {
        await api.oppFavoriteRemove(favKind, item.key);
      } else {
        await api.oppFavoriteAdd({
          kind: favKind,
          item_key: item.key,
          payload: {
            title: item.title,
            image: displayImage(item),
            stats: item.stats,
            raw: item.raw,
          },
        });
      }
      await loadFavorites();
    } catch (err) {
      setError(err instanceof Error ? err.message : '收藏操作失败');
    } finally {
      setSavingFavorite(false);
    }
  }

  async function removeFav(f: OppFavorite) {
    if (savingFavorite) return;
    setSavingFavorite(true);
    setError('');
    try {
      await api.oppFavoriteRemove(f.kind, f.item_key);
      await loadFavorites();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setSavingFavorite(false);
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
      kind: f.kind.replace('trend_', '') as Kind,
      key: f.item_key,
      title: p.title ?? f.item_key,
      image: p.image ?? '',
      stats: p.stats ?? [],
      raw: p.raw ?? (f.payload as Record<string, unknown>),
    });
  }

  const activeReference=referenceTabs.find(t=>t.kind===source);
  if (loading) return <Loading />;

  return (
    <div>
      <div className="toolbar" style={{ marginBottom: 6 }}>
        <h1 className="page-title" style={{ margin: 0 }}>
          潜力热榜
        </h1>
        <span className="spacer" />
        <button
          className={`btn${showFavs ? ' teal' : ''}`}
          onClick={() => setShowFavs((v) => !v)}
        >
          爆款模板库
        </button>
      </div>
      <p className="page-desc" aria-live="polite">{showFavs ? '复用已保存视频的分镜，查看生成记录和发布表现。' :
        source==='potential'?'按市场查找正在增长的作品，查看观测依据，选择适合账号和商品的创作参考。':activeReference?.description || rankingDescriptions[kind]}
        {!showFavs && source!=='potential' && <code className="ref-endpoint">{activeReference?.endpoint || '/analytics/202511/'+kind+'/bestselling'}</code>}</p>
      <ErrorBox message={error} />

      {showFavs ? (
        <>
        <TemplateList changed={()=>void loadFavorites()}/>
        {trendFavs.some(f=>f.kind!=='trend_videos')&&<details><summary>其他收藏 · 达人、商品与直播</summary>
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
            {trendFavs.filter(f=>f.kind!=='trend_videos').map((f) => (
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
          </tbody>
        </table></details>}
        </>
      ) : (
        <>
          <nav className="tabs sc-tabs ref-tabs pc-nav" aria-label="热榜来源">
            <button className={source==='potential'?'active':''} aria-pressed={source==='potential'} onClick={()=>{setError('');setSource('potential');}}>潜力内容</button>
            {referenceTabs.filter(t=>t.kind==='shop'||t.kind==='organic').map(t=><button key={t.kind} aria-pressed={source===t.kind} className={source===t.kind?'active':''} onClick={()=>{setError('');setSource(t.kind);}}>{t.label}</button>)}
            <button className={!source&&kind==='products'?'active':''} onClick={()=>{setError('');setSource(null);setKind('products');}}>热卖商品</button>
            <select className="input" aria-label="更多热榜来源" value={source==='potential'||source==='shop'||source==='organic'||(!source&&kind==='products')?'':source||kind} onChange={e=>{const v=e.target.value;setError('');if(KIND_TABS.some(([k])=>k===v)){setSource(null);setKind(v as Kind);}else setSource(v as ReferenceKind);}}>
              <option value="" disabled>更多热榜</option>{referenceTabs.filter(t=>t.kind!=='shop'&&t.kind!=='organic').map(t=><option key={t.kind} value={t.kind}>{t.label}</option>)}{KIND_TABS.filter(([k])=>k!=='products').map(([k,l])=><option key={k} value={k}>{l}</option>)}
            </select></nav>
          {source==='potential'?<PotentialContent/>:source ? <TrendingReferences key={source} kind={source} shops={shops} shopId={shopId} onShop={setShopId}/> : <>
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
            <button className="btn" onClick={() => {
              setMediaPermissions(previous => { const next = { ...previous }; delete next[shopId]; return next; });
              void load();
            }} disabled={busy}>
              ⟳ 刷新
            </button>
          </div>

          {busy ? (
            <Loading />
          ) : visible.length === 0 ? (
            <div className="empty">{note || '暂无数据'}</div>
          ) : (
            <>
            {kind !== 'products' && (mediaPermission ? <div className="alert warn" role="status">{mediaPermission.message} <a href="https://partner.tiktokshop.com/docv2/page/hulvi36o" target="_blank" rel="noopener noreferrer">查看官方应用能力说明 ↗</a></div> : <p className="muted" aria-live="polite">{mediaLoading ? '正在补充达人头像，榜单可继续浏览。' : `已取得 ${Object.values(media).filter(v => v.image_url).length} 张达人头像。`}{kind === 'videos' || kind === 'lives' ? ' 榜单未提供内容封面，头像标注为「达人头像」。' : ''}{Object.values(media).some(v => v.status === 'error') && <span className="opt-warn"> 部分头像查询失败，可打开详情查看原因。</span>}</p>)}
            <div className="mob-grid">
              {visible.slice(0, limit).map((item, i) => (
                <div className={`mob-card${!coverFor(item) ? ' ranking-avatar-card' : ''}`} key={item.key}>
                  {displayImage(item) ? <SafeImg src={imgSrc(displayImage(item))} fallbackSrcs={imageVariants(item.raw.product_image, true).map(imgSrc)} alt={coverFor(item) ? item.title : `${item.title} 的达人头像`} onLoad={(e) => {
                    const src = e.currentTarget.currentSrc;
                    if (src.startsWith('http') && src !== imgSrc(displayImage(item))) setResolvedImages(previous => ({ ...previous, [item.key]: src }));
                  }} /> : <div className="ranking-no-media"><span>{item.title.slice(0, 1)}</span><small>{mediaPermission || media[item.key]?.message || !mediaLoading ? '暂无可用头像' : '头像加载中…'}</small></div>}
                  <div className="mob-shade" />
                  <button className="mob-detail" aria-label={`详情：${item.title}`} onClick={() => setDetail(item)} />
                  <span className={`rank-badge mob-rank${i < 3 ? ' top' : ''}`}>TOP {i + 1}</span>
                  <button
                    className="mob-fav"
                    aria-label={kind==='videos' ? (favKeys.has(item.key)?'移出模板库':'存入模板库') : favKeys.has(item.key) ? '取消收藏' : '收藏'}
                    aria-pressed={favKeys.has(item.key)}
                    disabled={savingFavorite}
                    title={kind==='videos' ? (favKeys.has(item.key)?'移出模板库':'存入模板库') : favKeys.has(item.key) ? '取消收藏' : '收藏'}
                    onClick={(e) => {
                      e.stopPropagation();
                      void toggleFav(item);
                    }}
                  >
                    {favKeys.has(item.key) ? '★' : '☆'}
                  </button>
                  {!coverFor(item) && displayImage(item) && <span className="ranking-media-label">达人头像</span>}
                  <div className="mob-info">
                    <div className="mob-title">{item.title}</div>
                    {item.stats.length > 0 && (
                      <div className="mob-meta">
                        {item.stats.slice(0, 3).map((s) => (
                          <span key={s.label}>
                            {s.label} {s.value}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
            {visible.length > limit && <div className="ranking-more"><button className="btn" onClick={() => setLimit(n => n + 24)}>加载更多（已显示 {Math.min(limit, visible.length)} / {visible.length}）</button></div>}
            </>
          )}
          </>}
        </>
      )}

      {detail && (
        <>
          <div className="sc-drawer-mask" onClick={() => setDetail(null)} />
          <div ref={drawerRef} aria-label="榜单详情" className="sc-drawer" style={{ width: 440 }}>
            <div className="sc-drawer-head">
              <span>详情</span>
              <button className="btn" onClick={() => setDetail(null)}>
                ×
              </button>
            </div>
            <div className="sc-drawer-body">
              <div className="sub-text" style={{ textAlign: 'center', marginBottom: 8 }}>
                手机端展示效果
              </div>
              {detail.kind === 'products' ? (
                <ProductPhonePreview
                  images={displayImage(detail) ? [displayImage(detail)] : []}
                  title={detail.title}
                  priceText={detail.stats.find((s) => s.label.includes('价'))?.value ?? ''}
                />
              ) : (
                <><ContentPhonePreview coverUrl={coverFor(detail) || undefined} authorName={detail.title} authorAvatar={displayImage(detail)} caption={detail.title} />{!coverFor(detail) && <p className="muted">{mediaPermission?.message || media[detail.key]?.message || (displayImage(detail) ? '已显示达人头像；平台未提供视频或直播封面。' : '正在查询达人头像…')}</p>}</>
              )}
              <div style={{ height: 14 }} />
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
              {detail.kind==='lives' && <CopyWorkLink url={sourceWorkLink(String(detail.raw.share_url || detail.raw.live_url || ''))}/>}
              {detail.kind==='videos' && <CopyWorkLink url={sourceWorkLink(String(detail.raw.share_url || detail.raw.video_url || ''),String(detail.raw.video_id || detail.raw.id || ''))}/>}
              {rankingSourceUrl(detail.raw, detail.kind) && <a className="btn" href={rankingSourceUrl(detail.raw, detail.kind)} target="_blank" rel="noopener noreferrer">{detail.kind === 'videos' ? '在 TikTok 查看视频 ↗' : '查看 TikTok 主页 ↗'}</a>}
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
