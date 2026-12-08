import { useState } from 'react';
import type { ReactNode } from 'react';
import { getStoredUser, imgSrc, type Shop, type SiteProductsResult } from './api';
import { ErrorBox, Loading, SafeImg } from './components';
import { accountName, accountPath, useRemote, type Registry } from './BusinessAccounts';
import type { ReferenceConnection } from './ReferenceConnections';
import { ReferenceResults, type ReferenceKind } from './ReferenceResults';
import './referenceRankings.css';

const business='/api/references/business/';
const query=(values:Record<string,string>)=>new URLSearchParams(values).toString();
const daysAgo=(n:number)=>new Date(Date.now()-n*86400000).toISOString().slice(0,10);
interface Choice {value:string;label:string}
function Select({label,value,options,onChange}:{label:string;value:string;options:Choice[];onChange:(value:string)=>void}){
  return <label className="ref-select">{label}<select aria-label={label} className="input" value={value} onChange={e=>onChange(e.target.value)}>{options.map(o=><option value={o.value} key={o.value}>{o.label}</option>)}</select></label>;
}
function Status({error,ready,children}:{error?:string;ready:unknown;children:ReactNode}){
  if(error)return <ErrorBox message={error}/>;
  return ready?<>{children}</>:<Loading/>;
}
function ShopSource({kind,shop,revision}:{kind:'shop'|'affiliate';shop:string;revision:number}){
  const [queryText,setText]=useState(''),[search,setSearch]=useState(''),[catalogPage,setCatalogPage]=useState(1),[picked,setPicked]=useState('');
  const path='/api/products?'+query({shop_id:shop,tab:'live',page_size:'30',page:String(catalogPage),q:search});
  const products=useRemote<SiteProductsResult>(path,revision);
  const options=(products.data?.items || []).filter(v=>v.tiktok_product_id).map(v=>({value:v.tiktok_product_id!,label:v.title}));
  const product=picked || (kind==='affiliate' ? options[0]?.value : '') || '';
  const result=kind==='shop'?'/api/analytics/shop-videos?'+query({shop_id:shop,start_date:daysAgo(30),end_date:daysAgo(1),page_size:'16',...(product?{product_id:product}:{})}):
    '/api/references/collaborations?'+query({shop_id:shop,product_id:product});
  return <><div className="ref-controls">
    <form className="ref-search" onSubmit={e=>{e.preventDefault();setSearch(queryText.trim());setCatalogPage(1);setPicked('');}}>
      <label>查找在售商品<input className="input" value={queryText} onChange={e=>setText(e.target.value)} placeholder="输入商品名称"/></label><button className="btn small">搜索</button></form>
    <Select label="商品" value={product} onChange={setPicked} options={kind==='shop'?[{value:'',label:'全部商品'},...options]:options}/>
    {(catalogPage>1 || (products.data?.total || 0)>catalogPage*30) && <div className="biz-inline"><button className="btn small" disabled={catalogPage===1} onClick={()=>{setCatalogPage(n=>n-1);setPicked('');}}>上页商品</button>
      <button className="btn small" disabled={(products.data?.total || 0)<=catalogPage*30} onClick={()=>{setCatalogPage(n=>n+1);setPicked('');}}>下页商品</button></div>}</div>
    <ErrorBox message={products.error || ''}/>
    {kind==='shop' || product?<ReferenceResults key={result} kind={kind} path={result} shop={shop} revision={revision}/>:products.data?<div className="biz-empty">未找到有平台商品 ID 的在售商品。</div>:!products.error && <Loading/>}</>;
}

