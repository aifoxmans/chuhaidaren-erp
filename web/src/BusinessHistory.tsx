import { useState } from 'react';
import { accountPath, message, post, useRemote } from './BusinessAccounts';
import { formatTime } from './api';
import { ErrorBox } from './components';

type Task = {id:string;caption:string;kind:string;status:string;reason:string;created_at:string;trackable:boolean;draft:boolean};
const labels:Record<string,string>={SUBMITTING:'正在提交，勿重复发送',PROCESSING:'平台处理中',PROCESSING_DOWNLOAD:'平台正在下载素材',PROCESSING_UPLOAD:'平台正在上传',PUBLISH_COMPLETE:'已发布',SEND_TO_USER_INBOX:'已送达 TikTok 草稿箱',FAILED:'发布失败',UNKNOWN:'提交结果待核实'};
export function BusinessHistory({account}:{account:string}) {
  const [revision,setRevision]=useState(0),[busy,setBusy]=useState(''),[error,setError]=useState('');
  const path=accountPath(account);
  const history=useRemote<Task[]>(path+'/posts',revision);
  async function check(task:Task){
    setBusy(task.id);setError('');
    try{await post(path+'/posts/'+task.id+'/status');setRevision(n=>n+1);}
    catch(e){setError(message(e));}finally{setBusy('');}
  }
  return <section className="biz-history"><header className="biz-heading"><h4>账号发布记录</h4><button className="btn small" onClick={()=>setRevision(n=>n+1)}>刷新记录</button></header>
    <ErrorBox message={error || history.error || ''}/>{history.data?.length===0 && <div className="biz-empty">此账号暂无 ERP 发布记录。</div>}
    {history.data?.map(t=><article key={t.id} className="biz-task"><strong>{t.caption||(t.kind==='photo'?'图文作品':'视频作品')}</strong><p>{formatTime(t.created_at)} · {t.draft?'草稿箱':'直接发布'}</p>
      <div className="biz-inline"><span>{labels[t.status]||t.status}</span>{t.trackable && !['PUBLISH_COMPLETE','FAILED','SEND_TO_USER_INBOX'].includes(t.status) && <button className="btn small" disabled={!!busy} onClick={()=>void check(t)}>查询平台状态</button>}</div>
      {t.reason && <small>{t.reason}</small>}{['UNKNOWN','SUBMITTING'].includes(t.status)&&<small>请先到 TikTok 核实是否收到作品，再决定是否重新提交。</small>}</article>)}</section>;
}
