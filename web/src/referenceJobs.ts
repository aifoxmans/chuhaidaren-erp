import { request } from './api';
import { playbackPage, type StudioReference } from './studioReference';
import type { ArchivedVideo } from './referenceVideo';

export interface ReferenceJob {
  id: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  stage: string;
  progress: number;
  downloaded: number;
  total_bytes?: number;
  error?: string;
  title: string;
  cap: number;
  result?: ArchivedVideo;
  result_object?: string;
  processing_paused?: boolean;
}
export const referenceStages: Record<string, string> = {
  queued: '等待处理', download: '获取原片', download_retry: '重新连接原片', inspect: '检查视频', source_store: '保存原片',
  transcode: '裁剪与压缩', frames: '提取全片分镜', store: '保存素材', done: '处理完成',
};
export function jobLabel(job: ReferenceJob) {
  if (job.processing_paused) return '处理已暂停，任务已保留';
  const stage = referenceStages[job.stage] || '处理素材';
  if (job.status === 'failed') return stage + '失败';
  if ((job.stage === 'download' || job.stage === 'download_retry') && job.downloaded) {
    return stage + ' · ' + (job.downloaded / 1048576).toFixed(1) +
      (job.total_bytes ? ' / ' + (job.total_bytes / 1048576).toFixed(1) : '') + ' MiB';
  }
  return stage;
}
export async function startReference(input: {
  reference?: StudioReference; url?: string; objectId?: string; file?: Blob; uploadId?: string;
}, cap: number, signal: AbortSignal): Promise<ReferenceJob> {
  if (input.file) {
    if (input.file.size > 100 * 1024 * 1024) throw Error('原片大小须在 100 MiB 以内。');
    return request('/api/references/jobs/upload?' + new URLSearchParams({ cap: String(cap), id: input.uploadId || crypto.randomUUID() }), {
      method: 'POST', signal, headers: { 'Content-Type': 'application/octet-stream' }, body: input.file,
    });
  }
  const ref = input.reference;
  return request('/api/references/jobs', { method: 'POST', signal, body: JSON.stringify({
    cap, object_id: input.objectId, title: ref?.title || '参考视频',
    url: input.url || (ref && !ref.embedded ? ref.url : undefined),
    page: ref ? playbackPage(ref) || undefined : undefined,
    video_id: ref?.videoId, shop_id: ref?.shopId,
  }) });
}
function pause(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = window.setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, 2000);
    signal.addEventListener('abort', stop, { once: true });
  });
}
export async function watchReference(job: ReferenceJob, signal: AbortSignal, update: (job: ReferenceJob, connection?: string) => void): Promise<ArchivedVideo> {
  for (;;) {
    signal.throwIfAborted();
    update(job);
    if (job.processing_paused) throw Error('参考素材处理已暂停，已有任务与素材已保留，请稍后重试。');
    if (job.status === 'failed') throw Error(jobLabel(job) + '。' + (job.error || '请重试。'));
    if (job.status === 'succeeded' && job.result) return job.result;
    await pause(signal);
    try {
      job = await request<ReferenceJob>('/api/references/jobs/' + job.id, { signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]) });
    } catch (error) {
      signal.throwIfAborted();
      update(job, '暂时无法同步进度，后台任务继续执行，正在重新连接…');
      // Polling failures do not create another processing task.
      await pause(signal);
    }
  }
}
