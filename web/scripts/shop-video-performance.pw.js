// With Vite on port 5173, run from web/:
// playwright-cli run-code --filename=scripts/shop-video-performance.pw.js
async page => {
  const origin = 'http://127.0.0.1:5173';
  await page.addInitScript(origin => { if (location.origin === origin) localStorage.setItem('kxx_token','fixture'); }, origin);
  let releaseFirst, firstStarted, requests = 0;
  const first = new Promise(resolve => { firstStarted = resolve; });
  const release = new Promise(resolve => { releaseFirst = resolve; });
  await page.route(origin + '/api/**', async route => {
    const uri = new URL(route.request().url()), q = uri.searchParams;
    const shop = q.get('shop_id'), date = q.get('start_date');
    let data = [];
    if (uri.pathname === '/api/shops') data = ['A','B'].map(id => ({id, shop_name:'店铺 ' + id, status:'authorized'}));
    if (uri.pathname === '/api/creators') data = [{id:'test',username:'fixture'}];
    if (uri.pathname === '/api/menu-config') data = {disabled_keys:[]};
    if (uri.pathname.endsWith('/shop-products')) data = {products:[{id:'1',title:'演示商品'}]};
    if (uri.pathname === '/api/analytics/shop-video-overview') {
      requests++;
      if (shop === 'A') { firstStarted(); await release; }
      data = {performance:{intervals:[{start_date:date,shoppable_video_attributed_gmv:{currency:'USD',amount:12.5}, video_views:shop === 'A' ? 77 : 999, product_clicks:0}]}};
    }
    if (uri.pathname === '/api/analytics/shop-video-media') data = {};
    if (uri.pathname === '/api/analytics/shop-videos') {
      requests++;
      if(q.get('posted_in_range')!=='true')throw Error('Detail request omitted publication-date filter');
      const more = q.get('page_token') === 'next+page=';
      const first={id:'12345678901234567',video_post_time:date+' 10:00:00',title:'视频 '+shop+' 第一页'};
      const later=Array.from({length:30},(_,i)=>({id:String(71111111111111111n+BigInt(i)),video_post_time:date+' 12:'+String(i).padStart(2,'0')+':00',title:'视频 '+shop+' '+i}));
      data = {next_page_token:more?'':'next+page=',videos:more?[...later,first]:[first]};
    }
    await route.fulfill({json:{code:0,data}}).catch(() => {});
  });
  await page.goto(origin + '/content-ops');
  await page.getByRole('button',{name:'内容表现',exact:true}).click();
  await first;
  await page.getByLabel('表现店铺').selectOption('B');
  await page.locator('.sv-bar-value').getByText('12.50',{exact:true}).waitFor();
  await page.getByRole('button',{name:'观看次数 999'}).click();
  releaseFirst();
  await page.getByTitle('视频 B 29').waitFor();
  if(await page.locator('.sv-table tbody tr').count()!==20 || await page.locator('.sv-watch strong').first().innerText()!=='视频 B 29')throw Error('First page must show the 20 newest works');
  const watch = page.getByRole('button',{name:'手机预览 · 视频 B 29'});
  await page.route('https://www.tiktok.com/player/**', r=>r.fulfill({contentType:'text/html',body:'<title>Player fixture</title>'}));
  await watch.click();
  const dialog = page.getByRole('dialog',{name:'视频手机预览'});
  await dialog.locator('.phone-frame iframe').waitFor();
  await page.keyboard.press('Escape');
  if(!await watch.evaluate(b=>document.activeElement===b))throw Error('关闭视频后焦点未返回标题');
  await page.getByRole('button',{name:'下一页',exact:true}).click();
  await page.getByTitle('视频 B 第一页').waitFor();
  if(await page.locator('.sv-table tbody tr').count()!==11)throw Error('Second page must contain the remaining 11 unique works');
  const rangeRequest = page.waitForRequest(r => new URL(r.url()).pathname === '/api/analytics/shop-video-overview');
  await page.getByRole('button',{name:'近 30 天'}).click();
  await rangeRequest;
  await page.getByTitle('视频 B 29').waitFor();
  if (await page.getByRole('button',{name:'观看次数 77'}).count()) throw Error('旧店铺覆盖当前数据');
  await page.getByRole('button',{name:'自定义'}).click();
  const before = requests;
  await page.getByLabel('开始日期').fill('2099-01-01');
  await page.getByRole('alert').waitFor();
  if (requests !== before || await page.locator('.sv-metrics').count()) throw Error('无效日期仍请求或展示了旧数据');
  await page.getByRole('button',{name:'内容发布',exact:true}).click();
  const choose = page.getByRole('button',{name:'＋ 选择商品'});
  await choose.click();
  await page.getByRole('button',{name:/演示商品/}).click();
  const selected = page.locator('.co-picked-product');
  await selected.getByRole('button',{name:'移除已选商品'}).focus();
  await page.keyboard.press('Enter');
  await choose.waitFor();
  if (!await choose.evaluate(b => b === document.activeElement) || await selected.getByText('演示商品').count()) throw Error('移除商品或恢复焦点失败');
}
