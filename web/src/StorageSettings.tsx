import { useEffect, useState } from 'react';
import { request } from './api';
import { ErrorBox } from './components';

interface Config { api_base:string; bucket:string; prefix:string; configured:boolean }
const path='/api/platform-storage';
const errorText=(e:unknown)=>e instanceof Error ? e.message : '存储设置请求失败';
export function StorageSettings(){
  const [saved,setSaved]=useState<Config>();
  const [draft,setDraft]=useState<Config>();
  const [token,setToken]=useState('');
  const [busy,setBusy]=useState('');
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [revision,reload]=useState(0);
  const [pending,setPending]=useState<number>();
  const [progressError,setProgressError]=useState('');
  const [check,refresh]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    request<{videos:number;references:number}>(path+'/migration',{signal:controller.signal,cache:'no-store'}).then(v=>{
      if(!controller.signal.aborted){setPending(v.videos+v.references);setProgressError('');}
    }).catch(e=>{if(!controller.signal.aborted)setProgressError(errorText(e));});
    return ()=>controller.abort();
  },[check]);
  useEffect(()=>{
    const aborted=new AbortController();
    request<Config>(path,{signal:aborted.signal,cache:'no-store'}).then(data=>{
      if(!aborted.signal.aborted){setSaved(data);setDraft(data);}
    }).catch(e=>{if(!aborted.signal.aborted)setError(errorText(e));});
    return ()=>aborted.abort();
  },[revision]);
  function clear(){setNotice('');setError('');}
  async function send(test:boolean){
    if(!draft || busy)return;
    clear();setBusy(test?'test':'save');
    try{
      const options={method:test?'POST':'PUT',body:JSON.stringify({...draft,token})};
      if(test){
        await request(path+'/test',options);
        setNotice('测试文件已上传、回读校验并清理。');
      }else{
        const config=await request<Config>(path,options);
        setToken('');setSaved(config);setDraft(config);refresh(n=>n+1);setNotice('设置已保存。新上传立即生效，历史素材将自动迁移。');
      }
    }catch(e){setError(errorText(e));}finally{setBusy('');}
  }
  return <section className="card biz-panel" aria-label="S3 Center 素材存储">
    <header className="biz-heading"><div><h3>S3 Center 素材存储</h3><p>{saved?.configured?'已配置 · '+saved.bucket+'/'+saved.prefix:'配置后可上传视频、图片和音频素材。'}</p></div></header>
    {draft && <form className="app-editor" onSubmit={e=>{e.preventDefault();void send(false);}}><fieldset disabled={!!busy}>
      <div className="app-fields">
        {([['api_base','控制 API 地址'],['bucket','逻辑 Bucket'],['prefix','授权对象前缀']] as const).map(([key,label])=><label key={key}>{label}
          <input className="input" required type={key==='api_base'?'url':'text'} value={draft[key]}
            onChange={e=>{clear();setDraft({...draft,[key]:e.target.value});}}/></label>)}
        <label>ERP 专用 Token<input className="input" type="password" autoComplete="new-password" value={token}
          required={!saved?.configured || saved.api_base!==draft.api_base} placeholder={saved?.configured?'留空沿用现有凭据':'填写 ERP 的 Bearer Token'}
          onChange={e=>{clear();setToken(e.target.value);}}/></label>
      </div>
      <div className="biz-inline"><button type="button" className="btn" onClick={()=>void send(true)}>{busy==='test'?'测试中…':'测试读写并清理'}</button>
        <button className="btn teal">{busy==='save'?'保存中…':'保存存储设置'}</button></div>
    </fieldset></form>}
    <ErrorBox message={error}/>{!draft && error && <button className="btn small" onClick={()=>{clear();reload(r=>r+1);}}>重新加载</button>}
    {notice && <p role="status">{notice}</p>}
    {draft && <div className="biz-inline"><small className="muted">{progressError || (pending===undefined?'正在统计历史素材…':pending===0?'历史素材已无待迁移文件':'历史素材待迁移 '+pending+' 个')}</small>
      <button className="btn small" onClick={()=>refresh(n=>n+1)}>刷新迁移进度</button></div>}
  </section>;
}
