import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, currencySymbol, imgSrc } from '../api';
import type { ProductDetail, ProductSku } from '../api';
import { ErrorBox, Loading, StatusBadge, SafeImg } from '../components';
import { ProductPhonePreview } from '../PhonePreview';
import { skuInputError } from '../validation';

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

export interface EditAttr {
  id: string;
  name: string;
  values: { id?: string; name: string }[];
}

/** 商品属性（可编辑形态：保留属性 id 与枚举值 id） */
function editableAttributes(p: ProductDetail): EditAttr[] {
  const raw = asRecord(p.raw_payload);
  const list = (raw?.product_attributes ?? raw?.attributes) as unknown;
  if (!Array.isArray(list)) return [];
  const out: EditAttr[] = [];
  for (const item of list) {
    const r = asRecord(item);
    if (!r) continue;
    const id = strOf(r.id) || strOf(r.attribute_id);
    const name = strOf(r.name) || strOf(r.attribute_name);
    if (!name) continue;
    const values: { id?: string; name: string }[] = [];
    const vals = r.values;
    if (Array.isArray(vals)) {
      for (const v of vals) {
        const vr = asRecord(v);
        if (vr) {
          const vn = strOf(vr.name) || strOf(vr.value);
          if (vn) values.push({ id: strOf(vr.id) || undefined, name: vn });
        } else if (strOf(v)) {
          values.push({ name: strOf(v) });
        }
      }
    } else if (strOf(r.value)) {
      values.push({ name: strOf(r.value) });
    }
    out.push({ id, name, values: values.length > 0 ? values : [{ name: '' }] });
  }
  return out;
}

interface PkgState {
  weight_value: string;
  weight_unit: string;
  length: string;
  width: string;
  height: string;
  dim_unit: string;
}

function initialPackage(p: ProductDetail): PkgState {
  const raw = asRecord(p.raw_payload);
  const w = asRecord(raw?.package_weight);
  const d = asRecord(raw?.package_dimensions);
  const num = (v: number | null | undefined) =>
    v !== null && v !== undefined ? String(v) : '';
  return {
    weight_value: strOf(w?.value) || num(p.package?.weight),
    weight_unit: strOf(w?.unit) || 'GRAM',
    length: strOf(d?.length) || num(p.package?.length),
    width: strOf(d?.width) || num(p.package?.width),
    height: strOf(d?.height) || num(p.package?.height),
    dim_unit: strOf(d?.unit) || 'CENTIMETER',
  };
}

interface CompState {
  contains_chemical: boolean;
  contains_carcinogen: boolean;
  is_dangerous_good: boolean;
}

function initialCompliance(p: ProductDetail): CompState {
  const raw = asRecord(p.raw_payload);
  const c = asRecord(raw?.compliance);
  return {
    contains_chemical: c?.contains_chemical === true,
    contains_carcinogen: c?.contains_carcinogen === true,
    is_dangerous_good: c?.is_dangerous_good === true,
  };
}

function textToHtml(text: string): string {
  if (!text.trim()) return '';
  return text
    .split(/\n{2,}/)
    .map(
      (para) =>
        `<p>${para.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br/>')}</p>`,
    )
    .join('');
}

