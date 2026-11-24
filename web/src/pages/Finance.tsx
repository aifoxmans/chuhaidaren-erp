import { useEffect, useState } from 'react';
import { api } from '../api';
import type { Shop } from '../api';
import { ErrorBox, GenericData, Loading } from '../components';

export default function Finance() {
  const [shops, setShops] = useState<Shop[]>([]);
  const [shopId, setShopId] = useState('');
  const [days, setDays] = useState(30);
  const [tab, setTab] = useState<'statements' | 'payments' | 'withdrawals'>('statements');
  const [data, setData] = useState<unknown>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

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
    })();
  }, []);

  async function query(nextTab: typeof tab, nextShop: string, nextDays: number) {
    if (!nextShop) return;
    setBusy(true);
    setError('');
    try {
      const v =
        nextTab === 'statements'
          ? await api.financeStatements(nextShop, nextDays)
          : nextTab === 'payments'
            ? await api.financePayments(nextShop, nextDays)
            : await api.financeWithdrawals(nextShop);
      setData(v);
    } catch (err) {
      setError(err instanceof Error ? err.message : '查询失败');
      setData(null);
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <Loading />;

  const tabBtn = (t: typeof tab, label: string) => (
    <button
      className={`btn ${tab === t ? 'primary' : ''}`}
      onClick={() => {
        setTab(t);
        void query(t, shopId, days);
      }}
    >
      {label}
    </button>
  );

  return (
    <div>
      <h1 className="page-title">财务</h1>
      <p className="page-desc">平台财务数据直查（只读）：账单、打款记录、提现记录。</p>
      <ErrorBox message={error} />
      <div className="card">
        <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 0 }}>
          <select
            className="input"
            value={shopId}
            onChange={(e) => {
              setShopId(e.target.value);
              void query(tab, e.target.value, days);
            }}
            style={{ minWidth: 200 }}
          >
            {shops.length === 0 && <option value="">暂无店铺</option>}
            {shops.map((s) => (
              <option key={s.id} value={s.id}>
                {s.shop_name || s.shop_id_external}
              </option>
            ))}
          </select>
          <select
            className="input"
            value={days}
            onChange={(e) => {
              const d = Number(e.target.value);
              setDays(d);
              void query(tab, shopId, d);
            }}
          >
            <option value={7}>近 7 天</option>
            <option value={30}>近 30 天</option>
            <option value={90}>近 90 天</option>
          </select>
          {tabBtn('statements', '账单')}
          {tabBtn('payments', '打款记录')}
          {tabBtn('withdrawals', '提现记录')}
          <button className="btn" disabled={!shopId || busy} onClick={() => void query(tab, shopId, days)}>
            {busy ? '查询中…' : '刷新'}
          </button>
        </div>
      </div>
      {data !== null && <GenericData data={data} />}
      {data === null && !busy && <div className="empty">选择店铺后点击上方页签查询</div>}
    </div>
  );
}
