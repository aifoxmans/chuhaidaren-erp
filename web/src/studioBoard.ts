import { atVideoEvent } from './captionMedia';
import { request } from './api';

// Sample the full source before the model-specific clip. Only the analysis model sees the sheet.
export async function saveBoard(file: Blob, sourceId: string, signal: AbortSignal) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  const url = URL.createObjectURL(file);
  try {
    await atVideoEvent(
      video,
      'loadeddata',
      () => {
        video.src = url;
      },
      signal,
    );
    const duration = video.duration;
    if (!Number.isFinite(duration) || duration <= 0 || !video.videoWidth) throw Error('无法读取分镜画面');
    const count = Math.min(64, Math.max(4, Math.ceil(duration * 3)));
    const cols = Math.ceil(Math.sqrt(count));
    const width = video.videoWidth > video.videoHeight ? 288 : 168;
    const height = width === 288 ? 162 : 256;
    const scale = Math.min(width / video.videoWidth, height / video.videoHeight);
    const w = video.videoWidth * scale,
      h = video.videoHeight * scale;
    const canvas = document.createElement('canvas');
    canvas.width = width * cols;
    canvas.height = (height + 22) * Math.ceil(count / cols);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw Error('当前浏览器无法绘制分镜');
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.font = 'bold 16px sans-serif';
    ctx.fillStyle = 'white';
    for (let i = 0; i < count; i++) {
      const time = (duration * (i + 0.5)) / count;
      await atVideoEvent(
        video,
        'seeked',
        () => {
          video.currentTime = time;
        },
        signal,
      );
      const x = (i % cols) * width,
        y = Math.floor(i / cols) * (height + 22);
      ctx.drawImage(video, x + (width - w) / 2, y + (height - h) / 2, w, h);
      ctx.fillText(time.toFixed(2) + ' s', x + 6, y + height + 17);
    }
    const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
    if (!jpeg) throw Error('分镜预览生成失败');
    await request('/api/studio/boards/' + sourceId + '?duration=' + duration, {
      method: 'POST',
      body: jpeg,
      headers: { 'Content-Type': 'image/jpeg' },
      signal,
    });
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}
