import { ReferencePreview } from './StudioMedia';
import { shopVideoReference, type StudioReference } from './studioReference';
import { shortVideoTime } from './videoTime';
import { MaterialIcon } from './StudioMaterialTile';
import { useEffect, useState } from 'react';
import { request } from './api';
import type { ContentPost, Shop } from './api';
import { useRemote } from './BusinessAccounts';
import { BusinessContent } from './BusinessContent';
import { ErrorBox, Loading } from './components';
import { csvText, dateRangeError, localDate } from './validation';
import { collectShopVideos, displayMetric, displayRate, metricLabels, metricSeries } from './shopVideoMetrics';
import type { DailyMetric, ShopVideo, VideoOverview, VideoPage } from './shopVideoMetrics';
import './shopVideoPerformance.css';

type Range = '7' | '30' | 'custom';
const metrics = Object.keys(metricLabels) as DailyMetric[];
function daysAgo(n: number) {
  return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
}
function downloadCsv(filename: string, rows: Record<string, unknown>[]) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csvText(rows)], {type: 'text/csv;charset=utf-8'}));
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function LoadError({message, retry}: {message: string; retry: () => void}) {
  return <div className="sv-error"><ErrorBox message={message}/><button className="btn small" onClick={retry}>重试</button></div>;
}

function Overview({query, start, end}: {query: string; start: string; end: string}) {
  const [revision, setRevision] = useState(0);
  const report = useRemote<VideoOverview>('/api/analytics/shop-video-overview?' + query, revision);
  const [metric, setMetric] = useState<DailyMetric>('shoppable_video_attributed_gmv');
  const [activeDate, setActiveDate] = useState('');
  if (report.error) return <section className="card sv-overview"><h3>店铺视频概览</h3><LoadError message={report.error} retry={() => setRevision(v => v + 1)}/></section>;
  if (!report.data) return <section className="card sv-overview" aria-label="店铺视频概览"><Loading/></section>;
  const latest = report.data.latest_available_date;
  const days = (report.data.performance?.intervals || []).filter(d => d.start_date >= start && d.start_date <= end && (!latest || d.start_date <= latest))
    .sort((a,b) => a.start_date.localeCompare(b.start_date));
  const {currency, values} = metricSeries(days, metric);
  const peak = Math.max(0, ...values.map(n => n ?? 0));
  const labelWidth=currency?Math.max(32,...values.map(n=>n?displayMetric(n,currency).replace(currency,'').trim().length*7+10:0)):18;
  const index = days.findIndex(d => d.start_date === activeDate);
  const point = index < 0 ? days.length - 1 : index;
  return <section className="card sv-overview">
    <header className="sv-heading"><h3>店铺视频概览</h3>{latest && <small>平台数据截至 <time>{latest}</time></small>}</header>
    {!days.length ? <p className="sv-empty">所选日期暂无带货视频指标，可切换店铺或调整日期。</p> : <>
      <div className="sv-metrics" role="group" aria-label="选择每日趋势指标">{metrics.map(key => {
        const series = metricSeries(days, key);
        return <button key={key} type="button" aria-pressed={metric === key} onClick={() => setMetric(key)}>
          <span>{metricLabels[key]}</span><strong>{displayMetric(series.total, series.currency)}</strong>
        </button>;
      })}</div>
      <div className="sv-trend">
        <div className="sv-heading"><h4>每日{metricLabels[metric]}{currency && <small>（{currency}）</small>}</h4>
          <span className="sv-readout">{days[point].start_date} <b>{displayMetric(values[point], currency)}</b></span></div>
        <div className="sv-chart-scroll"><div className="sv-plot" style={{minWidth:days.length*labelWidth}} role="group" aria-label={'每日' + metricLabels[metric]}>
          {days.map((day,i) => <button type="button" key={day.start_date} className={point === i ? 'selected' : ''}
            aria-label={day.start_date + '，' + metricLabels[metric] + ' ' + displayMetric(values[i], currency)}
            onMouseEnter={() => setActiveDate(day.start_date)} onFocus={() => setActiveDate(day.start_date)} onClick={() => setActiveDate(day.start_date)}>
            {values[i] !== null && <i style={{height: (peak ? Math.max(0, values[i]!) / peak * 100 : 0) + '%'}}>{currency && values[i] !== 0 && <b className="sv-bar-value">{values[i]!.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})}</b>}</i>}
          </button>)}
        </div>
        <div className="sv-axis" style={{minWidth:days.length*labelWidth}}><span>{days[0].start_date}</span>{days.length > 1 && <span>{days[days.length-1].start_date}</span>}</div></div>
      </div>
    </>}
  </section>;
}