/** 轻量富文本编辑器（execCommand 工具栏 + contentEditable） */
function RichTextEditor({
  value,
  onChange,
}: {
  value: string;
  onChange: (html: string) => void;
}) {
  const ref = (el: HTMLDivElement | null) => {
    if (el && el.innerHTML !== value && document.activeElement !== el) {
      el.innerHTML = value;
    }
  };
  function exec(cmd: string) {
    document.execCommand(cmd, false);
  }
  return (
    <div className="rte">
      <div className="rte-bar">
        <button type="button" onClick={() => exec('bold')} title="加粗">
          <b>B</b>
        </button>
        <button type="button" onClick={() => exec('italic')} title="斜体">
          <i>I</i>
        </button>
        <button type="button" onClick={() => exec('underline')} title="下划线">
          <u>U</u>
        </button>
        <button type="button" onClick={() => exec('insertUnorderedList')} title="无序列表">
          • 列表
        </button>
        <button type="button" onClick={() => exec('insertOrderedList')} title="有序列表">
          1. 列表
        </button>
        <button type="button" onClick={() => exec('removeFormat')} title="清除格式">
          清除格式
        </button>
      </div>
      <div
        className="rte-body"
        contentEditable
        suppressContentEditableWarning
        ref={ref}
        onInput={(e) => onChange((e.target as HTMLDivElement).innerHTML)}
      />
    </div>
  );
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
  const [descHtml, setDescHtml] = useState('');
  const [descInit, setDescInit] = useState('');
  const [attrEdits, setAttrEdits] = useState<EditAttr[]>([]);
  const [attrInit, setAttrInit] = useState('');
  const [pkg, setPkg] = useState<PkgState>({
    weight_value: '',
    weight_unit: 'GRAM',
    length: '',
    width: '',
    height: '',
    dim_unit: 'CENTIMETER',
  });
  const [pkgInit, setPkgInit] = useState('');
  const [comp, setComp] = useState<CompState>({
    contains_chemical: false,
    contains_carcinogen: false,
    is_dangerous_good: false,
  });
  const [compInit, setCompInit] = useState('');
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
      const html = p.desc_html || textToHtml(p.description ?? '');
      setDescHtml(html);
      setDescInit(html);
      const attrs = editableAttributes(p);
      setAttrEdits(attrs);
      setAttrInit(JSON.stringify(attrs));
      const pk = initialPackage(p);
      setPkg(pk);
      setPkgInit(JSON.stringify(pk));
      const cp = initialCompliance(p);
      setComp(cp);
      setCompInit(JSON.stringify(cp));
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
  const isSite = product.status === 'site_product' || product.source === 'tiktok_sync';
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

  const PART_LABEL: Record<string, string> = {
    title_description: '标题/描述',
    sku_price: 'SKU 价格',
    sku_stock: 'SKU 库存',
    attributes: '属性',
    package: '物流包裹',
    compliance: '商品合规',
  };

  async function save(localOnly: boolean) {
    if (!id || !product) return;
    setNotice('');
    if (!title.trim() || title.trim().length > 255) { setError('商品名称需为 1–255 个字符'); return; }
    for (const sku of product.skus) {
      const edit = skuEdits[sku.id];
      if (!edit) continue;
      const message = skuInputError(edit.price, edit.stock, sku.price_sale != null);
      if (message) { setError(`${sku.sku_code || 'SKU'}：${message}`); return; }
    }
    const body: Parameters<typeof api.editProduct>[1] = { local_only: localOnly };
    if (title !== product.title) body.title = title;
    if (descHtml !== descInit) body.description_html = descHtml;
    const skus = changedSkus();
    if (skus.length > 0) body.skus = skus;
    if (JSON.stringify(attrEdits) !== attrInit) {
      body.attributes = attrEdits
        .filter((a) => a.id)
        .map((a) => ({
          id: a.id,
          name: a.name,
          values: a.values.filter((v) => v.name.trim() !== ''),
        }));
    }
    if (JSON.stringify(pkg) !== pkgInit) {
      if ([pkg.weight_value, pkg.length, pkg.width, pkg.height].some((v) => v.trim() !== '' && (!Number.isFinite(Number(v)) || Number(v) <= 0))) {
        setError('包裹重量和尺寸必须大于 0'); return;
      }
      body.package = { ...pkg };
    }
    if (JSON.stringify(comp) !== compInit) body.compliance = { ...comp };
    const hasChange =
      body.title !== undefined ||
      body.description_html !== undefined ||
      body.skus !== undefined ||
      body.attributes !== undefined ||
      body.package !== undefined ||
      body.compliance !== undefined;
    if (!hasChange) {
      setNotice('没有需要保存的修改');
      return;
    }
    setBusy(localOnly ? 'local' : 'save');
    setError('');
    setNotice('');
    try {
      const res = await api.editProduct(id, body);
      const failed = res.results.filter((r) => !r.ok);
      const notes = res.results
        .filter((r) => r.ok && r.note)
        .map((r) => `${PART_LABEL[r.part] ?? r.part}：${r.note}`);
      if (failed.length > 0) {
        setError(
          `部分回写失败：${failed.map((f) => `${PART_LABEL[f.part] ?? f.part} — ${f.error ?? ''}`).join('；')}（成功部分已保存）`,
        );
        return; // Keep failed edits and the platform error available for retry.
      } else {
        setNotice(
          (localOnly
            ? '已保存到本地（未回写 TikTok）'
            : isSite
              ? '已更新并回写 TikTok'
              : '已保存') + (notes.length > 0 ? `。${notes.join('；')}` : ''),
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
          {busy === 'local' ? '保存中…' : '仅保存本地'}
        </button>
        <button className="btn teal" disabled={busy !== ''} onClick={() => void save(false)}>
          {busy === 'save' ? '更新中…' : '更新'}
        </button>
      </div>
      <div className="sub-text" style={{ marginBottom: 10 }}>
        店铺：{product.shop_name}
        {ttId ? ` · TikTok 商品 ID：${ttId}` : ''}
        {isSite ? ' · 「更新」同步到 TikTok；「仅保存本地」更新当前 ERP 记录，不创建新草稿。' : ' · 本地商品，保存仅作用于 ERP'}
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
                  <SafeImg src={imgSrc(src)} alt="" />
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
              <RichTextEditor value={descHtml} onChange={setDescHtml} />
              <div className="field-hint">富文本编辑（加粗/斜体/列表）；回写时以 HTML 提交，与官方编辑器一致。</div>
            </div>

            {attrEdits.length > 0 && (
              <div>
                <div style={{ fontWeight: 600, margin: '6px 0 10px' }}>属性</div>
                <div className="attr-grid">
                  {attrEdits.map((a, i) => (
                    <div className="attr-item" key={i}>
                      <label>{a.name}</label>
                      {a.values.map((v, vi) => (
                        <input
                          key={vi}
                          className="input"
                          style={{ width: '100%', marginBottom: vi < a.values.length - 1 ? 6 : 0 }}
                          value={v.name}
                          onChange={(e) => {
                            const next = [...attrEdits];
                            const vals = [...next[i].values];
                            vals[vi] = { ...vals[vi], name: e.target.value };
                            next[i] = { ...next[i], values: vals };
                            setAttrEdits(next);
                          }}
                        />
                      ))}
                    </div>
                  ))}
                </div>
                <div className="field-hint">
                  属性回写走 partial_edit 的 product_attributes（形状以平台返回为准，失败会在保存结果中逐项提示）；同步数据未包含的属性不在此列。
                </div>
              </div>
            )}

            <div style={{ marginTop: 16 }}>
              <span style={{ fontWeight: 600, marginRight: 10 }}>其他设置</span>
              <span className="set-chip">
                视频 <span className={`chip-state${product.video_url ? ' on' : ''}`}>{product.video_url ? '已添加' : '未添加'}</span>
              </span>
              {product.video_url && (
                <div style={{ marginTop: 10 }}>
                  <video
                    src={product.video_url}
                    controls
                    preload="metadata"
                    poster={images[0] ? imgSrc(images[0]) : undefined}
                    style={{ width: 320, maxWidth: '100%', borderRadius: 8, background: '#000' }}
                  />
                  <div className="sub-text">商品视频（来自平台同步数据，仅预览，暂不支持在此替换）</div>
                </div>
              )}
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
            <div className="tbl-wrap"><table className="tbl">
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
                          {sku.image_url ? <SafeImg className="thumb small" src={imgSrc(sku.image_url)} alt="" /> : <div className="thumb small" />}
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
            </table></div>
          </div>

          {/* 物流信息 */}
          <div className="edit-card" id="sec-logistics">
            <h3>物流信息</h3>
            <div className="form-row">
              <label className="req">包裹重量</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="input"
                  type="number"
                  min={0}
                  step="0.01"
                  style={{ width: 160 }}
                  value={pkg.weight_value}
                  onChange={(e) => setPkg({ ...pkg, weight_value: e.target.value })}
                />
                <select
                  value={pkg.weight_unit}
                  onChange={(e) => setPkg({ ...pkg, weight_unit: e.target.value })}
                >
                  <option value="GRAM">克 (g)</option>
                  <option value="KILOGRAM">千克 (kg)</option>
                </select>
              </div>
            </div>
            <div className="form-row">
              <label className="req">包裹尺寸</label>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input className="input" type="number" min={0} step="0.1" style={{ width: 100 }} placeholder="长" value={pkg.length} onChange={(e) => setPkg({ ...pkg, length: e.target.value })} />
                <span>×</span>
                <input className="input" type="number" min={0} step="0.1" style={{ width: 100 }} placeholder="宽" value={pkg.width} onChange={(e) => setPkg({ ...pkg, width: e.target.value })} />
                <span>×</span>
                <input className="input" type="number" min={0} step="0.1" style={{ width: 100 }} placeholder="高" value={pkg.height} onChange={(e) => setPkg({ ...pkg, height: e.target.value })} />
                <select value={pkg.dim_unit} onChange={(e) => setPkg({ ...pkg, dim_unit: e.target.value })}>
                  <option value="CENTIMETER">厘米 (cm)</option>
                  <option value="INCH">英寸 (in)</option>
                </select>
              </div>
            </div>
            <div className="field-hint">回写走 partial_edit 的 package_weight / package_dimensions（形状以平台返回为准）；跨境物流成本与预估运费由平台按包裹数据计算。</div>
          </div>

          {/* 商品合规 */}
          <div className="edit-card" id="sec-compliance">
            <h3>商品合规</h3>
            {(
              [
                ['contains_chemical', '是否含有化学物质'],
                ['contains_carcinogen', '是否含有致癌物质'],
                ['is_dangerous_good', '是否为危险品'],
              ] as [keyof CompState, string][]
            ).map(([key, label]) => (
              <div className="form-row" key={key}>
                <label className="req">{label}</label>
                <div style={{ display: 'flex', gap: 16 }}>
                  {([true, false] as boolean[]).map((v) => (
                    <label key={String(v)} style={{ display: 'flex', gap: 5, alignItems: 'center', fontWeight: 400 }}>
                      <input
                        type="radio"
                        name={`comp-${key}`}
                        checked={comp[key] === v}
                        onChange={() => setComp({ ...comp, [key]: v })}
                      />
                      {v ? '是' : '否'}
                    </label>
                  ))}
                </div>
              </div>
            ))}
            <div className="field-hint">平台未开放合规字段的回写接口，答案保存在 ERP 本地（raw_payload.compliance），供内部核对与后续发品使用。</div>
          </div>
        </div>

        {/* 右侧预览栏 */}
        <div className="preview-rail">
          <div style={{ display: 'flex', gap: 4, marginBottom: 10, justifyContent: 'center' }}>
            <span className="badge" style={{ background: '#e6f5f4', color: '#009995' }}>详情</span>
            <span className="badge gray">直播</span>
            <span className="sub-text">手机端展示效果</span>
          </div>
          <ProductPhonePreview
            images={images}
            title={title}
            priceText={pvPrice !== null && pvPrice !== undefined ? `${sym}${pvPrice.toFixed(2)}` : ''}
            shopName={product.shop_name}
            attrGroups={attrGroups}
            selected={pvSel}
            onSelect={(g, v) => setPvSel((prev) => ({ ...prev, [g]: v }))}
            descriptionHtml={descHtml}
            imageIndex={pvIndex}
            onImageIndex={(i) => { setPvIndex(i); setPvSel({}); }}
          />
          {pvSku && (
            <div className="sub-text" style={{ marginTop: 12, textAlign: 'center' }}>
              所选 SKU 库存：{pvSku.stock}
              {pvSku.sku_code ? ` · 商家 SKU：${pvSku.sku_code}` : ''}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
