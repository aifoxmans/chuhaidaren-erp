import { useState } from 'react';
import { request } from './api';
import type { AdminTenant } from './api';
import { message, useRemote } from './BusinessAccounts';
import { ErrorBox } from './components';

export interface ReferenceConnection { id:string; app_id:string; app_name:string; kind:'tto'|'advertiser'; external_id:string }
interface App { app_id:string; name:string; enabled:boolean; allowed_tenants:string[] }
export function ReferenceConnections({tenants,apps}:{tenants:AdminTenant[];apps:App[]}) {
  const [chosen,setTenant]=useState('');
  const tenant=tenants.find(t=>t.id===chosen)?.id || tenants[0]?.id || '';
  return <section className="card biz-panel"><header className="biz-heading"><div><h3>热榜数据授权</h3>
    <p>凭据仅供所选租户读取参考数据。</p></div>
    <select aria-label="参考数据所属租户" className="input" value={tenant} onChange={e=>setTenant(e.target.value)}>{tenants.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></header>
    <div className="reference-auth-help">
      <p><a href="https://ads.tiktok.com/i18n/dashboard" target="_blank" rel="noopener noreferrer">广告主</a>授权用于热门话题和 GMV Max。在广告管理平台点击账户名称，复制广告账户 ID。</p>
      <p><a href="https://ads.tiktok.com/creative/creativestudio/home/en" target="_blank" rel="noopener noreferrer">TikTok One</a> 授权用于热门广告。登录 Symphony Creative Studio 并完成应用授权后，用令牌<a href="https://business-api.tiktok.com/portal/docs/symphony-api-obtain-authorization-and-authentication-from-a-tto-account/v2.0" target="_blank" rel="noopener noreferrer">查询已授权账户</a>，复制对应的 <code>tto_id</code>。</p>
      <p>获取 <a href="https://business-api.tiktok.com/portal/docs/obtain-an-advertiser-access-token/v2.0" target="_blank" rel="noopener noreferrer">Access Token</a> 时，在 <a href="https://business-api.tiktok.com/portal/apps" target="_blank" rel="noopener noreferrer">My Apps</a> 选择本表单中的 Business 应用，在 Basic Information 找到 Advertiser authorization URL。账户持有人授权后，用回调中的 <code>auth_code</code> 换取 <code>access_token</code>。</p>
    </div>
    {tenant && <TenantConnections key={tenant} tenant={tenant} apps={apps.filter(a=>a.enabled && (!a.allowed_tenants.length || a.allowed_tenants.includes(tenant)))}/>}</section>;
}
function TenantConnections({tenant,apps}:{tenant:string;apps:App[]}) {
  const [revision,reload]=useState(0),[app,setApp]=useState(apps[0]?.app_id || ''),[kind,setKind]=useState('advertiser');
  const [id,setId]=useState(''),[token,setToken]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const rows=useRemote<ReferenceConnection[]>('/api/references/connections?tenant_id='+tenant,revision);
  async function update(remove?:ReferenceConnection) {
    if (busy || (remove && !window.confirm('移除此租户的数据授权？'))) return;
    setBusy(true);setError('');setNotice('');
    try {
      if(remove) await request('/api/references/connections/'+remove.id,{method:'DELETE'});
      else await request('/api/references/connections',{method:'PUT',body:JSON.stringify({tenant_id:tenant,app_id:app,kind,external_id:id,token})});
      setToken('');setId('');reload(n=>n+1);setNotice(remove?'已移除授权':'已保存授权');
    } catch(e) {setError(message(e));} finally {setBusy(false);}
  }
  return <><ErrorBox message={error || rows.error || ''}/>
    {rows.data?.map(r=><article className="biz-account" key={r.id}><div className="biz-grow"><strong>{r.kind==='tto'?'TikTok One':'广告主'} · {r.external_id}</strong><p>{r.app_name || r.app_id}</p></div>
      <button className="btn small" disabled={busy} onClick={()=>{setApp(r.app_id);setKind(r.kind);setId(r.external_id);setToken('');setNotice('输入新的 Access Token 后保存');}}>更新令牌</button>
      <button className="btn small" disabled={busy} onClick={()=>void update(r)}>移除</button></article>)}
    {apps.length ? <form className="app-editor" onSubmit={e=>{e.preventDefault();void update();}}><fieldset disabled={busy}><div className="app-fields">
      <label>Business 应用<select className="input" value={app} onChange={e=>setApp(e.target.value)}>{apps.map(a=><option key={a.app_id} value={a.app_id}>{a.name || a.app_id}</option>)}</select></label>
      <label>授权类型<select className="input" value={kind} onChange={e=>setKind(e.target.value)}><option value="advertiser">广告主</option><option value="tto">TikTok One</option></select></label>
      <label>{kind==='tto'?'TikTok One ID':'广告主 ID'}<input className="input" inputMode="numeric" pattern="[0-9]{1,32}" required value={id} onChange={e=>setId(e.target.value)}/></label>
      <label>Access Token<input className="input" type="password" autoComplete="new-password" required maxLength={4096} value={token} onChange={e=>setToken(e.target.value)}/></label>
    </div><button className="btn small teal" disabled={!app || !apps.some(a=>a.app_id===app)}>保存授权</button></fieldset></form>:<p>请先为此租户启用 Business 应用。</p>}
    {notice && <p role="status">{notice}</p>}</>;
}
