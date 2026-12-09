import { useEffect, useState } from 'react';
import { imgSrc } from './api';
import { ErrorBox, Loading, SafeImg } from './components';
import { useRemote } from './BusinessAccounts';
import { ReferencePreview } from './StudioMedia';
import { MaterialIcon } from './StudioMaterialTile';
import { referenceSource, shopVideoMedia, shopVideoReference, type StudioReference } from './studioReference';
import { rankingSourceUrl } from './ranking';
import type { ShopVideo } from './shopVideoMetrics';
import './studio.css';

export type ReferenceKind = 'shop'|'affiliate'|'organic'|'hashtags'|'music'|'gmv'|'ads';
export const referenceTabs: {kind:ReferenceKind; label:string; endpoint:string; description:string}[] = [
  {kind:'shop',label:'店铺参考视频',endpoint:'/analytics/202605/shop_videos/performance',description:'TikTok Shop 视频表现接口返回本店近 30 天的带货视频。选择商品可按平台商品 ID 精确筛选。'},
  {kind:'affiliate',label:'开放合作',endpoint:'/affiliate_seller/202508/open_collaborations/creator_content_details',description:'TikTok Shop 开放合作接口按商品返回推广达人、视频数和直播数。可打开达人主页查看公开作品。'},
  {kind:'organic',label:'账号作品',endpoint:'/business/video/list/',description:'TikTok Business 作品接口展示所选授权账号公开作品中的视频。观看、赞和评论按账号授予的权限展示。'},
  {kind:'hashtags',label:'热门话题',endpoint:'/discovery/trending_list/ → /discovery/video_list/',description:'TikTok Discovery 通过广告主授权查询地区热门话题，再按话题读取由观看和互动表现综合排名的参考视频。'},
  {kind:'music',label:'热门音乐',endpoint:'/discovery/cml/trending_list/ → /discovery/cml/video_list/',description:'TikTok Discovery 通过运营账号授权查询地区热门商用音乐，再读取使用所选曲目的热门视频。'},
  {kind:'gmv',label:'GMV Max 素材',endpoint:'/gmv_max/video/get/',description:'TikTok Marketing 返回广告主在所选店铺可用于商品 GMV Max 的帖子，可按授权码或推广身份查看。'},
  {kind:'ads',label:'热门广告',endpoint:'/v2.0/symphony/trend/top_ad/get/',description:'TikTok One 的 Symphony 热门广告接口按观看量展示优秀广告创意，并返回平台披露的点击率和互动率。'},
];

export interface ReferenceClip {video_id?:string; share_url?:string; embed_url?:string}
interface CreatorStats {creator_profile?:{creator_open_id?:string; username?:string; nickname?:string; avatar?:{url?:string}; follower_count?:number};video_count?:number;live_count?:number;promotion_status?:string}
interface OrganicVideo {item_id:string;media_type?:string;caption?:string;thumbnail_url?:string;share_url?:string;video_views?:number;likes?:number;comments?:number}
interface Ad {top_ad_id:string;name?:string;brand?:string;region?:string;video?:string;thumbnail_url?:string;metrics?:{ctr?:number;vtr?:number;engagement_rate?:number;video_views?:number}}
interface PromotionVideo {item_id:string;text?:string;identity_info?:{display_name?:string};video_info?:{preview_url?:string;video_cover_url?:string;duration?:number}}
interface ResultPage {videos?:(ShopVideo|OrganicVideo)[];creator_content_details?:CreatorStats[];next_page_token?:string;cursor?:number|string;has_more?:boolean;
  list?:(Ad|{top_video_list?:ReferenceClip[]})[];top_video_list?:ReferenceClip[];item_list?:PromotionVideo[];page_info?:{page:number;total_page:number}}
