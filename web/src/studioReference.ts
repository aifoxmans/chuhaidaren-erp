import { rankingSourceUrl } from './ranking';
import type { ShopVideo } from './shopVideoMetrics';
import { isHttpUrl } from './validation';
import { api, request, studioVideo } from './api';

export interface StudioReference {
  boardId?: string;
  url: string;
  title: string;
  image: string;
  embedded: boolean;
  videoId?: string;
  author?: string;
  shopId?: string;
  shareUrl?: string;
  sourceLink?: string;
  prompt?: string;
  productIds?: string[];
  alternatives?: string[];
  productImage?: boolean;
}

export function isTikTokPage(value: string) {
  if (!isHttpUrl(value)) return false;
  const url = new URL(value);
  return /(^|\.)tiktok\.com$/i.test(url.hostname) &&
    (/^\/(?:@|player\/|embed\/|t\/|share\/)/i.test(url.pathname) || /^(vm|vt)\./i.test(url.hostname));
}

export function referenceSource(candidate: unknown, player = '') {
  const url = typeof candidate === 'string' && isHttpUrl(candidate) ? candidate : '';
  if (url && !isTikTokPage(url)) return {url, embedded:false};
  const videoId = (player || url).match(/\/(?:video|v1|v2|embed)\/(\d{15,25})(?:[/?#]|$)/)?.[1];
  return {url:videoId ? 'https://www.tiktok.com/player/v1/'+videoId+'?autoplay=0' : player || url, embedded:true, videoId};
}

export function playbackPage(ref:StudioReference) {
  if(ref.videoId)return 'https://www.tiktok.com/player/v1/'+ref.videoId;
  if(!isTikTokPage(ref.url))return '';
  const page=new URL(ref.url);
  page.search='';page.hash='';
  return page.href;
}

export function remixPrefix(videoNumber:number, instructions='', page='', traffic=false) {
  const direction=traffic ? (videoNumber?'参考 @视频'+videoNumber+' 的开场、叙事节奏和镜头语言，围绕当前主题重新设计画面与旁白。':'围绕当前主题设计开场、叙事节奏和镜头语言，重新编排画面与旁白。') : videoNumber
    ? '参考 @视频'+videoNumber+' 的开场、镜头节奏和卖点展示顺序，用当前商品重新设计画面与旁白。'
    : '围绕当前商品设计开场、镜头节奏和卖点展示顺序，重新编排画面与旁白。';
  return [direction,instructions,page && '参考视频播放地址：'+page].filter(Boolean).join('\n');
}

export function shopVideoReference(v: ShopVideo, shopId: string): StudioReference {
  const author = v.creator?.user_name || v.username || '';
  const handle = author.replace(/^@/, '');
  return {...referenceSource('', rankingSourceUrl({video_id:v.id}, 'videos')), shopId,
    title:v.title || '未命名视频', image:'', author:author ? '@' + handle : undefined,
    shareUrl:/^[A-Za-z0-9_.]{1,24}$/.test(handle) ? 'https://www.tiktok.com/@' + handle + '/video/' + v.id : undefined};
}

export function shopVideoMedia(shop: string, ids: string[], signal: AbortSignal) {
  const params = new URLSearchParams({shop_id: shop, video_ids: ids.join(',')});
  return request<Record<string,{play_url?:string|null;thumbnail_url?:string|null;preview_url?:string|null;poster_url?:string|null}>>('/api/analytics/shop-video-media?' + params, {signal});
}

export async function extractedOriginal(ref:StudioReference,signal:AbortSignal):Promise<string|undefined> {
  const page=playbackPage(ref);
  if(!page)return;
  const result=await request<{url:string|null}>('/api/references/resolve-video',{method:'POST',signal,body:JSON.stringify({url:page})});
  if(result.url===null)throw Error('当前租户尚未配置原片提取账号，可在「平台配置 → 参考视频原片提取」中设置。');
  if(isHttpUrl(result.url) && !isTikTokPage(result.url))return result.url;
  throw Error('解析服务没有返回视频文件直链。');
}

export async function findShopOriginal(videoId:string,signal:AbortSignal,shopId?:string,preview=false):Promise<File|string|undefined> {
  if (shopId) {
    const media = await shopVideoMedia(shopId,[videoId],signal).catch(() => undefined);
    if (signal.aborted) return;
    const item = media?.[videoId];
    if (preview && item?.preview_url?.startsWith('/api/analytics/shop-video-file/')) return item.preview_url;
    const url = item?.play_url;
    if (url && isHttpUrl(url) && !isTikTokPage(url)) return url;
  }
  const rows=await api.contentPosts({kind:'video',tiktok_video_id:videoId});
  if (signal.aborted) return;
  const matches=rows.filter(post=>post.tiktok_video_id===videoId);
  const direct=matches.map(post=>post.payload?.source_url).find(url=>url && isHttpUrl(url) && !isTikTokPage(url));
  if (direct) return direct;
  const local=matches.find(post=>post.payload?.studio || post.payload?.stored_media);
  if (!local) {
    const {url}=await request<{url:string|null}>(`/api/business/originals/${encodeURIComponent(videoId)}`,{signal});
    if (url && isHttpUrl(url) && !isTikTokPage(url)) return url;
    return;
  }
  const blob=await studioVideo(local.id,false,signal);
  const extensions:Record<string,string>={'video/mp4':'mp4','video/webm':'webm','video/quicktime':'mov'};
  if (!blob.size || !extensions[blob.type] || signal.aborted) return;
  return new File([blob],'reference.'+extensions[blob.type],{type:blob.type});
}
