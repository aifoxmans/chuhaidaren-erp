async page => {
  const origin = 'http://127.0.0.1:5173';
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.addInitScript(origin => {
    if (location.origin !== origin) return;
    localStorage.setItem('kxx_token', 'isolated-browser-fixture');
    localStorage.setItem('kxx_user', JSON.stringify({ id: 'fixture', is_platform_admin: true, name: '测试管理员' }));
  }, origin);
  let completed = false;
  await page.route(origin + '/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    let data = [];
    if (path === '/api/menu-config') data = { disabled_keys: [] };
    if (path === '/api/shops') data = [
      { id: 'ready', shop_name: '实时同步店铺', webhook_status: 'ready' },
      { id: 'conflict', shop_name: '保留原回调', webhook_status: 'conflict', webhook_error: '部分事件已绑定其他回调地址，已保留；请核对 TikTok 事件订阅' },
      { id: 'failed', shop_name: '待检查权限', webhook_status: 'failed', webhook_error: '订阅检查失败，请检查店铺授权、应用事件权限和 API 日志' },
    ].map(s => ({ ...s, platform_code: 'tiktok_shop', region: 'US', status: 'authorized', shop_id_external: '901' }));
    if (path.endsWith('/webhook-events')) data = { items: [
      { id: '1', event_type: 'ORDER_STATUS_CHANGE', sync_status: completed ? 'succeeded' : 'pending', processed: completed, attempts: 1, error: completed ? null : '拉取上游最新详情失败，请检查 API 日志、店铺授权或权限' },
      { id: '2', event_type: 'PRODUCT_STATUS_CHANGE', sync_status: 'failed', processed: false, attempts: 5, error: '拉取上游最新详情失败，请检查 API 日志、店铺授权或权限' },
    ].map(s => ({ ...s, tenant_name: '测试店铺', shop_id_external: '901', signature_valid: true, created_at: '2026-12-15T00:00:00Z', next_attempt_at: '2026-12-15T00:00:30Z', payload: {} })) };
    await route.fulfill({ json: { code: 0, data } });
  });
  await page.goto(origin + '/shops');
  await page.getByText('订阅已就绪', { exact: true }).waitFor();
  await page.getByText('回调待核对', { exact: true }).waitFor();
  await page.getByText('订阅异常', { exact: true }).waitFor();
  await page.screenshot({ path: 'shop-webhook-subscriptions.png', fullPage: true });
  await page.goto(origin + '/admin/webhooks');
  await page.getByText('等待重试', { exact: true }).waitFor();
  await page.getByText('同步失败', { exact: true }).waitFor();
  completed = true;
  await page.getByText('已同步', { exact: true }).waitFor({ timeout: 10000 });
  if (await page.getByText('等待重试', { exact: true }).count()) throw Error('Completed webhook still shows pending');
  await page.screenshot({ path: 'shop-webhook-events.png', fullPage: true });
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw Error('Page overflow');
  console.log('Shop webhook browser checks passed');
}
