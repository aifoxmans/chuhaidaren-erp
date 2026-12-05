import { useEffect, useState } from 'react';
import { getStoredUser, imgSrc, request } from './api';
import { ErrorBox, SafeImg } from './components';
import './business.css';
import { BusinessProxySettings } from './BusinessProxySettings';

export interface BusinessAccount {
  id: string;
  ready: boolean;
  scopes: string[];
  profile_at: string | null;
  profile: { username?: string; display_name?: string; profile_image?: string; bio_description?: string; followers_count?: number; videos_count?: number; total_likes?: number };
}
export interface Registry {configured: boolean; accounts: BusinessAccount[]}
export const accountPath = (id: string) => '/api/business/accounts/' + encodeURIComponent(id);
export const message = (e: unknown) => e instanceof Error ? e.message : '请求失败，请重试';
export const post = <T,>(path: string, value?: unknown) => request<T>(path, {method:'POST', body:value === undefined ? undefined : JSON.stringify(value)});

export function useRemote<T>(path: string, revision = 0) {
  const key = path + '#' + revision;
  const [entry, setEntry] = useState<{key:string; data?:T; error?:string}>({key:''});
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    request<T>(path, {signal:controller.signal}).then(data => {
      if (!controller.signal.aborted) setEntry({key, data});
    }).catch(e => {if (!controller.signal.aborted) setEntry({key, error:message(e)});});
    return () => controller.abort();
  }, [path, key]);
  return entry.key === key ? entry : {key};
}
export function accountName(a: BusinessAccount) {
  return a.profile.username ? '@' + a.profile.username.replace(/^@/, '') : a.profile.display_name || '已授权账号 · ' + a.id.slice(0,8);
}
const groups = [['账号资料','user.info.basic'],['账号分析','user.insights'],['作品','video.list'],['作品分析','video.insights'],['评论','comment.list'],['评论管理','comment.list.manage'],['发布','video.publish'],['草稿','video.upload']];
const callbackErrors: Record<string,string> = {
  proxy_config: '无法读取 Business API 代理配置。请平台管理员在「平台配置」检查并测试连接。',
  missing_state: '授权返回时缺少有效的会话编号。请从本页点击「连接 TikTok 账号」发起授权。',
  missing_browser: '浏览器未带回本次授权的 ERP Cookie。请允许本站 Cookie，并在发起连接的浏览器中完成授权。',
  invalid_session: '授权会话已过期、已使用或与当前浏览器不匹配。请先检查下方账号列表，需要时重新连接。',
  missing_code: 'TikTok 没有返回授权码。请重新连接并在 TikTok 确认授权。',
  app_config: '授权期间应用配置发生变化或无法读取。请联系平台管理员检查 Business 应用配置。',
  storage: 'ERP 未能保存本次授权。请联系平台管理员检查数据库后重新连接。',
  invalid_token: 'TikTok 令牌或权限响应不完整，ERP 无法保存账号。请联系平台管理员检查授权响应。',
  provider_network: 'ERP 服务器未能连接 TikTok Business 换取令牌。请联系管理员检查服务器出站代理，恢复后重新连接。',
  provider_response: 'TikTok 换取令牌的接口返回了异常响应。请联系平台管理员检查服务后重新连接。',
  provider_rejected: 'TikTok 拒绝了本次令牌请求。请联系平台管理员核对应用凭据和回调配置。',
};
export function BusinessAccounts() {
  const [rev, setRev] = useState(0);
  const {data,error} = useRemote<Registry>('/api/business/accounts',rev);
  const [busy,setBusy] = useState('');
  const [failure,setFailure] = useState('');
  const [callback] = useState(() => new URLSearchParams(location.search));
  const result=callback.get('business');
  const reason=callback.get('reason') || '';
  const providerCode=callback.get('provider_code');
  useEffect(()=>{if(result)window.history.replaceState(null,'',location.pathname+'#accounts');},[result]);
  async function action(id?: string) {
    setBusy(id || 'authorize'); setFailure('');
    try {
      if (id) { await post(accountPath(id)+'/profile'); setRev(v=>v+1); }
      else {const {url}=await post<{url:string}>('/api/business/authorize'); location.assign(url);}
    } catch(e) {setFailure(message(e));} finally {setBusy('');}
  }
  return <section className="card biz-panel">
    <header className="biz-heading"><div><h3>TikTok 账号授权</h3><p>连接账号持有人，管理自然流量作品、评论与发布。</p></div>
      <button className="btn teal" disabled={!data?.configured || !!busy} onClick={()=>void action()}>连接 TikTok 账号</button></header>
    {result==='authorized' && <div className="alert success" role="status">TikTok 账号已授权。</div>}
    {result==='failed' && <ErrorBox message={(Object.prototype.hasOwnProperty.call(callbackErrors,reason) ? callbackErrors[reason] : '授权未完成。请检查下方账号列表，或联系平台管理员。')+
      (reason==='provider_rejected' && providerCode && /^-?\d{1,12}$/.test(providerCode) ? ' TikTok 错误码 '+providerCode+'。' : '')}/>}
    {result==='denied' && <p role="status">已取消本次授权。</p>}
    <ErrorBox message={failure || error || ''}/>
    {data && !data.accounts.length && <div className="biz-empty">{data.configured ? '尚未连接 TikTok 账号。请使用要运营的账号完成授权。':'请平台管理员在「平台管理」配置 Business 开发者应用。'}</div>}
    {data?.accounts.map(a=><article className="biz-account" key={a.id}>
      <SafeImg className="biz-avatar" src={imgSrc(a.profile.profile_image)} alt=""/>
      <div className="biz-grow"><strong>{accountName(a)}</strong><p>{[a.profile.display_name,a.profile.followers_count!=null?a.profile.followers_count.toLocaleString()+' 粉丝':'',a.profile.videos_count!=null?a.profile.videos_count+' 个作品':''].filter(Boolean).join(' · ')}</p>
        {a.profile.bio_description && <p>{a.profile.bio_description}</p>}
        <div className="biz-scopes">{groups.filter(([,scope])=>a.scopes.includes(scope)).map(([label])=><span key={label}>{label}</span>)}</div>
        <details><summary>查看已授予权限</summary><small>{a.scopes.join(' · ')}</small></details>
      </div>
      <div className="biz-inline"><button className="btn small" disabled={!!busy} onClick={()=>void action(a.ready?a.id:undefined)}>{a.ready?'刷新资料':'重新授权'}</button>
      {a.ready && <button className="btn small" disabled={!!busy} onClick={async()=>{
        if(!confirm('断开 '+accountName(a)+' 与当前租户的连接？ERP 将清除本地令牌并保留发布记录。'))return;
        setBusy(a.id);setFailure('');
        try{await request(accountPath(a.id),{method:'DELETE'});setRev(v=>v+1);}catch(e){setFailure(message(e));}finally{setBusy('');}
      }}>断开连接</button>}</div>
    </article>)}
  </section>;
}

