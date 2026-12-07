// Run with Vite on port 5173: playwright-cli run-code --filename=scripts/order-sync.pw.js
async page => {
  const origin = 'http://127.0.0.1:5173';
  await page.addInitScript(origin => { if(location.origin===origin)localStorage.setItem('kxx_token','fixture'); }, origin);
  const queued = [], list = [];
  let notify = false;
  await page.route(origin+'/api/**', async route => {
    const url = new URL(route.request().url()), path = url.pathname;
    let data = [];
    if (path==='/api/menu-config') data = {disabled_keys:[]};
    if (path==='/api/shops') data=['A','B','C'].map(id=>({id,shop_name:id,status:id==='C'?'expired':'authorized'}));
    if (path==='/api/orders') {
      list.push(url.searchParams.get('shop_id') || 'all');
      data={items:[],total:0,counts:{},pending_stats:{}};
    }
    if (path.endsWith('/sync/orders')) {
      const shop=path.split('/')[3];
      queued.push(shop);
      if(shop==='B' && notify) return route.fulfill({status:400,json:{code:400,msg:'测试提交失败'}});
      data={job_id:'job'+queued.length,status:'pending'};
    } else if (path.includes('/sync/orders/')) data={status:'succeeded',fetched_count:3};
    return route.fulfill({json:{code:0,data}});
  });
  await page.goto(origin+'/orders');
  const button=page.getByRole('button',{name:'同步订单',exact:true}), shops=page.getByRole('combobox').last();
  await shops.selectOption('B');
  await button.click();
  await shops.selectOption('A');
  await page.getByText(/共读取 3 条订单/).waitFor();
  if(queued.join()!=='B' || list.at(-1)!=='A') throw Error('同步目标或自动刷新筛选错误');
  await shops.selectOption('');
  notify=true;
  await button.click();
  await page.getByText(/测试提交失败/).waitFor();
  await page.getByText(/共读取 3 条订单/).waitFor();
  if(queued.join()!=='B,A,B') throw Error('全部店铺应跳过失效授权');
}
