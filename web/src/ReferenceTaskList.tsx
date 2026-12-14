import { useEffect, useState } from 'react';
import { request } from './api';
import { jobLabel, type ReferenceJob } from './referenceJobs';
import type { ArchivedVideo } from './referenceVideo';

export function ReferenceJobs({ onUse, onRetry, disabled = false }: { onRetry?: (id: string) => void; disabled?: boolean; onUse: (result: ArchivedVideo, title: string) => void }) {
  const [jobs, setJobs] = useState<ReferenceJob[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function sync() {
      try {
        const rows = await request<ReferenceJob[]>('/api/references/jobs', { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) });
        setJobs(rows); setError('');
      } catch { if (!controller.signal.aborted) setError('任务进度暂未同步，正在重新连接…'); }
      if (!controller.signal.aborted) timer = setTimeout(sync, 5000);
    }
    void sync();
    return () => { controller.abort(); clearTimeout(timer); };
  }, []);
  async function act(job: ReferenceJob) {
    setBusy(job.id); setError('');
    try {
      const result = await request<ReferenceJob>('/api/references/jobs/' + job.id + (job.status === 'failed' ? '/retry' : ''), { method: job.status === 'failed' ? 'POST' : 'GET' });
      setJobs(rows => rows.map(row => row.id === result.id ? result : row));
      if (result.result) onUse(result.result, job.title);
      else if (job.status === 'failed') onRetry?.(job.id);
    } catch (e) { setError(e instanceof Error ? e.message : '操作失败，请重试'); }
    finally { setBusy(''); }
  }
  if (!jobs.length && !error) return null;
  const active = jobs.filter(j => !j.processing_paused && (j.status === 'queued' || j.status === 'running')).length;
  const paused = jobs.some(j => j.processing_paused);
  return <details className="reference-jobs">
    <summary>素材处理任务 <span>{active ? `${active} 项处理中` : paused ? '处理已暂停' : '查看最近任务'}</span></summary>
    <p className="muted">{paused ? '素材处理暂时暂停，已有任务和已完成素材均已保留。' : '提交后由后台继续处理，离开页面也可稍后取回素材。'}</p>
    {error && <p role="status">{error}</p>}
    <ul>{jobs.map(job => <li key={job.id}>
      <div className="reference-job-info"><strong>{job.title || '参考视频'}</strong>
        <span className={job.status === 'failed' ? 'reference-job-error' : ''}>{jobLabel(job)} · {job.cap} 秒规格</span>
        {job.status === 'running' && !job.processing_paused && <progress max={100} value={job.progress} aria-label="素材处理阶段进度" />}
        {job.error && <small className="reference-job-error">{job.error}</small>}
      </div>
      {(job.status === 'succeeded' || job.status === 'failed') && <button type="button" className="btn small" disabled={disabled || !!busy || job.processing_paused} onClick={() => void act(job)}>
        {busy === job.id ? '请稍候…' : job.status === 'failed' ? '重试' : '使用素材'}
      </button>}
    </li>)}</ul>
  </details>;
}
