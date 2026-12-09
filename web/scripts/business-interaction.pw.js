async page => {
  const origin='http://127.0.0.1:5173';
  const day=n=>new Date(Date.now()-n*86400000).toISOString().slice(0,10);
  const works=Array.from({length:9},(_,i)=>({item_id:String(7713404436013500000n+BigInt(i)),caption:'作品 '+(i+1),media_type:'VIDEO',
    create_time:String(Math.floor(Date.now()/1000)-i*86400),video_views:72+i,likes:4,comments:1,thumbnail_url:origin+'/unreachable-cdn',poster_url:origin+'/frame.svg'}));
  await page.addInitScript(()=>localStorage.setItem('kxx_token','fixture'));
  await page.route('**/frame.svg',r=>r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 90 150"><rect width="90" height="150" fill="#268f7b"/></svg>'}));
  await page.route(origin+'/api/**',async r=>{
    const url=new URL(r.request().url()); let data=[];
    if(url.pathname.endsWith('/accounts'))data={configured:true,accounts:[{id:'business',ready:true,profile:{username:'fixture'},scopes:['comment.list','video.list','user.insights']}]};
    if(url.pathname.endsWith('/videos'))data={videos:works};
    if(url.pathname.endsWith('/comments'))data={comments:[{comment_id:'c',display_name:'访客',text:'作品评论 '+url.searchParams.get('video_id')}]};
    if(url.pathname.endsWith('/insights'))data={metrics:[{date:day(3),video_views:3},{date:day(1),video_views:1},{date:day(31),video_views:31},{date:day(2),video_views:2}]};
    if(url.pathname.endsWith('/menu-config'))data={disabled_keys:[]};
    await r.fulfill({json:{code:0,data}});
  });
  await page.setViewportSize({width:1440,height:920});
  await page.goto(origin+'/content-ops');
  await page.getByRole('button',{name:'评论互动',exact:true}).click();
  const wall=page.locator('.biz-work-masonry'),comments=page.getByRole('complementary',{name:'所选作品评论'});
  await wall.locator('button').first().waitFor();
  const cover=wall.locator('img').first();
  if(!await cover.evaluate(async img=>{await img.decode();return img.naturalWidth>0 && img.currentSrc.endsWith('/frame.svg');}))throw Error('Account work cover did not load');
  const left=await page.locator('.biz-works-pane').boundingBox(),right=await comments.boundingBox();
  if(Math.abs(left.width-right.width)>2 || left.x+left.width>right.x+1)throw Error('Comment workspace must have equal adjacent panes');
  const columns=await wall.locator('button').evaluateAll(el=>new Set(el.map(b=>Math.round(b.getBoundingClientRect().left))).size);
  if(columns<2 || columns>4 || await wall.locator('time').count()!==9)throw Error('Incorrect waterfall or missing publication dates');
  await wall.getByRole('button',{name:/作品 3$/}).click();await comments.getByText('作品评论 '+works[2].item_id).waitFor();
  await page.setViewportSize({width:390,height:844});
  if(await page.locator('.biz-interaction').evaluate(el=>el.scrollWidth>el.clientWidth+1))throw Error('Mobile interaction overflows screen');
  await page.getByRole('button',{name:'内容表现',exact:true}).click();
  await page.getByRole('button',{name:'流量内容',exact:true}).click();
  await page.locator('.biz-metrics tbody tr').first().waitFor();
  const dates=await page.locator('.biz-metrics tbody tr td:first-child').allTextContents();
  if(dates.join()!==[day(1),day(2),day(3)].join())throw Error('Daily metrics must be in descending date order and in range');
  if(await page.locator('.biz-public-time time').count()!==9)throw Error('Public work publication times missing');
  return {columns,dates};
}
