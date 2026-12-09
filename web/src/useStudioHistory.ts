import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import type { ContentPost, AiTask, StudioFlow } from './api';

function mergeById<T extends { id:string }>(old:T[], rows:T[]) {
  return [...new Map([...old,...rows].map(row=>[row.id,row])).values()];
}

export function useStudioHistory(product: string, flow:StudioFlow, enabled:boolean) {
  const [all,setAll] = useState(false);
  const [posts,setPosts] = useState<ContentPost[]>([]);
  const [tasks,setTasks] = useState<AiTask[]>([]);
  const [error,setError] = useState('');
  const [more,setMore] = useState(false);
  const offset = useRef(0);
  const sequence = useRef(0);
  const scope=all?'':product;
  const load = useCallback(async (older:boolean,reset=false)=>{
    if(!enabled)return;
    const ticket=++sequence.current;
    const start=older?offset.current:0;
    const params={flow,product_id:scope || undefined,offset:start};
    const [p,t]=await Promise.allSettled([api.contentPosts({...params,history:'true'}),api.aiTasks({...params,studio:'true'})]);
    if(ticket!==sequence.current)return;
    if(p.status==='fulfilled')setPosts(old=>!older && (reset || offset.current<=100)?p.value:mergeById(old,p.value));
    if(t.status==='fulfilled')setTasks(old=>!older && (reset || offset.current<=100)?t.value.items:mergeById(old,t.value.items));
    setError([p,t].flatMap(r=>r.status==='rejected'?[r.reason instanceof Error?r.reason.message:'历史记录读取失败']:[]).join(' · '));
    if(p.status==='fulfilled' && t.status==='fulfilled' && (older || reset || offset.current<=100)){
      offset.current=start+100;
      setMore(p.value.length===100 || t.value.items.length===100);
    }
  },[scope,flow,enabled]);
  const refresh=useCallback(()=>load(false),[load]);
  useEffect(()=>{
    offset.current=0;setMore(false);setPosts([]);setTasks([]);void refresh();
    return ()=>{sequence.current++;};
  },[refresh]);
  return {posts,tasks,error,refresh,scope:{all,setAll,more,reset:()=>load(false,true),loadMore:()=>void load(true)}};
}