interface Topic {hashtag_id?:string;hashtag_name?:string; commercial_music_id?:string;commercial_music_name?:string;artist?:string;top_country_list?:string[];rank_position?:string|number;views?:number;posts?:number;preview_url?:string;thumbnail_url?:string;genres?:string[]}
const countries=['US','GB','ID','MY','PH','SG','TH','VN','MX','BR','DE','ES','FR','JP','CA','AU','KR'];
function Discovery({kind,base,revision}:{kind:'music'|'hashtags';base:string;revision:number}) {
  const [country,setCountry]=useState('US'),[period,setPeriod]=useState('7DAY'),[selected,setSelected]=useState(''),[videoCountry,setVideoCountry]=useState('');
  const path=base+'&'+query({country,period});
  const topics=useRemote<{list:Topic[]}>(path,revision);
  const choices=(topics.data?.list || []).map(t=>({value:t.commercial_music_id || t.hashtag_id || '',label:(t.rank_position?t.rank_position+' · ':'')+(t.commercial_music_name || '#'+t.hashtag_name)+(t.artist?' · '+t.artist:''),countries:t.top_country_list || [],data:t})).filter(t=>t.value);
  const active=choices.find(t=>t.value===selected) || choices[0];
  const locations=active?.countries || [];
  const region=locations.includes(videoCountry)?videoCountry:locations.includes(country)?country:locations[0] || country;
  const result=base+'&'+query({country:region,period,topic:active?.value || ''});
  return <><div className="ref-controls"><Select label="榜单地区" options={countries.map(c=>({value:c,label:c}))} value={country} onChange={c=>{setCountry(c);setSelected('');setVideoCountry('');}}/>
    <Select label="榜单周期" value={period} onChange={v=>{setPeriod(v);setSelected('');setVideoCountry('');}} options={[1,7,30,kind==='music'?90:120].map(n=>({value:n+'DAY',label:'近 '+n+' 天'}))}/>
    {!!choices.length && <Select label={kind==='music'?'曲目':'话题'} value={active.value} onChange={s=>{setSelected(s);setVideoCountry('');}} options={choices}/>}
    {!!locations.length && <Select label="参考视频地区" value={region} options={locations.map(c=>({value:c,label:c}))} onChange={setVideoCountry}/>}</div>
    <Status error={topics.error} ready={topics.data}>{active?<><div className="ref-topic">
      {active.data.thumbnail_url && <SafeImg src={imgSrc(active.data.thumbnail_url)} alt="曲目封面"/>}
      <strong>{active.label}</strong>{active.data.posts!=null && <span>{active.data.posts.toLocaleString()} 条作品</span>}
      {active.data.views!=null && <span>{active.data.views.toLocaleString()} 次观看</span>}
      {active.data.genres?.length ? <span>{active.data.genres.join(' · ')}</span> : null}
      {active.data.preview_url?.startsWith('https://') && <audio controls preload="none" aria-label="试听曲目" src={active.data.preview_url}/>}
      </div><ReferenceResults key={result} path={result} kind={kind} topic={active.label} revision={revision}/></>:<div className="biz-empty">当前地区和周期暂无{kind==='music'?'热门曲目':'热门话题'}。</div>}</Status></>;
}
interface Store {store_id:string;store_name?:string;store_authorized_bc_id:string;is_gmv_max_available:boolean}
interface Identity { identity_id:string; identity_type:string;identity_authorized_bc_id?:string;identity_authorized_shop_id?:string;store_id?:string;display_name?:string;user_name?:string;product_gmv_max_available:boolean }
function Gmv({connection,revision}:{connection:string;revision:number}) {
  const [chosen,setChosen]=useState(''),[owner,setOwner]=useState('');
  const base='?'+query({connection});
  const stores=useRemote<{store_list:Store[]}>(business+'gmv-stores'+base,revision);
  const available=(stores.data?.store_list || []).filter(s=>s.is_gmv_max_available);
  const storeKey=(s:Store)=>s.store_id+'-'+s.store_authorized_bc_id;
  const store=available.find(v=>storeKey(v)===chosen) || available[0];
  const suffix=store?base+'&'+query({store:store.store_id,bc:store.store_authorized_bc_id}):'';
  const identities=useRemote<{identity_list:Identity[]}>(suffix?business+'gmv-identities'+suffix:'',revision);
  const choices=(identities.data?.identity_list || []).filter(i=>i.product_gmv_max_available && ['BC_AUTH_TT','TTS_TT','TT_USER'].includes(i.identity_type)).map(i=>{
    const {identity_id,identity_type,identity_authorized_bc_id,identity_authorized_shop_id,store_id}=i;
    return {label:i.display_name || i.user_name || identity_id,value:JSON.stringify({identity_id,identity_type,identity_authorized_bc_id,identity_authorized_shop_id,store_id})};
  });
  const selected=choices.find(c=>c.value===owner)?.value || '';
  const result=business+'gmv'+suffix+(selected?'&'+query({identity:selected}):'');
  return <Status error={stores.error} ready={stores.data}>{store?<><div className="ref-controls">
    <Select label="推广店铺" value={storeKey(store)} options={available.map(s=>({value:storeKey(s),label:s.store_name || s.store_id}))} onChange={v=>{setChosen(v);setOwner('');}}/>
    <Select label="推广身份" value={selected} options={[{value:'',label:'授权码作品'},...choices]} onChange={setOwner}/></div>
    <ErrorBox message={identities.error || ''}/><ReferenceResults key={result} kind="gmv" path={result} revision={revision}/></>:<div className="biz-empty">该广告主暂无可用于商品 GMV Max 的店铺。</div>}</Status>;
}

