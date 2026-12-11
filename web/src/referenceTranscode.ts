import { FFmpeg } from '@ffmpeg/ffmpeg';
import core from '@ffmpeg/core?url';
import wasm from '@ffmpeg/core/wasm?url';
import { inspectVideo, maxReferenceBytes, type VideoInfo } from './referenceVideo';

export async function fitVideo(
  source: Blob,
  original: VideoInfo,
  cap: number,
  signal: AbortSignal,
  status: (msg: string) => void,
) {
  signal.throwIfAborted();
  const ff = new FFmpeg(),
    stop = () => ff.terminate();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const clip = original.duration > cap;
    status(clip ? '正在截取开头 ' + cap + ' 秒…' : '正在压缩参考视频…');
    await ff.load({ coreURL: new URL(core, location.href).href, wasmURL: new URL(wasm, location.href).href });
    signal.throwIfAborted();
    const bytes = new Uint8Array(await source.arrayBuffer());
    signal.throwIfAborted();
    await ff.writeFile('source', bytes);
    let seconds = Math.min(original.duration, cap);
    // Try a lossless cut before transcoding. Check actual timestamps and byte size after each pass.
    for (let pass = clip ? 0 : 1; pass <= 3; pass++) {
      signal.throwIfAborted();
      const sourceRate = Math.max(256, Math.ceil((source.size * 8) / original.duration / 1000));
      const rate = Math.max(
        16,
        Math.min(
          8000,
          sourceRate,
          Math.floor(((maxReferenceBytes * 8) / seconds / 1000) * (pass < 2 ? 0.89 : 0.72) - 128),
        ),
      );
      const args =
        pass === 0
          ? ['-c', 'copy']
          : [
              '-vf',
              'scale=trunc(iw/2)*2:trunc(ih/2)*2',
              '-c:v',
              'libx264',
              '-preset',
              'ultrafast',
              '-pix_fmt',
              'yuv420p',
              '-b:v',
              rate + 'k',
              '-maxrate',
              rate + 'k',
              '-bufsize',
              rate * 2 + 'k',
              '-c:a',
              'aac',
              '-b:a',
              '96k',
            ];
      if (pass > 0) status(clip ? '正在转码并校验截取片段…' : '正在压缩到 40 MiB 以内…');
      const code = await ff.exec([
        '-y',
        '-i',
        'source',
        '-t',
        String(seconds),
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
        ...args,
        '-movflags',
        '+faststart',
        'out.mp4',
      ]);
      if (code !== 0) continue;
      const data = await ff.readFile('out.mp4');
      if (typeof data === 'string' || !data.length) continue;
      const file = new Blob([new Uint8Array(data)], { type: 'video/mp4' });
      if (file.size > maxReferenceBytes) continue;
      const info = await inspectVideo(file, signal);
      if (original.has_audio && !info.has_audio) continue;
      if (info.duration <= cap) return { file, info };
      if (pass > 0) seconds = Math.max(0.05, seconds - (info.duration - cap) - 0.05);
    }
    throw Error('原片无法处理到当前模型规格，请更换原片并重试。');
  } finally {
    signal.removeEventListener('abort', stop);
    ff.terminate();
  }
}
