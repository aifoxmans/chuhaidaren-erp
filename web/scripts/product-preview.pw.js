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
    } else if (path.endsWith('/records')) data = { items: [] };
    else if (path.endsWith('/generate')) data = { record_id: 'draft', after: copy };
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
  await rail.getByRole('button', { name: '收起预览' }).waitFor();
  await rail.getByText(copy.title, { exact: true }).waitFor();
  await page.getByLabel('优化标题', { exact: true }).fill('Unsaved copy');
  await rail.getByText('Unsaved copy', { exact: true }).waitFor();
  await page.getByLabel('优化描述（HTML）', { exact: true }).fill('<p><strong>Changed description</strong></p>');
  await rail.getByRole('button', { name: '详情描述' }).click();
  await rail.getByText('Changed description', { exact: true }).waitFor();
  await page.getByLabel('优化标题', { exact: true }).fill('');
  if (await rail.locator('.pp-title').textContent() !== '') throw Error('Empty draft reverted to catalog title');
  return { previewUpdated: true };
}
