import { request } from './api';

export const root = '/api/trends';
export interface Filter {
  market: string;
  keyword: string;
  provider?: string;
  author?: string;
  days: number;
  min_views: number;
  min_duration: number;
  max_duration: number;
  commerce: string;
  sort: string;
  batch?: string | null;
}
export const initial: Filter = {
  market: 'US',
  keyword: '',
  days: 7,
  min_views: 0,
  min_duration: 0,
  max_duration: 0,
  commerce: 'default',
  sort: 'score',
};
export function query(f: Filter) {
  const result = new URLSearchParams(
    Object.entries(f)
      .filter(([, v]) => v != null && v !== '')
      .map(([k, v]) => [k, String(v)]),
  );
  result.sort();
  return result.toString();
}
export interface Work {
  templated?:boolean;
  sound?:string; matched_terms?:string[];
  video_id: string;
  title: string;
  author: string;
  market: string;
  region?: string;
  cover?: string;
  poster_url?:string;
  s3_cover_url?: string;
  provider: string;
  posted_at?: string;
  observed_at: string;
  previous_at?:string;
  duration?: number;
  score?: number;
  coverage: number;
  version: number;
  age_n: number;
  decision?: string;
  commerce: string;
  views?: number;
  likes?: number;
  shares?: number;
  comments?: number;
  collects?: number;
  velocity?: number;
  share_rate?: number;
  save_rate?: number;
  comment_rate?: number;
  author_multiple?: number;
}
export interface Adoption {
  id: string;
  item: Work;
  reason?: string;
}
export interface Batch {
  id: string;
  status: string;
  market: string;
  keyword: string;
  trigger_name: string;
  note: string;
  received: number;
  inserted: number;
  cache_hits: number;
  started_at: string;
  calls: number;
  cost: number;
  providers?: string;
}
export const send = <T>(path: string, method: string, value: unknown) =>
  request<T>(root + path, { method, body: JSON.stringify(value) });
export const workUrl = (w: Work) =>
  'https://www.tiktok.com/' +
  (w.author ? '@' + encodeURIComponent(w.author) + '/video/' : 'player/v1/') +
  w.video_id;
export const count = (n: number | null | undefined) =>
  n == null ? '—' : Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
export const percent = (n: number | null | undefined) => (n == null ? '—' : (n * 100).toFixed(1) + '%');
export const date = (s?: string | null) =>
  s
    ? new Date(s).toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—';
export const money = (n?: number) => (n == null ? '—' : '$' + (n / 1e6).toFixed(4));
export const providers: Record<string, string> = { shortvid: 'ShortVidAPI', tikhub: 'TikHub' };
export const actions: Record<string, string> = {
  save: '已存入模板库',
  adopt: '已采用',
  skip: '已跳过',
  clear: '已取消',
};
export const commercial: Record<string, string> = {
  unknown: '商业属性未知',
  ad: '明确广告',
  commercial: '含商业标记',
  unmarked: '无广告标记',
};
