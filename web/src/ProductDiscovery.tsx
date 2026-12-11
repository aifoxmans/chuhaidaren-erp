import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, attrValsText, imgSrc, request, type ProductDetail, type Shop } from './api';
import { ErrorBox, SafeImg } from './components';
import { useDialog } from './hooks';

type Group = 'own' | 'purpose' | 'scene';
type Term = { group: Group; phrase: string; reason: string; chosen: boolean };
type Preference = { system_prompt: string; changes: Record<string, string | null>; saved: boolean };
const groups: Record<Group, string> = {
  own: '商品本身',
  purpose: '同用途可替换',
  scene: '同一拍摄场景可替换',
};
const labels = [
  '商品标题',
  '商品描述',
  '类别与品牌',
  '适用人群',
  '商品尺寸、样式、颜色与材质',
  '包装尺寸（仅作包装参考）',
];
const globalKey = 'trend-terms|defaults';

export function DiscoveryActions({ open }: { open: (config: boolean) => void }) {
  return (
    <span className="discovery-actions" onClick={(e) => e.stopPropagation()}>
      <button type="button" onClick={() => open(false)}>
        AI分析后查潜力内容
      </button>
      <button type="button" aria-label="配置商品 AI 分析" title="配置商品 AI 分析" onClick={() => open(true)}>
        <svg
          width="17"
          height="17"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          aria-hidden="true"
        >
          <path d="m10 3 2.2 6.8L19 12l-6.8 2.2L10 21l-2.2-6.8L1 12l6.8-2.2Z M19 2l1 3 3 1-3 1-1 3-1-3-3-1 3-1Z" />
        </svg>
      </button>
    </span>
  );
}

function productFields(p: ProductDetail) {
  const description =
    new DOMParser().parseFromString(p.desc_html || p.description || '', 'text/html').body.textContent || '';
  const raw = p.raw_payload?.product_attributes;
  const attributes = Array.isArray(raw)
    ? raw.flatMap((a) => {
        const name = typeof a?.name === 'string' ? a.name : '';
        const values = Array.isArray(a?.values)
          ? a.values
              .map((v: { name?: string }) => v?.name)
              .filter(Boolean)
              .join(' / ')
          : '';
        return name && values ? [{ name, text: name + ' · ' + values }] : [];
      })
    : [];
  const audience = /gender|age group|intended user|target audience|适用人群|性别|年龄/i;
  const specifications = attributes.filter((a) => !audience.test(a.name)).map((a) => a.text);
  const skus = (p.skus || []).map((s) => attrValsText(s.attr_vals)).filter((v) => v && v !== '-');
  const packing = Object.entries(p.package || {})
    .filter(([, v]) => v != null)
    .map(([k, v]) => (({ length: '长', width: '宽', height: '高', weight: '重量' })[k] || k) + ' ' + v)
    .join(' · ');
  return [
    p.title,
    description,
    [p.category_name, p.brand].filter(Boolean).join(' · '),
    attributes
      .filter((a) => audience.test(a.name))
      .map((a) => a.text)
      .join(' / '),
    [...new Set([...specifications, ...skus])].join('\n'),
    packing,
  ].map((v) => v.slice(0, 6000));
}

