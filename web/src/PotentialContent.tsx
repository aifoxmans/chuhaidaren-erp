import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { imgSrc, request } from './api';
import { ErrorBox, SafeImg } from './components';
import { accountName, message, useRemote, type Registry } from './BusinessAccounts';
import { ReferencePreview } from './StudioMedia';
import { CopyWorkLink } from './WorkActions';
import { createPortal } from 'react-dom';
import {
  actions,
  commercial,
  count,
  date,
  initial,
  percent,
  providers,
  query,
  root,
  send,
  workUrl,
  type Adoption,
  type Batch,
  type Filter,
  type Work,
} from './potential';
import { topicTerms, topicMatches } from './trendTopics';
import './potential.css';

type Saved = { filter: Filter; saved: boolean; subscribed: boolean };
type Observation = {
  provider: string;
  market: string;
  keyword: string;
  observed_at: string;
  views?: number;
  shares?: number;
  batch_id: string;
};
export type Detail = { item: Work; observations: Observation[] };
const label = (f: Filter) => [f.market, f.keyword || '地区热门', f.days + ' 天'].join(' · ');
const studioRemixUrl = (id: string) => '/content?' + new URLSearchParams({trend:id, remix:id});
export const clipFor = (w: Work) => ({
  url: 'https://www.tiktok.com/player/v1/' + w.video_id,
  videoId: w.video_id,
  shareUrl: workUrl(w),
  author: w.author,
  title: w.title || w.video_id,
  prompt: [w.matched_terms?.length?'借鉴与「'+w.matched_terms.join(' / ')+'」相关的展示场景。':'',w.sound?'参考作品已登记音轨：'+w.sound:''].filter(Boolean).join('\n'),
  image: w.s3_cover_url || w.poster_url || w.cover || '',
  alternatives: [w.poster_url, w.cover].filter((v): v is string => !!v),
  embedded: true,
});

function Brief({ onChange }: { onChange: (value: string) => void }) {
  const [account, setAccount] = useState('');
  const accounts = useRemote<Registry>('/api/business/accounts');
  const brief = useRemote<string>(root + '/brief?account=' + encodeURIComponent(account));
  const [draft, setDraft] = useState(''),
    [status, setStatus] = useState('');
  useEffect(() => {
    setDraft(brief.data || '');
    onChange(brief.data || '');
    setStatus('');
  }, [brief.data, account, onChange]);
  return (
    <details className="pc-brief">
      <summary>账号选题简报</summary>
      <div className="pc-line">
        <label>
          适用账号
          <select className="input" value={account} onChange={(e) => setAccount(e.target.value)}>
            <option value="">租户通用</option>
            {accounts.data?.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {accountName(a)}
              </option>
            ))}
          </select>
        </label>
        <label className="pc-grow">
          受众、语言、品类与可拍场景
          <textarea
            className="input"
            maxLength={2000}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
        </label>
        <button
          className="btn"
          onClick={async () => {
            try {
              await send('/brief', 'PUT', { account, brief: draft });
              onChange(draft);
              setStatus('已保存');
            } catch (e) {
              setStatus(message(e));
            }
          }}
        >
          保存简报
        </button>
      </div>
      <ErrorBox message={brief.error || accounts.error || ''} />
      <span role="status">{status}</span>
    </details>
  );
}

