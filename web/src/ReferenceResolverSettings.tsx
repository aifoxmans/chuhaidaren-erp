import { useState } from 'react';
import { type AdminTenant, request } from './api';
import { message, useRemote } from './BusinessAccounts';
import { ErrorBox } from './components';

export function ReferenceResolverSettings({tenants}:{tenants:AdminTenant[]}) {
  const [selected,setSelected]=useState('');
  const tenant=tenants.find(t=>t.id===selected)?.id || tenants[0]?.id;
  return <section className="card biz-panel"><header className="biz-heading"><div><h3>参考视频原片提取</h3>
    <p>为带货创作配置斑点蛙账号。点击「复刻」时，用所选租户的账号提取 TikTok 视频原片。</p></div>
    <select className="input" aria-label="原片提取所属租户" value={tenant || ''} onChange={e=>setSelected(e.target.value)}>
      {tenants.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></header>
    {tenant && <ResolverAccount key={tenant} tenant={tenant}/>}</section>;
}

function ResolverAccount({tenant}:{tenant:string}) {
  const path='/api/references/resolver/accounts/'+tenant;
  const [revision,reload]=useState(0);
  const account=useRemote<{configured:boolean}>(path,revision);
  const [mobile,setMobile]=useState(''),[password,setPassword]=useState('');
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('');
  async function save(remove=false) {
    if(busy || (remove && !window.confirm('移除该租户的原片提取账号？')))return;
    setBusy(true);setNotice('');setError('');
    try {
      await request(path,remove?{method:'DELETE'}:{method:'PUT',body:JSON.stringify({mobile,password})});
      setPassword('');setMobile('');reload(n=>n+1);setNotice(remove?'已移除解析账号':'已保存解析账号');
    }catch(e){setError(message(e));}finally{setBusy(false);}
  }
  return <form className="app-editor" onSubmit={e=>{e.preventDefault();void save();}}>
    <fieldset disabled={busy || !account.data}><legend>{account.data?.configured?'已配置 · 可更换服务账号':'设置服务账号'}</legend><div className="app-fields">
      <label>账号手机号<input className="input" type="tel" required maxLength={20} autoComplete="off" value={mobile} onChange={e=>setMobile(e.target.value)}/></label>
      <label>账号密码<input className="input" type="password" required maxLength={512} autoComplete="new-password" value={password} onChange={e=>setPassword(e.target.value)}/></label>
    </div><div className="biz-inline"><button className="btn small teal">保存账号</button>
      {account.data?.configured && <button type="button" className="btn small" onClick={()=>void save(true)}>移除账号</button>}</div></fieldset>
    <ErrorBox message={error || account.error || ''}/>{notice && <p role="status">{notice}</p>}</form>;
}