function VideoDetails({video, preview}: {video: ShopVideo; preview:()=>void}) {
  const creator = video.creator?.user_name || video.username || video.creator?.nick_name;
  return <div className="sv-work">
    <button type="button" className="sv-watch" aria-haspopup="dialog" aria-label={'手机预览 · ' + (video.title || video.id)} onClick={preview}>
      <span className="sv-play"><MaterialIcon name="play"/></span><strong title={video.title}>{video.title || '未命名视频'}</strong>
    </button>
    <small>{[creator && '@' + creator.replace(/^@/, ''), video.video_post_time && shortVideoTime(video.video_post_time)?.label].filter(Boolean).join(' · ')}</small>
    <details className="sv-video"><summary>数据详情</summary>
    <div className="sv-expanded"><p>{video.title || video.id}</p>
      {video.products?.length ? <p><b>关联商品</b> {video.products.map(p => p.name || p.id).join('、')}</p> : null}
      <p>点赞 {displayMetric(video.likes)} · 评论 {displayMetric(video.comments)} · 分享 {displayMetric(video.shares)}</p>
      <p>商品点击率 {displayRate(video.click_through_rate)} · 完播率 {displayRate(video.video_finish_rate)}</p>
    </div>
  </details></div>;
}

function VideoList({query, shopId, filename}: {query: string; shopId:string; filename: string}) {
  const [page, setPage] = useState(1);
  const [report, setReport] = useState<{rows?:ShopVideo[];error?:string;scanned:number}>({scanned:0});
  const [preview, setPreview] = useState<StudioReference | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setPage(1);
    setReport({scanned:0});
    collectShopVideos(async token => {
      const cursor = token ? '&page_token=' + encodeURIComponent(token) : '';
      return request<VideoPage>('/api/analytics/shop-videos?posted_in_range=true&'+query+cursor,{signal:controller.signal});
    }, count => { if (!controller.signal.aborted) setReport({scanned:count}); })
      .then(rows => {if (!controller.signal.aborted) setReport({rows,scanned:rows.length});})
      .catch(error => {if (!controller.signal.aborted) setReport({scanned:0,error:error.message || '视频读取失败'});});
    return () => controller.abort();
  },[query,revision]);
  const pageSize=20, all=report.rows || [], pages=Math.ceil(all.length/pageSize);
  const videos=all.slice((page-1)*pageSize,page*pageSize);
  return <section className="card sv-list">
    <header className="sv-heading"><div><h3>视频明细</h3><small>按发布时间倒序{report.rows && ' · 共 '+all.length+' 条'}</small></div>
      <button className="btn small" disabled={!videos.length} onClick={() => downloadCsv(filename + '-第' + page + '页.csv', videos.map(v => ({...v})))}>导出本页 CSV</button></header>
    {report.error ? <LoadError message={report.error} retry={() => setRevision(n => n + 1)}/> : !report.rows ? <p role="status" className="sv-empty">{report.scanned ? '正在整理视频明细，已找到 '+report.scanned+' 条…' : '正在读取视频明细…'}</p> :
      !videos.length ? <p className="sv-empty">所选日期内没有发布的带货视频。</p> :
      <div className="sv-table-scroll"><table className="sv-table">
        <thead><tr>{['视频 / 达人','归因成交额','观看次数','商品点击','SKU 订单','售出件数'].map(t => <th key={t} scope="col">{t}</th>)}</tr></thead>
        <tbody>{videos.map(v => <tr key={v.id}><td><VideoDetails video={v} preview={() => setPreview(shopVideoReference(v, shopId))}/></td>
          <td>{displayMetric(v.attributed_gmv?.amount, v.attributed_gmv?.currency)}</td>
          <td>{displayMetric(v.views)}</td><td>{displayMetric(v.product_clicks)}</td><td>{displayMetric(v.sku_orders)}</td><td>{displayMetric(v.items_sold)}</td>
        </tr>)}</tbody>
      </table></div>}
    {preview && <ReferencePreview key={preview.url} item={preview} onClose={()=>setPreview(null)}/>}
    {pages > 1 && <footer className="sv-pagination"><span>第 {page} / {pages} 页</span>
      <button className="btn small" disabled={page === 1} onClick={() => setPage(page-1)}>上一页</button>
      <button className="btn small" disabled={page === pages} onClick={() => setPage(page+1)}>下一页</button></footer>}
  </section>;
}