interface Metric {label:string;value:string}
interface Card {key:string;title:string;image:string;sub?:string;metrics:Metric[];preview?:StudioReference;link?:string}
function metric(label:string, value:number|string|null|undefined,percent=false):Metric[] {
  if(value==null || value==='' || !Number.isFinite(Number(value))) return [];
  const amount=Number(value);
  return [{label,value:percent?new Intl.NumberFormat('zh-CN',{style:'percent',maximumFractionDigits:2}).format(amount):amount.toLocaleString('zh-CN')}];
}
function clip(id:string,title:string,image='',author='',direct='',share=''):StudioReference {
  const player=rankingSourceUrl({video_id:id},'videos');
  const source=referenceSource(direct || share,player);
  return {...source,videoId:source.videoId || (/^\d{15,25}$/.test(id)?id:undefined),sourceLink:direct.startsWith('https://')?direct:undefined,title,image,author,shareUrl:share.startsWith('https://')?share:undefined};
}
function videoCard(key:string,v:StudioReference,metrics:Metric[]):Card {
  return {key,title:v.title,image:v.image,sub:v.author,metrics,preview:v.url?v:undefined};
}
function cardsFor(kind:ReferenceKind,p:ResultPage,shop:string,topic:string):Card[]{
  switch(kind){
    case 'shop':return (p.videos as ShopVideo[] || []).map(v=>videoCard(v.id,shopVideoReference(v,shop),[...metric('观看',v.views),...metric('商品点击',v.product_clicks),...metric('销量',v.items_sold)]));
    case 'organic':return (p.videos as OrganicVideo[] || []).filter(v=>!v.media_type || v.media_type==='VIDEO').map(v=>videoCard(v.item_id,clip(v.item_id,v.caption || '作品 '+v.item_id,v.thumbnail_url,'','',v.share_url),[...metric('观看',v.video_views),...metric('赞',v.likes),...metric('评论',v.comments)]));
    case 'affiliate':return (p.creator_content_details || []).map(v=>{
      const c=v.creator_profile || {}, name=c.username?.replace(/^@/,'');
      return {key:c.creator_open_id || name || c.nickname || '',title:c.nickname || name || '推广达人',image:c.avatar?.url || '',sub:name?'@'+name:undefined,
        metrics:[...metric('带货视频',v.video_count),...metric('直播',v.live_count),...metric('粉丝',c.follower_count)],
        link:name && /^[\w.]{1,24}$/.test(name)?'https://www.tiktok.com/@'+name:undefined};
    });
    case 'hashtags':case 'music':{
      const clips=p.top_video_list || (p.list as {top_video_list?:ReferenceClip[]}[] || []).flatMap(v=>v.top_video_list || []);
      return clips.map((v,i)=>videoCard(v.video_id || v.share_url || String(i),clip(v.video_id || '',topic+' · 视频 '+(i+1),'',v.video_id,'',v.share_url || v.embed_url),[]));
    }
    case 'gmv':return (p.item_list || []).map(v=>videoCard(v.item_id,clip(v.item_id,v.text || '带货视频 '+v.item_id,v.video_info?.video_cover_url,v.identity_info?.display_name,v.video_info?.preview_url),metric('时长（秒）',v.video_info?.duration)));
    case 'ads':return (p.list as Ad[] || []).map(v=>videoCard(v.top_ad_id,clip('',v.name || '广告 '+v.top_ad_id,v.thumbnail_url,[v.brand,v.region].filter(Boolean).join(' · '),v.video),[...metric('观看',v.metrics?.video_views),...metric('点击率',v.metrics?.ctr,true),...metric('观看率',v.metrics?.vtr,true),...metric('互动率',v.metrics?.engagement_rate,true)]));
  }
}
function ShopCovers({shop,ids,onChange}:{shop:string;ids:string;onChange:(covers:Record<string,string>)=>void}){
  useEffect(()=>{
    const controller=new AbortController();
    if(ids) void shopVideoMedia(shop,ids.split(','),controller.signal).then(media=>{
      if(!controller.signal.aborted)onChange(Object.fromEntries(Object.entries(media).map(([id,row])=>[id,row.poster_url || row.thumbnail_url || ''])));
    }).catch(()=>{});
    return ()=>controller.abort();
  },[shop,ids,onChange]);
  return null;
}
export function ReferenceResults({kind,path,shop='',topic='',revision=0}:{kind:ReferenceKind;path:string;shop?:string;topic?:string;revision?:number}) {
  const [history,setHistory]=useState<string[]>(['']),[preview,setPreview]=useState<StudioReference>();
  const [covers,setCovers]=useState<Record<string,string>>({});
  const cursor=history[history.length-1];
  const key=kind==='ads'||kind==='gmv'?'page':kind==='organic'?'cursor':'page_token';
  const url=path+(cursor?(path.includes('?')?'&':'?')+new URLSearchParams({[key]:cursor}):'');
  const result=useRemote<ResultPage>(url,revision);
  const page=result.data, cards=page?cardsFor(kind,page,shop,topic):[];
  const next=page?.next_page_token || (page?.has_more && page.cursor!=null?String(page.cursor):'') ||
    (page?.page_info && page.page_info.page<page.page_info.total_page?String(page.page_info.page+1):'');
  return <><ErrorBox message={result.error || ''}/>
    {!page && !result.error && <Loading/>}
    {page && (cards.length ? <div className="ref-grid">{cards.map(c=>{
      const cover=c.image || covers[c.key];
      const content=<><span className={'ref-visual'+(kind==='affiliate'?' portrait':'')}>{cover?<SafeImg src={imgSrc(cover)} alt=""/>:<MaterialIcon name={kind==='affiliate'?'gallery':'film'}/>}
        {c.preview && <span className="ref-play"><MaterialIcon name="play"/></span>}</span>
        <span className="ref-copy"><strong title={c.title}>{c.title}</strong>{c.sub && <small>{c.sub}</small>}
          <span className="ref-metrics">{c.metrics.map(m=><span key={m.label}><b>{m.value}</b> {m.label}</span>)}</span>
          {c.link && <small>达人主页 ↗</small>}</span></>;
      return c.preview?<button className="ref-card" key={c.key} aria-label={'预览 '+c.title} onClick={()=>setPreview({...c.preview!,image:cover || ''})}>{content}</button>:
        c.link?<a className="ref-card" key={c.key} href={c.link} target="_blank" rel="noreferrer">{content}</a>:<article className="ref-card" key={c.key}>{content}</article>;
    })}</div>:<div className="biz-empty">{kind==='affiliate'?'该商品暂无开放合作达人。':next?'本页没有匹配的视频，可继续查看下一页。':'平台在当前条件下没有返回作品。'}</div>)}
    {kind==='shop' && <ShopCovers shop={shop} ids={cards.map(c=>c.key).join(',')} onChange={setCovers}/>}
    {(history.length>1 || next) && <nav aria-label="参考数据翻页" className="biz-pager"><button className="btn small" disabled={history.length<2} onClick={()=>setHistory(h=>h.slice(0,-1))}>上一页</button>
      <span>第 {history.length} 页</span><button className="btn small" disabled={!next || history.includes(next)} onClick={()=>setHistory(h=>[...h,next])}>下一页</button></nav>}
    {preview && <ReferencePreview item={preview} onClose={()=>setPreview(undefined)}/>}</>;
}
