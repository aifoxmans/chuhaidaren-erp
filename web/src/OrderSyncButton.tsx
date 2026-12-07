import { useEffect, useRef, useState } from 'react';
import { api, request, type Shop } from './api';

type Job = { shop: Shop; id?: string; status: string; error?: string; attempts?: number; fetched?: number };
const active = (job: Job) => job.status === 'pending' || job.status === 'running';

export function OrderSyncButton({shops, shopId, onComplete}: {shops:Shop[]; shopId:string; onComplete:()=>void}) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const working = useRef(false);
  const reload = useRef(onComplete);
  reload.current = onComplete;
  const targets = shops.filter(s => s.status === 'authorized' && (!shopId || s.id === shopId));
  const pending = jobs.filter(active).length;
  const done = jobs.filter(j => j.status === 'succeeded');
  const errors = jobs.filter(j => j.error);
  const unknown = jobs.some(j => j.status === 'unknown');

  async function sync() {
    if (!targets.length || working.current || pending || unknown) return;
    working.current = true;
    setSubmitting(true); setJobs([]);
    try {
      const queued: Job[] = [];
      for (const shop of targets) {
        try {
          const job = await api.syncOrders(shop.id);
          queued.push({shop, id:job.job_id, status:job.status});
        } catch (e) {
          queued.push({shop, status:'failed', error:e instanceof Error ? e.message : '提交失败'});
        }
      }
      setJobs(queued);
    } finally { working.current = false; setSubmitting(false); }
  }

  useEffect(() => {
    if (!jobs.some(active)) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const next = await Promise.all(jobs.map(async (job):Promise<Job> => {
        if (!active(job)) return job;
        try {
          const result = await request<{status:string; fetched_count:number}>(
            '/api/shops/' + job.shop.id + '/sync/orders/' + job.id, {signal:controller.signal});
          return {...job, status:result.status, attempts:0, fetched:result.fetched_count,
            error:result.status === 'failed' ? '同步失败，请检查店铺授权后重试' : undefined};
        } catch {
          const attempts = (job.attempts || 0) + 1;
          return attempts < 3 ? {...job, attempts} : {...job, status:'unknown', error:'暂时无法读取任务状态'};
        }
      }));
      if (controller.signal.aborted) return;
      setJobs(next);
      if (next.some((j,i) => j.status === 'succeeded' && active(jobs[i]))) reload.current();
    }, 2500);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [jobs]);

  return <>
    <span className="order-sync-feedback" role="status">{pending > 0 && '正在同步 ' + pending + ' 家店铺'}
      {done.length > 0 && ' 已完成 ' + done.length + ' 家，共读取 ' + done.reduce((n,j) => n + (j.fetched || 0),0) + ' 条订单'}
      {errors.map(j => <span key={j.shop.id}> {j.shop.shop_name} · {j.error}</span>)}</span>
    {unknown && <button className="btn small" onClick={() => setJobs(jobs.map(j => j.status === 'unknown'
      ? {...j, status:'pending', error:undefined, attempts:0} : j))}>重新查询进度</button>}
    <button type="button" className="btn teal" onClick={() => void sync()} disabled={!targets.length || submitting || !!pending || unknown}
      title={!targets.length ? '暂无可同步的已授权店铺' : '同步' + (shopId ? '当前店铺' : '全部已授权店铺') + '的订单'}>
      {submitting ? '提交中…' : pending ? '同步中…' : '同步订单'}
    </button>
  </>;
}
