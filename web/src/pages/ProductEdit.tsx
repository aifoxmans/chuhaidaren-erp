import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, currencySymbol, imgSrc } from '../api';
import type { ProductDetail, ProductSku } from '../api';
import { ErrorBox, Loading, StatusBadge } from '../components';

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

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function strOf(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  return '';
}

/** 从 raw_payload 防御性提取类目路径 */
function categoryPath(p: ProductDetail): string {
  const raw = asRecord(p.raw_payload);
  const chains = raw?.category_chains;
  if (Array.isArray(chains) && chains.length > 0) {
    const names = chains
      .map((c) => {
        const r = asRecord(c);
        return strOf(r?.local_name) || strOf(r?.name);
      })
      .filter(Boolean);
    if (names.length > 0) return names.join(' - ');
  }
  if (p.category_name) return p.category_name;
  const cid = strOf(raw?.category_id);
  return cid ? `类目 ID: ${cid}` : '—';
}

function brandName(p: ProductDetail): string {
  if (p.brand) return p.brand;
  const raw = asRecord(p.raw_payload);
  const b = asRecord(raw?.brand);
  return strOf(b?.name) || strOf(raw?.brand_name) || '—';
}

interface AttrPair {
  name: string;
  value: string;
}

/** 商品属性（基本信息区只读展示） */
function productAttributes(p: ProductDetail): AttrPair[] {
  const raw = asRecord(p.raw_payload);
  const list = (raw?.product_attributes ?? raw?.attributes) as unknown;
  if (!Array.isArray(list)) return [];
  const out: AttrPair[] = [];
  for (const item of list) {
    const r = asRecord(item);
    if (!r) continue;
    const name = strOf(r.name) || strOf(r.attribute_name);
    const vals = r.values;
    let value = '';
    if (Array.isArray(vals)) {
      value = vals
        .map((v) => {
          const vr = asRecord(v);
          return vr ? strOf(vr.name) || strOf(vr.value) : strOf(v);
        })
        .filter(Boolean)
        .join('、');
    } else {
      value = strOf(r.value);
    }
    if (name) out.push({ name, value: value || '—' });
  }
  return out;
}

/** SKU 的规格键值对（兼容 ERP attr_vals 与 TikTok sales_attributes 两种形态） */
function skuAttrs(sku: ProductSku): AttrPair[] {
  const av = sku.attr_vals;
  if (Array.isArray(av)) {
    const out: AttrPair[] = [];
    for (const a of av) {
      const r = asRecord(a);
      if (!r) continue;
      const name = strOf(r.attrName) || strOf(r.name);
      const value = strOf(r.attrVal) || strOf(r.value) || strOf(r.value_name);
      if (name || value) out.push({ name, value });
    }
    return out;
  }
  const r = asRecord(av);
  if (r) {
    return Object.entries(r).map(([name, v]) => ({ name, value: strOf(v) }));
  }
  return [];
}

function skuSpecText(sku: ProductSku): string {
  const attrs = skuAttrs(sku);
  if (attrs.length > 0) {
    return attrs.map((a) => (a.name ? `${a.name}: ${a.value}` : a.value)).join(' / ');
  }
  return sku.sku_code || '-';
}

function packageInfo(p: ProductDetail): { weight: string; dims: string } {
  const pkg = p.package;
  if (pkg && (pkg.weight !== null || pkg.length !== null)) {
    return {
      weight: pkg.weight !== null && pkg.weight !== undefined ? `${pkg.weight} g` : '—',
      dims:
        pkg.length !== null && pkg.length !== undefined
          ? `${pkg.length} × ${pkg.width ?? '—'} × ${pkg.height ?? '—'} cm`
          : '—',
    };
  }
  const raw = asRecord(p.raw_payload);
  const w = asRecord(raw?.package_weight);
  const weight = w
    ? `${strOf(w.value)} ${strOf(w.unit)}`.trim()
    : strOf(raw?.package_weight);
  const d = asRecord(raw?.package_dimensions);
  const dims = d
    ? `${strOf(d.length)} × ${strOf(d.width)} × ${strOf(d.height)} ${strOf(d.unit)}`.trim()
    : '';
  return { weight: weight || '—', dims: dims || '—' };
}

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const SECTIONS = [
  { key: 'basic', label: '基本信息' },
  { key: 'sales', label: '销售信息' },
  { key: 'logistics', label: '物流信息' },
  { key: 'compliance', label: '商品合规' },
] as const;

