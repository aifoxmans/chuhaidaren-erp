// Run against the local Vite server using Playwright CLI run-code.
async (page) => {
  const origin = 'http://127.0.0.1:5173';
  const product = {
    id: 'source',
    title: 'Linen Summer Beret',
    category_name: 'Hats',
    shop_id: 'shop',
    currency: 'USD',
    sku_count: 0,
    skus: [],
    images: [],
    sold_count: 0,
    stock_total: 1,
    updated_at: '2026-12-10',
    tiktok_status: 'ACTIVATE',
  };
  let queued = false,
    terms = [],
    collected = [];
  await page.addInitScript(() => localStorage.setItem('kxx_token', 'fixture'));
  await page.route(origin + '/api/**', async (route) => {
    const u = new URL(route.request().url()),
      path = u.pathname;
    let data = [];
    if (path === '/api/products')
      data = { items: [product], total: 1, tab_counts: { live: 1, review: 0, attention: 0 } };
    if (path === '/api/products/source') data = product;
    if(path==='/api/ai/copy/preferences')data={system_prompt:'用商品输入分析',changes:{},saved:false};
    if(path==='/api/trends/product-terms/source')data={terms:[{group:'own',phrase:'linen beret',reason:'商品同款'},{group:'purpose',phrase:'cotton cap',reason:'遮阳场景可互换'},{group:'scene',phrase:'artist hat',reason:'画室穿搭可替换'}]};
    if (path === '/api/products/source/clone') {
      queued = true;
      data = { id: 'job' };
    }
    if (path === '/api/products/copy-jobs')
      data = queued ? [{ id: 'job', status: 'queued', title: product.title, total: 0, done: 0 }] : [];
    if (path === '/api/shops') data = [{ id: 'shop', region: 'GB', shop_name: 'Shop' }];
    if (path === '/api/trends/potential') {
      if (route.request().method() === 'POST') {
        collected.push(route.request().postDataJSON().keyword);
        data = { id: 'cached', status: 'ok', cached: true };
      } else {
        terms = (u.searchParams.get('product_terms') || '').split('|');
        data = { items: [] };
      }
    }
    if (path === '/api/trends/brief') data = '';
    if (path === '/api/business/accounts') data = { accounts: [] };
    await route.fulfill({ json: { code: 0, data } });
  });
  await page.goto(origin + '/products');
  const more = page.getByRole('button', { name: /更多操作/ });
  await more.click();
  await page.getByRole('button', { name: 'AI分析后查潜力内容',exact:true }).click();
  await page.getByRole('dialog',{name:'AI分析后查潜力内容'}).screenshot({path:'output/playwright/product-input-review.png'});
  await page.getByRole('button',{name:'确认并让 AI 出词'}).click();
  await page.getByRole('textbox',{name:'同用途可替换搜索词'}).fill('skater cap');
  await page.getByRole('dialog',{name:'AI分析后查潜力内容'}).screenshot({path:'output/playwright/product-search-terms.png'});
  await page.getByRole('button',{name:/查询已存作品/}).click();
  await page.getByText('商品关键词', { exact: true }).waitFor();
  if (
    !page.url().includes('market=GB') ||
    !terms.includes('linen beret') ||
    !terms.includes('skater cap') ||
    collected.length
  )
    throw Error('Wrong market, keywords or implicit paid search');
  await page.getByRole('button', { name: /按 .* 个词查询并更新/ }).click();
  await page.getByText(/列表已合并同一作品/).waitFor();
  if (collected.join('|') !== terms.join('|')) throw Error('Collection did not use selected terms');
  await page.goto(origin + '/products');
  await page.getByRole('button', { name: '站点草稿' }).waitFor();
  const help = page.getByRole('button', { name: '临时草稿说明' });
  await help.hover();
  await page.getByRole('tooltip').waitFor();
  await more.click();
  await page.getByRole('button', { name: 'AI复制', exact: true }).click();
  await page.getByRole('dialog', { name: 'AI复制商品' }).waitFor();
  if (queued) throw Error('Dialog queued the job prematurely');
  await page.screenshot({ path: 'output/playwright/product-copy-confirm.png' });
  await page.getByRole('button', { name: '创建复制任务' }).click();
  await page.getByRole('heading', { name: 'AI复制任务' }).waitFor();
  await page.getByText('等待处理', { exact: true }).waitFor();
  return { market: 'GB', terms: collected, jobsVisible: queued };
}
