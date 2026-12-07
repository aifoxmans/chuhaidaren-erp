import { useEffect, useRef, useState } from 'react';
import { request, type AiTask, type ContentPost } from './api';
import { isHttpUrl } from './validation';

export function VideoPlayer({file,post,task}:{file?:File;post?:ContentPost;task?:AiTask}) {
  return <StreamVideo file={file} archiveId={post?.payload?.stored_media || post?.payload?.studio ? post.id : undefined}
    sourceUrl={post?.payload?.source_url} generationId={task?.id} resultUrl={task?.result_url}/>;
}

export function StreamVideo({file,archiveId,sourceUrl,generationId,resultUrl,autoPlay=false,onRetry}:{
  file?:File; archiveId?:string; sourceUrl?:string; generationId?:string; resultUrl?:string|null;
  autoPlay?:boolean; onRetry?:()=>void;
}) {
  const element = useRef<HTMLVideoElement>(null);
  const [attempt,setAttempt] = useState(0);
  const [notice,setNotice] = useState('');
  const [error,setError] = useState('');

  useEffect(()=>{
    const player=element.current!;
    const lifecycle=new AbortController();
    const tried=new Set<string>();
    let lastError='此记录没有可播放的视频来源。';
    let objectUrl='';
    let resume=false;
    let stopSource=()=>{};
    setError('');setNotice('正在加载视频预览…');

    // The browser requests metadata and byte ranges itself. A source stays
    // active until it fails or the user closes/switches this preview.
    async function trySource(url:string) {
      if(lifecycle.signal.aborted || tried.has(url))return;
      tried.add(url);
      await new Promise<void>(resolve=>{
        let timer:number;
        const events=new AbortController();
        const finish=(message?:string)=>{
          if(events.signal.aborted)return;
          events.abort();window.clearTimeout(timer);
          if(message)lastError=message;
          player.removeAttribute('src');player.load();
          resolve();
        };
        const arm=()=>{
          window.clearTimeout(timer);
          timer=window.setTimeout(()=>finish('视频来源响应超时，请重试。'),20000);
        };
        const ready=()=>{window.clearTimeout(timer);setNotice('');};
        const options={signal:events.signal};
        player.addEventListener('loadedmetadata',ready,options);
        player.addEventListener('playing',ready,options);
        player.addEventListener('play',()=>{resume=true;},options);
        player.addEventListener('waiting',()=>{if(!player.paused)arm();},options);
        player.addEventListener('pause',()=>{
          resume=false;
          if(player.readyState>=1)window.clearTimeout(timer);
        },options);
        player.addEventListener('error',()=>finish('视频来源已失效或浏览器无法解码，请重试。'),options);
        stopSource=()=>finish();
        setNotice(tried.size>1?'正在尝试备用视频来源…':'正在加载视频预览…');arm();
        player.src=url;
        player.load();
        if(resume)void player.play().catch(()=>{});
      });
    }
    async function protectedSource(kind:'archive'|'generation', id:string) {
      if(lifecycle.signal.aborted)return;
      const access=new AbortController();
      const cancel=()=>access.abort();
      lifecycle.signal.addEventListener('abort',cancel,{once:true});
      const timeout=window.setTimeout(cancel,12000);
      const path='/api/studio/play/'+kind+'/'+encodeURIComponent(id);
      let data:{url:string|null;result_url:string|null;prefer_archive?:boolean};
      try {
        data=await request<typeof data>(path,{method:'POST',signal:access.signal});
      } catch(e) {
        lastError=access.signal.aborted?'获取播放地址超时，请重试。':e instanceof Error?e.message:'获取播放地址失败。';
        return;
      } finally {
        window.clearTimeout(timeout);
        lifecycle.signal.removeEventListener('abort',cancel);
      }
      const direct=data.result_url && isHttpUrl(data.result_url) ? data.result_url : null;
      const stream=data.url===path ? path : null;
      for(const url of data.prefer_archive ? [stream,direct] : [direct,stream]){
        if(url)await trySource(url);
      }
    }
    async function load() {
      if(file){objectUrl=URL.createObjectURL(file);await trySource(objectUrl);}
      if(archiveId)await protectedSource('archive',archiveId);
      if(sourceUrl && isHttpUrl(sourceUrl))await trySource(sourceUrl);
      if(resultUrl && isHttpUrl(resultUrl))await trySource(resultUrl);
      if(generationId)await protectedSource('generation',generationId);
      if(!lifecycle.signal.aborted){setNotice('');setError(lastError);}
    }
    void load().catch(()=>{if(!lifecycle.signal.aborted){setNotice('');setError('视频预览失败，请重试。');}});
    return ()=>{
      lifecycle.abort();stopSource();
      if(objectUrl)URL.revokeObjectURL(objectUrl);
    };
  },[file,archiveId,sourceUrl,generationId,resultUrl,attempt]);

  return <>
    <video ref={element} className="studio-video" controls playsInline autoPlay={autoPlay} muted={autoPlay}
      tabIndex={0} preload="metadata" hidden={!!error} aria-label="视频预览"/>
    {notice && <p className="muted" role="status">{notice}</p>}
    {error && <div className="studio-notice" role="status">{error} <button className="btn small" onClick={onRetry ?? (()=>setAttempt(n=>n+1))}>重试</button></div>}
  </>;
}
