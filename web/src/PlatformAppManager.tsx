import { ReferenceResolverSettings } from './ReferenceResolverSettings';
import { ReferenceConnections } from './ReferenceConnections';
import { AiCopyLabel } from './AiCopyLabel';
import { useEffect, useState } from 'react';
import { api, request } from './api';
import type { AdminShop, AdminTenant, AppProxy, Platform, PlatformApp, ShopRule } from './api';
import { ErrorBox } from './components';
import { BusinessProxySettings, hostProxy } from './BusinessProxySettings';
import './business.css';

interface BusinessApp {
  app_id:string; name:string; enabled:boolean; authorize_url:string; allowed_tenants:string[]; proxy:AppProxy;
}
type Draft = ReturnType<typeof initial>;
function initial(kind:'shop'|'business', platforms:Platform[], shop?:PlatformApp, business?:BusinessApp) {
  return {
    kind, editing:!!(shop || business), id:shop?.id || '', name:shop?.name || business?.name || '',
    code:platforms.find(p=>p.id===shop?.platform_id)?.code || platforms[0]?.code || 'tiktok_shop',
    key:shop?.app_key || business?.app_id || '', secret:'', enabled:shop ? shop.status==='active' : business?.enabled ?? true,
    region:shop?.region || 'US', service:shop?.service_id || '', authorize:business?.authorize_url || '',
    apiBase:shop?.api_base_url || 'https://open-api.tiktokglobalshop.com',
    authBase:shop?.auth_base_url || 'https://auth.tiktok-shops.com',
    redirect:shop?.redirect_url || location.origin+'/auth/tiktok/callback',
    tenantLimit:!!(shop?.allowed_tenants.length || business?.allowed_tenants.length),
    tenants:shop?.allowed_tenants || business?.allowed_tenants || [],
    shopLimit:!!shop?.allowed_shops.length, shops:shop?.allowed_shops || [] as ShopRule[],
    proxy:(shop?.proxy || business?.proxy || {mode:'default'}) as AppProxy, proxyUrl:undefined as string | undefined,
    previousProxy:shop?.proxy || business?.proxy,
  };
}
const message = (e:unknown) => e instanceof Error ? e.message : '请求失败，请重试';
function access(tenants:string[], shops:ShopRule[]=[]) {
  return [tenants.length && tenants.length+' 个租户',shops.length && shops.length+' 家店铺'].filter(Boolean).join(' · ') || '全部租户';
}

