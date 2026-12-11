// With Vite running on port 5173 and a Playwright CLI session open, run from web/:
// playwright-cli run-code --filename=scripts/product-preview.pw.js
async page => {
  const origin = 'http://127.0.0.1:5173';
  const cdn = 'https://product-preview.example';
  const primary = cdn + '/main', backup = cdn + '/alternate';
  const product = {
    id: 'preview-fixture', title: 'Catalog title', description: '<p>Catalog copy</p>',
    status: 'draft', scope: 'draft', images: [primary], skus: [], price_min: 12, currency: 'USD',
    raw_payload: { main_images: [{ urls: [primary, backup] }] },
  };
  const copy = { title: 'Generated title', description: '<p>Generated copy</p>' };
  let pref={default_prompt:'默认文案规则',system_prompt:'默认文案规则',changes:{}};
  let rewrites=0, generated=0;
  let releaseContext;
  const contextReady = new Promise(resolve => { releaseContext = resolve; });
  await page.route(primary, route => route.abort());
  await page.route(backup, route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="23" height="23"/>',
  }));
  await page.addInitScript(origin => {
    if (location.origin === origin) localStorage.setItem('kxx_token', 'fixture');
  }, origin);
  await page.route(origin + '/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    let data;
    if (path === '/api/products/' + product.id) data = product;
    else if (path.endsWith('/context')) {
      await contextReady;
      data = { product, official: {} };
    } else if (path === '/api/ai/copy/preferences' && new URL(route.request().url()).searchParams.get('key')==='product|listing'){
      data={system_prompt:'生成商品稿',default_prompt:'生成商品稿',changes:{}};
    } else if (path === '/api/ai/copy/preferences') {
      if(route.request().method()==='PUT'){
        const {system_prompt,changes}=route.request().postDataJSON();
        pref={...pref,system_prompt,changes};
      }
      data=pref;
    } else if (path === '/api/ai/copy/rewrite') {
      const body = route.request().postDataJSON();
      rewrites++;
      if (body.confirmed!==true || body.parts.join() !== 'Changed description' || body.context['优化标题'] !== 'Fresh title' || body.system_prompt!=='简洁英文，保留 JSON 段落' || body.context['受众']!=='买家') {
        throw Error('Rich text or adjacent title was not passed correctly');
      }
      data = { parts: ['Updated <copy>'] };
    } else if (path.endsWith('/records')) data = { items: [] };
    else if (path.endsWith('/generate')) {
      if(route.request().postDataJSON().confirmed!==true)throw Error('Missing listing confirmation');
      generated++;
      data = { record_id: 'draft', after: copy };
    }
    else return route.fulfill({ status: 404 });
    await route.fulfill({ json: { code: 0, data } });
  });
  await page.setViewportSize({ width: 1366, height: 800 });
  await page.goto(origin + '/products/' + product.id + '/optimize');
  const rail = page.getByRole('complementary', { name: '手机预览' });
  await rail.getByText(product.title, { exact: true }).waitFor();
  await page.waitForFunction(url => {
    const image = document.querySelector('.product-phone-rail .pp-imgwrap img');
    return image?.currentSrc === url && image.naturalWidth === 23;
  }, backup);
  await page.setViewportSize({ width: 390, height: 844 });
  await rail.getByRole('button', { name: '展开预览' }).click();
  releaseContext();
  await page.getByRole('button', { name: '生成 AI 优化稿' }).click();
  const listing=page.getByRole('dialog',{name:'AI 优化 · 商品优化稿'});
  await listing.getByLabel('系统提示词',{exact:true}).waitFor();
  if(generated!==0)throw Error('Opening the listing generated a draft');
  await listing.getByRole('button',{name:'确认并优化'}).click();
  await rail.getByRole('button', { name: '收起预览' }).waitFor();
  await rail.getByText(copy.title, { exact: true }).waitFor();
  await page.getByLabel('优化标题', { exact: true }).fill('Unsaved copy');
  await rail.getByText('Unsaved copy', { exact: true }).waitFor();
  await page.getByRole('textbox',{name:'编辑商品描述'}).fill('可视化编辑测试');
  await rail.getByText('可视化编辑测试',{exact:true}).waitFor();
  await page.getByRole('button',{name:'编辑 HTML 源码'}).click();
  const description = page.locator('textarea.optimization-description-input');
  const html = '<p><strong>Changed description</strong><img src="' + backup + '"></p>';
  await description.fill(html);
  await rail.getByRole('button', { name: '详情描述' }).click();
  await rail.getByText('Changed description', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'AI 优化 · 商品描述' }).click();
  const suggestion = page.getByRole('dialog', { name: 'AI 优化 · 商品描述' });
  await suggestion.locator('.copy-original').getByText('Changed description',{exact:true}).waitFor();
  await suggestion.getByLabel('系统提示词',{exact:true}).waitFor();
  await suggestion.getByRole('textbox',{name:'参考项内容 1',exact:true}).waitFor();
  if(rewrites!==0 || generated!==1)throw Error('Opening a field sent a generation request');
  await suggestion.getByLabel('系统提示词',{exact:true}).fill('简洁英文，保留 JSON 段落');
  await suggestion.getByRole('button',{name:'添加参考项'}).click();
  await suggestion.getByRole('textbox',{name:/参考项名称/}).last().fill('受众');
  await suggestion.getByRole('textbox',{name:/参考项内容/}).last().fill('买家');
  await suggestion.getByRole('button',{name:'保存设置'}).click();
  await suggestion.getByText(/已保存，下次/).waitFor();
  await suggestion.getByRole('button',{name:'关闭建议'}).click();
  await page.getByLabel('优化标题',{exact:true}).fill('Fresh title');
  await page.getByRole('button',{name:'AI 优化 · 商品描述'}).click();
  await suggestion.getByLabel('系统提示词',{exact:true}).waitFor();
  if(rewrites!==0)throw Error('Saving preferences, cancelling or reopening sent a rewrite');
  await suggestion.getByRole('button',{name:'确认并优化'}).click();
  await suggestion.getByText('Updated <copy>', { exact: true }).waitFor();
  if (rewrites!==1 || await description.inputValue() !== html) throw Error('Draft changed before adoption');
  await suggestion.getByRole('button', { name: '采用建议' }).click();
  if (await description.inputValue() !== html.replace('Changed description', 'Updated &lt;copy&gt;')) {
    throw Error('Applying a suggestion changed markup, image or literal text');
  }
  await page.getByLabel('优化标题', { exact: true }).fill('');
  if (await rail.locator('.pp-title').textContent() !== '') throw Error('Empty draft reverted to catalog title');
  return { previewUpdated: true };
}