export function WorkDetail({
  snapshot,
  w,
  brief,
  onClose,
  onChange,
  onAdopt, onRemix, adoptionLocked,
}: {
  snapshot?: Detail;
  w: Work;
  brief: string;
  onClose: () => void;
  onChange: () => void;
  onAdopt?: (a: Adoption) => void;
  onRemix?: (work:Work) => void; adoptionLocked?:boolean;
}) {
  const navigate = useNavigate();
  const data = useRemote<Detail>(snapshot ? '' : root + '/works/' + w.video_id + '?market=' + w.market);
  const [preview, setPreview] = useState(false),
    [reason, setReason] = useState(''),
    [busy, setBusy] = useState(''),
    [notice, setNotice] = useState('');
  const [templated,setTemplated]=useState(w.templated??w.decision==='save');
  const [analysis, setAnalysis] = useState(false),
    [result, setResult] = useState('');
  const [system, setSystem] = useState(
    '根据提供的标题、指标和账号简报，提炼可验证的选题假设，给出三个原创开场、制作条件和验证方法。明确区分已知事实与推测。',
  );
  const [input, setInput] = useState(() =>
    JSON.stringify(
      {
        title: w.title,
        account_brief: brief,
        matched_terms:w.matched_terms, recorded_sound:w.sound,
        views: w.views,
        shares: w.shares,
        velocity: w.velocity,
        source: workUrl(w),
        basis: '标题与统计快照，未提供视频画面和音轨',
      },
      null,
      2,
    ),
  );
  async function decide(action: string) {
    setBusy(action);
    setNotice('');
    try {
      const a = await send<Adoption>('/works/' + w.video_id, 'POST', { market: w.market, action, reason, product_terms:w.matched_terms?.join('|')||'' });
      if (action === 'adopt') {
        if (onAdopt) {
          onAdopt({ ...a, reason });
          onClose();
        } else navigate(studioRemixUrl(a.id));
      } else {
        onChange();
        if(action==='save'||action==='clear')setTemplated(action==='save');
        setNotice(action==='clear'?'已移出模板库':actions[action]);
      }
    } catch (e) {
      setNotice(message(e));
    } finally {
      setBusy('');
    }
  }
  return createPortal(
    <>
      <div className="sc-drawer pc-drawer" role="dialog" aria-label="作品选题依据">
        <div className="sc-drawer-head">
          <strong>作品选题依据</strong>
          <button className="btn" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>
        <div className="sc-drawer-body">
          <div className="pc-kicker">
            {w.market} · {providers[w.provider]} · 评分 v{w.version}
          </div>
          <h3>{w.title || '未提供标题'}</h3>
          <div className="pc-line">
            {onRemix && <button className="btn teal" disabled={adoptionLocked} onClick={()=>{onRemix(w);onClose();}}>复刻</button>}
            <button className="btn" onClick={() => setPreview(true)}>
              预览视频
            </button>
            <CopyWorkLink url={workUrl(w)} />
            <a href={workUrl(w)} target="_blank" rel="noreferrer">
              TikTok 原作品 ↗
            </a>
          </div>
          <dl className="pc-stats">
            {[
              ['潜力分', w.score ?? '—'],
              ['信号覆盖', w.coverage + '%'],
              ['每小时新增播放', count(w.velocity)],
              ['作者突破倍数', w.author_multiple?.toFixed(2) ?? '—'],
              ['转发率', percent(w.share_rate)],
              ['收藏率', percent(w.save_rate)],
              ['评论率', percent(w.comment_rate)],
              ['同年龄样本', w.age_n],
            ].map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          <h4>观测记录</h4>
          <ErrorBox message={data.error || ''} />
          <div className="pc-scroll">
            <table className="tbl">
              <thead>
                <tr>
                  <th>采集时间</th>
                  <th>来源 / 命中词</th>
                  <th>播放</th>
                  <th>转发</th>
                </tr>
              </thead>
              <tbody>
                {(snapshot || data.data)?.observations.map((o) => (
                  <tr key={o.batch_id}>
                    <td>{date(o.observed_at)}</td>
                    <td>
                      {providers[o.provider]} · {o.keyword || o.market}
                    </td>
                    <td>{count(o.views)}</td>
                    <td>{count(o.shares)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <label>
            选题理由
            <textarea
              className="input"
              maxLength={400}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="例如，能用现有素材验证开场的前后对比"
            />
          </label>
          <div className="pc-line">
            <button
              className="btn"
              disabled={!!busy}
              onClick={() => decide(templated ? 'clear' : 'save')}
            >
              {templated ? '移出模板库' : '存入模板库'}
            </button>
            <button className="btn" disabled={!!busy} onClick={() => decide('skip')}>
              跳过
            </button>
            <button className="btn" onClick={() => setAnalysis(!analysis)}>
              AI 拆解
            </button>
            <button className="btn teal" disabled={!!busy || adoptionLocked} onClick={() => decide('adopt')}>
              {onAdopt ? '用于创作' : '复刻创作'}
            </button>
          </div>
          {analysis && (
            <div className="pc-analysis">
              <h4>拆解依据</h4>
              <p>本次发送标题与统计数据，可补充自己观看原片后的观察。</p>
              <details>
                <summary>查看系统提示词</summary>
                <textarea className="input" value={system} onChange={(e) => setSystem(e.target.value)} />
              </details>
              <details>
                <summary>查看其他输入</summary>
                <textarea className="input" value={input} onChange={(e) => setInput(e.target.value)} />
              </details>
              <button
                disabled={!!busy || !input.trim() || !system.trim()}
                className="btn"
                onClick={async () => {
                  setBusy('ai');
                  try {
                    setResult(await send<string>('/analyze', 'POST', { system, input, confirmed: true }));
                  } catch (e) {
                    setNotice(message(e));
                  } finally {
                    setBusy('');
                  }
                }}
              >
                {busy === 'ai' ? '正在拆解…' : '确认并请求 AI'}
              </button>
              {result && (
                <>
                  <p className="pc-result">{result}</p>
                  <button className="btn" onClick={() => setReason(result.slice(0, 400))}>
                    带入选题理由
                  </button>
                </>
              )}
            </div>
          )}
          <p role="status">{notice}</p>
        </div>
      </div>
      {preview && <ReferencePreview item={clipFor(w)} locked={adoptionLocked} onRemix={onRemix?()=>onRemix(w):undefined} onClose={() => setPreview(false)} />}
    </>,document.body
  );
}

export function PotentialContent({
  onAdopt, onRemix, adoptionLocked,
  compact = false,
  productTitle = '',
  market = 'US',
  account,
}: {
  onAdopt?: (a: Adoption) => void;
  onRemix?: (work:Work) => void; adoptionLocked?:boolean;
  compact?: boolean;
  productTitle?: string;
  market?: string;
  account?: string;
}) {
  const [params] = useSearchParams();
  const sourceTerms=useLocation().state?.discovery as {phrase:string;reason:string;group:string}[]|undefined;
  const navigate = useNavigate();
  const [openingWork,setOpeningWork]=useState('');
  async function startRemix(w: Work) {
    if(openingWork)return;
    setOpeningWork(w.video_id);setStatus('');
    try {
      const a=await send<Adoption>('/works/'+w.video_id,'POST',{market:w.market,action:'adopt',product_terms:w.matched_terms?.join('|')||'',reason:['潜力热榜复刻创作',w.matched_terms?.length?'命中 '+w.matched_terms.join(' / '):''].filter(Boolean).join(' · ').slice(0,380)});
      navigate(studioRemixUrl(a.id));
    } catch(e) {setStatus(message(e));}
    finally {setOpeningWork('');}
  }
  const extracted = compact ? [] : params.getAll('term').slice(0,8);
  const [terms, setTerms] = useState(extracted);
  const [draft, setDraft] = useState<Filter>(() => ({
    ...initial,
    market: params.get('market') || market || 'US',
    batch: params.get('batch'),
    ...(params.has('batch') ? { days: 30, commerce: 'all' } : {}),
  }));
  const [f, setF] = useState(draft),
    [version, setVersion] = useState(0),
    [brief, setBrief] = useState('');
  const [sel, setSel] = useState<Work | null>(null),
    [status, setStatus] = useState(''),
    [batch, setBatch] = useState(''),
    [submitting, setSubmitting] = useState(false);
  const [decision, setDecision] = useState(''),
    [limit, setLimit] = useState(compact ? 6 : 24);
  const run = useRef(0);
  useEffect(()=>()=>{run.current++;},[]);
  const [related, setRelated] = useState(!!productTitle);
  const studioBrief = useRemote<string>(
    account !== undefined ? root + '/brief?account=' + encodeURIComponent(account) : '',
  );
  const selectedBrief = studioBrief.data || brief;
  const productTerms = topicTerms(productTitle);
  const briefTerms = topicTerms(selectedBrief);
  const items = useRemote<{ items: Work[] }>(root + '/potential?' + query(f) + (terms.length && !f.keyword?'&product_terms='+encodeURIComponent(terms.join('|')):''), version);
  const saved = useRemote<Saved[]>(root + '/saved', version);
  const same = saved.data?.find(
    (s) => query({ ...initial, ...s.filter, batch: null }) === query({ ...f, batch: null }),
  );
  useEffect(() => {
    if (!batch) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const b = await request<Batch>(root + '/batches/' + batch);
        if (!live) return;
        if (b.status === 'running') {
          timer = setTimeout(poll, 1800);
          return;
        }
        setBatch('');
        setStatus(
          b.status === 'ok'
            ? '采集完成 · 有效作品 ' + b.received + ' 条，首次发现 ' + b.inserted + ' 条'
            : b.note || '采集失败',
        );
        setVersion((x) => x + 1);
      } catch (e) {
        if (live) {
          setStatus(message(e));
          setBatch('');
        }
      }
    }
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [batch]);
  const field = <K extends keyof Filter>(k: K, v: Filter[K]) =>
    setDraft((old) => ({ ...old, [k]: v, batch: null }));
  function apply(next: Filter) {
    run.current++;
    setBatch('');
    setSubmitting(false);
    setStatus('');
    setF(next);
    setDraft(next);
    setLimit(compact ? 6 : 24);
  }
  async function collect() {
    const next = { ...draft, batch: null };
    apply(next);
    const seq = run.current;
    setSubmitting(true);
    try {
      if(terms.length && !next.keyword.trim()) {
        let completed=0;
        for(const term of terms) {
          if(run.current!==seq)return;
          setStatus(`正在更新商品关键词 ${completed+1}/${terms.length} · ${term}`);
          let result=await send<Batch>('/potential','POST',{...next,keyword:term});
          while(result.status==='running' && run.current===seq){
            await new Promise(resolve=>window.setTimeout(resolve,1800));
            if(run.current!==seq)return;
            result=await request<Batch>(root+'/batches/'+result.id);
          }
          if(run.current!==seq)return;
          setVersion(v=>v+1);
          if(result.status!=='ok')throw Error(`已更新 ${completed}/${terms.length} 个关键词 · ${term}：${result.note||'采集失败'}`);
          completed++;
        }
        setStatus(`已更新 ${completed} 个关键词，列表已合并同一作品。`);return;
      }
      const b = await send<{ id: string; cached: boolean; status: string }>('/potential', 'POST', next);
      if (run.current !== seq) return;
      setVersion((v) => v + 1);
      setStatus(b.cached && b.status === 'ok' ? '使用半小时内的采集缓存' : '正在采集，可继续浏览已存作品');
      if (b.status === 'running') setBatch(b.id);
    } catch (e) {
      if (run.current === seq) setStatus(message(e));
    } finally {
      if (run.current === seq) setSubmitting(false);
    }
  }
  async function remember(save: boolean, subscribe: boolean) {
    try {
      await send('/saved', 'PUT', { filter: f, saved: save, subscribed: subscribe });
      setVersion((v) => v + 1);
      setStatus(subscribe ? '已订阅，每六小时更新' : save ? '已保存常搜' : '已移除常搜');
    } catch (e) {
      setStatus(message(e));
    }
  }
  const list = (items.data?.items || []).filter(
    (w) =>
      (!decision || w.decision === decision) && (!related || topicMatches(w.title, productTerms).length > 0),
  );
  const refresh = () => setVersion((v) => v + 1);
  const filters = <form
        className="pc-controls"
        onSubmit={(e) => {
          e.preventDefault();
          apply({ ...draft, keyword: draft.keyword.trim() });
        }}
      >
        {!!extracted.length && <div className="product-keywords"><strong>商品关键词</strong>{extracted.map(term=><button key={term} type="button" aria-pressed={terms.includes(term)&&!f.keyword} className="sc-chip" disabled={submitting} onClick={()=>{setTerms(old=>old.includes(term)?old.filter(t=>t!==term):[...old,term]);setF({...f,keyword:''});field('keyword','');}}>{term}</button>)}<small>匹配任一选中词</small>{sourceTerms?.length ? <details><summary>查看 AI 关联理由</summary>{sourceTerms.map(t=><p key={t.phrase}><b>{t.phrase}</b> · {t.group}<br/>{t.reason}</p>)}</details>:null}</div>}
        <div className="pc-line">
          <label>
            市场
            <input
              className="input pc-market"
              required
              maxLength={2}
              pattern="[A-Za-z]{2}"
              value={draft.market}
              onChange={(e) => field('market', e.target.value.toUpperCase())}
            />
          </label>
          <label className="pc-grow">
            关键词
            <input
              className="input"
              maxLength={100}
              placeholder="搜索关键词，留空查看地区热门"
              value={draft.keyword}
              onChange={(e) => field('keyword', e.target.value)}
            />
          </label>
          <label>
            发布时间
            <select className="input" value={draft.days} onChange={(e) => field('days', +e.target.value)}>
              {[1, 3, 7, 14, 30].map((n) => (
                <option key={n} value={n}>
                  近 {n} 天
                </option>
              ))}
            </select>
          </label>
          <button className="btn teal">筛选已存作品</button>
          <button type="button" className="btn" disabled={!!batch || submitting} onClick={collect}>
            {terms.length&&!draft.keyword.trim()?`按 ${terms.length} 个词查询并更新`:'查询并更新'}
          </button>
        </div>
        <details>
          <summary>更多筛选与常搜</summary>
          <div className="pc-line">
            <label>
              商业属性
              <select
                className="input"
                value={draft.commerce}
                onChange={(e) => field('commerce', e.target.value)}
              >
                {Object.entries({ default: '隐藏明确广告', all: '全部', ...commercial }).map(([v, t]) => (
                  <option key={v} value={v}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
            {(
              [
                ['min_views', '最低播放'],
                ['min_duration', '最短秒数'],
                ['max_duration', '最长秒数'],
              ] as const
            ).map(([k, l]) => (
              <label key={k}>
                {l}
                <input
                  className="input pc-num"
                  type="number"
                  min={0}
                  max={k === 'min_views' ? undefined : 3600}
                  value={draft[k] || ''}
                  placeholder="不限"
                  onChange={(e) => field(k, +e.target.value)}
                />
              </label>
            ))}
            <label>
              排序
              <select className="input" value={draft.sort} onChange={(e) => field('sort', e.target.value)}>
                {Object.entries({
                  score: '潜力分',
                  views: '播放量',
                  growth: '播放增速',
                  shares: '转发率',
                  new: '最新发布',
                }).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <label>
              数据来源
              <select
                className="input"
                value={draft.provider || ''}
                onChange={(e) => field('provider', e.target.value)}
              >
                <option value="">全部供应商</option>
                {Object.entries(providers).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <label>
              作者
              <input
                className="input"
                placeholder="@账号"
                maxLength={100}
                value={draft.author || ''}
                onChange={(e) => field('author', e.target.value)}
              />
            </label>
            <label>
              选题状态
              <select className="input" value={decision} onChange={(e) => setDecision(e.target.value)}>
                <option value="">全部</option>
                {['save', 'adopt', 'skip'].map((v) => (
                  <option key={v} value={v}>
                    {actions[v]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="pc-line">
            <select
              className="input"
              aria-label="最近与常搜"
              value=""
              onChange={(e) => {
                const s = saved.data?.[Number(e.target.value)];
                if (s) apply(s.filter);
              }}
            >
              <option value="">最近与常搜</option>
              {saved.data?.map((s, i) => (
                <option key={i} value={i}>
                  {s.subscribed ? '订阅 · ' : s.saved ? '常搜 · ' : ''}
                  {label(s.filter)}
                </option>
              ))}
            </select>
            <button type="button" className="btn" onClick={() => remember(!same?.saved, false)}>
              {same?.saved ? '移除常搜' : '保存当前条件'}
            </button>
            <button type="button" className="btn" onClick={() => remember(true, !same?.subscribed)}>
              {same?.subscribed ? '取消订阅' : '订阅当前条件'}
            </button>
          </div>
        </details>
      </form>;
  return (
    <section className={compact ? 'pc-board pc-studio-board' : 'pc-board'}>
      {compact ? <details className="studio-reference-filters"><summary>筛选参考作品 · {f.market}</summary>{filters}</details> : filters}
      {!compact && <Brief onChange={setBrief} />}
      {productTitle && (
        <label className="pc-brief pc-context">
          <input type="checkbox" checked={related} onChange={(e) => setRelated(e.target.checked)} />{' '}
                  仅看商品相关作品
        </label>
      )}
      <ErrorBox message={items.error || saved.error || ''} />
      <div role="status" className="pc-notice">
        {status}
      </div>
      <header className="pc-head">
        <div>
          <span className="pc-kicker">
            {f.market} · {f.keyword || '地区热门'}
          </span>
          <h3>
            {compact ? '可用选题' : '候选作品'} <small>{list.length}</small>
          </h3>
        </div>
        {!compact && <Link to={'/data?section=trends&market=' + f.market}>数据台账 ↗</Link>}
        {compact && <Link to={'/trending?market='+f.market} target="_blank" rel="noreferrer">查看热榜 ↗</Link>}
      </header>
      {!items.data && !items.error ? (
        <p>正在读取已存作品…</p>
      ) : !list.length ? (
        <div className="pc-empty">
          <strong>当前条件下暂无已存作品</strong>
          <p>调整筛选，或点击「查询并更新」采集当前市场的数据。</p>
        </div>
      ) : (
        <div className="pc-grid">
          {list.slice(0, limit).map((w) => (
            <div className="pc-tile-wrap" key={w.video_id}><button className="pc-tile" onClick={() => setSel(w)}>
              <div className="pc-cover">
                <span>封面暂缺</span>
                {(w.s3_cover_url || w.poster_url || w.cover) && (
                  <SafeImg
                    src={imgSrc(w.s3_cover_url || w.poster_url || w.cover)}
                    fallbackSrcs={[w.poster_url, w.cover].filter((v): v is string => !!v).map(imgSrc)}
                    alt=""
                    loading="lazy"
                  />
                )}
                {w.duration != null && <small>{w.duration}s</small>}
              </div>
              <div className="pc-copy">
                <span className="pc-kicker">
                  {w.velocity != null ? '已复测' : w.previous_at ? '增速待确认' : '新发现'} · {w.coverage}%
                  信号覆盖
                </span>
                <strong>{w.title || '未提供标题'}</strong>
                <span>
                  @{w.author || '未知作者'} · {date(w.posted_at)}
                </span>
                <div className="pc-fig">
                  <b>
                    {w.score ?? '—'} <small>潜力分</small>
                  </b>
                  <span>{count(w.views)} 播放</span>
                </div>
                <span>
                  {commercial[w.commerce]}
                  {w.decision ? ' · ' + actions[w.decision] : ''}
                </span>
                {!!w.matched_terms?.length && <em>命中 · {w.matched_terms.join(' / ')}</em>}
                {w.sound && <span>♫ {w.sound}</span>}
                {productTitle && topicMatches(w.title, productTerms).length > 0 && (
                  <em>商品名称命中 · {topicMatches(w.title, productTerms).slice(0, 3).join(' / ')}</em>
                )}
                {selectedBrief && topicMatches(w.title, briefTerms).length > 0 && (
                  <em>简报命中 · {topicMatches(w.title, briefTerms).slice(0, 3).join(' / ')}</em>
                )}
              </div>
            </button><button type="button" className="pc-remix" disabled={adoptionLocked || !!openingWork}
              aria-label={(compact?'复刻 ':'复刻创作 ')+(w.title||w.video_id)}
              onClick={()=>compact ? onRemix?.(w) : void startRemix(w)}>
              {compact?'复刻':openingWork===w.video_id?'正在打开…':'复刻创作'}
            </button></div>
          ))}
        </div>
      )}
      {limit < list.length && (
        <button className="btn" onClick={() => setLimit((x) => x + 24)}>
          加载更多
        </button>
      )}
      {sel && (
        <WorkDetail
          key={sel.video_id}
          w={items.data?.items.find((w) => w.video_id === sel.video_id) || sel}
          brief={selectedBrief}
          onClose={() => setSel(null)}
          onAdopt={onAdopt} onRemix={onRemix} adoptionLocked={adoptionLocked}
          onChange={refresh}
        />
      )}
    </section>
  );
}
