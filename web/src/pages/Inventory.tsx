import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, attrValsText, currencySymbol, imgSrc } from '../api';
import type { Shop, SiteProductItem } from '../api';
import { ErrorBox, Loading, SafeImg } from '../components';

function variantText(attrVals: unknown): string {
  if (Array.isArray(attrVals) && attrVals.length > 0) {
    const parts = attrVals
      .map((a) => {
        if (a && typeof a === 'object') {
          const o = a as Record<string, unknown>;
          const name = o.attrName ?? o.name ?? '';
          const val = o.attrVal ?? o.value ?? '';
          if (name || val) return `${String(val)}`;
        }
        const t = attrValsText(a);
        return t === '-' ? '' : t;
      })
      .filter(Boolean);
    if (parts.length > 0) return parts.join(' / ');
  }
  const t = attrValsText(attrVals);
  return t && t !== '-' ? t : '';
}

interface Row {
  product: SiteProductItem;
  skuId: string;
  skuCode: string;
  attrs: string;
  price: number | null;
  stock: number;
  image: string | null;
}

export default function Inventory() {
  const [shops, setShops] = useState<Shop[]>([]);
  useEffect(() => {
    api.shops().then(setShops).catch(() => setShops([]));
  }, []);
  const navigate = useNavigate();
  const [shopId, setShopId] = useState('');
  const [q, setQ] = useState('');
  const [onlyLow, setOnlyLow] = useState(false);
  const [items, setItems] = useState<SiteProductItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.productsOfficial({
        tab: 'live',
        shop_id: shopId || undefined,
        page: 1,
        page_size: 100,
      });
      setItems(res.items);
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

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    for (const p of items) {
      for (const s of p.skus) {
        out.push({
          product: p,
          skuId: s.id,
          skuCode: s.sku_code,
          attrs: variantText(s.attr_vals),
          price: s.price_sale,
          stock: s.stock,
          image: s.image_url || p.main_image_url,
        });
      }
    }
    return out.filter((r) => {
      if (onlyLow && !(r.stock <= 10)) return false;
      if (q) {
        const needle = q.toLowerCase();
        return (
          r.product.title.toLowerCase().includes(needle) ||
          r.skuCode.toLowerCase().includes(needle)
        );
      }
      return true;
    });
  }, [items, q, onlyLow]);

  const totalStock = rows.reduce((a, r) => a + r.stock, 0);
  const lowCount = rows.filter((r) => r.stock <= 10).length;

  async function saveStock(r: Row) {
    const v = edits[r.skuId];
    if (v === undefined) return;
    const stock = Number(v);
    if (!Number.isInteger(stock) || stock < 0) {
      setError('库存必须是 ≥0 的整数');
      return;
    }
    setBusy(r.skuId);
    setError('');
    try {
      const res = await api.editProduct(r.product.id, { skus: [{ sku_id: r.skuId, stock }] });
      const failed = res.results.filter((x) => !x.ok);
      if (failed.length > 0) {
        setError(`库存回写失败：${failed.map((x) => x.error ?? x.part).join('；')}`);
      } else {
        setNotice(`已更新「${r.product.title}」SKU ${r.skuCode || ''} 库存为 ${stock}。`);
        setEdits((prev) => {
          const next = { ...prev };
          delete next[r.skuId];
          return next;
        });
        await load();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBusy('');
    }
  }

  return (
    <div>
      <h1 className="page-title">管理库存</h1>
      <div className="sub-text" style={{ marginBottom: 12 }}>
        全部在售商品的 SKU 库存（本地同步数据）；行内改库存后保存即回写 TikTok（与商品管理的 SKU 编辑同一通道）。官方库存按仓库/阈值管理，ERP 同步接口只回总库存，此处以 SKU 总库存为准。
      </div>
      <ErrorBox message={error} />
      {notice && <div className="alert success">{notice}</div>}
      <div className="toolbar">
        <select value={shopId} onChange={(e) => setShopId(e.target.value)}>
          <option value="">全部店铺</option>
          {shops.map((s) => (
            <option key={s.id} value={s.id}>{s.shop_name || s.shop_id_external}</option>
          ))}
        </select>
        <input className="input" placeholder="商品名或商家 SKU" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className={`sc-chip${onlyLow ? ' active' : ''}`} onClick={() => setOnlyLow(!onlyLow)}>
          低库存（≤10）<span className="chip-num">{lowCount}</span>
        </button>
        <span className="muted">共 {rows.length} 个 SKU · 总库存 {totalStock}</span>
        <div className="spacer" />
        <button className="btn" onClick={() => void load()}>刷新</button>
      </div>
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        {loading ? (
          <Loading />
        ) : rows.length === 0 ? (
          <div className="empty">暂无 SKU 数据</div>
        ) : (
          <table className="table">
            <thead>
              <tr><th>商品</th><th>规格</th><th>商家 SKU</th><th>售价</th><th>库存</th><th>操作</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.skuId}>
                  <td>
                    <div className="cell-flex">
                      <SafeImg className="thumb" src={imgSrc(r.image)} alt="" />
                      <button className="link-btn" style={{ textAlign: 'left' }} onClick={() => navigate(`/products/${r.product.id}`)}>
                        <span className="truncate-line" title={r.product.title}>{r.product.title}</span>
                      </button>
                    </div>
                  </td>
                  <td>{r.attrs || '—'}</td>
                  <td className="mono">{r.skuCode || '—'}</td>
                  <td>{r.price !== null ? `${currencySymbol(r.product.currency)}${r.price.toFixed(2)}` : '—'}</td>
                  <td>
                    <input
                      className="input sku-edit-input"
                      type="number"
                      min={0}
                      value={edits[r.skuId] ?? String(r.stock)}
                      style={r.stock <= 10 ? { color: '#dc2626', fontWeight: 700 } : undefined}
                      onChange={(e) => setEdits((prev) => ({ ...prev, [r.skuId]: e.target.value }))}
                    />
                  </td>
                  <td>
                    <button className="btn small teal" disabled={busy !== '' || edits[r.skuId] === undefined} onClick={() => void saveStock(r)}>
                      {busy === r.skuId ? '保存中…' : '保存'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
