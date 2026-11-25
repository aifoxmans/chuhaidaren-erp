import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, attrValsText, currencySymbol, formatDateTime, formatPrice, formatTime, imgSrc } from '../api';
import type {
  EditProductResult,
  ProductListItem,
  ProductStatus,
  ProductTab,
  ProductTabCounts,
  Shop,
  SiteProductItem,
  SiteProductSku,
} from '../api';
import { ErrorBox, Loading, Pagination, StatusBadge, SafeImg } from '../components';

const PAGE_SIZE = 100;

export default function Products() {
  const [searchParams] = useSearchParams();
  // 带 ?status= 的旧入口（工作台跳转）直达草稿流；无参数时默认站点商品模式
  const [mode, setMode] = useState<'site' | 'draft'>(() =>
    searchParams.get('status') ? 'draft' : 'site',
  );
  const [shops, setShops] = useState<Shop[]>([]);

  useEffect(() => {
    api
      .shops()
      .then(setShops)
      .catch(() => setShops([]));
  }, []);

  return (
    <div>
      {mode === 'site' ? (
        <SiteProducts shops={shops} onAddProduct={() => setMode('draft')} />
      ) : (
        <div>
          <h1 className="page-title">商品列表（草稿 / 待发布）</h1>
          <div className="seg">
            <button onClick={() => setMode('site')}>站点商品</button>
            <button className="active">草稿/待发布</button>
          </div>
          <DraftProducts shops={shops} />
        </div>
      )}
    </div>
  );
}

/* ================= 站点商品（官方卖家中心「商品管理」1:1 复刻） ================= */

const SITE_TABS: { key: ProductTab; label: string; counted: boolean }[] = [
  { key: 'all', label: '全部', counted: false },
  { key: 'live', label: '在售', counted: true },
  { key: 'review', label: '审核中', counted: true },
  { key: 'attention', label: '需要关注', counted: true },
  { key: 'deactivated', label: '已下架', counted: false },
  { key: 'tikdraft', label: '草稿', counted: false },
  { key: 'deleted', label: '已删除', counted: false },
];

const EMPTY_TAB_COUNTS: ProductTabCounts = {
  all: 0,
  live: 0,
  review: 0,
  attention: 0,
  deactivated: 0,
  tikdraft: 0,
  deleted: 0,
};

const TT_STATUS_LABEL: Record<string, string> = {
  ACTIVATE: '在售',
  PENDING: '审核中',
  FAILED: '需要关注',
  FREEZE: '需要关注',
  SELLER_DEACTIVATED: '已下架',
  PLATFORM_DEACTIVATED: '已下架',
  DRAFT: '草稿',
  DELETED: '已删除',
};

const SORT_OPTIONS: { key: string; label: string }[] = [
  { key: 'updated_desc', label: '更新时间（由近到远）' },
  { key: 'updated_asc', label: '更新时间（由远到近）' },
  { key: 'sold_desc', label: '成交件数（由高到低）' },
  { key: 'sold_asc', label: '成交件数（由低到高）' },
  { key: 'price_desc', label: '价格（由高到低）' },
  { key: 'price_asc', label: '价格（由低到高）' },
];

/** SKU 规格文本：attr_vals 数组拼「{attrName}: {attrVal}」，以 / 连接；为空回退 sku_code */
function skuSpecText(sku: SiteProductSku): string {
  const av = sku.attr_vals;
  if (Array.isArray(av) && av.length > 0) {
    const parts = av
      .map((a) => {
        if (a && typeof a === 'object') {
          const o = a as Record<string, unknown>;
          const name = o.attrName ?? o.name ?? '';
          const val = o.attrVal ?? o.value ?? '';
          if (name || val) return `${String(name)}: ${String(val)}`;
        }
        const t = attrValsText(a);
        return t === '-' ? '' : t;
      })
      .filter(Boolean);
    if (parts.length > 0) return parts.join(' / ');
  } else if (av !== null && av !== undefined) {
    const t = attrValsText(av);
    if (t && t !== '-') return t;
  }
  return sku.sku_code || '-';
}

function sitePriceText(p: SiteProductItem): string {
  if (p.price_min === null || p.price_min === undefined) return '-';
  const sym = currencySymbol(p.currency);
  if (p.price_max !== null && p.price_max !== undefined && p.price_max !== p.price_min) {
    return `${sym}${p.price_min.toFixed(2)} ~ ${sym}${p.price_max.toFixed(2)}`;
  }
  return `${sym}${p.price_min.toFixed(2)}`;
}

interface SkuEdit {
  price: string;
  stock: string;
}