export function TrendingReferences({kind,shops,shopId,onShop}:{kind:ReferenceKind;shops:Shop[];shopId:string;onShop:(id:string)=>void}) {
  const [chosen,setChosen]=useState(''),[revision,reload]=useState(0);
  const organic=kind==='organic'||kind==='music',local=kind==='shop'||kind==='affiliate';
  const registry=useRemote<Registry>(organic?'/api/business/accounts':'',revision);
  const credentials=useRemote<ReferenceConnection[]>(!organic&&!local?'/api/references/connections':'',revision);
  const options=local?shops.map(s=>({value:s.id,label:s.shop_name})):organic?
    (registry.data?.accounts || []).filter(a=>a.ready && (kind!=='organic' || a.scopes.includes('video.list'))).map(a=>({value:a.id,label:accountName(a)})):
    (credentials.data || []).filter(c=>c.kind===(kind==='ads'?'tto':'advertiser')).map(c=>({value:c.id,label:(c.app_name || c.app_id)+' · '+c.external_id}));
  const id=options.find(o=>o.value===(local?shopId:chosen))?.value || options[0]?.value;
  const label=local?'店铺':organic?'运营账号':kind==='ads'?'TikTok One 账号':'广告主';
  const ready=local || registry.data || credentials.data;
  return <section className="card ref-panel"><div className="ref-bar">
    {id && <Select label={label} value={id} options={options} onChange={local?onShop:setChosen}/>}
    <button className="btn small" onClick={()=>reload(n=>n+1)}>刷新</button></div>
    <Status error={registry.error || credentials.error} ready={ready}>{!id?<div className="biz-empty">{local?'请先连接 TikTok Shop 店铺。':organic?
      <>{kind==='organic'?'需要已授权读取作品的运营账号。':'需要已连接的 TikTok 运营账号。'} <a href="/content-ops#accounts">管理账号授权</a></>:
      <>当前租户尚未配置{label}授权。{getStoredUser()?.is_platform_admin?<a href="/platforms">前往平台配置</a>:'请联系平台管理员在「平台配置 → 热榜数据授权」添加。'}</>}</div>:
      local?<ShopSource key={id} kind={kind as 'shop'|'affiliate'} shop={id} revision={revision}/>:
      kind==='organic'?<ReferenceResults key={id} path={accountPath(id)+'/videos'} kind={kind} revision={revision}/>:
      kind==='hashtags'||kind==='music'?<Discovery key={id} kind={kind} base={business+kind+'?'+query({[organic?'account':'connection']:id})} revision={revision}/>:
      kind==='gmv'?<Gmv key={id} connection={id} revision={revision}/>:<ReferenceResults key={id} path={business+'ads?'+query({connection:id})} kind="ads" revision={revision}/>}</Status>
    </section>;
}
