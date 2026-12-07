import { AiCopyLabel } from '../AiCopyLabel';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { OppFavorite, Shop, SiteProductItem } from '../api';
import { ErrorBox, Loading } from '../components';

const CHIPS = ['全选', '定价机会', '审核中', '被拒', '待开始', '启用中'];
const BENEFITS = [
  { title: '营销支持', desc: '提高店铺在 TikTok 搜索及相关商品浏览中的曝光度' },
  { title: '达人匹配', desc: '获得优先推荐，为你匹配合适的达人' },
  { title: 'TikTok Shop 出资货品折扣', desc: '为你的商品解锁 TikTok Shop 出资货品折扣' },
];

export default function Pricing() {
  const [shops, setShops] = useState<Shop[]>([]);
  useEffect(() => {
    api.shops().then(setShops).catch(() => setShops([]));
  }, []);
  const [shopId, setShopId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [appeals, setAppeals] = useState<OppFavorite[]>([]);
  const [appealOpen, setAppealOpen] = useState(false);
  const [products, setProducts] = useState<SiteProductItem[]>([]);
  const [appealProduct, setAppealProduct] = useState('');
  const [appealReason, setAppealReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  const loadAppeals = useCallback(async () => {
    try {
      const res = await api.oppFavorites('pricing_appeal');
      setAppeals(res.items);
    } catch {
      /* appeals are local records; failure leaves the list empty */
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    void loadAppeals().finally(() => setLoading(false));
  }, [loadAppeals]);

  useEffect(() => {
    if (!appealOpen || products.length > 0) return;
    api
      .productsOfficial({ tab: 'live', shop_id: shopId || undefined, page: 1, page_size: 100 })
      .then((res) => setProducts(res.items))
      .catch(() => setProducts([]));
  }, [appealOpen, products.length, shopId]);

  async function submitAppeal() {
    const p = products.find((x) => x.id === appealProduct);
    if (!p || !appealReason.trim()) return;
    setBusy(true);
    setError('');
    try {
      await api.oppFavoriteAdd({
        kind: 'pricing_appeal',
        item_key: p.id,
        payload: { title: p.title, tiktok_product_id: p.tiktok_product_id, reason: appealReason.trim() },
        status: '已提交（本地记录）',
      });
      setNotice('申诉已登记为本地记录。平台申诉通道未开放 API，正式申诉仍需在官方 Seller Center 内提交；此处用于内部跟踪。');
      setAppealOpen(false);
      setAppealReason('');
      await loadAppeals();
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="edit-head">
        <h1 className="page-title" style={{ margin: 0 }}>定价机会</h1>
        <div className="spacer" />
        <select value={shopId} onChange={(e) => setShopId(e.target.value)}>
          <option value="">全部店铺</option>
          {shops.map((s) => (
            <option key={s.id} value={s.id}>{s.shop_name || s.shop_id_external}</option>
          ))}
        </select>
        <button className="btn" onClick={() => setAppealOpen(true)}>
          申诉记录{appeals.length > 0 ? `（${appeals.length}）` : ''}
        </button>
      </div>
      <ErrorBox message={error} />
      {notice && <div className="alert success">{notice}</div>}

      <div className="card">
        <h3 style={{ marginTop: 0 }}>重定价收益</h3>
        <div className="opp-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))' }}>
          {BENEFITS.map((b) => (
            <div key={b.title} className="opp-card" style={{ aspectRatio: 'auto', cursor: 'default', background: '#f0faf9' }}>
              <div style={{ padding: 14 }}>
                <div style={{ fontWeight: 700, color: '#009995' }}>{b.title}</div>
                <div className="sub-text" style={{ marginTop: 6, lineHeight: 1.6 }}>{b.desc}</div>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="card">
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          {CHIPS.map((c, i) => (
            <span key={c} className={`sc-chip${i === 0 ? ' active' : ''}`}>
              {c} <span className="chip-num">0</span>
            </span>
          ))}
        </div>
        {loading ? (
          <Loading />
        ) : (
          <div className="empty">
            No discount recommendations at this time. Please try again later.
            <div className="field-hint" style={{ marginTop: 8 }}>
              官方定价建议（建议价格/权益）为平台内部数据，本应用已核查的 31 个 scope 中无对应开放接口，此页按官方形态复刻，建议数据暂无法获取，不编造。平台给出建议时请以 Seller Center 为准。
            </div>
          </div>
        )}
      </div>

      {appeals.length > 0 && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>申诉记录（本地登记）</h3>
          <table className="table">
            <thead>
              <tr><th>商品</th><th>原因</th><th>状态</th><th>时间</th></tr>
            </thead>
            <tbody>
              {appeals.map((a) => (
                <tr key={a.id}>
                  <td>{typeof a.payload.title === 'string' ? a.payload.title : a.item_key}</td>
                  <td>{typeof a.payload.reason === 'string' ? a.payload.reason : ''}</td>
                  <td>{a.status ?? ''}</td>
                  <td>{new Date(a.created_at).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {appealOpen && (
        <>
          <div className="sc-drawer-mask" onClick={() => setAppealOpen(false)} />
          <div className="sc-drawer" style={{ width: 440 }}>
            <div className="sc-drawer-head">
              <span>提交申诉（本地登记）</span>
              <button className="btn" onClick={() => setAppealOpen(false)}>×</button>
            </div>
            <div className="sc-drawer-body">
              <div className="form-block">
                <label>商品</label>
                <select value={appealProduct} onChange={(e) => setAppealProduct(e.target.value)}>
                  <option value="">选择在售商品</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>{p.title}</option>
                  ))}
                </select>
              </div>
              <div className="form-block">
                <AiCopyLabel id="pricing-appeal" label="申诉原因" value={appealReason} onApply={setAppealReason} context={{商品:products.find(p=>p.id===appealProduct)?.title}} scope={appealProduct} disabled={busy}/>
                <textarea id="pricing-appeal" className="input" rows={4} value={appealReason} onChange={(e) => setAppealReason(e.target.value)} placeholder="例如：建议价格低于成本价，附成本说明…" />
              </div>
              <div className="field-hint">平台申诉通道未开放 API：此处登记仅用于内部跟踪，正式申诉请在官方 Seller Center 的定价机会页提交。</div>
            </div>
            <div className="sc-drawer-foot">
              <button className="btn" onClick={() => setAppealOpen(false)}>取消</button>
              <button className="btn teal" disabled={busy || !appealProduct || !appealReason.trim()} onClick={() => void submitAppeal()}>
                登记
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
