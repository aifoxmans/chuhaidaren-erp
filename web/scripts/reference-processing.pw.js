// Run from the repository root against the local Vite server. The archive endpoint is isolated.
async page=>{
  const origin='http://127.0.0.1:5173';
  await page.goto(origin);
  await page.route(origin+'/__test-video',r=>r.fulfill({path:'web/scripts/fixtures/portrait-audio.mp4',contentType:'video/mp4'}));
  let relays = 0;
  const stalled = 'https://fixture.tokcdn.com/original.mp4';
  await page.route(stalled, () => {});
  await page.route(origin+'/api/references/video-file', r => {
    if (r.request().postDataJSON().url !== stalled) throw Error('Unexpected relay request');
    relays++;
    return r.fulfill({path:'web/scripts/fixtures/portrait-audio.mp4',contentType:'video/mp4'});
  });
  const recovered = await page.evaluate(async url => {
    const {readOriginal, inspectVideo} = await import('/src/referenceVideo.ts');
    const signal = AbortSignal.timeout(15000);
    return inspectVideo(await readOriginal(url, signal), signal);
  }, stalled);
  if (relays !== 1 || !recovered.has_audio) throw Error('Stalled CDN must fall back to a readable original');
  const transfer = await page.evaluate(async () => {
    const { readOriginal } = await import('/src/referenceVideo.ts');
    const realFetch = window.fetch, realTimer = window.setTimeout.bind(window);
    const progress = [];
    try {
      // Scale the idle window. Each arriving chunk must start a new window.
      window.setTimeout = (fn, ms, ...args) => realTimer(fn, ms === 45000 ? 700 : ms, ...args);
      window.fetch = async (url, options) => new Response(new ReadableStream({
        start(controller) {
          options.signal.addEventListener('abort', () => controller.error(options.signal.reason), {once:true});
          if (!url.endsWith('/slow')) return;
          for (let i = 1; i <= 5; i++) realTimer(() => {
            controller.enqueue(new Uint8Array(1024));
            if (i === 5) controller.close();
          }, i * 270);
        }
      }), {headers:{'content-type':'video/mp4','content-length':'5120'}});
      const signal = new AbortController().signal;
      const file = await readOriginal(location.origin + '/slow', signal, message => progress.push(message));
      const stalled = await readOriginal(location.origin + '/stuck', signal).then(() => '', e => e.message);
      return {size: file.size, reports: progress.length, stalled};
    } finally { window.fetch = realFetch; window.setTimeout = realTimer; }
  });
  if (transfer.size !== 5120 || transfer.reports < 2 || !transfer.stalled.includes('没有返回新数据')) throw Error('Idle timeout or progress regression');
  const calls=[];
  await page.route('**/api/references/video-objects?*',async r=>{
    const q=new URL(r.request().url()).searchParams, size=r.request().postDataBuffer().length;
    calls.push([+q.get('duration'),size]);
    await r.fulfill({json:{code:0,data:{id:'ok',url:'/ok',size,has_audio:q.get('has_audio')==='true',duration:+q.get('duration'),width:+q.get('width'),height:+q.get('height')}}});
  });
  const result=await page.evaluate(async()=>{
    const {prepareReference,inspectVideo,maxReferenceBytes}=await import('/src/referenceVideo.ts');
    const original=await(await fetch('/__test-video')).blob(), signal=new AbortController().signal;
    const info=await inspectVideo(original,signal);
    if(!info.has_audio)throw Error('Fixture must have an audio track');
    const results=[];
    for(const [target,cap] of [[original.size,info.duration],[maxReferenceBytes,info.duration],[maxReferenceBytes+1,info.duration],[original.size,2],[maxReferenceBytes+1,2]]){
      const file=target===original.size?original:new Blob([original,new Uint8Array(target-original.size)],{type:'video/mp4'});
      const done=await prepareReference(file,cap,signal,()=>{});
      if(done.size>maxReferenceBytes || done.duration>cap || done.duration<Math.min(info.duration,cap)-.2 || !done.has_audio || done.width!==90 || done.height!==160)throw Error('Bad processed metadata: '+JSON.stringify(done));
      if(target<=maxReferenceBytes && cap===info.duration && done.size!==target)throw Error('Compliant input changed');
      results.push({input:target,size:done.size,seconds:done.duration,cap});
    }
    return results;
  });
  return {result,calls:calls.length};
}