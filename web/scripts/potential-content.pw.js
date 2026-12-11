// Isolated browser fixture. Never contacts a provider or publishes a work.
async page => {
  const origin='http://127.0.0.1:5173',video='7351234567890123456',adopt='19bbde95-3398-447e-8ecd-9b96a75a68dd';
  const item={video_id:video,title:'Three ways to brew better coffee at home',author:'coffeelab',market:'US',provider:'shortvid',views:12800,shares:305,velocity:850,coverage:60,score:91.2,version:1,age_n:24,share_rate:.0238,commerce:'unknown',posted_at:'2026-12-10T02:30:00Z',observed_at:'2026-12-10T08:30:00Z',duration:27};
  await page.addInitScript(origin=>{if(location.origin===origin)localStorage.setItem('kxx_token','fixture');},origin);
  await page.route('https://www.tiktok.com/player/**',r=>r.fulfill({contentType:'text/html',body:'<button>Play</button>'}));
  let analyses=0,collections=0,decision,resolutions=0;
  const source=origin+'/fixture/source-cover',stored=origin+'/fixture/stored-cover';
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
  await page.route(origin+'/original.mp4',r=>r.fulfill({contentType:'video/webm',body:clip}));
  let archived=false,storageOffline=false;
  await page.route(origin+'/fixture/*-cover',route=>{
    if(route.request().url()===stored&&storageOffline)return route.fulfill({status:503,body:''});
    return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="6" height="6"><rect width="6" height="6" fill="#296"/></svg>'});
  });
  await page.route(origin+'/api/**',async route=>{
    const p=new URL(route.request().url()).pathname,method=route.request().method(); let data=[];
    if(p.endsWith('/shops'))data=[];
    else if(p.endsWith('/favorites'))data={items:[]};
    else if(p.endsWith('/business/accounts'))data={configured:false,accounts:[]};
    else if(p.endsWith('/trends/brief'))data='';
    else if(p.endsWith('/potential')&&method==='POST'){collections++;data={id:'batch',status:'ok',cached:true};}
    else if(p.endsWith('/potential'))data={items:[{...item,decision,cover:source,s3_cover_url:archived?stored:undefined}]};
    else if(p.includes('/works/')&&method==='POST'){decision=route.request().postDataJSON().action;data={id:adopt,item};}
    else if(p.includes('/works/'))data={item,observations:[{provider:'shortvid',market:'US',keyword:'coffee',observed_at:item.observed_at,views:12800,shares:305,batch_id:'batch'}]};
    else if(p.endsWith('/analyze')){analyses++;data='对照三个开场，记录 24 小时转发率。';}
    else if(p.includes('/adoptions/'))data={id:adopt,item:{...item,s3_cover_url:stored},reason:'近六小时持续增长'};
    else if(p.endsWith('/archive'))data={total:1,items:[item]};
    else if(p.endsWith('/report'))data={batches:[],experiments:[],notes:[],decisions:[],outcomes:[]};
    else if(p.endsWith('/video-models'))data={models:[{id:'muse-video',modes:['reference'],ratios:['9:16'],resolutions:['720p'],durations:[15],images:3,videos:1,audio:0,frames:1,total:4}]};
    else if(p.endsWith('/video-objects'))data={id:'prepared',url:origin+'/original.mp4',duration:1,size:clip.length,width:18,height:32};
    else if(p.endsWith('/resolve-video')){resolutions++;data={url:origin+'/original.mp4'};}
    else if(p.endsWith('/products'))data={items:[{id:'kettle',title:'Coffee kettle',main_image_url:stored}],total:1};
    else if(p.endsWith('/products/kettle'))data={id:'kettle',title:'Coffee kettle',main_image_url:stored,images:[],skus:[]};
    else if(p.endsWith('/settings'))data={};
    else if(p.includes('/assets')||p.includes('/tasks')||p.includes('/products'))data={items:[],total:0};
    await route.fulfill({json:{code:0,data}}).catch(()=>{});
  });
  await page.setViewportSize({width:1440,height:960});
  await page.goto(origin+'/trending');
  const title=page.locator('.pc-tile').filter({hasText:item.title});await title.waitFor();
  if(collections)throw Error('Opening the ranking triggered a paid search');
  async function displayed(url){await page.waitForFunction(url=>{const img=document.querySelector('.pc-cover img');return img?.currentSrc===url&&img.naturalWidth===6;},url);}
  await displayed(source);
  archived=true;await page.reload();await displayed(stored);
  storageOffline=true;await page.reload();await displayed(source);
  storageOffline=false;await page.reload();await displayed(stored);
  await page.screenshot({path:'output/playwright/potential-board.png'});
  await page.getByRole('button',{name:'查询并更新'}).click();await page.getByText('使用半小时内的采集缓存').waitFor();
  for(const width of [1440,390]){
    await page.setViewportSize({width,height:900});
    await title.scrollIntoViewIfNeeded();const before=await title.boundingBox();
    await title.click();const panel=page.getByRole('dialog',{name:'作品选题依据'});
    await panel.getByRole('button',{name:'预览视频'}).click();
    const dock=page.locator('.video-preview-dock');
    const rect=await dock.boundingBox(),after=await title.boundingBox();
    if(!rect || Math.abs(rect.x+rect.width-width)>1 || Math.abs(after.width-before.width)>1 || Math.abs(after.x-before.x)>1)throw Error('Preview or drawer shifted layout');
    await page.keyboard.press('Escape');await dock.waitFor();
    await panel.getByRole('button',{name:'关闭',exact:true}).click();
    await page.getByLabel('关键词',{exact:true}).fill('coffee');await dock.waitFor();
    await page.screenshot({path:'output/playwright/potential-preview-'+width+'.png'});
    await dock.getByRole('button',{name:'关闭预览'}).click();
  }
  await page.setViewportSize({width:1440,height:960});
  await title.click();const panel=page.getByRole('dialog',{name:'作品选题依据'});await panel.waitFor();
  await panel.getByRole('button',{name:'AI 拆解'}).click();if(analyses)throw Error('Unconfirmed inference');
  await panel.getByText('查看系统提示词').click();await panel.getByText('查看其他输入').click();
  await panel.getByRole('button',{name:'确认并请求 AI'}).click();await panel.getByText('对照三个开场，记录 24 小时转发率。').waitFor();
  await page.screenshot({path:'output/playwright/potential-evidence.png'});
  await panel.getByRole('button',{name:'复刻创作',exact:true}).waitFor();
  await panel.getByRole('button',{name:'关闭',exact:true}).click();
  await page.getByRole('button',{name:'复刻创作 '+item.title}).click();await page.waitForURL('**/content?trend=*&remix=*');
  await page.getByRole('button',{name:'将参考写入脚本'}).waitFor();
  const groups=page.locator('.studio-reference-groups button');
  if(await groups.first().textContent()!=='潜力内容参考'||await groups.first().getAttribute('aria-pressed')!=='true')throw Error('Wrong default reference source');
  await page.waitForFunction(()=>document.querySelector('#studio-prompt')?.value.startsWith('参考 @视频1 ') && !document.querySelector('#studio-prompt').value.includes('/player/'));
  await page.getByRole('heading',{name:'预发流量作品信息'}).waitFor();
  await page.locator('#studio-prompt').press('End');await page.locator('#studio-prompt').pressSequentially(' custom script');
  await page.getByRole('button',{name:'Coffee kettle'}).click();
  await page.getByRole('heading',{name:'预发带货作品信息'}).waitFor();
  await page.getByRole('img',{name:'图片 1/3'}).waitFor();
  await page.getByRole('img',{name:'视频 1/1'}).waitFor();
  await page.getByRole('button',{name:'预览已选参考 '+item.title}).waitFor();
  if(!(await page.locator('#studio-prompt').inputValue()).endsWith(' custom script') || resolutions!==1)throw Error('Selecting the product lost the remix or extracted it twice');
  await page.locator('.studio-sources').screenshot({path:'output/playwright/studio-sources-desktop.png'});
  await page.setViewportSize({width:390,height:844});
  await page.locator('.studio-sources').screenshot({path:'output/playwright/studio-sources-mobile.png'});
  if(await page.locator('.studio-sources').evaluate(el=>el.scrollWidth>el.clientWidth+1))throw Error('Mobile sources overflow');
  await page.getByRole('button',{name:'移除创作商品'}).click();
  await page.getByRole('heading',{name:'预发流量作品信息'}).waitFor();
  await page.getByRole('img',{name:'图片 0/3'}).waitFor();
  await page.getByRole('img',{name:'视频 1/1'}).waitFor();
  await page.goto(origin+'/data?section=trends');await page.getByRole('button',{name:'采集与成本'}).click();await page.getByText('暂无采集记录').waitFor();
  await page.getByRole('button',{name:'选题与效果'}).click();await page.getByRole('heading',{name:'运营周复盘'}).waitFor();
  await page.setViewportSize({width:390,height:844});await page.goto(origin+'/trending');await title.waitFor();await page.screenshot({path:'output/playwright/potential-mobile.png'});
  if(await page.locator('.pc-board').evaluate(el=>el.scrollWidth>el.clientWidth+1))throw Error('Ranking overflows on mobile');
}
