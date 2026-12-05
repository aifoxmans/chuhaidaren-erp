// Run with Vite on port 5173: playwright-cli run-code --filename=scripts/content-studio.pw.js
async page => {
  const origin = 'http://127.0.0.1:5173';
  const product = { id:'product', title:'Studio fixture', main_image_url:origin+'/fixture-product.svg', shop_id:'shop',shop_name:'Fixture shop',tiktok_product_id:'12345',images:[],skus:[] };
  const creator = { id:'creator',nickname:'Fixture creator' };
  const posts = Array.from({length:14},(_,i)=>({id:'old-'+i,kind:'photo',caption:'历史图文 '+i,
    status:'pending_publish',product_id_external:'12345',payload:{studio:true,catalog_id:'product',image_urls:[]},created_at:'2026-01-01T00:00:00Z'}));
  let submitted=0, published=0, tasks=[];
  const clip = await page.evaluate(async()=>{
    const canvas=document.createElement('canvas'); canvas.width=32;canvas.height=32;
    const stream=canvas.captureStream(10), recorder=new MediaRecorder(stream,{mimeType:'video/webm'});
    const chunk=new Promise(resolve=>{recorder.ondataavailable=e=>resolve(e.data);});
    recorder.start();canvas.getContext('2d').fillRect(0,0,32,32);
    await new Promise(resolve=>setTimeout(resolve,250));recorder.stop();
    const blob=await chunk;stream.getTracks().forEach(t=>t.stop());
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  await page.addInitScript(origin=>{if(location.origin===origin)localStorage.setItem('kxx_token','test');},origin);
  let playerLoads=0;
  await page.route(product.main_image_url, route=>route.fulfill({contentType:'image/svg+xml',
    body:'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48"><rect width="64" height="48" fill="teal"/></svg>'}));
  await page.route('https://www.tiktok.com/player/**', route=>{
    const message=++playerLoads===1 ? {type:'onPlayerError',value:{errorCode:1001}} : {type:'onPlayerReady'};
    return route.fulfill({contentType:'text/html',body:'<script>parent.postMessage('+JSON.stringify({...message,'x-tiktok-player':true})+','+JSON.stringify(origin)+')</script>'});
  });
  await page.route(origin+'/api/**',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    let data;
    if(path==='/api/shops')data=[{id:'shop',shop_name:'Fixture shop'}];
    else if(path==='/api/creators')data=[creator];
    else if(path==='/api/products')data={total:2,items:[product,{...product,id:'no-cover',title:'Without cover',main_image_url:null}]};
    else if(path==='/api/products/product')data=product;
    else if(path==='/api/content/posts' && req.method()==='GET')data=posts;
    else if(path==='/api/ai/tasks')data={items:tasks};
    else if(path==='/api/ai/settings')data={base_url:'https://gateway.example',has_api_key:true,video_model:'Fixture model'};
    else if(path==='/api/ai/videos'){
      const input=req.postDataJSON();
      tasks=[{id:'ai-task',kind:'video',input_ref:product.id,model:'Fixture model',status:'completed',studio_input:input,created_at:new Date().toISOString()}];
      data={id:'ai-task'};
    }else if(path==='/api/ai/videos/ai-task/media'){
      return route.fulfill({contentType:'video/webm',body:Buffer.from(clip)});
    }else if(path==='/api/content/studio'){
      const body=req.postDataBuffer().toString();
      if(!body.includes('"ai_task_id":"ai-task"') || !body.includes('"precheck":true') || !body.includes('"creator_id":"creator"')) throw Error('Missing submission presets');
      submitted++;
      posts.unshift({id:'submitted',creator_id:'creator',kind:'video',status:'pending_publish',caption:'Fixture caption',product_id_external:'12345',
        payload:{studio:true,precheck:true,catalog_id:'product'},precheck_status:'checking',created_at:new Date().toISOString()});
      data={id:'submitted',status:'pending_publish'};
    }else if(path.endsWith('/action')){published++;data={};}
    else if(path==='/api/analytics/bestselling')data={videos:[{id:'12345678901234567',title:'Fixture reference'}]};
    else return route.fulfill({status:404});
    await route.fulfill({json:{code:0,data}});
  });
  await page.setViewportSize({width:1440,height:950});
  await page.goto(origin+'/content');
  const candidate=page.getByRole('button',{name:/Studio fixture/});
  const cover=candidate.locator('img');
  await cover.waitFor();
  await cover.evaluate(img=>img.decode());
  if(await cover.evaluate(img=>img.naturalWidth)!==64)throw Error('Product picker did not load the catalog thumbnail');
  const placeholder=page.getByRole('button',{name:/Without cover/}).locator('img');
  await placeholder.evaluate(img=>img.decode());
  if(!(await placeholder.getAttribute('src')).startsWith('data:image/'))throw Error('Missing product cover should show a placeholder');
  await candidate.click();
  await page.waitForURL(origin+'/content?product=product');
  const history=page.getByRole('complementary',{name:'历史创作'});
  const reference=page.getByRole('button',{name:/Fixture reference/});
  const assertPortrait=async locator=>{
    const box=await locator.boundingBox();
    if(!box || Math.abs(box.height - box.width * 16 / 9)>1)throw Error('Reference media must use a 9:16 frame');
  };
  await reference.click();
  const player=page.locator('.studio-reference-view iframe');
  for(const width of [1440,390,320]){
    await page.setViewportSize({width,height:950});
    await assertPortrait(reference);
    await assertPortrait(player);
    if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('Studio overflows the viewport');
    const toggle=await page.getByRole('checkbox',{name:'提交后进行视频预检'}).boundingBox();
    if(!toggle || toggle.width<toggle.height*1.5)throw Error('Precheck switch track is clipped');
  }
  await page.setViewportSize({width:1440,height:950});
  await page.getByText('TikTok 已无法提供此视频。').waitFor();
  await page.getByRole('button',{name:'重新加载',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.studio-player-actions [role=status]')?.textContent==='');
  await page.getByRole('button',{name:'收起预览'}).click();
  await history.getByText('历史图文 13',{exact:true}).click();
  await history.getByRole('button',{name:'返回列表'}).click();
  if(!await history.locator('.studio-phone-body').evaluate(e=>e.scrollHeight>e.clientHeight))throw Error('History should scroll inside phone');
  await page.getByRole('button',{name:'图文编辑',exact:true}).click();
  await page.getByRole('button',{name:'添加图片'}).click();
  await page.locator('.studio-editor').getByRole('alert').filter({hasText:'有效的图片网址'}).waitFor();
  await page.getByRole('button',{name:'AI 视频',exact:true}).click();
  await page.getByLabel('视频脚本').fill('Demonstrate the product');
  await page.getByRole('button',{name:'生成视频',exact:true}).click();
  await history.getByText('Demonstrate the product',{exact:true}).waitFor();
  await page.getByLabel('发布账号',{exact:true}).selectOption('creator');
  await page.getByLabel('发布标题 / 文案').fill('Fixture caption');
  await page.getByRole('button',{name:'提交运营',exact:true}).click();
  await page.getByText('已提交运营，任务已进入待发布列表。').waitFor();
  if(submitted!==1 || published!==0)throw Error('Submission must only enqueue');
  await page.locator('.studio-submit').getByRole('link',{name:'查看运营任务'}).click();
  const queued=page.getByRole('row').filter({hasText:'Fixture caption'}).first();
  await queued.getByRole('button',{name:'查询预检'}).waitFor();
  if(await queued.getByRole('button',{name:'确认发布'}).count())throw Error('Unfinished precheck allowed publication');
  return {scrollableHistory:true,aiDraftSubmitted:true,pendingOperations:true};
}
