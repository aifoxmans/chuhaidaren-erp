import {useEffect,useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import {request} from './api';
import {ErrorBox} from './components';

type Job={id:string;title:string;status:string;draft_id:string|null;text_done:boolean;done:number;total:number;reason:string};
export function CloneJobs({onCompleted}:{onCompleted:()=>void}) {
  const [jobs,setJobs]=useState<Job[]>([]),[error,setError]=useState(''),[version,setVersion]=useState(0),[busy,setBusy]=useState('');
  const previous=useRef<Map<string,string>>(new Map());
  const complete=useRef(onCompleted);complete.current=onCompleted;
  useEffect(()=>{
    const controller=new AbortController();let timer:number;
    async function refresh(){
      let delay=4000;
      try{
        const rows=await request<Job[]>('/api/products/copy-jobs',{signal:controller.signal});
        if(controller.signal.aborted)return;
        if(rows.some(j=>j.status==='completed' && previous.current.has(j.id) && previous.current.get(j.id)!=='completed'))complete.current();
        previous.current=new Map(rows.map(j=>[j.id,j.status]));setJobs(rows);setError('');
        if(!rows.some(j=>['running','queued'].includes(j.status)))delay=30000;
      }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'任务读取失败');}
      if(!controller.signal.aborted)timer=window.setTimeout(refresh,delay);
    }
    void refresh();return ()=>{controller.abort();clearTimeout(timer);};
  },[version]);
  async function retry(id:string){
    setBusy(id);try{await request('/api/products/copy-jobs/'+id+'/retry',{method:'POST'});setVersion(v=>v+1);}catch(e){setError(e instanceof Error?e.message:'重试失败');}finally{setBusy('');}
  }
  if(!jobs.length&&!error)return null;
  return <section className="clone-jobs"><h2>AI复制任务</h2><ErrorBox message={error}/>
    <ul>{jobs.map(j=><li key={j.id}><span className={'clone-dot '+j.status}/><div><strong>{j.title}</strong><small>{j.status==='failed'?j.reason:j.status==='completed'?'已生成临时草稿':j.status==='queued'?'等待处理':j.text_done?'正在优化图片':'正在优化标题和描述'}</small></div><span className="clone-count">图片 {j.done} / {j.total}</span>{j.draft_id&&<Link to={'/products/'+j.draft_id}>查看草稿</Link>}{j.status==='failed'&&<button className="btn small" disabled={busy===j.id} onClick={()=>void retry(j.id)}>继续重试</button>}</li>)}</ul></section>;
}
