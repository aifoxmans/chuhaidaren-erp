// Isolated platform settings fixture. No production credentials or provider calls.
async page => {
  const origin = 'http://127.0.0.1:5173';
  let enabled = true;
  let rejectSave = false;
  const writes = [];
  await page.addInitScript(() => {
    localStorage.setItem('kxx_token', 'fixture');
    localStorage.setItem('kxx_user', JSON.stringify({ id: 'admin', is_platform_admin: true }));
  });
  await page.route(origin + '/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let data = [];
    if (path === '/api/trends/admin') {
      data = { configured: [], budgets: [], auto_probe_enabled: enabled };
    } else if (path === '/api/trends/admin/auto-probe' && request.method() === 'PUT') {
      writes.push(request.postDataJSON().enabled);
      if (rejectSave) return route.fulfill({ status: 503, json: { code: 503, msg: '保存失败，请重试' } });
      enabled = request.postDataJSON().enabled;
      data = enabled;
    } else if (request.method() !== 'GET') {
      throw Error('Unexpected write to ' + path);
    }
    await route.fulfill({ json: { code: 0, data } });
  });
  await page.goto(origin + '/platforms');
  const setting = page.getByRole('switch', { name: '潜力内容自动复测' });
  const expectState = checked => page.getByRole('switch', { name: '潜力内容自动复测', checked })
    .filter({ hasText: checked ? '已开启' : '已关闭' }).waitFor();
  await expectState(true);
  await setting.click();
  await expectState(false);
  await page.reload();
  await expectState(false);
  rejectSave = true;
  await setting.click();
  await page.getByText('保存失败，请重试', { exact: true }).waitFor();
  await expectState(false);
  rejectSave = false;
  await setting.focus();
  await setting.press('Space');
  await expectState(true);
  if (writes.join() !== 'false,true,true') throw Error('Unexpected settings writes: ' + writes);
  await page.locator('.pc-probe-setting').screenshot({ path: 'output/playwright/auto-probe-setting.png' });
}
