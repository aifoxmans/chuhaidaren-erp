import { isHttpUrl } from './validation';
import { api, request, studioVideo } from './api';

export interface StudioReference {
  url: string;
  title: string;
  image: string;
  embedded: boolean;
  videoId?: string;
  author?: string;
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

export function remixPrefix(videoNumber:number, instructions='') {
  const direction=videoNumber
    ? '参考 @视频'+videoNumber+' 的开场、镜头节奏和卖点展示顺序，用当前商品重新设计画面与旁白。'
    : '围绕当前商品设计开场、镜头节奏和卖点展示顺序，重新编排画面与旁白。';
  return instructions ? direction+'\n'+instructions : direction;
}

export async function findShopOriginal(videoId:string,signal:AbortSignal):Promise<File|string|undefined> {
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