export function BusinessConfig() {
  const [secret,setSecret] = useState(''),[app,setApp] = useState(''),[url,setUrl] = useState('');
  const [busy,setBusy]=useState(false),[failure,setFailure]=useState(''),[saved,setSaved]=useState(false);
  const reg=useRemote<Registry>('/api/business/accounts',Number(saved));
  if (!getStoredUser()?.is_platform_admin) return null;
  return <section className="card biz-panel"><h3>TikTok Business 开发者应用</h3>
    <p className="muted">{reg.data?.configured?'账号持有人授权已配置':'配置后，各租户可分别连接自己的 TikTok 账号。'}</p>
    <details><summary>配置应用</summary><form className="biz-form" onSubmit={async e=>{
      e.preventDefault();setBusy(true);setFailure('');setSaved(false);
      try{await request('/api/business/app',{method:'PUT',body:JSON.stringify({app_id:app,secret,authorize_url:url})});setSecret('');setUrl('');setApp('');setSaved(true);}
      catch(err){setFailure(message(err));}finally{setBusy(false);}
    }}>
      <label>应用 ID<input className="input" value={app} onChange={e=>setApp(e.target.value)} required/></label>
      <label>应用密钥<input className="input" type="password" autoComplete="new-password" value={secret} onChange={e=>setSecret(e.target.value)} required/></label>
      <label>账号持有人授权网址<input className="input" type="url" value={url} onChange={e=>setUrl(e.target.value)} required/></label>
      <button className="btn teal" disabled={busy}>保存配置</button></form></details>
    <ErrorBox message={failure || reg.error || ''}/>{saved && <p role="status">应用配置已保存。</p>}
    <BusinessProxySettings/></section>;
}
