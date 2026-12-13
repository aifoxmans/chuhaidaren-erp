// playwright-cli run-code --filename web/scripts/reference-jobs.pw.js
async page => {
  const origin = 'http://127.0.0.1:5258';
  await page.goto(origin);
  const failures = [];
  page.on('pageerror', e => failures.push(e.message));
  let stage = 'download', complete = false, submissions = 0, retry = 0, postsRead = 0;
  const result = { id: 'source', url: origin + '/api/test-video', duration: 3, width: 600, height: 800, size: 5000, has_audio: true };
  const job = () => ({ id: 'job', status: complete ? 'succeeded' : 'running', stage: complete ? 'done' : stage,
    progress: complete ? 100 : 35, downloaded: 1048576, title: '穿搭参考视频', cap: 15, ...(complete ? { result, result_object: 'source' } : {}) });
  const failed = { id: 'failed', title: '中断的下载', cap: 15, status: 'failed', stage: 'download', error: '下载原片连接中断，请重试', progress: 10 };
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname.slice(4);
    if (path === '/test-video') return route.fulfill({ path: 'web/scripts/fixtures/portrait-audio.mp4', contentType: 'video/mp4' });
    let data;
    if (path === '/references/jobs' && route.request().method() === 'POST') { submissions++; data = job(); }
    else if (path === '/references/jobs') data = [job(), failed];
    else if (path === '/references/jobs/job') data = job();
    else if (path === '/references/jobs/failed/retry') { retry++; data = { ...failed, status: 'queued', error: null }; }
    else if (path === '/content/posts') { postsRead++; data = [{ id: 'post', kind: 'video', status: 'processing', precheck_status: 'passed', payload: {}, created_at: new Date().toISOString() }]; }
    else data = {
      '/creators': [{ id: 'account', nickname: '演示账号' }], '/studio/accounts': { counts: {}, creators: ['account'] },
      '/business/accounts': { accounts: [] }, '/studio/cast': [],
      '/studio/templates': [{ video_id: '123456789012345678', title: '穿搭参考视频', market: 'US', count: 0, results: [] }],
      '/products/p1': { id: 'p1', title: '经典贝雷帽', shop_id: 'shop', images: [] },
      '/ai/settings': { video_model: 'sd-2-5', base_url: 'http://test', has_api_key: true },
      '/ai/video-models': { source: 'gateway', models: [{ id: 'sd-2-5', modes: ['reference', 'text'], images: 3, videos: 1, frames: 0, audio: 1, total: 5, ratios: ['9:16'], resolutions: ['720p'], durations: [15], variants: [] }] },
      '/ai/tasks': { items: [] }, '/trends/potential': { items: [] }, '/trends/brief': '', '/trends/saved': [], '/shops': [], '/menu/config': { disabled_keys: [] },
    }[path] ?? [];
    return route.fulfill({ json: { code: 0, data } });
  });
  await page.evaluate(() => localStorage.setItem('kxx_token', 'fixture'));
  await page.setViewportSize({ width: 1440, height: 1080 });
  await page.goto(origin + '/content?product=p1');
  await page.getByRole('button', { name: '爆款模板库', exact: true }).click();
  await page.locator('.sl-templates').getByText('复刻', { exact: true }).click();
  await page.locator('.studio-original-required progress').waitFor();
  if (submissions !== 1) throw Error('Preparation must create one backend job');
  await page.locator('.reference-jobs summary').click();
  await page.locator('.reference-jobs li').filter({ hasText: '中断的下载' }).getByRole('button', { name: '重试' }).click();
  if (retry !== 1) throw Error('Retry must target the existing job');
  await page.locator('.reference-jobs').scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'output/playwright/reference-jobs-desktop.png' });
  // Closing the original view leaves the queued job recoverable from history.
  complete = true;
  await page.reload();
  await page.locator('.reference-jobs summary').click();
  await page.locator('.reference-jobs li').filter({ hasText: '穿搭参考视频' }).getByRole('button', { name: '使用素材' }).click();
  await page.getByText(/参考视频已转存/).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.reference-jobs').scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'output/playwright/reference-jobs-mobile.png' });
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2)) throw Error('Mobile horizontal overflow');
  await page.goto(origin + '/content-ops');
  const before = postsRead;
  await page.waitForTimeout(16500);
  if (postsRead <= before) throw Error('Processing publications must refresh automatically');
  if (failures.length) throw Error(failures.join('\n'));
  return { submissions, retry, postsRead, failures };
}
