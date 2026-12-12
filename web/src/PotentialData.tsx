import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ErrorBox } from './components';
import { message, useRemote } from './BusinessAccounts';
import { actions, count, date, money, root, send, type Adoption, type Batch } from './potential';
import { PotentialArchive } from './PotentialArchive';

interface Outcome {
  hours: number;
  item_id: string;
  observed_at: string;
  metrics: Record<string, unknown>;
  public_at?: string;
  caption?: string;
  reference?: boolean;
}
interface Task {
  id: string;
  status: string;
  product?: string;
  public_at?: string;
  inbox?: boolean;
  metrics: Outcome[];
}
interface Decision extends Adoption {
  action: string;
  at: string;
  generated: number;
  tasks: Task[];
}
interface Trial {
  batch: string;
  market: string;
  keyword: string;
  arm: string;
  total: number;
  complete: number;
  cancelled: number;
  overlap: number;
  median_growth?: number;
}
interface Note {
  minutes: number;
  viable: number;
  distribution: string;
  decision: string;
}
interface Report {
  weekly?: { cost: number; adopted: number; per_adoption?: number };
  batches: Batch[];
  decisions: Decision[];
  experiments: Trial[];
  outcomes: Outcome[];
  notes: { at: string; note: Note }[];
  budget?: { today: number; daily_calls: number; month: number; monthly_micros: number };
}
const metricLabels: Record<string, string> = {
  video_views: '播放',
  views: '播放',
  likes: '赞',
  shares: '转发',
  comments: '评论',
  average_time_watched: '平均观看时长',
  full_video_watched_rate: '完播率',
  product_clicks: '商品点击',
  sku_orders: '订单',
  items_sold: '销售件数',
  attributed_gmv: '归因成交额',
  click_through_rate: '点击率',
  video_finish_rate: '完播率',
  window_start: '统计起日',
  window_end: '统计止日',
  create_time: '发布时间',
};
function metrics(o: Outcome) {
  return (
    Object.entries(o.metrics)
      .filter(([k]) => metricLabels[k])
      .map(([k, v]) => metricLabels[k] + ' ' + (typeof v === 'object' ? JSON.stringify(v) : String(v)))
      .join(' · ') || String(o.metrics.reason || '指标暂缺')
  );
}
export function PotentialData() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('view') || 'works';
  const setTab = (value: string) =>
    setParams((prev) => {
      prev.set('view', value);
      return prev;
    });
  const [rev, setRev] = useState(0),
    [notice, setNotice] = useState('');
  const report = useRemote<Report>(tab === 'works' ? '' : root + '/report', rev),
    r = report.data;
  const [note, setNote] = useState<Note>({ minutes: 0, viable: 0, distribution: '自然流量', decision: '' });
  const [saving, setSaving] = useState(false);
  return (
    <section>
      <nav className="tabs sc-tabs" aria-label="外部内容数据">
        {Object.entries({ works: '外部作品', runs: '采集与成本', feedback: '选题与效果' }).map(([k, l]) => (
          <button key={k} className={k === tab ? 'active' : ''} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </nav>
      {tab === 'works' ? (
        <PotentialArchive />
      ) : (
        <>
          <ErrorBox message={report.error || ''} />
          {!r && !report.error && <p>正在读取台账…</p>}
          {r && (
            <>
              <div className="pc-head">
                <h3>{tab === 'runs' ? '采集台账' : '选题复盘'}</h3>
                <button className="btn" onClick={() => setRev((x) => x + 1)}>
                  刷新
                </button>
              </div>
              {tab === 'runs' ? (
                <>
                  <dl className="pc-stats">
                    <div>
                      <dt>今日调用 / 上限</dt>
                      <dd>{r.budget ? r.budget.today + ' / ' + r.budget.daily_calls : '未开通'}</dd>
                    </div>
                    <div>
                      <dt>本月预计用量 / 上限</dt>
                      <dd>
                        {r.budget ? money(r.budget.month) + ' / ' + money(r.budget.monthly_micros) : '—'}
                      </dd>
                    </div>
                  </dl>
                  <div className="pc-scroll">
                    <table className="tbl">
                      <thead>
                        <tr>
                          {[
                            '时间',
                            '市场与关键词',
                            '任务',
                            '有效 / 首次发现',
                            '调用 / 缓存命中',
                            '预计费用',
                            '状态',
                          ].map((k) => (
                            <th key={k}>{k}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {r.batches.map((b) => (
                          <tr key={b.id}>
                            <td>{date(b.started_at)}</td>
                            <td>
                              <Link to={'/data?section=trends&market=' + b.market + '&batch=' + b.id}>
                                {b.market} · {b.keyword || '地区热门'}
                              </Link>
                            </td>
                            <td>
                              {
                                (
                                  { search: '手动检索', subscription: '订阅', probe: '定点复测' } as Record<
                                    string,
                                    string
                                  >
                                )[b.trigger_name]
                              }
                              <small>{b.providers}</small>
                            </td>
                            <td>
                              {b.received} / {b.inserted}
                            </td>
                            <td>
                              {b.calls} / {b.cache_hits}
                            </td>
                            <td>{money(b.cost)}</td>
                            <td>
                              {b.note ||
                                ({ ok: '完成', running: '进行中', error: '失败' } as Record<string, string>)[
                                  b.status
                                ]}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {!r.batches.length && <p className="pc-empty">暂无采集记录</p>}
                  </div>
                </>
              ) : (
                <>
                  {r.weekly && (
                    <dl className="pc-stats">
                      <div>
                        <dt>近七天采集预计费用</dt>
                        <dd>{money(r.weekly.cost)}</dd>
                      </div>
                      <div>
                        <dt>近七天采用作品（去重）</dt>
                        <dd>{r.weekly.adopted}</dd>
                      </div>
                      <div>
                        <dt>平均每个采用选题成本</dt>
                        <dd>{money(r.weekly.per_adoption)}</dd>
                      </div>
                    </dl>
                  )}
                  <h4>选题到作品</h4>
                  {!r.decisions.length && (
                    <p className="pc-empty">采用、存入模板库或跳过作品后，可在此回看当时的理由与评分快照。</p>
                  )}
                  {r.decisions.map((d) => (
                    <details key={d.id} className="pc-brief">
                      <summary>
                        {actions[d.action]} · {d.item.title || d.item.video_id}
                      </summary>
                      <p>
                        {date(d.at)} · {d.item.market} · 评分 v{d.item.version} · 当时得分{' '}
                        {d.item.score ?? '—'} · {d.reason || '未填写理由'}
                      </p>
                      <p>
                        生成任务 {d.generated} · 运营任务 {d.tasks.length}
                      </p>
                      {d.tasks.map((t) => (
                        <p key={t.id}>
                          {t.inbox
                            ? '已送至收件箱'
                            : t.public_at
                              ? '公开于 ' + date(t.public_at)
                              : '待公开 · ' + t.status}{' '}
                          · 商品 {t.product || '未关联'}{' '}
                          {t.metrics.map((o) => (
                            <span key={o.item_id + o.hours}>
                              {' '}
                              · {o.hours}h {metrics(o)}
                            </span>
                          ))}
                        </p>
                      ))}
                    </details>
                  ))}
                  <h4>候选作品 24 小时定点对照</h4>
                  <div className="pc-scroll">
                    <table className="tbl">
                      <thead>
                        <tr>
                          <th>批次</th>
                          <th>组别</th>
                          <th>取得观测 / 入组</th>
                          <th>双榜重合</th>
                          <th>新增播放中位数</th>
                        </tr>
                      </thead>
                      <tbody>
                        {r.experiments.map((x) => (
                          <tr key={x.batch + x.arm}>
                            <td>
                              <Link to={'/trending?market=' + x.market + '&batch=' + x.batch}>
                                {x.market} · {x.keyword || '地区热门'}
                              </Link>
                            </td>
                            <td>
                              {
                                (
                                  { score: '潜力前十', views: '播放前十', sample: '随机对照' } as Record<
                                    string,
                                    string
                                  >
                                )[x.arm]
                              }
                            </td>
                            <td>
                              {x.complete} / {x.total}
                              {x.cancelled > 0 && <small className="muted">（已取消 {x.cancelled}）</small>}
                            </td>
                            <td>{x.overlap}</td>
                            <td>{count(x.median_growth)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {!r.experiments.length && <p className="muted">暂无已入组选题。</p>}
                  </div>
                  <h4>自有公开作品观测</h4>
                  {r.outcomes.length ? (
                    r.outcomes.map((o) => (
                      <p key={o.item_id + o.hours}>
                        {o.caption || o.item_id} · {o.reference ? '采用潜力选题' : '常规选题'} · {o.hours}h ·
                        实测 {date(o.observed_at)} · {metrics(o)}
                      </p>
                    ))
                  ) : (
                    <p className="muted">公开作品到达 24 或 72 小时后显示平台可返回的指标。</p>
                  )}
                  <h4>运营周复盘</h4>
                  <form
                    className="pc-controls"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      setSaving(true);
                      try {
                        await send('/report', 'POST', note);
                        setRev((x) => x + 1);
                        setNotice('复盘已记录');
                      } catch (err) {
                        setNotice(message(err));
                      } finally {
                        setSaving(false);
                      }
                    }}
                  >
                    <div className="pc-line">
                      <label>
                        找题用时（分钟）
                        <input
                          className="input"
                          type="number"
                          min="1"
                          required
                          value={note.minutes || ''}
                          onChange={(e) => setNote({ ...note, minutes: +e.target.value })}
                        />
                      </label>
                      <label>
                        可执行选题数
                        <input
                          className="input"
                          type="number"
                          min="0"
                          required
                          value={note.viable}
                          onChange={(e) => setNote({ ...note, viable: +e.target.value })}
                        />
                      </label>
                      <label>
                        流量口径
                        <select
                          className="input"
                          value={note.distribution}
                          onChange={(e) => setNote({ ...note, distribution: e.target.value })}
                        >
                          {['自然流量', '含推广', '来源未知'].map((l) => (
                            <option key={l}>{l}</option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <label>
                      下周保留、调整或停止什么
                      <textarea
                        required
                        className="input"
                        value={note.decision}
                        onChange={(e) => setNote({ ...note, decision: e.target.value })}
                      />
                    </label>
                    <button className="btn" disabled={saving}>
                      保存复盘
                    </button>
                    <span role="status">{notice}</span>
                  </form>
                  {r.notes.map((n, i) => (
                    <p key={i}>
                      {date(n.at)} · {n.note.distribution} ·{' '}
                      {n.note.minutes > 0 ? ((60 * n.note.viable) / n.note.minutes).toFixed(1) : '—'}{' '}
                      个可执行选题 / 小时 · {n.note.decision}
                    </p>
                  ))}
                </>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