function SiteProducts({ shops, onAddProduct }: { shops: Shop[]; onAddProduct: () => void }) {
  const navigate = useNavigate();
  const [items, setItems] = useState<SiteProductItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [tab, setTab] = useState<ProductTab>('live');
  const [tabCounts, setTabCounts] = useState<ProductTabCounts>(EMPTY_TAB_COUNTS);
  const [soldoutCount, setSoldoutCount] = useState(0);
  const [q, setQ] = useState('');
  const [shopId, setShopId] = useState('');
  const [sort, setSort] = useState('updated_desc');
  const [stockFilter, setStockFilter] = useState<'' | 'soldout' | 'low'>('');
  const [priceMin, setPriceMin] = useState('');
  const [priceMax, setPriceMax] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [draftStock, setDraftStock] = useState<'' | 'soldout' | 'low'>('');
  const [draftPriceMin, setDraftPriceMin] = useState('');
  const [draftPriceMax, setDraftPriceMax] = useState('');
  const [quality, setQuality] = useState('');
  const [draftQuality, setDraftQuality] = useState('');
  const [discountFor, setDiscountFor] = useState<SiteProductItem | null>(null);
  const [discountPct, setDiscountPct] = useState('10');
  const [discountDays, setDiscountDays] = useState('7');
  const [menu, setMenu] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [skuEdits, setSkuEdits] = useState<Record<string, SkuEdit>>({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.productsOfficial({
        tab,
        shop_id: shopId || undefined,
        q: q || undefined,
        page,
        page_size: PAGE_SIZE,
        sort,
        stock: stockFilter || undefined,
        price_min: priceMin ? Number(priceMin) : undefined,
        price_max: priceMax ? Number(priceMax) : undefined,
        quality: quality || undefined,
      });
      setItems(res.items);
      setTotal(res.total);
      setTabCounts(res.tab_counts);
      setSoldoutCount(res.soldout_count ?? 0);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [tab, shopId, q, page, sort, stockFilter, priceMin, priceMax, quality]);

  useEffect(() => {
    void load();
  }, [load]);

  // 菜单外部点击关闭
  useEffect(() => {
    if (!menu) return;
    function onDoc(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenu(null);
    }
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [menu]);

  function changeTab(key: ProductTab) {
    setTab(key);
    setPage(1);
    setExpanded(new Set());
    setSelected(new Set());
  }

  function toggleExpand(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelect(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function cloneItem(p: SiteProductItem) {
    setBusy(p.id);
    setError('');
    setNotice('');
    try {
      await api.cloneProduct(p.id);
      setNotice(`已复制「${p.title}」为本地草稿（在「草稿」模式/待发布列表查看；上架走正常发布流程）。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '复制失败');
    } finally {
      setBusy('');
    }
  }

  async function saveDiscountPlan() {
    if (!discountFor) return;
    setBusy(discountFor.id);
    setError('');
    try {
      await api.oppFavoriteAdd({
        kind: 'discount_plan',
        item_key: discountFor.id,
        payload: {
          title: discountFor.title,
          tiktok_product_id: discountFor.tiktok_product_id,
          pct: Number(discountPct) || 0,
          days: Number(discountDays) || 0,
          price_min: discountFor.price_min,
          currency: discountFor.currency,
        },
        status: '待执行（本地记录）',
      });
      setNotice(
        `折扣计划已保存为本地记录（${discountPct}% / ${discountDays} 天）：平台促销创建接口未在本应用验证，暂不直接回写 TikTok；已有促销可在「数据/财务」侧停用管理。`,
      );
      setDiscountFor(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBusy('');
    }
  }

  async function toggleDelete(p: SiteProductItem) {
    const isDeleted = p.tiktok_status === 'DELETED';
    const verb = isDeleted ? '恢复' : p.tiktok_status === 'ACTIVATE' ? '下架' : '删除';
    if (!window.confirm(isDeleted ? `确认在 TikTok 恢复商品「${p.title}」？` : `确认在 TikTok ${verb}商品「${p.title}」？（经平台删除接口执行，之后可在已删除页签恢复。）`)) return;
    setBusy(p.id);
    setError('');
    try {
      if (isDeleted) await api.opsRecoverProduct(p.id);
      else await api.opsDeleteProduct(p.id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy('');
    }
  }

  async function batchDelete(recover: boolean) {
    const targets = items.filter((p) => selected.has(p.id) && (p.tiktok_status === 'DELETED') === recover);
    if (targets.length === 0) {
      setError(recover ? '所选商品中没有已删除商品' : '所选商品中没有可删除商品');
      return;
    }
    if (!window.confirm(`确认批量${recover ? '恢复' : '删除'} ${targets.length} 件商品？`)) return;
    setBusy('batch');
    setError('');
    const failures: string[] = [];
    for (const p of targets) {
      try {
        if (recover) await api.opsRecoverProduct(p.id);
        else await api.opsDeleteProduct(p.id);
      } catch (err) {
        failures.push(`${p.title}: ${err instanceof Error ? err.message : '失败'}`);
      }
    }
    setBusy('');
    setSelected(new Set());
    if (failures.length > 0) setError(`部分失败 — ${failures.join('；')}`);
    await load();
  }

  async function syncProducts() {
    const targets = shopId ? shops.filter((s) => s.id === shopId) : shops;
    if (targets.length === 0) {
      setError('暂无已授权店铺可同步');
      return;
    }
    setBusy('sync');
    setError('');
    setNotice('');
    try {
      for (const s of targets) await api.syncProducts(s.id);
      setNotice(`已为 ${targets.length} 家店铺提交同步产品任务，稍后刷新查看`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '同步提交失败');
    } finally {
      setBusy('');
    }
  }

  function skuEditOf(sku: SiteProductSku): SkuEdit {
    return (
      skuEdits[sku.id] ?? {
        price: sku.price_sale !== null && sku.price_sale !== undefined ? String(sku.price_sale) : '',
        stock: String(sku.stock),
      }
    );
  }

  function skuDirty(sku: SiteProductSku): boolean {
    const e = skuEdits[sku.id];
    if (!e) return false;
    const priceChanged = e.price !== '' && Number(e.price) !== sku.price_sale;
    const stockChanged = e.stock !== '' && Number(e.stock) !== sku.stock;
    return priceChanged || stockChanged;
  }

  async function saveSku(p: SiteProductItem, sku: SiteProductSku) {
    const e = skuEditOf(sku);
    const body: { sku_id: string; price?: number; stock?: number } = { sku_id: sku.id };
    if (e.price !== '' && Number(e.price) !== sku.price_sale) body.price = Number(e.price);
    if (e.stock !== '' && Number(e.stock) !== sku.stock) body.stock = Number(e.stock);
    if (body.price === undefined && body.stock === undefined) return;
    setBusy(`sku-${sku.id}`);
    setError('');
    try {
      const res: EditProductResult = await api.editProduct(p.id, { skus: [body] });
      const failed = res.results.filter((r) => !r.ok);
      if (failed.length > 0) {
        setError(`SKU 保存部分失败：${failed.map((f) => `${f.part} — ${f.error ?? ''}`).join('；')}`);
      } else {
        setNotice('SKU 已保存并回写 TikTok');
      }
      setSkuEdits((prev) => {
        const next = { ...prev };
        delete next[sku.id];
        return next;
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'SKU 保存失败');
    } finally {
      setBusy('');
    }
  }

  function applyBulkSku(p: SiteProductItem, field: 'price' | 'stock', value: string) {
    if (value === '') return;
    setSkuEdits((prev) => {
      const next = { ...prev };
      for (const sku of p.skus) {
        const cur = next[sku.id] ?? {
          price: sku.price_sale !== null && sku.price_sale !== undefined ? String(sku.price_sale) : '',
          stock: String(sku.stock),
        };
        next[sku.id] = { ...cur, [field]: value };
      }
      return next;
    });
  }

  const filtersActive = stockFilter !== '' || priceMin !== '' || priceMax !== '' || quality !== '';
  const allChecked = items.length > 0 && items.every((p) => selected.has(p.id));

  return (
    <div ref={menuRef}>
      <div className="edit-head">
        <h1 className="page-title" style={{ margin: 0 }}>商品管理</h1>
        <div style={{ flex: 1 }} />
        <div className="sc-menu-wrap">
          <button className="btn" onClick={() => setMenu(menu === 'batch' ? null : 'batch')}>
            批量操作 ▾
          </button>
          {menu === 'batch' && (
            <div className="sc-menu">
              <button disabled={selected.size === 0 || busy !== ''} onClick={() => { setMenu(null); void batchDelete(false); }}>
                批量删除所选（{selected.size}）
              </button>
              <button disabled={selected.size === 0 || busy !== ''} onClick={() => { setMenu(null); void batchDelete(true); }}>
                批量恢复所选（{selected.size}）
              </button>
              <div className="sc-menu-sep" />
              <button disabled={busy !== ''} onClick={() => { setMenu(null); void syncProducts(); }}>
                同步产品
              </button>
            </div>
          )}
        </div>
        <button className="btn" disabled={busy !== ''} onClick={() => void syncProducts()}>
          {busy === 'sync' ? '提交中…' : '同步产品'}
        </button>
        <button className="btn teal" onClick={onAddProduct}>添加商品</button>
      </div>

      <div className="tabs sc-tabs">
        {SITE_TABS.map((t) => (
          <button key={t.key} className={tab === t.key ? 'active' : ''} onClick={() => changeTab(t.key)}>
            {t.label}
            {t.counted ? <span className="tab-num">{tabCounts[t.key]}</span> : null}
          </button>
        ))}
      </div>
      <ErrorBox message={error} />
      {notice && <div className="alert success">{notice}</div>}

      <div className="toolbar">
        <input
          className="input"
          placeholder="商品名称、ID 或 SKU"
          value={q}
          onChange={(e) => { setQ(e.target.value); setPage(1); }}
          style={{ width: 280 }}
        />
        <select
          className="input"
          value={shopId}
          onChange={(e) => { setShopId(e.target.value); setPage(1); }}
        >
          <option value="">全部店铺</option>
          {shops.map((s) => (
            <option key={s.id} value={s.id}>{s.shop_name || s.shop_id_external}</option>
          ))}
        </select>
        <button
          className={`sc-chip${stockFilter === 'soldout' ? ' active' : ''}`}
          onClick={() => { setStockFilter(stockFilter === 'soldout' ? '' : 'soldout'); setPage(1); }}
        >
          售罄 <span className="chip-num">{soldoutCount}</span>
        </button>
        <button
          className="btn"
          onClick={() => {
            setDraftStock(stockFilter);
            setDraftPriceMin(priceMin);
            setDraftPriceMax(priceMax);
            setDraftQuality(quality);
            setDrawerOpen(true);
          }}
        >
          筛选条件{filtersActive ? '（已设置）' : ''}
        </button>
        <div className="spacer" />
        <div className="sc-menu-wrap">
          <button className="btn" onClick={() => setMenu(menu === 'sort' ? null : 'sort')}>
            ⇅ 排序依据
          </button>
          {menu === 'sort' && (
            <div className="sc-menu">
              {SORT_OPTIONS.map((o) => (
                <button
                  key={o.key}
                  onClick={() => { setSort(o.key); setPage(1); setMenu(null); }}
                >
                  <span className="radio-dot">{sort === o.key ? '●' : '○'}</span>
                  {o.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <button className="btn" onClick={() => void load()}>刷新</button>
      </div>

      {selected.size > 0 && (
        <div className="select-bar">
          <span>已选 {selected.size} 件商品</span>
          <button className="btn small" disabled={busy !== ''} onClick={() => void batchDelete(false)}>批量删除</button>
          <button className="btn small" disabled={busy !== ''} onClick={() => void batchDelete(true)}>批量恢复</button>
          <button className="link-btn" onClick={() => setSelected(new Set())}>清空选择</button>
        </div>
      )}

      {loading ? (
        <Loading />
      ) : (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th style={{ width: 34 }}>
                  <input
                    type="checkbox"
                    checked={allChecked}
                    onChange={(e) => {
                      if (e.target.checked) setSelected(new Set(items.map((p) => p.id)));
                      else setSelected(new Set());
                    }}
                  />
                </th>
                <th>商品</th>
                <th>表现</th>
                <th>状态</th>
                <th>库存</th>
                <th>价格</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && (
                <tr>
                  <td colSpan={7}><div className="empty">暂无商品</div></td>
                </tr>
              )}
              {items.map((p) => {
                const isLive = p.tiktok_status === 'ACTIVATE';
                const statusText = p.tiktok_status
                  ? (TT_STATUS_LABEL[p.tiktok_status] ?? p.tiktok_status)
                  : '--';
                const isExpanded = expanded.has(p.id);
                const firstSku = p.skus[0];
                const lowStock = p.stock_total <= 10;
                return (
                  <Fragment key={p.id}>
                    <tr>
                      <td>
                        <input type="checkbox" checked={selected.has(p.id)} onChange={() => toggleSelect(p.id)} />
                      </td>
                      <td>
                        <div className="cell-flex">
                          {p.main_image_url ? (
                            <SafeImg className="thumb" src={imgSrc(p.main_image_url)} alt="" />
                          ) : (
                            <div className="thumb" />
                          )}
                          <div className="title-cell">
                            <div className="truncate-line" title={p.title}>{p.title}</div>
                            <div className="sub-text">ID:{p.tiktok_product_id ?? '--'}</div>
                            {firstSku?.sku_code ? (
                              <div className="sub-text">商家 SKU: {firstSku.sku_code}</div>
                            ) : null}
                          </div>
                        </div>
                      </td>
                      <td>
                        <div className="sub-text dark">已售出 {p.sold_count} 件</div>
                        <div className="sub-text">
                          销售额：
                          {p.sales_amount !== null && p.sales_amount !== undefined
                            ? `${currencySymbol(p.currency)}${p.sales_amount.toFixed(2)}`
                            : '--'}
                        </div>
                      </td>
                      <td>
                        <div>
                          {isLive ? <span className="dot green" /> : null}
                          {statusText}
                        </div>
                        <div className="sub-text">{formatDateTime(p.updated_at)}</div>
                      </td>
                      <td>
                        <span className={lowStock ? 'low-stock' : ''} title={lowStock ? '库存不足（≤10）' : undefined}>
                          {p.stock_total}
                        </span>
                      </td>
                      <td>
                        <div>{sitePriceText(p)}</div>
                        {p.promo_price !== null && p.promo_price !== undefined ? (
                          <div className="sub-text">
                            促销价：{currencySymbol(p.currency)}{p.promo_price.toFixed(2)}
                          </div>
                        ) : null}
                      </td>
                      <td>
                        <button className="btn small" onClick={() => navigate(`/products/${p.id}/edit`)}>
                          编辑
                        </button>{' '}
                        <span className="sc-menu-wrap">
                          <button className="btn small" onClick={() => setMenu(menu === p.id ? null : p.id)}>···</button>
                          {menu === p.id && (
                            <div className="sc-menu">
                              <button onClick={() => { setMenu(null); navigate(`/products/${p.id}`); }}>查看详情</button>
                              <button onClick={() => { setMenu(null); navigate(`/products/${p.id}/edit`); }}>编辑商品</button>
                              <button onClick={() => { setMenu(null); navigate(`/products/${p.id}/optimize`); }}>AI 优化</button>
                              <button disabled={busy !== ''} onClick={() => { setMenu(null); void cloneItem(p); }}>复制</button>
                              <div className="sc-menu-sep" />
                              <button onClick={() => { setMenu(null); setDiscountPct('10'); setDiscountDays('7'); setDiscountFor(p); }}>设置折扣</button>
                              <button
                                onClick={() => {
                                  setMenu(null);
                                  setNotice('达人合作设置：TikTok Shop 开放平台未开放单商品达人合作设置接口（合作佣金/定向计划在联盟后台内配置），ERP 暂不支持；达人授权与橱窗管理见「达人账号」。');
                                }}
                              >
                                达人合作设置
                              </button>
                              <button
                                onClick={() => {
                                  setMenu(null);
                                  setNotice('创建广告：广告投放在 TikTok 广告平台（API for Business），不在 TikTok Shop 开放平台范围内，ERP 暂不支持。');
                                }}
                              >
                                创建广告
                              </button>
                              <button
                                onClick={() => {
                                  setMenu(null);
                                  setNotice('虚拟组合商品 / 加入 FBT：组合商品与 FBT 履约无本应用可用的开放接口，ERP 暂不支持。');
                                }}
                              >
                                更改为商品级别的虚拟组合商品
                              </button>
                              <button
                                onClick={() => {
                                  setMenu(null);
                                  setNotice('虚拟组合商品 / 加入 FBT：组合商品与 FBT 履约无本应用可用的开放接口，ERP 暂不支持。');
                                }}
                              >
                                加入 FBT
                              </button>
                              <div className="sc-menu-sep" />
                              <button
                                className={p.tiktok_status === 'DELETED' ? '' : 'danger'}
                                disabled={busy !== ''}
                                onClick={() => { setMenu(null); void toggleDelete(p); }}
                              >
                                {p.tiktok_status === 'DELETED' ? '恢复' : p.tiktok_status === 'ACTIVATE' ? '下架' : '删除'}
                              </button>
                            </div>
                          )}
                        </span>
                      </td>
                    </tr>
                    {p.sku_count > 0 && (
                      <tr className="sku-toggle-row">
                        <td colSpan={7}>
                          <div className="sku-toggle-bar">
                            <span className="muted">{p.sku_count} 个 SKU</span>
                            <button className="link-btn teal" onClick={() => toggleExpand(p.id)}>
                              {isExpanded ? '收起 ∧' : '展开 ▾'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    )}
                    {p.sku_count > 0 && isExpanded && (
                      <tr className="sku-sub-row">
                        <td colSpan={7}>
                          <div className="bulk-bar">
                            <span className="muted">批量编辑：</span>
                            <input
                              className="input"
                              placeholder="统一库存"
                              type="number"
                              min={0}
                              id={`bulk-stock-${p.id}`}
                            />
                            <input
                              className="input"
                              placeholder="统一售价"
                              type="number"
                              min={0}
                              step="0.01"
                              id={`bulk-price-${p.id}`}
                            />
                            <button
                              className="btn small"
                              onClick={() => {
                                const s = (document.getElementById(`bulk-stock-${p.id}`) as HTMLInputElement)?.value ?? '';
                                const pr = (document.getElementById(`bulk-price-${p.id}`) as HTMLInputElement)?.value ?? '';
                                if (s !== '') applyBulkSku(p, 'stock', s);
                                if (pr !== '') applyBulkSku(p, 'price', pr);
                              }}
                            >
                              应用到全部 SKU
                            </button>
                            <span className="muted">改动后逐个 SKU 点「保存」回写</span>
                          </div>
                          <table className="tbl sub">
                            <thead>
                              <tr>
                                <th>规格</th>
                                <th>库存</th>
                                <th>零售价</th>
                                <th>操作</th>
                              </tr>
                            </thead>
                            <tbody>
                              {p.skus.map((sku) => {
                                const e = skuEditOf(sku);
                                const dirty = skuDirty(sku);
                                return (
                                  <tr key={sku.id}>
                                    <td>
                                      <div className="sku-row-line">
                                        {sku.image_url ? (
                                          <SafeImg className="thumb small" src={imgSrc(sku.image_url)} alt="" />
                                        ) : (
                                          <div className="thumb small" />
                                        )}
                                        <div>
                                          <div>{skuSpecText(sku)}</div>
                                          {sku.sku_code ? <div className="sub-text">商家 SKU: {sku.sku_code}</div> : null}
                                        </div>
                                      </div>
                                    </td>
                                    <td>
                                      <input
                                        className={`sku-edit-input${dirty ? ' dirty' : ''}`}
                                        type="number"
                                        min={0}
                                        value={e.stock}
                                        onChange={(ev) =>
                                          setSkuEdits((prev) => ({ ...prev, [sku.id]: { ...skuEditOf(sku), stock: ev.target.value } }))
                                        }
                                      />
                                    </td>
                                    <td>
                                      <input
                                        className={`sku-edit-input${dirty ? ' dirty' : ''}`}
                                        type="number"
                                        min={0}
                                        step="0.01"
                                        value={e.price}
                                        onChange={(ev) =>
                                          setSkuEdits((prev) => ({ ...prev, [sku.id]: { ...skuEditOf(sku), price: ev.target.value } }))
                                        }
                                      />
                                      <span className="muted"> {currencySymbol(p.currency)}</span>
                                    </td>
                                    <td>
                                      <button
                                        className="btn small teal"
                                        disabled={!dirty || busy !== ''}
                                        onClick={() => void saveSku(p, sku)}
                                      >
                                        {busy === `sku-${sku.id}` ? '保存中…' : '保存'}
                                      </button>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          <Pagination page={page} pageSize={PAGE_SIZE} total={total} onChange={setPage} />
        </div>
      )}

      {discountFor && (
        <div>
          <div className="sc-drawer-mask" onClick={() => setDiscountFor(null)} />
          <div className="sc-drawer" style={{ width: 440 }}>
            <div className="sc-drawer-head">
              <span>设置折扣</span>
              <button className="link-btn" onClick={() => setDiscountFor(null)}>✕</button>
            </div>
            <div className="sc-drawer-body">
              <div style={{ fontWeight: 600, lineHeight: 1.5 }}>{discountFor.title}</div>
              <div className="sub-text" style={{ marginBottom: 12 }}>
                当前价格 {currencySymbol(discountFor.currency)}
                {discountFor.price_min?.toFixed(2) ?? '—'}
              </div>
              <div className="form-block">
                <label>折扣百分比（%）</label>
                <input className="input" type="number" min={1} max={90} value={discountPct} onChange={(e) => setDiscountPct(e.target.value)} />
              </div>
              <div className="form-block">
                <label>持续天数</label>
                <input className="input" type="number" min={1} max={90} value={discountDays} onChange={(e) => setDiscountDays(e.target.value)} />
              </div>
              <div className="field-hint">
                说明：平台促销活动的创建接口未在本应用验证，本功能先把折扣计划保存为 ERP 本地记录（待执行），不直接回写 TikTok，避免用未验证的请求体误建活动。已有促销活动的停用/移除商品已在运维接口中实现。
              </div>
            </div>
            <div className="sc-drawer-foot">
              <button className="btn" onClick={() => setDiscountFor(null)}>取消</button>
              <button className="btn teal" disabled={busy !== ''} onClick={() => void saveDiscountPlan()}>
                保存计划（本地）
              </button>
            </div>
          </div>
        </div>
      )}

      {drawerOpen && (
        <div>
          <div className="sc-drawer-mask" onClick={() => setDrawerOpen(false)} />
          <div className="sc-drawer">
            <div className="sc-drawer-head">
              <span>筛选条件</span>
              <button className="link-btn" onClick={() => setDrawerOpen(false)}>✕</button>
            </div>
            <div className="sc-drawer-body">
              <div className="sc-filter-sec">
                <div className="sec-title">发品质量</div>
                <div className="sc-radio-row">
                  {['', '低质', '一般', '优质'].map((qv) => (
                    <label key={qv || 'any'}>
                      <input
                        type="radio"
                        name="d-quality"
                        checked={draftQuality === qv}
                        onChange={() => setDraftQuality(qv)}
                      />
                      {qv === '' ? '不限' : qv}
                    </label>
                  ))}
                </div>
                <div className="field-hint">按 ERP 本地规则评估（图片 &lt;3 / 标题 &lt;40 字 / 描述 &lt;100 字计为待改进项），与商品优化工具一致；官方发品质量为平台内部评估，无开放接口。</div>
              </div>
              <div className="sc-filter-sec">
                <div className="sec-title">商品标签</div>
                <div className="sc-radio-row">
                  {['虚拟组合商品', '非卖品', '拍卖商品', '爆款商品', '合并商品'].map((t) => (
                    <label key={t} className="muted">
                      <input type="checkbox" disabled /> {t}
                    </label>
                  ))}
                </div>
                <div className="field-hint">同步数据中无商品标签字段，暂不可筛。</div>
              </div>
              <div className="sc-filter-sec">
                <div className="sec-title">价格</div>
                <div className="sc-price-range">
                  <span className="muted">$</span>
                  <input className="input" placeholder="最低价格" type="number" min={0} value={draftPriceMin} onChange={(e) => setDraftPriceMin(e.target.value)} />
                  <span className="muted">—</span>
                  <span className="muted">$</span>
                  <input className="input" placeholder="最高价格" type="number" min={0} value={draftPriceMax} onChange={(e) => setDraftPriceMax(e.target.value)} />
                </div>
              </div>
              <div className="sc-filter-sec">
                <div className="sec-title">库存状态</div>
                <div className="sc-radio-row">
                  <label>
                    <input type="radio" name="d-stock" checked={draftStock === ''} onChange={() => setDraftStock('')} />
                    不限
                  </label>
                  <label>
                    <input type="radio" name="d-stock" checked={draftStock === 'soldout'} onChange={() => setDraftStock('soldout')} />
                    缺货（售罄）
                  </label>
                  <label>
                    <input type="radio" name="d-stock" checked={draftStock === 'low'} onChange={() => setDraftStock('low')} />
                    低库存（≤10）
                  </label>
                </div>
                <div className="field-hint">官方按每个 SKU 的警报阈值标红；ERP 无阈值数据，以总库存 ≤10 近似。</div>
              </div>
              <div className="sc-filter-sec">
                <div className="sec-title">联盟合作</div>
                <div className="sc-radio-row">
                  {['联盟合作', '联盟机会'].map((t) => (
                    <label key={t} className="muted">
                      <input type="radio" disabled /> {t}
                    </label>
                  ))}
                </div>
                <div className="field-hint">同步数据中无联盟合作标记，暂不可筛。</div>
              </div>
              <div className="sc-filter-sec">
                <div className="sec-title">订阅</div>
                <div className="sc-radio-row">
                  {['已加入', '符合条件', '未加入和已暂停'].map((t) => (
                    <label key={t} className="muted">
                      <input type="radio" disabled /> {t}
                    </label>
                  ))}
                </div>
                <div className="field-hint">订阅（如 FBT 等计划）状态无开放接口，暂不可筛。</div>
              </div>
              <div className="sc-filter-sec">
                <div className="sec-title">定时状态</div>
                <div className="sc-radio-row">
                  {['已定时', '未定时'].map((t) => (
                    <label key={t} className="muted">
                      <input type="radio" disabled /> {t}
                    </label>
                  ))}
                </div>
                <div className="field-hint">同步数据中无定时上下架字段，暂不可筛。</div>
              </div>
              <div className="sc-filter-sec">
                <div className="sec-title">仓库</div>
                <div className="sc-radio-row">
                  {['ZHD-CA', 'ZHD-NY', 'ZHD-GA', 'ZHD-TX', '眼镜-新泽西C2'].map((t) => (
                    <label key={t} className="muted">
                      <input type="checkbox" disabled /> {t}
                    </label>
                  ))}
                </div>
                <div className="field-hint">库存未按仓同步（同步接口只回总库存），暂不可按仓筛。</div>
              </div>
            </div>
            <div className="sc-drawer-foot">
              <button
                className="link-btn teal"
                style={{ marginRight: 'auto' }}
                onClick={() => { setDraftStock(''); setDraftPriceMin(''); setDraftPriceMax(''); setDraftQuality(''); }}
              >
                重置
              </button>
              <button className="btn" onClick={() => setDrawerOpen(false)}>取消</button>
              <button
                className="btn teal"
                onClick={() => {
                  setStockFilter(draftStock);
                  setPriceMin(draftPriceMin);
                  setPriceMax(draftPriceMax);
                  setQuality(draftQuality);
                  setPage(1);
                  setDrawerOpen(false);
                }}
              >
                确定
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ================= 草稿 / 待发布（原有实现，保持不变） ================= */

const TABS: { key: ProductStatus; label: string }[] = [
  { key: 'draft', label: '草稿产品' },
  { key: 'pending_publish', label: '待发布' },
  { key: 'site_product', label: '站点产品' },
];

function isStatus(v: string | null): v is ProductStatus {
  return v === 'draft' || v === 'pending_publish' || v === 'site_product';
}

function DraftProducts({ shops }: { shops: Shop[] }) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const statusParam = searchParams.get('status');
  const status: ProductStatus = isStatus(statusParam) ? statusParam : 'draft';

  const [items, setItems] = useState<ProductListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [shopId, setShopId] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.products({
        status,
        shop_id: shopId || undefined,
        q: q || undefined,
        page,
        page_size: PAGE_SIZE,
      });
      setItems(res.items);
      setTotal(res.total);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [status, shopId, q, page]);

  useEffect(() => {
    void load();
  }, [load]);

  function changeTab(key: ProductStatus) {
    setPage(1);
    setSearchParams({ status: key });
  }

  return (
    <div>
      <div className="tabs">
        {TABS.map((t) => (
          <button
            key={t.key}
            className={status === t.key ? 'active' : ''}
            onClick={() => changeTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <ErrorBox message={error} />
      <div className="toolbar">
        <input
          className="input"
          placeholder="搜索商品标题 / 编码"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
          style={{ width: 280 }}
        />
        <select
          className="input"
          value={shopId}
          onChange={(e) => {
            setShopId(e.target.value);
            setPage(1);
          }}
        >
          <option value="">全部店铺</option>
          {shops.map((s) => (
            <option key={s.id} value={s.id}>
              {s.shop_name || s.shop_id_external}
            </option>
          ))}
        </select>
        <button className="btn" onClick={() => void load()}>
          刷新
        </button>
      </div>
      {loading ? (
        <Loading />
      ) : (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>商品</th>
                <th>店铺</th>
                <th>价格</th>
                <th>库存</th>
                <th>SKU 数</th>
                <th>来源</th>
                <th>状态</th>
                <th>更新时间</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && (
                <tr>
                  <td colSpan={8}>
                    <div className="empty">暂无商品</div>
                  </td>
                </tr>
              )}
              {items.map((p) => (
                <tr key={p.id} className="clickable" onClick={() => navigate(`/products/${p.id}`)}>
                  <td>
                    <div className="cell-flex">
                      {p.main_image_url ? (
                        <SafeImg className="thumb" src={imgSrc(p.main_image_url)} alt="" />
                      ) : (
                        <div className="thumb" />
                      )}
                      <div>
                        <div>{p.title}</div>
                        <div className="mono muted">{p.ext_code ?? p.id}</div>
                      </div>
                    </div>
                  </td>
                  <td>{p.shop_name}</td>
                  <td>{formatPrice(p.currency, p.price_min, p.price_max)}</td>
                  <td>{p.stock_total}</td>
                  <td>{p.sku_count}</td>
                  <td>
                    {p.source}
                    {p.from_plat ? <span className="muted"> · {p.from_plat}</span> : null}
                  </td>
                  <td>
                    <StatusBadge status={p.status} />
                  </td>
                  <td>{formatTime(p.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pagination page={page} pageSize={PAGE_SIZE} total={total} onChange={setPage} />
        </div>
      )}
    </div>
  );
}