export function ProductDiscovery({
  id,
  shops,
  configure,
  onClose,
}: {
  id: string;
  shops: Shop[];
  configure: boolean;
  onClose: () => void;
}) {
  const panel = useDialog(true, onClose),
    navigate = useNavigate();
  const [product, setProduct] = useState<ProductDetail | null>(null),
    [market, setMarket] = useState('US'),
    [system, setSystem] = useState('');
  const [values, setValues] = useState<string[]>([]),
    [enabled, setEnabled] = useState<boolean[]>([]),
    [pictures, setPictures] = useState<string[]>([]);
  const [terms, setTerms] = useState<Term[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const [version, setVersion] = useState(0),
    [saveMode, setSaveMode] = useState('product');
  const job = useRef<AbortController>(),
    personalKey = 'trend-terms|' + id;
  const images = product
    ? [
        ...new Set(
          [product.main_image_url, ...(product.images || []), ...product.skus.map((s) => s.image_url)].filter(
            (u): u is string => !!u && /^https?:\/\//i.test(u),
          ),
        ),
      ]
    : [];
  useEffect(() => {
    const c = new AbortController();
    setError('');
    const pref = (key: string) =>
      request<Preference>('/api/ai/copy/preferences?key=' + encodeURIComponent(key), { signal: c.signal });
    Promise.all([api.product(id), pref(globalKey), pref(personalKey)])
      .then(([p, defaults, personal]) => {
        if (c.signal.aborted) return;
        const changes = { ...defaults.changes, ...personal.changes };
        setProduct(p);
        setMarket(shops.find((s) => s.id === p.shop_id)?.region?.toUpperCase() || 'US');
        setValues(productFields(p).map((v, i) => personal.changes['text' + i] ?? v));
        setEnabled(labels.map((_, i) => changes['use' + i] !== 'off'));
        setSystem(personal.saved ? personal.system_prompt : defaults.system_prompt);
        const all = [
          ...new Set(
            [p.main_image_url, ...(p.images || []), ...p.skus.map((s) => s.image_url)].filter(
              (u): u is string => !!u && /^https?:\/\//i.test(u),
            ),
          ),
        ];
        const saved = personal.changes.images?.split('\n');
        setPictures(
          saved
            ? all.filter((u) => saved.includes(u)).slice(0, 6)
            : all.slice(0, changes.main === 'off' ? 0 : 1),
        );
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      });
    return () => {
      c.abort();
      job.current?.abort();
    };
  }, [id, version, shops]);
  async function save() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const changes: Record<string, string> = { main: pictures.length ? 'on' : 'off' };
      labels.forEach((_, i) => {
        changes['use' + i] = enabled[i] ? 'on' : 'off';
      });
      if (saveMode === 'product' && product) {
        productFields(product).forEach((original, i) => {
          if (values[i] !== original) changes['text' + i] = values[i];
        });
        changes.images = pictures.join('\n');
      }
      await request('/api/ai/copy/preferences', {
        method: 'PUT',
        body: JSON.stringify({
          key: saveMode === 'product' ? personalKey : globalKey,
          system_prompt: system,
          changes,
        }),
      });
      setNotice(saveMode === 'product' ? '已保存此商品的输入配置' : '已保存我的默认提示词与输入选项');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function analyze() {
    const c = new AbortController();
    job.current = c;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const fields = Object.fromEntries(
        labels.flatMap((label, i) => (enabled[i] && values[i].trim() ? [[label, values[i]]] : [])),
      );
      const result = await request<{ terms: Omit<Term, 'chosen'>[] }>('/api/trends/product-terms/' + id, {
        method: 'POST',
        signal: c.signal,
        body: JSON.stringify({ confirmed: true, system_prompt: system, market, fields, images: pictures }),
      });
      setTerms(result.terms.map((t) => ({ ...t, chosen: true })));
    } catch (e) {
      if (!c.signal.aborted) setError((e as Error).message);
    } finally {
      if (!c.signal.aborted) setBusy(false);
    }
  }
  const selected = [
    ...new Set(
      terms
        .filter((t) => t.chosen)
        .map((t) => t.phrase.trim())
        .filter(Boolean),
    ),
  ];
  function search() {
    const params = new URLSearchParams({ market });
    selected.forEach((t) => params.append('term', t));
    navigate('/trending?' + params, {
      state: {
        discovery: terms
          .filter((t) => t.chosen)
          .map((t) => ({ phrase: t.phrase.trim(), reason: t.reason, group: groups[t.group] })),
      },
    });
  }
  return (
    <div className="modal-mask">
      <section ref={panel} className="modal product-discovery" aria-label="AI分析后查潜力内容">
        <header>
          <div>
            <small>商品管理 / 潜力内容</small>
            <h2>{terms.length ? '选择搜索词句' : '确认商品分析输入'}</h2>
          </div>
          <button className="studio-dialog-close" type="button" aria-label="关闭" onClick={onClose}>
            ×
          </button>
        </header>
        {error && <ErrorBox message={error} />}
        {!product ? (
          <p>
            {error ? (
              <button className="btn" onClick={() => setVersion((n) => n + 1)}>
                重新读取
              </button>
            ) : (
              '正在读取商品和分析配置…'
            )}
          </p>
        ) : terms.length ? (
          <>
            <p className="muted">
              {product.title} · {market} · 可勾选并编辑搜索词句
            </p>
            {(Object.keys(groups) as Group[]).map((g) => (
              <fieldset key={g}>
                <legend>{groups[g]}</legend>
                {terms.map(
                  (t, i) =>
                    t.group === g && (
                      <div className="discovery-term" key={i}>
                        <input
                          type="checkbox"
                          aria-label={'选用 ' + t.phrase}
                          checked={t.chosen}
                          onChange={(e) =>
                            setTerms(terms.map((v, j) => (j === i ? { ...v, chosen: e.target.checked } : v)))
                          }
                        />
                        <div>
                          <input
                            className="input"
                            aria-label={groups[g] + '搜索词'}
                            maxLength={100}
                            value={t.phrase}
                            onChange={(e) =>
                              setTerms(
                                terms.map((v, j) =>
                                  j === i ? { ...v, phrase: e.target.value.replace(/\|/g, '') } : v,
                                ),
                              )
                            }
                          />
                          <small>{t.reason}</small>
                        </div>
                      </div>
                    ),
                )}
              </fieldset>
            ))}
            <footer>
              <button className="btn" onClick={() => setTerms([])}>
                调整分析输入
              </button>
              <button className="btn teal" disabled={!selected.length} onClick={search}>
                查询已存作品（{selected.length}）
              </button>
            </footer>
          </>
        ) : (
          <>
            <label>
              目标市场
              <input
                className="input"
                value={market}
                maxLength={2}
                onChange={(e) => setMarket(e.target.value.toUpperCase())}
              />
            </label>
            <details open={configure || undefined}>
              <summary>查看系统提示词</summary>
              <textarea
                className="input"
                aria-label="系统提示词"
                rows={5}
                value={system}
                maxLength={8000}
                onChange={(e) => setSystem(e.target.value)}
              />
              <small>输出格式固定为商品本身、同用途和拍摄场景三组词句及中文理由。</small>
            </details>
            <fieldset>
              <legend>传给 AI 的商品信息</legend>
              {labels.map((label, i) => (
                <div key={label} className="discovery-field">
                  <label>
                    <input
                      type="checkbox"
                      checked={!!enabled[i]}
                      onChange={(e) => setEnabled(enabled.map((v, j) => (i === j ? e.target.checked : v)))}
                    />
                    {label}
                  </label>
                  {enabled[i] && (
                    <textarea
                      className="input"
                      aria-label={label}
                      rows={i === 1 ? 3 : 1}
                      placeholder="可补充，留空时略过"
                      maxLength={6000}
                      value={values[i] || ''}
                      onChange={(e) => setValues(values.map((v, j) => (i === j ? e.target.value : v)))}
                    />
                  )}
                </div>
              ))}
            </fieldset>
            {!!images.length && (
              <fieldset>
                <legend>商品图与 SKU 图 · {pictures.length}/6</legend>
                <div className="discovery-images">
                  {images.map((u, i) => (
                    <button
                      type="button"
                      key={u}
                      aria-label={'选择商品图 ' + (i + 1)}
                      aria-pressed={pictures.includes(u)}
                      disabled={!pictures.includes(u) && pictures.length >= 6}
                      onClick={() =>
                        setPictures(pictures.includes(u) ? pictures.filter((x) => x !== u) : [...pictures, u])
                      }
                    >
                      <SafeImg src={imgSrc(u)} alt="" />
                    </button>
                  ))}
                </div>
              </fieldset>
            )}
            {notice && <p role="status">{notice}</p>}
            <footer>
              <select
                className="input"
                value={saveMode}
                aria-label="保存配置范围"
                onChange={(e) => setSaveMode(e.target.value)}
              >
                <option value="product">此商品配置</option>
                <option value="default">我的默认配置</option>
              </select>
              <button className="btn" disabled={busy || !system.trim()} onClick={save}>
                保存配置
              </button>
              <button
                className="btn teal"
                disabled={busy || !system.trim() || !/^[A-Z]{2}$/.test(market)}
                onClick={analyze}
              >
                {busy ? '处理中…' : '确认并让 AI 出词'}
              </button>
            </footer>
          </>
        )}
      </section>
    </div>
  );
}
