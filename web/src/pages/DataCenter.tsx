import { PotentialData } from '../PotentialData';
import { useSearchParams } from 'react-router-dom';
import { AccountPicker, creatorOption } from '../AccountPicker';
import { useEffect, useState } from 'react';
import { api } from '../api';
import type { Creator, Shop } from '../api';
import { ErrorBox, GenericData, Loading } from '../components';

function isoDaysAgo(n: number): string {
  const d = new Date(Date.now() - n * 86400000);
  return d.toISOString().slice(0, 10);
}

export default function DataCenter() {
  const [params,setParams]=useSearchParams();
  const trends=params.get('section')==='trends';
  return <div><h1 className="page-title">数据中心</h1><nav className="tabs sc-tabs" aria-label="数据中心来源"><button className={!trends?'active':''} onClick={()=>setParams({})}>平台原始数据</button><button className={trends?'active':''} onClick={()=>setParams({section:'trends'})}>外部内容数据</button></nav>{trends?<PotentialData/>:<PlatformData/>}</div>;
}
function PlatformData() {
  const [shops, setShops] = useState<Shop[]>([]);
  const [creators, setCreators] = useState<Creator[]>([]);
  const [shopId, setShopId] = useState('');
  const [start, setStart] = useState(isoDaysAgo(7));
  const [end, setEnd] = useState(isoDaysAgo(1));
  const [kind, setKind] = useState('products');
  const [creatorId, setCreatorId] = useState('');
  const [liveId, setLiveId] = useState('');
  const [data, setData] = useState<unknown>(null);
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const [s, c] = await Promise.all([api.shops(), api.creators()]);
        setShops(s);
        setCreators(c);
        if (s.length > 0) setShopId((p) => p || s[0].id);
        if (c.length > 0) setCreatorId((p) => p || c[0].id);
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载失败');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  async function run(label: string, fn: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      setData(await fn());
      setTitle(label);
    } catch (err) {
      setError(err instanceof Error ? err.message : '查询失败');
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <Loading />;

  return (
    <div>
      <p className="page-desc">平台原始数据直查：店铺/商品/视频表现、爆款榜单（选品参考）、达人直播间数据。</p>
      <ErrorBox message={error} />
      <div className="card">
        <h3>店铺分析与榜单</h3>
        <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
          <select className="input" value={shopId} onChange={(e) => setShopId(e.target.value)} style={{ minWidth: 200 }}>
            {shops.length === 0 && <option value="">暂无店铺</option>}
            {shops.map((s) => (
              <option key={s.id} value={s.id}>
                {s.shop_name || s.shop_id_external}
              </option>
            ))}
          </select>
          <input className="input" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
          <input className="input" type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
          <button className="btn" disabled={!shopId || busy} onClick={() => void run('店铺表现', () => api.analyticsShopPerformance(shopId, start, end))}>
            店铺表现
          </button>
          <button className="btn" disabled={!shopId || busy} onClick={() => void run('商品表现', () => api.analyticsShopProducts(shopId, start, end))}>
            商品表现
          </button>
          <button className="btn" disabled={!shopId || busy} onClick={() => void run('视频表现', () => api.analyticsShopVideos(shopId, start, end))}>
            视频表现
          </button>
        </div>
        <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 0 }}>
          <select className="input" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="products">爆款商品</option>
            <option value="creators">爆款达人</option>
            <option value="videos">爆款视频</option>
            <option value="lives">爆款直播</option>
          </select>
          <button
            className="btn primary"
            disabled={!shopId || busy}
            onClick={() => void run('爆款榜单', () => api.analyticsBestselling(shopId, kind, end))}
          >
            {busy ? '查询中…' : '查榜单（近7天）'}
          </button>
        </div>
      </div>
      <div className="card">
        <h3>直播间数据（达人）</h3>
        <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 0 }}>
          <AccountPicker label="直播达人账号" value={creatorId} onChange={setCreatorId} options={creators.map(creatorOption)}/>
          <input className="input" placeholder="直播间 ID（live_id）" value={liveId} onChange={(e) => setLiveId(e.target.value)} style={{ minWidth: 220 }} />
          <button
            className="btn"
            disabled={!creatorId || !liveId || busy}
            onClick={() => void run('直播间核心数据', () => api.analyticsLiveRoom(creatorId, liveId))}
          >
            查直播间核心数据
          </button>
        </div>
      </div>
      {title && <h3 style={{ margin: '16px 0 8px' }}>{title}</h3>}
      {data !== null && <GenericData data={data} />}
    </div>
  );
}