export function PlatformAppManager({platforms}:{platforms:Platform[]}) {
  const [data,setData]=useState<{apps:PlatformApp[];business:BusinessApp[];tenants:AdminTenant[];shops:AdminShop[]}>();
  const [draft,setDraft]=useState<Draft>(); const [revision,reload]=useState(0);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  useEffect(()=>{
    let live=true;
    Promise.all([api.platformApps(),request<BusinessApp[]>('/api/business/app'),api.adminTenants(),api.adminShops()])
      .then(([apps,business,tenants,shops])=>{if(live)setData({apps,business,tenants,shops});})
      .catch(e=>{if(live)setError(message(e));});
    return ()=>{live=false;};
  },[revision]);
  const change=(updates:Partial<Draft>)=>setDraft(d=>d && {...d,...updates});
  function edit(d:Draft){setDraft(d);setError('');setNotice('');}
  async function save(e:React.FormEvent) {
    e.preventDefault();
    if(!draft || busy)return;
    const d=draft;setError('');setNotice('');
    if(d.tenantLimit && !d.tenants.length){setError('请选择至少一个允许使用的租户');return;}
    if(d.shopLimit && !d.shops.length){setError('请添加至少一家允许使用的店铺');return;}
    const proxyUrl = d.proxyUrl ?? (d.previousProxy?.mode === 'custom' ? '' : hostProxy);
    const common={name:d.name,allowed_tenants:d.tenantLimit?d.tenants:[],proxy:{mode:d.proxy.mode,url:d.proxy.mode==='custom'?proxyUrl.trim():''}};
    setBusy(true);
    try{
      if(d.kind==='business'){
        await request('/api/business/app',{method:d.editing?'PUT':'POST',body:JSON.stringify({...common,app_id:d.key,secret:d.secret,enabled:d.enabled,authorize_url:d.authorize})});
      }else{
        await request('/api/platform-apps'+(d.editing?'/'+d.id:''),{method:d.editing?'PUT':'POST',body:JSON.stringify({...common,
          platform_code:d.code,app_key:d.key,app_secret:d.secret,service_id:d.service,region:d.region,api_base_url:d.apiBase,auth_base_url:d.authBase,
          redirect_url:d.redirect,status:d.enabled?'active':'disabled',allowed_shops:d.shopLimit?d.shops:[]})});
      }
      setDraft(undefined);setNotice('应用配置已保存。');reload(r=>r+1);
    }catch(e){setError(message(e));}finally{setBusy(false);}
  }
  function input(label:string,key:'name'|'key'|'secret'|'service'|'region'|'authorize'|'apiBase'|'authBase'|'redirect',required=true){
    if(!draft)return null;
    if(key==='name') return <div className="copy-field"><AiCopyLabel id="app-display-name" label={label} value={draft.name}
      onApply={name=>change({name})} context={{平台:draft.code,应用类型:draft.kind,区域:draft.region}}/>
      <input id="app-display-name" className="input" value={draft.name} onChange={e=>change({name:e.target.value})}/></div>;
    return <label>{label}<input className="input" value={draft[key]} required={required} readOnly={key==='key' && draft.editing}
      type={key==='secret'?'password':['authorize','apiBase','authBase','redirect'].includes(key)?'url':'text'}
      autoComplete={key==='secret'?'new-password':'off'} placeholder={key==='secret' && draft.editing?'留空沿用已保存的密钥':undefined}
      onChange={e=>change({[key]:e.target.value})}/></label>;
  }
  const shopTenants=data?.tenants.filter(t=>!draft?.tenantLimit || draft.tenants.includes(t.id)) || [];
  const entries=[
    ...(data?.apps || []).map(a=>({id:a.id,name:a.name || a.app_key,kind:platforms.find(p=>p.id===a.platform_id)?.name || a.region,
      key:a.app_key,on:a.status==='active',scope:access(a.allowed_tenants,a.allowed_shops),edit:()=>edit(initial('shop',platforms,a))})),
    ...(data?.business || []).map(a=>({id:'business-'+a.app_id,name:a.name || a.app_id,kind:'TikTok Business',
      key:a.app_id,on:a.enabled,scope:access(a.allowed_tenants),edit:()=>edit(initial('business',platforms,undefined,a))})),
  ];
  return <>
    <section className="card biz-panel"><header className="biz-heading"><div><h3>平台应用</h3><p>管理应用凭据、出站代理和授权范围。</p></div>
      {!draft && data && <div className="biz-inline"><button className="btn" onClick={()=>edit(initial('shop',platforms))}>新增平台应用</button>
        <button className="btn" onClick={()=>edit(initial('business',platforms))}>新增 Business 应用</button></div>}</header>
      {error && !draft && <><ErrorBox message={error}/><button className="btn small" onClick={()=>{setError('');reload(r=>r+1);}}>重新加载</button></>}
      {notice && <p role="status">{notice}</p>}
      {!draft && <div>{entries.map(a=><article className="biz-account" key={a.id}><div className="biz-grow">
        <strong>{a.name}</strong><p>{a.kind} · {a.key} · {a.on?'已启用':'已停用'}</p><small>{a.scope}</small></div>
        <button className="btn small" aria-label={'编辑 '+a.name} onClick={a.edit}>编辑</button></article>)}
        {data && !entries.length && <p className="muted">尚未配置应用。</p>}</div>}
      {draft && data && <form className="app-editor" onSubmit={save}><fieldset disabled={busy}>
        <legend>{draft.editing?'编辑':'新增'}{draft.kind==='business'?' Business 应用':'平台应用'}</legend>
        <div className="app-fields">{input('应用名称','name',false)}{input(draft.kind==='business'?'应用 ID':'App Key','key')}
          {input('应用密钥','secret',!draft.editing)}
          {draft.kind==='business'?input('账号持有人授权网址','authorize'):<>
            <label>平台<select className="input" disabled={draft.editing} value={draft.code} onChange={e=>change({code:e.target.value})}>{platforms.map(p=><option value={p.code} key={p.id}>{p.name}</option>)}</select></label>
            {input('区域','region')}{input('Service ID','service',false)}
            {input('API 地址','apiBase')}{input('令牌接口地址','authBase')}{input('授权回调地址','redirect')}</>}
          <label>应用状态<select className="input" value={draft.enabled?'active':'disabled'} onChange={e=>change({enabled:e.target.value==='active'})}><option value="active">启用</option><option value="disabled">停用</option></select></label>
          <label>应用代理<select className="input" value={draft.proxy.mode} onChange={e=>change({proxy:{mode:e.target.value as AppProxy['mode']}})}>
            <option value="default">{draft.kind==='business'?'沿用 Business API 出站代理':'服务器默认线路'}</option><option value="direct">直连</option><option value="custom">指定代理</option>
          </select></label>
          {draft.proxy.mode==='custom' && <label>代理地址<input type="text" className="input" autoComplete="off" spellCheck={false}
            value={draft.proxyUrl ?? (draft.previousProxy?.mode==='custom' ? draft.previousProxy.endpoint ?? '' : hostProxy)}
            required maxLength={2048} placeholder={hostProxy}
            onChange={e=>change({proxyUrl:e.target.value})}/><small>更换需要认证的代理时，请输入包含用户名和密码的完整地址。</small></label>}
        </div>
        <h4>授权范围</h4>
        <label className="app-check"><input type="checkbox" checked={draft.tenantLimit} onChange={e=>change({tenantLimit:e.target.checked})}/>限制可用租户</label>
        {draft.tenantLimit && <div className="app-tenants">{data.tenants.map(t=><label className="app-check" key={t.id}>
          <input type="checkbox" checked={draft.tenants.includes(t.id)} onChange={e=>change({tenants:e.target.checked?[...draft.tenants,t.id]:draft.tenants.filter(v=>v!==t.id)})}/>{t.name}</label>)}</div>}
        {draft.kind==='shop' && <><label className="app-check"><input type="checkbox" checked={draft.shopLimit} onChange={e=>change({shopLimit:e.target.checked})}/>限制可授权店铺</label>
          {draft.shopLimit && <><p className="muted">选择所属租户，填写 TikTok Shop 的店铺 ID。首次授权也可预先添加。</p>
          {draft.shops.map((rule,i)=>{const update=(item:ShopRule)=>change({shops:draft.shops.map((v,j)=>i===j?item:v)});return <div className="app-rule" key={i}>
            <select className="input" aria-label="店铺所属租户" value={rule.tenant_id} required onChange={e=>update({tenant_id:e.target.value,shop_id:''})}><option value="">选择所属租户</option>{shopTenants.map(t=><option value={t.id} key={t.id}>{t.name}</option>)}</select>
            <input className="input" aria-label="店铺外部 ID" required value={rule.shop_id} list={'known-shops-'+i} placeholder="店铺外部 ID" onChange={e=>update({...rule,shop_id:e.target.value.trim()})}/>
            <datalist id={'known-shops-'+i}>{data.shops.filter(s=>s.tenant_id===rule.tenant_id && s.platform_code===draft.code).map(s=><option key={s.id} value={s.shop_id_external}>{s.shop_name}</option>)}</datalist>
            <button type="button" className="btn small" onClick={()=>change({shops:draft.shops.filter((_,j)=>j!==i)})}>移除</button></div>;})}
          <button className="btn small" type="button" onClick={()=>change({shops:[...draft.shops,{tenant_id:shopTenants[0]?.id || '',shop_id:''}]})}>添加店铺</button></>}</>}
        <ErrorBox message={error}/><div className="biz-inline"><button className="btn teal" disabled={busy}>{busy?'保存中…':'保存应用'}</button>
          <button className="btn" type="button" onClick={()=>{setDraft(undefined);setError('');}}>取消</button></div>
      </fieldset></form>}
    </section>
    {data && <ReferenceConnections tenants={data.tenants} apps={data.business}/>}
    {data && <ReferenceResolverSettings tenants={data.tenants}/>}
    <section className="card biz-panel"><h3>TikTok Business 开发者应用</h3><BusinessProxySettings/></section>
  </>;
}