export function ShopVideoPerformance({posts}: {posts: ContentPost[]}) {
  const [traffic, setTraffic] = useState(false);
  const [shopRevision, setShopRevision] = useState(0);
  const registry = useRemote<Shop[]>(traffic ? '' : '/api/shops', shopRevision);
  const shops = registry.data || [];
  const [selected, setSelected] = useState('');
  const [range, setRange] = useState<Range>('7');
  const [custom, setCustom] = useState({start: daysAgo(7), end: daysAgo(1)});
  const [revision, setRevision] = useState(0);
  const shop = shops.find(s => s.id === selected) || shops.find(s => s.status === 'authorized') || shops[0];
  const start = range === 'custom' ? custom.start : daysAgo(Number(range));
  const end = range === 'custom' ? custom.end : daysAgo(1);
  const invalid = dateRangeError(start, end) || (end > daysAgo(1) ? '结束日期最晚可选 ' + daysAgo(1) + '。' : '');
  const query = new URLSearchParams({shop_id: shop?.id || '', start_date:start, end_date:end}).toString();
  const rangePosts = posts.filter(p => {const day = localDate(new Date(p.created_at)); return day >= start && day <= end;});
  const counts = (statuses: string[]) => rangePosts.filter(p => statuses.includes(p.status)).length;
  return <div className="sv-page">
    <div className="seg-ctrl sv-flow"><button className={!traffic ? 'active' : ''} onClick={() => setTraffic(false)}>带货视频</button>
      <button className={traffic ? 'active' : ''} onClick={() => setTraffic(true)}>流量内容</button></div>
    {traffic ? <BusinessContent mode="perf"/> : <>
      <div className="sv-filters"><label>店铺<select className="input" aria-label="表现店铺" value={shop?.id || ''} onChange={e => setSelected(e.target.value)}>
        {!shops.length && <option value="">{registry.data ? '暂无店铺' : '选择店铺'}</option>}{shops.map(s => <option key={s.id} value={s.id}>{s.shop_name}</option>)}</select></label>
        <div className="seg-ctrl">{(['7','30','custom'] as const).map(r => <button key={r} className={range === r ? 'active' : ''} onClick={() => {
          if (r === 'custom' && range !== r) setCustom({start,end}); setRange(r);
        }}>{r === 'custom' ? '自定义' : '近 ' + r + ' 天'}</button>)}</div>
        {range === 'custom' ? <div className="sv-dates">
          <input type="date" className="input" aria-label="开始日期" max={daysAgo(1)} value={start} onChange={e => setCustom({...custom,start:e.target.value})}/>
          <span>至</span><input type="date" className="input" aria-label="结束日期" max={daysAgo(1)} value={end} onChange={e => setCustom({...custom,end:e.target.value})}/>
        </div> : <small>{start} 至 {end}</small>}
        <button className="btn small sv-refresh" disabled={!shop || !!invalid} onClick={() => setRevision(n => n + 1)}>刷新</button>
      </div>
      {registry.error ? <LoadError message={registry.error} retry={() => setShopRevision(n => n + 1)}/> : !registry.data ? <Loading/> : !shop ? <div className="card sv-empty">暂无可查看的店铺，请先连接店铺。</div> : invalid ? <ErrorBox message={invalid}/> :
        <div className="sv-reports" key={query + '#' + revision}><Overview query={query} start={start} end={end}/>
          <VideoList query={query} shopId={shop.id} filename={shop.shop_name + '-带货视频-' + start + '-' + end}/></div>}
      {!invalid && <div className="sv-tasks"><div><b>ERP 发布任务</b><small>全部店铺 · 所选日期</small></div>
        <span>共 <b>{rangePosts.length}</b> 条</span><span>成功 <b>{counts(['success'])}</b></span>
        <span>进行中 <b>{counts(['posting','processing'])}</b></span><span>失败 <b>{counts(['failed'])}</b></span>
        <button className="btn small" disabled={!rangePosts.length} onClick={() => downloadCsv('发布任务-' + start + '-' + end + '.csv',
          rangePosts.map(p => ({类型:p.kind, 标题:p.caption, 商品ID:p.product_id_external, 状态:p.status, 创建时间:p.created_at})))}>导出任务</button>
      </div>}
    </>}
  </div>;
}
