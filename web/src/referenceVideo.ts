import { getToken, getViewTenant, request } from './api';

export const maxReferenceBytes=40*1024*1024;
export interface VideoInfo { duration:number; width:number; height:number }
export interface ArchivedVideo extends VideoInfo { id:string; url:string; size:number }

export async function readOriginal(url:string,signal:AbortSignal):Promise<Blob>{
  try {
    const r=await fetch(url,{signal,credentials:'omit',referrerPolicy:'no-referrer'});
    if(r.ok && !r.headers.get('content-type')?.startsWith('text/'))return await r.blob();
  } catch {signal.throwIfAborted();}
  const token=getToken(),tenant=getViewTenant();
  const response=await fetch('/api/references/video-file',{method:'POST',signal,headers:{'Content-Type':'application/json',
    ...(token?{Authorization:'Bearer '+token}:{}),...(tenant?{'x-view-tenant':tenant}:{})},body:JSON.stringify({url})});
  if(!response.ok)throw Error((await response.json().catch(()=>null))?.msg || '无法读取原片，请更换直链或上传文件。');
  return response.blob();
}

export function inspectVideo(file:Blob,signal:AbortSignal):Promise<VideoInfo>{
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const el=document.createElement('video'),url=URL.createObjectURL(file);
    const cleanup=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);el.onloadedmetadata=null;el.onerror=null;el.removeAttribute('src');el.load();URL.revokeObjectURL(url);};
    const error=()=>{cleanup();reject(Error('无法读取原片时长或画幅，请使用可播放的 MP4、MOV 或 WebM。'));};
    const abort=()=>{cleanup();reject(signal.reason);};
    const timer=window.setTimeout(error,20000);
    el.onloadedmetadata=()=>{
      const info={duration:el.duration,width:el.videoWidth,height:el.videoHeight};
      if(!Number.isFinite(info.duration)||info.duration<=0||!info.width||!info.height){error();return;}
      cleanup();resolve(info);
    };
    el.onerror=error;signal.addEventListener('abort',abort,{once:true});el.preload='metadata';el.src=url;
  });
}

export async function prepareReference(file:Blob,cap:number,signal:AbortSignal,status:(message:string)=>void):Promise<ArchivedVideo>{
  if(!Number.isFinite(cap)||cap<=0)throw Error('缺少参考视频时长规格，请同步模型。');
  status('正在读取原片时长和画幅…');
  let info=await inspectVideo(file,signal),output=file;
  if(info.duration>cap||file.size>maxReferenceBytes){
    const {fitVideo}=await import('./referenceTranscode');
    ({file:output,info}=await fitVideo(file,info,cap,signal,status));
  }
  signal.throwIfAborted();
  if(info.duration>cap||output.size>maxReferenceBytes)throw Error('成品未通过时长或大小校验。');
  status('正在转存 S3 Center…');
  const params=new URLSearchParams(Object.entries(info).map(([k,v])=>[k,String(v)]));
  return request('/api/references/video-objects?'+params,{method:'POST',signal,headers:{'Content-Type':'application/octet-stream'},body:output});
}
