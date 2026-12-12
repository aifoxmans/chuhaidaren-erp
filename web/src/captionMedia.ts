import { getToken, getViewTenant } from './api';
import { isTikTokPage } from './studioReference';

export type CaptionKind = 'video' | 'photo';
export type CaptionSource = {
  kind: CaptionKind;
  urls?: string[];
  file?: File;
  load?: (signal: AbortSignal) => Promise<Blob>;
  identity?: string;
};

async function remoteBlob(url: string, kind: CaptionKind, signal: AbortSignal) {
  const address=new URL(url);
  if (!['https:','http:'].includes(address.protocol) || address.username || address.password || isTikTokPage(url)) {
    throw Error('请提供视频原片或图片的直接网址。');
  }
  let response: Response;
  try {
    response=await fetch(url,{signal,credentials:'omit',referrerPolicy:'no-referrer'});
  } catch (e) {
    if (signal.aborted) throw e;
    const token=getToken(),tenant=getViewTenant();
    response=await fetch('/api/content/caption/source',{method:'POST',signal,
      headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...(tenant?{'x-view-tenant':tenant}:{})},
      body:JSON.stringify({url,kind})});
    if(!response.ok) throw Error((await response.json().catch(()=>null))?.msg || '无法读取远程素材，请检查原片网址。');
  }
  if (!response.ok || !response.body) throw Error('原片暂不可读，请检查网址、有效期或选择本地文件。');
  const limit=(kind==='video'?100:20)*1024*1024;
  const tooBig=()=>Error(kind==='video'?'视频超过 100 MB。':'图片超过 20 MB。');
  if(Number(response.headers.get('Content-Length'))>limit){await response.body.cancel();throw tooBig();}
  const reader=response.body.getReader(),chunks:BlobPart[]=[];
  let size=0;
  try{
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>limit){await reader.cancel();throw tooBig();}
      chunks.push(value);
    }
  }finally{reader.releaseLock();}
  return new Blob(chunks,{type:response.headers.get('Content-Type')||''});
}

function frame(source: CanvasImageSource, width: number, height: number) {
  if (!width || !height) throw Error('素材没有可解码的画面。');
  const scale=Math.min(1,720/Math.max(width,height));
  const canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(width*scale)); canvas.height=Math.max(1,Math.round(height*scale));
  const ctx=canvas.getContext('2d');
  if(!ctx) throw Error('浏览器无法提取画面。');
  ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(source,0,0,canvas.width,canvas.height);
  return canvas.toDataURL('image/jpeg',0.76);
}

export async function atVideoEvent(video: HTMLVideoElement, event: string, action: ()=>void, signal: AbortSignal) {
  signal.throwIfAborted();
  await new Promise<void>((resolve,reject)=>{
    const listeners=new AbortController();
    const finish=(error?: Error)=>{
      clearTimeout(timer);listeners.abort();
      if(error)reject(error);else resolve();
    };
    const timer=window.setTimeout(()=>finish(Error('视频解码超时，请使用可播放的原片。')),12000);
    const options={once:true,signal:listeners.signal};
    video.addEventListener(event,()=>finish(),options);
    video.addEventListener('error',()=>finish(Error('浏览器无法解码该视频，请选择可播放的 MP4、MOV 或 WebM。')),options);
    signal.addEventListener('abort',()=>finish(Error('已取消')),options);
    try{action();}catch{finish(Error('无法读取视频画面。'));}
  });
}

async function videoFrames(blob: Blob, signal: AbortSignal) {
  const video=document.createElement('video'), url=URL.createObjectURL(blob);
  video.muted=true;video.playsInline=true;video.preload='auto';
  try{
    await atVideoEvent(video,'loadeddata',()=>{video.src=url;},signal);
    if(!Number.isFinite(video.duration)){
      await atVideoEvent(video,'seeked',()=>{video.currentTime=1e9;},signal);
    }
    const duration=video.duration;
    if(!Number.isFinite(duration)||duration<=0)throw Error('无法读取视频时长。');
    const count=Math.min(6,Math.max(1,Math.ceil(duration/2)));
    const frames:string[]=[];
    for(let i=0;i<count;i++){
      const time=duration*(i+0.5)/count;
      if(Math.abs(video.currentTime-time)>0.001)await atVideoEvent(video,'seeked',()=>{video.currentTime=time;},signal);
      frames.push(frame(video,video.videoWidth,video.videoHeight));
    }
    return frames;
  }finally{video.removeAttribute('src');video.load();URL.revokeObjectURL(url);}
}

export async function captionFrames(s: CaptionSource, signal: AbortSignal) {
  signal.throwIfAborted();
  const urls=s.urls||[];
  if(s.kind==='video'){
    const blob=s.file || (s.load ? await s.load(signal) : await remoteBlob(urls[0],s.kind,signal));
    return videoFrames(blob,signal);
  }
  const count=Math.min(6,urls.length);
  const frames:string[]=[];
  for(let i=0;i<count;i++){
    const index=count===1?0:Math.round(i*(urls.length-1)/(count-1));
    const blob=await remoteBlob(urls[index],s.kind,signal);
    const bitmap=await createImageBitmap(blob).catch(()=>{throw Error(`第 ${index+1} 张图片无法解码，请检查原图。`);});
    try{signal.throwIfAborted();frames.push(frame(bitmap,bitmap.width,bitmap.height));}finally{bitmap.close();}
  }
  return frames;
}
