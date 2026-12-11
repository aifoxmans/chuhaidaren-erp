// Run with Vite on port 5173: playwright-cli run-code --filename=scripts/content-studio.pw.js
async page => {
  const origin = 'http://127.0.0.1:5173';
  const product = { id:'product', title:'Studio fixture', main_image_url:origin+'/fixture-product.svg', shop_id:'shop',shop_name:'Fixture shop',tiktok_product_id:'12345',images:[],skus:[] };
  async function chooseModel(id) {
    await page.getByRole('button',{name:'视频模型',exact:true}).click();
    await page.getByRole('option',{name:new RegExp('^'+id+'(?: 默认)?$')}).click();
  }
  const creator = { id:'creator',nickname:'Fixture creator' };
  const muse = {id:'muse-video',modes:['reference','frames','text'],ratios:['9:16','16:9','1:1'],resolutions:['720p','1080p'],durations:Array.from({length:26},(_,i)=>i+5),frames:1,images:3,videos:1,audio:0,total:4};
  const omni={...muse,id:'gemini-omni',images:7,videos:1,total:7,video_edit:{min_images:1,max_images:5}};
  const seedance = {...muse,id:'sd-2-5',vendor:'字节跳动',vendor_icon:'Doubao.Color',icon:'Doubao.Color',
    variants:[{model:'sd-2-5',resolution:'720p',durations:[5,15,30]},{model:'sd-2-5-1080p',resolution:'1080p',durations:[6,8],capabilities:{modes:['frames','text'],frames:1,images:0,videos:0,audio:0,total:0}}],frames:2,images:30,videos:10,audio:10,total:50};
  const productImages = Array.from({length:4},(_,i)=>product.main_image_url+'?gallery='+i);
  let multiImageProduct=true;
  const sora = {...muse,id:'sora-2',modes:['reference','text'],resolutions:['720p'],durations:[4,8,12],frames:0,images:1,videos:0,audio:0,total:1};
  const posts = Array.from({length:14},(_,i)=>({id:'old-'+i,kind:'photo',caption:'历史图文 '+i,
    status:'pending_publish',product_id_external:'12345',payload:{studio:true,catalog_id:'product',image_urls:[product.main_image_url]},created_at:'2026-01-01T00:00:00Z'}));
  posts.unshift({id:'archive-preview',kind:'video',caption:'归档视频样本',status:'pending_publish',created_at:'2026-01-02T00:00:00Z',payload:{studio:true,catalog_id:'product'}});
  let referenceReads=0, trafficSubmitted=0, planned=0, submitted=0, published=0, tasks=[{id:'history-ai',kind:'video',model:muse.id,input_ref:product.id,status:'completed',
    created_at:'2026-01-02T00:00:00Z',studio_input:{prompt:'生成视频样本'},result_url:origin+'/expired-result.webm'}], remixInput;
  const failureText='参考图数量超出模型限制';
  tasks.push({id:'failure-demo',kind:'video',status:'failed',input_ref:product.id,model:muse.id,created_at:'2026-01-03T00:00:00Z',studio_input:{prompt:'失败样本'},error:failureText});
  let materialDeletes=0;
  let stallPreview=false, stalledRoute;
  const playerBase='https://www.tiktok.com/player/v1/';
  const resolveCalls=[];
  let captions=0,mediaReads=0,archiveAttempts=0;
  const retryIds=[];
  const clipUrl=origin+'/reference.webm';
  // A one-second 18x32 VP8 clip. Headless canvas recording can yield a header without frames.
  const clip=Buffer.from(
    'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAJvEU2bdLtNu4tTq4QVSalmU6yB5U27jFO' +
    'rhBZUrmtTrIIBCk27jFOrhBJUw2dTrIIBSk27jFOrhBxTu2tTrIICWewBAAAAAAAAnAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
    'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
    'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABVJqWagKtex' +
    'gw9CQE2AhExhdmZXQYRMYXZmRImIQI9AAAAAAAAWVK5ru64BAAAAAAAAMteBAXPFgQGcgQAitZyDdW5khoVWX1ZQOIOBASP' +
    'jg4QO5rKA4AEAAAAAAAAGsIESuoEgElTDZ/5zcwEAAAAAAAAwY8ABAAAAAAAABGPFgQFnyAEAAAAAAAAYRaOHRU5DT0RFUk' +
    'SHi0xhdmMgbGlidnB4c3MBAAAAAAAAOmPAAQAAAAAAAARjxYEBZ8gBAAAAAAAAIkWjiERVUkFUSU9ORIeUMDA6MDA6MDEuM' +
    'DAwMDAwMDAwAAAfQ7Z1QIbngQCjvIEAAIDQAgCdASoSACAAAEcIhYWIhYSIAgICdaoD+AIIISmecP77aJf/PTNeYP8nP/25' +
    'H+3I/25H/7bCAKOVgQD6ALEBAAEQEAAYABhYL/QACHAAo5WBAfQAsQEAARAQABgAGFgv9AAIcACjlYEC7gCxAQABEBAAGAA' +
    'YWC/0AAhwABxTu2uRu4+zgQC3iveBAfGCAc3wgQM=','base64');
  await page.addInitScript(origin=>{if(location.origin===origin)localStorage.setItem('kxx_token','test');},origin);
  let playerLoads=0;
  await page.route(product.main_image_url, route=>route.fulfill({contentType:'image/svg+xml',
    body:'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48"><rect width="64" height="48" fill="teal"/></svg>'}));
  await page.route(clipUrl+'*', route=>route.fulfill({contentType:'video/webm',body:clip}));
  await page.route(origin+'/expired-result.webm', route=>route.fulfill({status:403}));
  await page.route('https://www.tiktok.com/player/**', route=>{
    const message={type:'onPlayerError',value:{errorCode:1001},'x-tiktok-player':true};
    // Some playable embeds display their controls without sending onPlayerReady.
    const body=++playerLoads===1 ? '<script>parent.postMessage('+JSON.stringify(message)+','+JSON.stringify(origin)+')</script>' : `<button onclick="parent.postMessage({type:'onStateChange',value:1,'x-tiktok-player':true},'*')">Play</button>`;
    return route.fulfill({contentType:'text/html',body});
  });
  await page.route(origin+'/api/**',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(['/api/analytics/shop-videos','/api/analytics/bestselling'].includes(path))referenceReads++;
    let data;
    if(path==='/api/shops')data=[{id:'shop',shop_name:'Fixture shop'}];
    else if(path==='/api/ai/copy/preferences')data={system_prompt:'视觉文案规则',default_prompt:'视觉文案规则',changes:{}};
    else if(path==='/api/references/video-objects'){
      archiveAttempts++;
      if(archiveAttempts===1)return route.fulfill({status:503,json:{msg:'测试存储暂不可用'}});
      if(archiveAttempts===2)await new Promise(r=>setTimeout(r,900));
      data={id:'archived-ref',url:clipUrl+'?stored=1',size:clip.length,duration:1,width:18,height:32,has_audio:false};
    }
    else if(path==='/api/references/resolve-video'){
      const {url}=req.postDataJSON();resolveCalls.push(url);
      if(req.method()!=='POST')throw Error('Expected an explicit remix');
      data={url:url===playerBase+'7713404436013518093'?clipUrl+'?resolved=1':null};
    }
    else if(path==='/api/content/caption'){
      captions++;
      const body=req.postDataJSON(),context=body.inputs;
      if(body.confirmed!==true || body.system_prompt!=='按画面提炼' || !body.frames.length || !body.frames[0].startsWith('data:image/jpeg;base64,') || context['其他输入']['商品']!==product.title)throw Error('Unreviewed caption input');
      data={caption:'Suggested from footage'};
    }
    else if(path==='/api/creators')data=[creator];
    else if(path==='/api/products')data={total:2,items:[product,{...product,id:'no-cover',title:'Without cover',main_image_url:null}]};
    else if(path==='/api/products/product')data=multiImageProduct?{...product,images:productImages}:product;
    else if(path==='/api/business/accounts')data={configured:true,accounts:[{id:'business',ready:true,profile:{username:'fixture'},scopes:['video.publish','video.upload']}]};
    else if(path==='/api/assets/works'){
      const available=new URL(req.url()).searchParams.get('usage')==='unused';
      data={more:false,items:[{source:'post',id:available?'photo-new':'old-13',kind:'photo',title:available?'未使用图文':'历史图文 13',publishable:true,used:!available,created_at:'2026-01-01T00:00:00Z'},
        {source:'post',id:'archive-preview',kind:'video',title:'素材库视频',publishable:true,created_at:'2026-01-02T00:00:00Z'}]};
    }
    else if(path==='/api/assets/materials/post/archive-preview'){
      data=req.method()==='GET' ? {id:'archive-preview',kind:'video',display_title:'素材库视频',caption:'归档视频文案',
        product_id:'12345',product:{id:'12345',title:product.title,main_image_url:product.main_image_url},anchor:'Fixture anchor'} :
        {id:'archive-preview',kind:'video',caption:'归档视频文案',urls:[clipUrl]};
    }
    else if(path.startsWith('/api/assets/materials/post/'))data={id:path.split('/').pop(),kind:'photo',caption:'素材图文文案',source_url:'https://www.tiktok.com/@shop/photo/12345678901234567',urls:[product.main_image_url]};
    else if(path==='/api/business/accounts/business/privacy')data={privacy_level_options:['SELF_ONLY','PUBLIC_TO_EVERYONE'],comment_disabled:false};
    else if(path==='/api/content/plans'){const input=req.postDataJSON();if(input.source!=='post' || input.material_id!=='old-13' || input.flow!=='traffic' || input.product_id || input.intent!=='queue')throw Error('Unexpected publication plan');planned++;data={status:'pending_publish'};}
    else if(path==='/api/business/accounts/business/posts')data=[];
    else if(path==='/api/content/posts' && req.method()==='GET'){
      const id=new URL(req.url()).searchParams.get('tiktok_video_id');
      const kind=new URL(req.url()).searchParams.get('kind');
      data=id==='22345678901234567'?[{id:'original',kind:'video',tiktok_video_id:id,payload:{studio:true}}]:id?[]:posts.filter(p=>!kind || p.kind===kind);
    }
    else if(path==='/api/content/studio/original/media')return route.fulfill({contentType:'video/webm',body:Buffer.from(clip)});
    else if(path.startsWith('/api/studio/play/')){
      if(req.method()==='POST'){
        if(!req.headers().authorization)throw Error('Playback authorization must use the active session');
        data={url:path,result_url:null};
      }else{
        if(req.resourceType()!=='media' || req.headers().authorization)throw Error('Expected a native media request without the ERP login token');
        if(stallPreview){stalledRoute=route;return;}
        return route.fulfill({contentType:'video/webm',body:clip});
      }
    }
    else if(path==='/api/ai/videos'){
      const input=req.postDataJSON();
      if(input.prompt==='Retry the same Muse video'){
        if(input.model!==muse.id || JSON.stringify(input.assets.map(a=>a.url))!==JSON.stringify([product.main_image_url,...productImages.slice(0,2)]))throw Error('Muse must submit exactly the first three product images in order');
        retryIds.push(input.request_id);
        if(retryIds.length===1)return route.abort('failed');
        if(retryIds.length===2){
          tasks=[{id:input.request_id,kind:'video',input_ref:product.id,model:muse.id,status:'failed',studio_input:input,created_at:new Date().toISOString()}];
          return route.fulfill({status:400,json:{code:400,msg:'AI 网关返回 400 Bad Request：Unsupported video parameter'}});
        }
      }else remixInput=input;
      data={id:input.request_id};
    }
    else if(path==='/api/assets/works/ai_task/failure-demo' && req.method()==='DELETE'){
      materialDeletes++;tasks=tasks.filter(task=>task.id!=='failure-demo');data=true;
    }
    else if(path==='/api/ai/tasks')data={items:tasks};
    else if(path==='/api/ai/settings')data={base_url:'https://gateway.example',has_api_key:true,video_model:muse.id};
    else if(path==='/api/ai/video-models')data={models:[muse,seedance,sora,omni],source:'gateway'};
    else if(path==='/api/ai/videos/with-files'){
      const parts=await new Response(req.postDataBuffer(),{headers:{'Content-Type':req.headers()['content-type']}}).formData();
      const input=JSON.parse(parts.get('metadata'));
      if(input.model!==sora.id || input.mode!=='reference' || input.duration!==4 || input.assets.length!==1 ||
        input.assets[0].url!=='upload:0' || parts.get('file-0')?.name!=='sample.png')throw Error('Incorrect model, parameters or upload');
      input.assets[0].url=product.main_image_url;
      tasks=[{id:'ai-task',kind:'video',input_ref:product.id,model:input.model,status:'completed',studio_input:input,created_at:new Date().toISOString()}];
      data={id:'ai-task'};
    }else if(path==='/api/ai/videos/ai-task/media'){
      mediaReads++;
      return route.fulfill({contentType:'video/webm',body:Buffer.from(clip)});
    }else if(path==='/api/content/studio'){
      const body=req.postDataBuffer().toString();
      if(body.includes('"flow":"traffic"')){
        if(body.includes('"product_id"') || !body.includes('"anchor":""') || !body.includes('"precheck":false'))throw Error('Traffic submission included commerce fields');
        trafficSubmitted++;return route.fulfill({json:{code:0,data:{id:'organic-task',status:'pending_publish'}}});
      }
      if(!body.includes('"ai_task_id":"ai-task"') || !body.includes('"precheck":true') || !body.includes('"creator_id":"creator"')) throw Error('Missing submission presets');
      submitted++;
      posts.unshift({id:'submitted',creator_id:'creator',kind:'video',status:'pending_publish',caption:'Fixture caption',product_id_external:'12345',
        payload:{studio:true,precheck:true,catalog_id:'product'},precheck_status:'checking',created_at:new Date().toISOString()});
      data={id:'submitted',status:'pending_publish'};
    }else if(path.endsWith('/action')){published++;data={};}
    else if(path==='/api/analytics/shop-videos')data={videos:[
      {id:'12345678901234560',title:'同商品视频',products:[{id:'12345'}]},
      {id:'12345678901234561',title:'其他商品视频',products:[{id:'12346'}]}]};
    else if(path==='/api/analytics/shop-video-media')data={};
    else if(path==='/api/analytics/bestselling')data={videos:[
      {id:'12345678901234567',title:'Fixture reference',video_url:'https://www.tiktok.com/@shop/video/12345678901234567'},
      {id:'22345678901234567',title:'Archived reference'},
      {id:'7713404436013518093',title:'Extractable reference'},
      {play_url:clipUrl,title:'Direct reference',remix_prompt:'以特写开场。'}
    ]};
    else return route.fulfill({status:404});
    await route.fulfill({json:{code:0,data}});
  });
  await page.setViewportSize({width:1440,height:950});
  await page.goto(origin+'/content',{waitUntil:'domcontentloaded'});
  const candidate=page.getByRole('button',{name:/Studio fixture/});
  const cover=candidate.locator('img');
  await cover.waitFor();
  await page.getByLabel('生成方式',{exact:true}).waitFor();
  if(await page.getByLabel('生成方式',{exact:true}).inputValue()!=='reference')throw Error('Expected reference mode even before selecting a product');
  await cover.evaluate(img=>img.decode());
  if(await cover.evaluate(img=>img.naturalWidth)!==64)throw Error('Product picker did not load the catalog thumbnail');
  const placeholder=page.getByRole('button',{name:/Without cover/}).locator('img');
  await placeholder.evaluate(img=>img.decode());
  if(!(await placeholder.getAttribute('src')).startsWith('data:image/'))throw Error('Missing product cover should show a placeholder');
  await candidate.click();
  await page.waitForURL(origin+'/content?product=product');
  const history=page.getByRole('complementary',{name:'历史创作素材'});
  const failedRow=history.locator('.history-row').filter({hasText:'失败样本'});
  const failureButton=failedRow.getByRole('button',{name:'失败',exact:true});
  await failureButton.hover();
  if(await failureButton.getAttribute('title')!==failureText)throw Error('Failure reason missing on hover');
  await failureButton.click();
  await failedRow.getByText(failureText,{exact:true}).waitFor();
  page.once('dialog',d=>d.dismiss());
  await failedRow.getByRole('button',{name:'删除创作素材'}).click();
  if(materialDeletes!==0 || !await failedRow.isVisible())throw Error('Cancellation removed the work');
  page.once('dialog',d=>d.accept());
  await failedRow.getByRole('button',{name:'删除创作素材'}).click();
  await failedRow.waitFor({state:'detached'});
  if(materialDeletes!==1)throw Error('Expected one material deletion');
  const detailVideo=history.getByLabel('视频预览');
  for(const [title,source] of [['归档视频样本','archive/archive-preview'],['生成视频样本','generation/history-ai']]){
    await history.getByRole('button',{name:new RegExp(title)}).click();
    await page.waitForFunction(()=>document.querySelector('.studio-history-detail video')?.videoWidth>0);
    if(!((await detailVideo.getAttribute('src')) || '').endsWith('/api/studio/play/'+source))throw Error('Wrong history video source');
    await detailVideo.evaluate(async video=>{video.muted=true;await video.play();});
    await page.waitForFunction(()=>document.querySelector('.studio-history-detail video')?.currentTime>0);
    await history.getByRole('button',{name:'返回素材列表'}).click();
  }
  stallPreview=true;
  await history.getByRole('button',{name:/归档视频样本/}).click();
  await history.getByText('视频来源响应超时，请重试。').waitFor({timeout:30000});
  stallPreview=false;
  if(stalledRoute)await stalledRoute.abort().catch(()=>{});
  await history.getByRole('button',{name:'重试'}).click();
  await page.waitForFunction(()=>document.querySelector('.studio-history-detail video')?.videoWidth>0);
  await history.getByRole('button',{name:'返回素材列表'}).click();
  const retryButton=page.getByRole('button',{name:'生成视频',exact:true});
  const museUsage=page.getByRole('group',{name:'当前模型支持的素材及用量'});
  await museUsage.getByRole('img',{name:'图片 3/3'}).waitFor();
  await page.getByText('已选用前 3 张商品图（共 5 张），可替换。').waitFor();
  await museUsage.getByRole('img',{name:'视频 0/1'}).waitFor();
  const museSeconds=page.getByLabel('时长',{exact:true});
  if(await museSeconds.inputValue()!=='15' || await museSeconds.locator('option').count()!==26)throw Error('Muse must offer 5 through 30 seconds');
  if(referenceReads)throw Error('Closed recommendations loaded remote videos');
  await page.getByRole('heading',{name:'推荐参考视频'}).waitFor();
  await page.getByRole('button',{name:'市场热榜',exact:true}).click();
  await page.getByRole('button',{name:'复刻 Direct reference'}).click();
  await museUsage.getByRole('img',{name:'视频 1/1'}).waitFor();
  await page.getByRole('button',{name:'移除素材 4'}).click();
  await museUsage.getByRole('img',{name:'视频 0/1'}).waitFor();
  await page.getByRole('textbox',{name:'视频脚本',exact:true}).fill('Retry the same Muse video');
  for(let i=0;i<3;i++){
    const refreshed=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/ai/tasks');
    await retryButton.click();
    await refreshed;
    if(i===1)await page.getByRole('alert').filter({hasText:'Unsupported video parameter'}).waitFor();
  }
  if(retryIds.length!==3 || retryIds[0]!==retryIds[1] || retryIds[1]===retryIds[2])throw Error('Retry must reuse an unconfirmed request ID and replace a confirmed failed ID');
  multiImageProduct=false;
  await page.reload({waitUntil:'domcontentloaded'});
  await museUsage.getByRole('img',{name:'图片 1/3'}).waitFor();
  await page.getByRole('heading',{name:'推荐参考视频'}).waitFor();
  await page.getByRole('button',{name:'当前商品',exact:true}).click();
  await page.getByRole('button',{name:'预览 同商品视频'}).waitFor();
  if(await page.getByRole('button',{name:'预览 其他商品视频'}).count() || await page.getByRole('button',{name:'复刻 Fixture reference'}).count())throw Error('Unrelated video in product recommendations');
  await page.getByRole('button',{name:'市场热榜',exact:true}).click();
  const reference=page.getByRole('button',{name:'预览 Fixture reference'});
  const assertPortrait=async locator=>{
    const box=await locator.boundingBox();
    if(!box || Math.abs(box.height - box.width * 16 / 9)>1)throw Error('Reference media must use a 9:16 frame');
  };
  await reference.click();
  await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin});
  await page.getByRole('dialog',{name:'参考视频预览'}).getByRole('button',{name:'复制作品链接'}).click();
  if(await page.evaluate(()=>navigator.clipboard.readText())!=='https://www.tiktok.com/@shop/video/12345678901234567')throw Error('Copied link should open the original TikTok post');
  const player=page.locator('.studio-reference-view iframe');
  for(const width of [1440,390,320]){
    await page.setViewportSize({width,height:950});
    await assertPortrait(reference);
    await assertPortrait(player);
    const box=await page.getByRole('dialog',{name:'参考视频预览'}).boundingBox();
    if(!box || box.width>360 || box.x<0 || box.y<0 || box.y+box.height>951)throw Error('Preview dialog must fit the viewport at phone size');
    if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('Studio overflows the viewport');
    const toggle=await page.getByRole('checkbox',{name:'提交后进行视频预检'}).boundingBox();
    if(!toggle || toggle.width<toggle.height*1.5)throw Error('Precheck switch track is clipped');
  }
  await page.setViewportSize({width:1440,height:950});
  await page.getByText('TikTok 已无法提供此视频。').waitFor();
  await page.getByRole('button',{name:'重新加载',exact:true}).click();
  await page.frameLocator('.studio-reference-view iframe').getByRole('button',{name:'Play'}).click();
  await page.waitForFunction(()=>document.querySelector('.studio-player-actions [role=status]')?.textContent==='');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog',{name:'参考视频预览'}).waitFor();
  await page.getByRole('button',{name:'关闭预览'}).click();
  if(!await reference.evaluate(el=>el===document.activeElement))throw Error('Preview close must return focus to its card');
  await page.getByRole('button',{name:'预览 Direct reference'}).click();
  await page.waitForFunction(()=>document.querySelector('.studio-reference-view video')?.readyState>=2);
  await page.getByRole('button',{name:'关闭预览'}).click();
  const script=page.getByRole('textbox',{name:'视频脚本',exact:true}), modeChoice=page.getByLabel('生成方式');
  const usage=page.getByRole('group',{name:'当前模型支持的素材及用量'});
  await chooseModel(seedance.id);
  const seconds=page.getByLabel('时长',{exact:true}), resolution=page.getByLabel('分辨率',{exact:true});
  if(await seconds.inputValue()!=='15')throw Error('Expected 15 seconds by default');
  await resolution.selectOption('1080p');
  if(await page.getByLabel('生成方式',{exact:true}).inputValue()!=='frames')throw Error('Resolution-specific modes were ignored');
  if(await seconds.inputValue()!=='6' || await seconds.locator('option').count()!==2)throw Error('Expected HD variant durations');
  await resolution.selectOption('720p');
  if(await seconds.inputValue()!=='15')throw Error('Expected to restore preferred duration');
  await page.getByRole('button',{name:'视频模型',exact:true}).click();
  const picker=page.getByRole('dialog',{name:'选择视频模型'});
  const search=picker.getByRole('textbox',{name:'搜索模型'});
  await picker.getByRole('button',{name:/字节跳动/}).click();
  await picker.getByRole('group',{name:'字节跳动'}).getByRole('option',{name:seedance.id}).waitFor();
  await search.fill('unknown-model');
  await picker.getByText('没有匹配的模型').waitFor();
  await picker.getByRole('button',{name:'清除筛选'}).click();
  await search.fill('sd-2-5-1080p');
  if(await picker.getByRole('option').count()!==1)throw Error('Resolution alias must find its model');
  await search.press('ArrowDown');
  await page.keyboard.press('Enter');
  await picker.waitFor({state:'hidden'});
  if(!await page.getByRole('button',{name:'视频模型',exact:true}).evaluate(el=>el===document.activeElement))throw Error('Picker must return keyboard focus');
  await page.getByRole('button',{name:'视频模型',exact:true}).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'同步模型',exact:true}).click();
  await page.getByRole('button',{name:'同步模型',exact:true}).waitFor();

  await usage.getByRole('img',{name:'图片 1/30'}).waitFor();
  await usage.getByRole('img',{name:'音频 0/10'}).waitFor();
  if(resolveCalls.length)throw Error('Browsing or unsupported models triggered paid extraction');
  await script.fill('保留原有脚本');
  await modeChoice.selectOption('text');
  await reference.click();
  await page.getByRole('dialog').getByRole('button',{name:'复刻',exact:true}).click();
  await page.getByRole('button',{name:'关闭预览'}).click();
  const prefix=await script.inputValue();
  const direction='参考 @视频1 的开场、镜头节奏和卖点展示顺序，用当前商品重新设计画面与旁白。';
  if(prefix!==direction+'\n参考视频播放地址：'+playerBase+'12345678901234567\n\n保留原有脚本' || await modeChoice.inputValue()!=='reference')throw Error('Incorrect remix prompt or mode');
  await script.focus();
  const focus=await script.evaluate(el=>({outline:getComputedStyle(el).outlineStyle,border:getComputedStyle(el).borderTopWidth,
    shadow:getComputedStyle(el).boxShadow,outer:getComputedStyle(el.closest('.studio-writing')).boxShadow}));
  if(focus.outline!=='none' || focus.border!=='0px' || focus.shadow!=='none' || focus.outer==='none')throw Error('Keep just the outer script editor focus ring');
  await page.getByRole('button',{name:'复刻 Fixture reference'}).click();
  if(await script.inputValue()!==prefix)throw Error('Duplicate remix prompt');
  await usage.getByRole('img',{name:'视频 1/10'}).waitFor();
  const generate=page.getByRole('button',{name:'生成视频',exact:true});
  const missing=page.getByRole('status').filter({hasText:'参考素材处理失败'});
  await missing.waitFor();
  if(!await generate.isDisabled() || await generate.getAttribute('aria-describedby')!==await missing.getAttribute('id'))throw Error('Explain the disabled generation button before it is clicked');
  await generate.evaluate(button=>button.click());
  if(remixInput)throw Error('A public player page reached the generation endpoint');
  await modeChoice.selectOption('text');
  if(!await generate.isEnabled() || await missing.count())throw Error('Text mode inherited a hidden video requirement');
  await modeChoice.selectOption('reference');
  if(!await generate.isDisabled())throw Error('Returning to the unresolved reference must block generation');
  await page.getByRole('button',{name:'移除这条参考'}).click();
  const withoutVideo=await script.inputValue();
  if(!await generate.isEnabled() || await missing.count() || withoutVideo.includes('@视频') || !withoutVideo.endsWith('\n\n保留原有脚本'))throw Error('Removal must retain the script without a dangling video mention');
  await page.getByRole('button',{name:'复刻 Fixture reference'}).click();
  await page.getByRole('button',{name:'添加原片'}).click();
  const original=page.getByRole('dialog',{name:'补充视频原片'});
  await original.getByLabel('视频文件直链').fill('https://www.tiktok.com/@foo/video/12345678901234567');
  await original.getByRole('button',{name:'使用直链'}).click();
  await original.getByRole('alert').waitFor();
  await original.getByLabel('视频文件直链').fill('https://example.test/cover.jpg?version=1');
  await original.getByRole('button',{name:'使用直链'}).click();
  await original.getByRole('alert').filter({hasText:'图片链接'}).waitFor();
  if(!await generate.isDisabled())throw Error('A cover must not unlock generation');
  await original.getByLabel('视频文件直链').fill(clipUrl);
  await original.getByRole('button',{name:'使用直链'}).click();
  await page.getByText('测试存储暂不可用').waitFor();
  if(!await generate.isDisabled() || remixInput)throw Error('Storage failure must block generation');
  await page.getByRole('button',{name:'重试处理'}).click();
  await chooseModel(sora.id);
  if(await page.locator('.material-video').count())throw Error('Video should be hidden on this model');
  await chooseModel(seedance.id);
  await page.getByText(/参考视频已转存/).waitFor();
  if(!await generate.isEnabled() || await missing.count())throw Error('A supplied video URL should clear the missing-original warning');
  const generation=page.waitForResponse(r=>r.url().endsWith('/api/ai/videos'));
  await page.getByRole('button',{name:'生成视频',exact:true}).click();
  await generation;
  if(remixInput.prompt!==prefix || remixInput.assets[1]?.url!=='studio-object:archived-ref')throw Error('Incorrect resolved remix payload');
  await chooseModel(omni.id);
  await page.getByRole('button',{name:'复刻 Extractable reference'}).click();
  await page.waitForFunction(()=>document.querySelector('.studio-material-tile video')?.src.endsWith('?stored=1'));
  if(await script.inputValue()!==direction+'\n\n保留原有脚本' || !await generate.isEnabled())throw Error('Resolved video must retain the script and unlock generation');
  await usage.getByRole('img',{name:'视频 1/1'}).waitFor();
  await usage.getByRole('img',{name:'图片 1/5'}).waitFor();
  const extracted=page.waitForResponse(r=>r.url().endsWith('/api/ai/videos'));
  await generate.click();await extracted;
  if(remixInput.model!==omni.id || remixInput.assets[1]?.url!=='studio-object:archived-ref' || resolveCalls.filter(url=>url===playerBase+'7713404436013518093').length!==1)throw Error('Resolved material did not reach generation exactly once');
  await chooseModel(seedance.id);
  await page.getByRole('button',{name:'复刻 Archived reference'}).click();
  await page.waitForFunction(()=>document.querySelector('.studio-material-tile video')?.src.endsWith('?stored=1'));
  if(!await generate.isEnabled() || await missing.count())throw Error('A matched shop original should unlock generation');
  await page.getByRole('button',{name:'复刻 Fixture reference'}).click();
  await page.getByRole('button',{name:'补充原片'}).click();
  await original.getByLabel('上传原片').setInputFiles({name:'original.webm',mimeType:'video/webm',buffer:Buffer.from(clip)});
  await page.waitForFunction(()=>document.querySelector('.studio-material-tile video')?.src.endsWith('?stored=1'));
  if(!await generate.isEnabled() || await missing.count())throw Error('An uploaded original should unlock generation');
  await page.getByRole('button',{name:'复刻 Direct reference'}).click();
  await page.getByText(/参考视频已转存/).waitFor();
  const custom=direction+'\n以特写开场。\n\n保留原有脚本';
  if(await script.inputValue()!==custom || await page.locator('.studio-material-tile video').getAttribute('src')!==clipUrl+'?stored=1')throw Error('Failed to replace remix source or prefix');
  const extraUrl=clipUrl+'?other=1';
  await page.getByRole('button',{name:'使用素材网址'}).click();
  const addVideo=page.getByRole('dialog',{name:'使用素材网址'});
  await addVideo.getByLabel('素材类型').selectOption('video');
  await addVideo.getByLabel('素材网址',{exact:true}).fill(extraUrl);
  await addVideo.getByRole('button',{name:'添加素材'}).click();
  const dragVideo=page.getByRole('button',{name:'拖动视频素材 3 排序'});
  await dragVideo.scrollIntoViewIfNeeded();await dragVideo.focus();await page.keyboard.press('Space');
  await page.getByRole('status').filter({hasText:'移至第 3 个位置'}).waitFor({state:'attached'});
  await page.keyboard.press('ArrowLeft');
  await page.getByRole('status').filter({hasText:'移至第 2 个位置'}).waitFor({state:'attached'});
  await page.keyboard.press('Space');
  await page.waitForFunction(()=>document.querySelector('#studio-prompt').value.startsWith('参考 @视频2 '));
  const reordered=page.waitForResponse(r=>r.url().endsWith('/api/ai/videos'));
  await generate.click();await reordered;
  if(remixInput.prompt!==custom.replace('@视频1','@视频2') || remixInput.assets[1].url!==extraUrl || remixInput.assets[2].url!=='studio-object:archived-ref')throw Error('Reordered prompt and gateway materials disagree');
  await page.getByRole('button',{name:'移除素材 2'}).click();
  if(await script.inputValue()!==custom)throw Error('Removing the earlier video must renumber the reference');
  await page.getByRole('button',{name:'移除素材 2'}).click();
  await usage.getByRole('img',{name:'视频 0/10'}).waitFor();
  await chooseModel(sora.id);
  await page.getByRole('button',{name:'复刻 Fixture reference'}).click();
  if(await usage.getByRole('img').count()!==1 || await page.locator('.material-video').count() || await script.inputValue()!==withoutVideo)throw Error('Unsupported video model must only receive the text instructions');
  await script.fill('a'.repeat(4000));
  await page.getByRole('button',{name:'复刻 Direct reference'}).click();
  if((await script.inputValue()).length!==4000 || !(await script.inputValue()).startsWith('aaaa'))throw Error('Remix must preserve long scripts');
  await chooseModel(muse.id);
  await history.getByText('历史图文 13',{exact:true}).click();
  await history.getByRole('button',{name:'返回素材列表'}).click();
  if(!await history.locator('.studio-history-scroll').evaluate(e=>e.scrollHeight>e.clientHeight))throw Error('History list should scroll');
  if(await page.getByRole('button',{name:'图文编辑',exact:true}).count())throw Error('Retired shoppable photo editor is still available');
  await page.getByRole('button',{name:'AI 视频',exact:true}).click();
  const model=page.getByLabel('视频模型',{exact:true});
  if(!(await model.innerText()).includes(muse.id))throw Error('Expected configured default model');
  await chooseModel(seedance.id);
  if(await page.getByAltText('素材 1',{exact:true}).getAttribute('src')!==product.main_image_url)throw Error('Missing default product cover');
  const upload=page.getByLabel('上传参考素材',{exact:true});
  await upload.setInputFiles({name:'clip.webm',mimeType:'video/webm',buffer:Buffer.from(clip)});
  await page.locator('.studio-asset-grid video').waitFor();
  const tiles=page.locator('.studio-material-tile');
  if(await page.locator('.studio-asset-sources button').count()!==3)throw Error('Expected one tile for all material sources');
  await page.getByRole('button',{name:'播放视频素材 2'}).click();
  await page.getByRole('dialog',{name:'视频预览'}).locator('video[controls]').waitFor();
  await page.keyboard.press('Escape');
  const handle=tiles.first().getByRole('button',{name:/排序/});
  await handle.scrollIntoViewIfNeeded();
  await handle.focus();
  await page.keyboard.press('Space');
  await page.getByRole('status').filter({hasText:'移至第 1 个位置'}).waitFor({state:'attached'});
  await page.keyboard.press('ArrowRight');
  await page.getByRole('status').filter({hasText:'移至第 2 个位置'}).waitFor({state:'attached'});
  await page.keyboard.press('Space');
  await tiles.first().locator('video').waitFor();
  await page.getByRole('button',{name:'移除素材 1'}).click();
  const wav=Buffer.alloc(46);
  wav.write('RIFF');wav.writeUInt32LE(38,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);
  wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(2,40);
  await upload.setInputFiles({name:'clip.wav',mimeType:'audio/wav',buffer:wav});
  await page.getByRole('button',{name:'播放音频素材 2'}).click();
  await page.getByRole('dialog',{name:'音频预览'}).locator('audio[controls]').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'移除素材 2'}).click();
  await page.getByRole('button',{name:'移除素材 1'}).click();
  if(!await generate.isDisabled() || !await page.getByText('请先添加参考素材，再生成视频。').isVisible())throw Error('Removing the last material must explain the active mode requirement');
  await page.getByRole('button',{name:'添加商品图',exact:true}).click();
  const gallery=page.getByRole('dialog',{name:'添加商品图'});
  await gallery.getByRole('button',{name:'商品图 1',exact:true}).click();
  await gallery.getByRole('button',{name:'添加 1 张'}).click();
  await page.getByRole('button',{name:'使用素材网址'}).click();
  const linkDialog=page.getByRole('dialog',{name:'使用素材网址'});
  await linkDialog.getByLabel('素材网址',{exact:true}).fill('https://example.test/item.jpg');
  await linkDialog.getByRole('button',{name:'添加素材'}).click();
  await page.getByRole('button',{name:'移除素材 2'}).click();
  await chooseModel(sora.id);
  if(await page.getByLabel('时长',{exact:true}).inputValue()!=='4' || await page.getByLabel('生成方式').locator('option').count()!==2)throw Error('Stale model parameters');
  await page.getByLabel('生成方式').selectOption('text');
  if(await page.locator('.studio-asset-panel').count())throw Error('Text mode must omit materials');
  await page.getByLabel('生成方式').selectOption('reference');
  const chooser=page.waitForEvent('filechooser');
  await page.getByRole('button',{name:'替换素材 1'}).click();
  await (await chooser).setFiles({name:'sample.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9lEAAAAASUVORK5CYII=','base64')});
  await page.getByRole('textbox',{name:'视频脚本',exact:true}).fill('Demonstrate the product');
  await page.getByRole('button',{name:'生成视频',exact:true}).click();
  await history.getByText('Demonstrate the product',{exact:true}).waitFor();
  await page.getByRole('combobox',{name:'发布账号',exact:true}).click();
  await page.getByRole('option',{name:'Fixture creator'}).click();
  await page.getByRole('textbox',{name:'发布标题 / 文案',exact:true}).fill('Fixture caption');
  const extract=page.getByRole('button',{name:'AI 提炼 · 发布标题 / 文案'});
  const dialog=page.getByRole('dialog',{name:'AI 提炼 · 发布标题 / 文案'});
  const baseline=mediaReads;
  await extract.click();
  await dialog.getByLabel('系统提示词',{exact:true}).waitFor();
  await dialog.locator('.copy-original').getByText('Fixture caption',{exact:true}).waitFor();
  await dialog.getByRole('textbox',{name:'参考项内容 1',exact:true}).waitFor();
  await dialog.getByRole('button',{name:'取消'}).click();
  await extract.click();
  await dialog.getByLabel('系统提示词',{exact:true}).fill('按画面提炼');
  if(captions || mediaReads!==baseline)throw Error('Opening or cancelling started caption extraction');
  await dialog.getByRole('button',{name:'确认并提炼'}).click();
  await dialog.getByText('Suggested from footage',{exact:true}).waitFor();
  if(captions!==1 || mediaReads!==baseline+1 || await page.locator('#studio-caption').inputValue()!=='Fixture caption')throw Error('Caption confirmation or adoption failed');
  await dialog.getByRole('button',{name:'取消'}).click();
  await page.getByRole('button',{name:'提交运营',exact:true}).click();
  await page.getByText('已提交运营，任务已进入待发布列表。').waitFor();
  if(submitted!==1 || published!==0)throw Error('Submission must only enqueue');
  await page.locator('.studio-submit').getByRole('link',{name:'查看运营任务'}).click();
  const queued=page.getByRole('row').filter({hasText:'Fixture caption'}).first();
  await queued.getByRole('button',{name:'查询预检'}).waitFor();
  if(await queued.getByRole('button',{name:'确认发布'}).count())throw Error('Unfinished precheck allowed publication');
  if(await page.getByRole('button',{name:/^(发布图文|图文)$/}).count() || await page.getByRole('row').filter({hasText:'历史图文'}).count())throw Error('The shoppable queue must contain videos only');
  await page.getByRole('button',{name:/从素材库选择作品/}).click();
  const library=page.getByRole('dialog',{name:'选择素材库作品'});
  if(await library.getByLabel('使用状态').inputValue()!=='unused')throw Error('Wrong default library filter');
  const phone=library.getByRole('complementary',{name:'作品手机预览'});
  await phone.getByAltText('素材图片 1').waitFor();
  await library.getByRole('button',{name:/素材库视频/}).click();
  await page.waitForFunction(()=>document.querySelector('.library-phone video')?.videoWidth>0);
  if(await phone.getByAltText('素材图片 1').count() || !await library.isVisible())throw Error('Switching works must replace the preview inside the picker');
  await library.getByRole('button',{name:'关闭'}).click();
  await page.getByRole('button',{name:/从素材库选择作品/}).click();
  await phone.getByAltText('素材图片 1').waitFor();
  await library.getByRole('button',{name:/素材库视频/}).click();
  await page.waitForFunction(()=>document.querySelector('.library-phone video')?.readyState>=2);
  await library.getByRole('button',{name:'使用此作品'}).click();
  const thumb=page.locator('.library-selected-thumb');
  const selectedProduct=page.locator('.co-picked-product.has-product');
  await thumb.getByAltText('作品封面').evaluate(img=>img.decode());
  await selectedProduct.locator('img').evaluate(img=>img.decode());
  if(!await selectedProduct.getByText(product.title,{exact:true}).isVisible() || await selectedProduct.locator('img').getAttribute('src')!==product.main_image_url)throw Error('Lost linked product after selecting work');
  await page.getByRole('button',{name:/素材库视频.*更换/}).click();
  await library.getByLabel('使用状态').selectOption('used');
  await library.getByRole('button',{name:/历史图文 13/}).click();
  await library.getByRole('button',{name:'使用此作品'}).click();
  await page.getByLabel('作品文案',{exact:true}).waitFor();
  await page.getByRole('button',{name:'手机预览',exact:true}).click();
  await thumb.getByAltText('图文首图').evaluate(img=>img.decode());
  const pickedWork=page.getByRole('dialog',{name:'素材手机预览'});
  await pickedWork.getByRole('button',{name:'复制作品链接'}).click();
  if(await page.evaluate(()=>navigator.clipboard.readText())!=='https://www.tiktok.com/@shop/photo/12345678901234567')throw Error('Selected work lost its TikTok source');
  await pickedWork.getByRole('button',{name:'关闭预览'}).click();
  if(await page.getByLabel('作品文案',{exact:true}).inputValue()!=='素材图文文案' || !await page.getByRole('checkbox',{name:/带货作品/}).isDisabled())throw Error('Photo selection must use traffic fields');
  if(await page.getByLabel(/视频原片网址|图片网址/).count() || await page.getByRole('button',{name:'＋ 选择商品'}).count())throw Error('Library-only editor exposed legacy inputs');
  await page.getByRole('button',{name:'预发到运营任务'}).click();
  await page.getByText('作品已预发到运营任务。').waitFor();
  await page.goto(origin+'/content');
  await page.locator('#studio-prompt').fill('当前创作草稿');
  await candidate.click();await page.getByLabel('商品锚点',{exact:true}).waitFor();
  const shelf=page.getByRole('button',{name:/商品与参考视频/});
  await shelf.click();await page.getByRole('heading',{name:'预发带货作品信息'}).waitFor();
  await shelf.click();await page.getByRole('button',{name:'移除创作商品'}).click();
  if(await page.locator('#studio-prompt').inputValue()!=='当前创作草稿')throw Error('Removing the product lost the script');
  if(await page.getByLabel('商品锚点',{exact:true}).count())throw Error('Product anchor in traffic studio');
  await shelf.click();
  if(await shelf.getAttribute('aria-expanded')!=='false')throw Error('Source panel should collapse independently');
  await shelf.click();await page.getByRole('button',{name:'市场热榜',exact:true}).click();await page.getByRole('button',{name:'预览 Direct reference'}).waitFor();
  await page.getByRole('button',{name:'上传视频',exact:true}).click();
  await page.getByLabel('选择本地视频').setInputFiles({name:'organic.webm',mimeType:'video/webm',buffer:clip});
  await page.locator('#studio-caption').fill('自然流量创作');
  await page.getByRole('button',{name:'提交运营',exact:true}).click();
  await page.getByText('已提交运营，任务已进入待发布列表。').waitFor();
  if(planned!==1 || trafficSubmitted!==1 || published!==0)throw Error('Traffic creation or prepublication escaped the queue');
  return {scrollableHistory:true,aiDraftSubmitted:true,pendingOperations:true};
}
