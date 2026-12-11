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

export async function readOriginal(url: string, signal: AbortSignal): Promise<Blob> {
  const firstByte = new AbortController();
  const host = new URL(url, location.href).hostname;
  const canRelay = /(^|[.])(tokcdn|tiktokcdn(?:-us|-eu)?|tiktokv|byteoversea|muscdn)[.]com$/i.test(host);
  const timer = canRelay ? window.setTimeout(() => firstByte.abort(), 8000) : undefined;
  try {
    const directSignal = AbortSignal.any([signal, firstByte.signal, AbortSignal.timeout(90000)]);
    const r = await fetch(url, { signal: directSignal, credentials: 'omit', referrerPolicy: 'no-referrer' })
      .finally(() => window.clearTimeout(timer));
    if (r.ok && !r.headers.get('content-type')?.startsWith('text/')) return await r.blob();
  } catch {
    signal.throwIfAborted();
  }
  const token = getToken(),
    tenant = getViewTenant();
  const response = await fetch('/api/references/video-file', {
    method: 'POST',
    signal:AbortSignal.any([signal,AbortSignal.timeout(180000)]),
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(tenant ? { 'x-view-tenant': tenant } : {}),
    },
    body: JSON.stringify({ url }),
  });
  if (!response.ok)
    throw Error((await response.json().catch(() => null))?.msg || '无法读取原片，请更换直链或上传文件。');
  return response.blob();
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
