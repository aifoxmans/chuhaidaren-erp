// Run with Vite on port 5173 and playwright-cli run-code --filename=scripts/trending-references.pw.js
async page => {
  page.setDefaultTimeout(10000);
  const origin='http://127.0.0.1:5173', id='1234567890123456789';
  await page.addInitScript(o=>{if(location.origin===o)localStorage.setItem('kxx_token','fixture');},origin);
  let grants=true;
  const seen=[];
  await page.route(origin+'/api/**',async route=>{
    const u=new URL(route.request().url()), p=u.pathname, q=u.searchParams;
    seen.push(u.pathname+'?'+q);
    let data=[];
    if(p.endsWith('/shops'))data=[{id:'shop',shop_name:'演示店铺'}];
    if(p.endsWith('/products'))data={items:[{id:'uuid',tiktok_product_id:'321',title:'演示商品'}],total:1};
    if(p.endsWith('/shop-videos'))data={videos:[{id,title:q.has('page_token')?'第二页视频':'关联视频',views:25}],next_page_token:q.has('page_token')?'':'next+token'};
    if(p.endsWith('/media') || p.endsWith('/shop-video-media'))data={};
    if(p.endsWith('/favorites'))data={items:[]};
    if(p.endsWith('/collaborations'))data={creator_content_details:[{creator_profile:{username:'creator',nickname:'合作达人'},video_count:7,live_count:0}]};
    if(p.endsWith('/business/accounts'))data={configured:true,accounts:[{id:'account',ready:true,scopes:['video.list'],profile:{username:'demo'}}]};
    if(p.endsWith('/account/videos'))data={videos:[{item_id:id,media_type:'VIDEO',caption:'账号参考作品',video_views:20,likes:0},{item_id:'photo',media_type:'PHOTO',caption:'图集'}]};
    if(p.endsWith('/connections'))data=grants?[{id:'a',app_name:'广告主应用',external_id:'10',kind:'advertiser'},{id:'t',app_name:'TTO 应用',external_id:'20',kind:'tto'}]:[];
    if(p.endsWith('/hashtags'))data=q.has('topic')?{list:[{top_video_list:[{video_id:id}]}]}:{list:[{hashtag_id:'789',hashtag_name:'style',top_country_list:['GB']}]};
    if(p.endsWith('/music'))data=q.has('topic')?{top_video_list:[{video_id:id}]}:{list:[{commercial_music_id:'456',commercial_music_name:'新曲'}]};
    if(p.endsWith('/gmv-stores'))data={store_list:[{store_id:'10',store_authorized_bc_id:'20',store_name:'广告店铺',is_gmv_max_available:true}]};
    if(p.endsWith('/gmv-identities'))data={identity_list:[{identity_id:'i',identity_type:'TT_USER',product_gmv_max_available:true,display_name:'合作账号'}]};
    if(p.endsWith('/gmv'))data={item_list:[{item_id:id,text:q.has('identity')?'合作账号视频':'授权码视频'}]};
    if(p.endsWith('/ads'))data={list:[{top_ad_id:'abc',name:'热门广告创意',video:'https://example.test/clip.mp4',metrics:{ctr:0.02}}]};
    await route.fulfill({json:{code:0,data}}).catch(()=>{});
  });
  await page.goto(origin+'/trending');
  const nav=page.getByRole('navigation',{name:'热榜来源'}),menu=nav.getByRole('button');
  await menu.first().waitFor();
  const expected=['潜力内容','店铺参考视频','账号作品','热卖商品'];
  if(JSON.stringify(await menu.allTextContents())!==JSON.stringify(expected))throw Error('热榜来源顺序错误');
  async function tab(name,description){
    const button=nav.getByRole('button',{name,exact:true});
    if(await button.count())await button.click();else await nav.getByLabel('更多热榜来源').selectOption({label:name});
    await page.locator('.page-desc').filter({hasText:description}).waitFor();
  }
  await tab('店铺参考视频','本店');
  await page.getByRole('button',{name:'预览 关联视频'}).waitFor();
  await page.getByLabel('商品',{exact:true}).selectOption('321');
  await page.getByRole('button',{name:'下一页',exact:true}).click();
  await page.getByRole('button',{name:'预览 第二页视频'}).waitFor();
  if(!seen.some(s=>s.includes('product_id=321')&&s.includes('page_token=next%2Btoken')))throw Error('商品翻页条件丢失');
  await tab('开放合作','推广达人');await page.getByRole('link',{name:/合作达人/}).waitFor();
  if(await page.getByRole('button',{name:/^预览 /}).count())throw Error('达人汇总错误显示视频预览');
  await tab('账号作品','公开作品');await page.getByText('账号参考作品',{exact:true}).waitFor();
  if(await page.getByText('图集',{exact:true}).count())throw Error('图文进入视频列表');
  await page.getByRole('button',{name:'预览 账号参考作品'}).click();
  await page.getByRole('dialog',{name:'视频手机预览'}).waitFor();await page.getByRole('button',{name:'关闭预览'}).click();
  await tab('热门话题','广告主授权');await page.getByRole('button',{name:/预览 #style/}).waitFor();
  if(!seen.some(s=>s.includes('/hashtags?')&&s.includes('country=GB')&&s.includes('topic=789')))throw Error('话题视频地区错误');
  await tab('热门音乐','商用音乐');await page.getByRole('button',{name:/预览 新曲/}).waitFor();
  await tab('GMV Max 素材','GMV Max');await page.getByRole('button',{name:'预览 授权码视频'}).waitFor();
  await page.getByLabel('推广身份',{exact:true}).selectOption({label:'合作账号'});await page.getByRole('button',{name:'预览 合作账号视频'}).waitFor();
  await tab('热门广告','Symphony');await page.getByRole('button',{name:'预览 热门广告创意'}).waitFor();
  grants=false;await page.getByRole('button',{name:'刷新',exact:true}).click();await page.getByText(/当前租户尚未配置TikTok One 账号授权/).waitFor();
  for(const [name,desc] of [['带货视频','畅销视频'],['带货达人','畅销达人'],['热卖商品','畅销商品'],['热门直播','畅销直播']]) await tab(name,desc);
  await page.getByRole('button',{name:/我的收藏/}).click();await page.getByText('暂无收藏',{exact:true}).waitFor();
}
