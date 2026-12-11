import { getToken, getViewTenant, request } from './api';

export const maxReferenceBytes = 40 * 1024 * 1024;
export interface VideoInfo {
  duration: number;
  width: number;
  height: number;
  has_audio: boolean;
}
export interface ArchivedVideo extends VideoInfo {
  id: string;
  url: string;
  size: number;
}

async function downloadVideo(url: string, options: RequestInit, signal: AbortSignal, headerWait: number, status?: (text: string) => void) {
  const timeout = new AbortController();
  const expire = () => timeout.abort();
  let timer = window.setTimeout(expire, headerWait);
  try {
    const response = await fetch(url, { ...options, signal: AbortSignal.any([signal, timeout.signal]) });
    if (!response.ok) {
      if (options.method === 'POST') {
        const detail = await response.json().catch(() => null);
        if (detail?.msg) throw Error(detail.msg);
      }
      throw Error('视频来源暂时无法读取。');
    }
    const mime = response.headers.get('content-type') || 'application/octet-stream';
    if (!response.body || mime.startsWith('text/')) throw Error('素材链接没有返回视频文件。');
    const total = Number(response.headers.get('content-length')) || 0;
    const reader = response.body.getReader();
    const chunks: BlobPart[] = [];
    let size = 0, lastReport = 0;
    while (true) {
      window.clearTimeout(timer);
      timer = window.setTimeout(expire, 45000);
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
      if (Date.now() - lastReport >= 500) {
        const amount = (size / 1048576).toFixed(1);
        const limit = total ? ' / ' + (total / 1048576).toFixed(1) : '';
        status?.('正在读取视频原片 · ' + amount + limit + ' MiB');
        lastReport = Date.now();
      }
    }
    return new Blob(chunks, { type: mime });
  } catch (error) {
    signal.throwIfAborted();
    if (timeout.signal.aborted) throw Error('视频来源长时间没有返回新数据，请重试或更换原片。');
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function readOriginal(url: string, signal: AbortSignal, status?: (text: string) => void): Promise<Blob> {
  const host = new URL(url, location.href).hostname;
  const canRelay = /(^|[.])(tokcdn|tiktokcdn(?:-us|-eu)?|tiktokv|byteoversea|muscdn)[.]com$/i.test(host);
  try {
    return await downloadVideo(url, { credentials: 'omit', referrerPolicy: 'no-referrer' }, signal, canRelay ? 8000 : 45000, status);
  } catch (error) {
    signal.throwIfAborted();
    if (!canRelay) {
      if (error instanceof TypeError) throw Error('浏览器无法读取这个视频链接，请检查跨域访问设置或上传原片。');
      throw error;
    }
  }
  const token = getToken(), tenant = getViewTenant();
  return downloadVideo('/api/references/video-file', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(tenant ? { 'x-view-tenant': tenant } : {}),
    },
    body: JSON.stringify({ url }),
  }, signal, 45000, status);
}

export async function inspectVideo(file: Blob, signal: AbortSignal): Promise<VideoInfo> {
  const { Input, BlobSource, MP4, QTFF, WEBM } = await import('mediabunny');
  signal.throwIfAborted();
  const input = new Input({ source: new BlobSource(file), formats: [MP4, QTFF, WEBM] });
  const stop = () => input.dispose();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video) throw Error('缺少视频轨');
    const [width, height, audio, duration] = await Promise.all([
      video.getDisplayWidth(),
      video.getDisplayHeight(),
      input.getPrimaryAudioTrack(),
      input.getDurationFromMetadata().then((t) => t ?? input.computeDuration()),
    ]);
    if (!Number.isFinite(duration) || duration <= 0 || !width || !height) throw Error('视频时长或画幅无效');
    return { duration, width, height, has_audio: !!audio };
  } catch {
    signal.throwIfAborted();
    throw Error('无法读取原片时长或画幅，请使用有视频轨的 MP4、MOV 或 WebM。');
  } finally {
    signal.removeEventListener('abort', stop);
    input.dispose();
  }
}

export async function prepareReference(
  file: Blob,
  cap: number,
  signal: AbortSignal,
  status: (message: string) => void,
): Promise<ArchivedVideo> {
  if (!Number.isFinite(cap) || cap <= 0) throw Error('缺少参考视频时长规格，请同步模型。');
  status('正在读取原片时长和画幅…');
  let info = await inspectVideo(file, signal),
    output = file;
  if (info.duration > cap || file.size > maxReferenceBytes) {
    const { fitVideo } = await import('./referenceTranscode');
    ({ file: output, info } = await fitVideo(file, info, cap, signal, status));
  }
  signal.throwIfAborted();
  if (info.duration > cap || output.size > maxReferenceBytes) throw Error('成品未通过时长或大小校验。');
  status('正在转存 S3 Center…');
  const params = new URLSearchParams(Object.entries(info).map(([k, v]) => [k, String(v)]));
  return request('/api/references/video-objects?' + params, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/octet-stream' },
    body: output,
  });
}
