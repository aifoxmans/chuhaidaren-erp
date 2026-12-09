type MetricValue = number | string | null;
export interface VideoMoney { amount?: MetricValue; currency?: string }
export interface VideoDay {
  start_date: string;
  shoppable_video_attributed_gmv?: VideoMoney;
  video_views?: MetricValue;
  product_clicks?: MetricValue;
  product_impressions?: MetricValue;
}
export interface VideoOverview { latest_available_date?: string; performance?: { intervals?: VideoDay[] } }
export interface ShopVideo {
  id: string; title?: string; username?: string; video_post_time?: string | number;
  creator?: { user_name?: string; nick_name?: string };
  products?: { id?: string; name?: string }[];
  views?: MetricValue; likes?: MetricValue; shares?: MetricValue; comments?: MetricValue;
  product_clicks?: MetricValue; items_sold?: MetricValue; sku_orders?: MetricValue;
  click_through_rate?: MetricValue; video_finish_rate?: MetricValue;
  attributed_gmv?: VideoMoney;
}
export interface VideoPage { videos?: ShopVideo[]; next_page_token?: string; total_count?: number; latest_available_date?: string }

export const metricLabels = {
  shoppable_video_attributed_gmv: '视频归因成交额',
  video_views: '观看次数',
  product_clicks: '商品点击次数',
  product_impressions: '商品曝光次数',
};
export type DailyMetric = keyof typeof metricLabels;

export function numeric(value: MetricValue | undefined): number | null {
  if (value == null || (typeof value === 'string' && !value.trim())) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function displayMetric(value: MetricValue | undefined, currency?: string): string {
  const n = numeric(value);
  if (n == null) return '—';
  return currency ? currency + ' ' + n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : n.toLocaleString('zh-CN');
}
export function displayRate(value: MetricValue | undefined) {
  const n = numeric(value);
  return n == null ? '—' : n.toLocaleString('zh-CN', {style: 'percent', maximumFractionDigits: 2});
}

export function metricSeries(days: VideoDay[], metric: DailyMetric) {
  const money = metric === 'shoppable_video_attributed_gmv';
  const units = new Set(days.map(d => d.shoppable_video_attributed_gmv?.currency).filter(Boolean));
  const currency = money && units.size === 1 ? [...units][0] : undefined;
  const values = days.map(day => money
    ? currency && day.shoppable_video_attributed_gmv?.currency === currency ? numeric(day.shoppable_video_attributed_gmv.amount) : null
    : numeric(day[metric]));
  const total = values.length && values.every((n): n is number => n !== null)
    ? values.reduce((sum, n) => sum + n, 0) : null;
  return {currency, values, total};
}

/** The provider ranks by performance. A page can contain no recent publications. */
export async function collectShopVideos(load:(token:string)=>Promise<VideoPage>, progress:(count:number)=>void) {
  const videos=new Map<string,ShopVideo>(), visited=new Set<string>();
  let token='';
  do {
    if(visited.has(token)) throw Error('平台重复返回同一页，请刷新后重试。');
    visited.add(token);
    const page=await load(token);
    for(const video of page.videos || []) if(video.id && !videos.has(video.id)) videos.set(video.id,video);
    progress(videos.size);
    token=page.next_page_token || '';
  } while(token);
  const stamp=(v:ShopVideo) => {
    const raw=String(v.video_post_time ?? '');
    return /^\d+$/.test(raw) ? Number(raw)*(raw.length<=10?1000:1) : Date.parse(raw.replace(' ','T')) || 0;
  };
  return [...videos.values()].sort((a,b)=>stamp(b)-stamp(a) || b.id.localeCompare(a.id));
}