export default function ProductEdit() {
  const { id } = useParams<{ id: string }>();
  const [product, setProduct] = useState<ProductDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [activeSec, setActiveSec] = useState<string>('basic');

  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [skuEdits, setSkuEdits] = useState<Record<string, { price: string; stock: string }>>({});
  const [pvIndex, setPvIndex] = useState(0);
  const [pvSel, setPvSel] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      const p = await api.product(id);
      setProduct(p);
      setTitle(p.title);
      setDesc(p.description ?? (p.desc_html ? stripHtml(p.desc_html) : ''));
      setSkuEdits({});
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const images = useMemo(() => {
    if (!product) return [];
    if (product.images && product.images.length > 0) return product.images;
    return product.main_image_url ? [product.main_image_url] : [];
  }, [product]);

  // 预览栏：按属性名分组的选项 + 当前选中命中的 SKU
  const attrGroups = useMemo(() => {
    const groups = new Map<string, string[]>();
    if (product) {
      for (const sku of product.skus) {
        for (const a of skuAttrs(sku)) {
          if (!a.name) continue;
          const arr = groups.get(a.name) ?? [];
          if (!arr.includes(a.value)) arr.push(a.value);
          groups.set(a.name, arr);
        }
      }
    }
    return [...groups.entries()].map(([name, options]) => ({ name, options }));
  }, [product]);

  const pvSku = useMemo(() => {
    if (!product) return null;
    const sel = Object.entries(pvSel);
    if (sel.length === 0) return null;
    return (
      product.skus.find((sku) => {
        const attrs = skuAttrs(sku);
        return sel.every(([n, v]) => attrs.some((a) => a.name === n && a.value === v));
      }) ?? null
    );
  }, [product, pvSel]);

  if (loading) return <Loading />;
  if (!product) {
    return (
      <div>
        <ErrorBox message={error || '商品不存在'} />
        <Link to="/products">← 返回商品管理</Link>
      </div>
    );
  }

  const raw = asRecord(product.raw_payload);
  const ttStatus = strOf(raw?.status);
  const ttId = strOf(raw?.id);
  const isSite = product.source === 'tiktok_sync';
  const attrs = productAttributes(product);
  const pkg = packageInfo(product);
  const sym = currencySymbol(product.currency);

  function skuEditOf(sku: ProductSku) {
    return (
      skuEdits[sku.id] ?? {
        price: sku.price_sale !== null && sku.price_sale !== undefined ? String(sku.price_sale) : '',
        stock: String(sku.stock),
      }
    );
  }

  function changedSkus() {
    return product!.skus
      .map((sku) => {
        const e = skuEdits[sku.id];
        if (!e) return null;
        const out: { sku_id: string; price?: number; stock?: number } = { sku_id: sku.id };
        if (e.price !== '' && Number(e.price) !== sku.price_sale) out.price = Number(e.price);
        if (e.stock !== '' && Number(e.stock) !== sku.stock) out.stock = Number(e.stock);
        return out.price !== undefined || out.stock !== undefined ? out : null;
      })
      .filter((x): x is { sku_id: string; price?: number; stock?: number } => x !== null);
  }

  async function save(localOnly: boolean) {
    if (!id || !product) return;
    const body: {
      title?: string;
      description?: string;
      skus?: { sku_id: string; price?: number; stock?: number }[];
      local_only?: boolean;
    } = { local_only: localOnly };
    if (title !== product.title || desc !== (product.description ?? '')) {
      body.title = title;
      body.description = desc;
    }
    const skus = changedSkus();
    if (skus.length > 0) body.skus = skus;
    if (body.title === undefined && !body.skus) {
      setNotice('没有需要保存的修改');
      return;
    }
    setBusy(localOnly ? 'local' : 'save');
    setError('');
    setNotice('');
    try {
      const res = await api.editProduct(id, body);
      const failed = res.results.filter((r) => !r.ok);
      if (failed.length > 0) {
        setError(
          `部分回写失败：${failed.map((f) => `${f.part} — ${f.error ?? ''}`).join('；')}（成功部分已保存）`,
        );
      } else {
        setNotice(
          localOnly
            ? '已保存到本地（未回写 TikTok）'
            : isSite
              ? '已更新并回写 TikTok'
              : '已保存',
        );
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBusy('');
    }
  }

  function gotoSection(key: string) {
    setActiveSec(key);
    document.getElementById(`sec-${key}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  const pvPrice = pvSku?.price_sale ?? product.price_min;
  const pvImage = pvSku?.image_url ?? images[pvIndex] ?? product.main_image_url ?? '';

  return (
    <div>
      <div className="edit-head">
        <Link to="/products" className="link-btn" style={{ fontSize: 16 }}>←</Link>
        <span className="edit-title clamp2" title={product.title}>{product.title}</span>
        {isSite ? (
          <span>
            {ttStatus === 'ACTIVATE' ? <span className="dot green" /> : null}
            {TT_STATUS_LABEL[ttStatus] ?? ttStatus ?? ''}
          </span>
        ) : (
          <StatusBadge status={product.status} />
        )}
        <div style={{ flex: 1 }} />
        <button className="btn" disabled={busy !== ''} onClick={() => void save(true)}>
          {busy === 'local' ? '保存中…' : '另存为草稿'}
        </button>
        <button className="btn teal" disabled={busy !== ''} onClick={() => void save(false)}>
          {busy === 'save' ? '更新中…' : '更新'}
        </button>
      </div>
      <div className="sub-text" style={{ marginBottom: 10 }}>
        店铺：{product.shop_name}
        {ttId ? ` · TikTok 商品 ID：${ttId}` : ''}
        {isSite ? ' · 「更新」回写 TikTok（标题/描述/价格走 partial_edit，库存走库存更新接口）；「另存为草稿」只存本地' : ' · 本地商品，保存仅作用于 ERP'}
      </div>
      <ErrorBox message={error} />
      {notice && <div className="alert success">{notice}</div>}

      <div className="anchor-tabs">
        {SECTIONS.map((s) => (
          <button key={s.key} className={activeSec === s.key ? 'active' : ''} onClick={() => gotoSection(s.key)}>
            {s.label}
          </button>
        ))}
      </div>

      <div className="edit-layout">
        <div>
          {/* 基本信息 */}
          <div className="edit-card" id="sec-basic">
            <h3>基本信息</h3>
            <div className="req" style={{ fontWeight: 600, marginBottom: 4 }}>图片</div>
            <div className="field-hint">尺寸：600 × 600 像素。文件大小上限：10 MB（最多 9 个文件）。格式：JPG、JPEG、PNG（图片来自同步数据，本页不做替换）</div>
            <div className="img-strip">
              {images.length === 0 && <span className="muted">暂无图片</span>}
              {images.map((src, i) => (
                <div className="img-cell" key={i}>
                  <img src={imgSrc(src)} alt="" />
                  {i === 0 && <div className="main-tag">主图</div>}
                </div>
              ))}
            </div>

            <div className="form-row" style={{ marginTop: 16 }}>
              <label className="req">商品名称</label>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input className="input" style={{ flex: 1 }} value={title} maxLength={255} onChange={(e) => setTitle(e.target.value)} />
                <span className="char-count">{title.length}/255</span>
              </div>
            </div>

            <div className="form-row">
              <label className="req">类目</label>
              <div className="attr-val" style={{ border: '1px solid #e5e7eb', borderRadius: 6, padding: '7px 10px', background: '#f9fafb' }}>
                {categoryPath(product)}
              </div>
            </div>

            <div className="form-row">
              <label className="req">品牌</label>
              <div className="attr-val" style={{ border: '1px solid #e5e7eb', borderRadius: 6, padding: '7px 10px', background: '#f9fafb' }}>
                {brandName(product)}
              </div>
            </div>

            <div className="form-row">
              <label className="req">描述</label>
              <textarea className="input" rows={8} style={{ width: '100%' }} value={desc} onChange={(e) => setDesc(e.target.value)} />
              <div className="field-hint">官方为富文本编辑器；ERP 以纯文本编辑，回写时按纯文本提交。</div>
            </div>

            {attrs.length > 0 && (
              <div>
                <div style={{ fontWeight: 600, margin: '6px 0 10px' }}>属性</div>
                <div className="attr-grid">
                  {attrs.map((a, i) => (
                    <div className="attr-item" key={i}>
                      <label>{a.name}</label>
                      <div className="attr-val">{a.value}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div style={{ marginTop: 16 }}>
              <span style={{ fontWeight: 600, marginRight: 10 }}>其他设置</span>
              <span className="set-chip">
                视频 <span className={`chip-state${product.video_url ? ' on' : ''}`}>{product.video_url ? '已添加' : '未添加'}</span>
              </span>
            </div>
          </div>

          {/* 销售信息 */}
          <div className="edit-card" id="sec-sales">
            <h3>销售信息</h3>
            {attrGroups.length > 0 && (
              <div style={{ marginBottom: 14 }}>
                {attrGroups.map((g) => (
                  <div className="variant-group" key={g.name}>
                    <div className="vg-name">{g.name}</div>
                    <div className="vg-opts">
                      {g.options.map((o) => (
                        <span className="vg-opt" key={o}>{o}</span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div className="bulk-bar">
              <span style={{ fontWeight: 600 }}>变体列表</span>
              <span className="muted">批量应用：</span>
              <input className="input" id="edit-bulk-stock" type="number" min={0} placeholder="数量" />
              <input className="input" id="edit-bulk-price" type="number" min={0} step="0.01" placeholder={`${sym} 零售价`} />
              <button
                className="btn small"
                onClick={() => {
                  const s = (document.getElementById('edit-bulk-stock') as HTMLInputElement)?.value ?? '';
                  const pr = (document.getElementById('edit-bulk-price') as HTMLInputElement)?.value ?? '';
                  if (s === '' && pr === '') return;
                  setSkuEdits((prev) => {
                    const next = { ...prev };
                    for (const sku of product.skus) {
                      const cur = next[sku.id] ?? skuEditOf(sku);
                      next[sku.id] = {
                        price: pr !== '' ? pr : cur.price,
                        stock: s !== '' ? s : cur.stock,
                      };
                    }
                    return next;
                  });
                }}
              >
                应用
              </button>
            </div>
            <table className="tbl">
              <thead>
                <tr>
                  <th>规格</th>
                  <th>商家 SKU</th>
                  <th>* 库存</th>
                  <th>* 零售价</th>
                </tr>
              </thead>
              <tbody>
                {product.skus.length === 0 && (
                  <tr><td colSpan={4}><div className="empty">暂无 SKU</div></td></tr>
                )}
                {product.skus.map((sku) => {
                  const e = skuEditOf(sku);
                  return (
                    <tr key={sku.id}>
                      <td>
                        <div className="sku-row-line">
                          {sku.image_url ? <img className="thumb small" src={imgSrc(sku.image_url)} alt="" /> : <div className="thumb small" />}
                          <span>{skuSpecText(sku)}</span>
                        </div>
                      </td>
                      <td className="mono">{sku.sku_code || '-'}</td>
                      <td>
                        <input
                          className="sku-edit-input"
                          type="number"
                          min={0}
                          value={e.stock}
                          onChange={(ev) => setSkuEdits((prev) => ({ ...prev, [sku.id]: { ...skuEditOf(sku), stock: ev.target.value } }))}
                        />
                      </td>
                      <td>
                        <input
                          className="sku-edit-input"
                          type="number"
                          min={0}
                          step="0.01"
                          value={e.price}
                          onChange={(ev) => setSkuEdits((prev) => ({ ...prev, [sku.id]: { ...skuEditOf(sku), price: ev.target.value } }))}
                        />
                        <span className="muted"> {sym}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* 物流信息 */}
          <div className="edit-card" id="sec-logistics">
            <h3>物流信息</h3>
            <dl className="kv">
              <dt className="req">包裹重量</dt>
              <dd>{pkg.weight}</dd>
              <dt className="req">包裹尺寸</dt>
              <dd>{pkg.dims}</dd>
            </dl>
            <div className="field-hint">来自 TikTok 同步数据；官方编辑页可改，ERP 暂无已验证的回写接口，此处只读。</div>
          </div>

          {/* 商品合规 */}
          <div className="edit-card" id="sec-compliance">
            <h3>商品合规</h3>
            <div className="empty" style={{ padding: 18 }}>
              同步数据中暂无合规字段（是否含有化学物质 / 致癌物质 / 危险品），请在官方卖家中心查看。
            </div>
          </div>
        </div>

        {/* 右侧预览栏 */}
        <div className="preview-rail">
          <div style={{ display: 'flex', gap: 4, marginBottom: 10 }}>
            <span className="badge" style={{ background: '#e6f5f4', color: '#009995' }}>详情</span>
            <span className="badge gray">直播</span>
          </div>
          {pvImage ? <img className="pv-img" src={imgSrc(pvImage)} alt="" /> : <div className="pv-img" />}
          {images.length > 1 && (
            <div className="pv-thumbs">
              {images.map((src, i) => (
                <img
                  key={i}
                  src={imgSrc(src)}
                  alt=""
                  className={i === pvIndex && !pvSku ? 'active' : ''}
                  onClick={() => { setPvIndex(i); setPvSel({}); }}
                />
              ))}
            </div>
          )}
          <div className="pv-price">
            {pvPrice !== null && pvPrice !== undefined ? `${sym}${pvPrice.toFixed(2)}` : '—'}
          </div>
          <div className="pv-title clamp2">{title}</div>
          {attrGroups.map((g) => (
            <div key={g.name}>
              <div className="pv-opt-label">{g.name}</div>
              <div className="pv-pills">
                {g.options.map((o) => (
                  <button
                    key={o}
                    className={pvSel[g.name] === o ? 'active' : ''}
                    onClick={() => setPvSel((prev) => ({ ...prev, [g.name]: o }))}
                  >
                    {o}
                  </button>
                ))}
              </div>
            </div>
          ))}
          {pvSku && (
            <div className="sub-text" style={{ marginTop: 12 }}>
              所选 SKU 库存：{pvSku.stock}
              {pvSku.sku_code ? ` · 商家 SKU：${pvSku.sku_code}` : ''}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
