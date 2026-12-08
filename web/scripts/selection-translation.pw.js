// With Vite on port 5173, run playwright-cli run-code --filename=scripts/selection-translation.pw.js
async page => {
  page.setDefaultTimeout(10000);
  const origin='http://127.0.0.1:5173', calls=[];
  await page.addInitScript(o=>{if(location.origin===o){localStorage.setItem('kxx_token','fixture');localStorage.removeItem('erp.translation..');}},origin);
  await page.route(origin+'/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    let data=[];
    if(path==='/api/ai/translate'){const body=route.request().postDataJSON();calls.push(body);data={translation:body.target==='zh'?'请看商品详情':'Consultez les détails du produit'};}
    if(path.endsWith('/favorites'))data={items:[]};
    await route.fulfill({json:{code:0,data}}).catch(()=>{});
  });
  await page.goto(origin+'/trending');
  await page.getByRole('navigation',{name:'热榜来源'}).waitFor();
  const words='Please review the product details';
  await page.evaluate(()=>{
    const box=document.createElement('section');box.id='selection-fixture';box.innerHTML='<p tabindex="-1"></p><textarea aria-label="原稿"></textarea><input aria-label="凭据" type="password"/><dialog><p tabindex="-1">Read the product description</p></dialog>';
    document.querySelector('main').prepend(box);
  });
  async function select(text){
    await page.evaluate(s=>{const el=document.querySelector('#selection-fixture>p');el.textContent=s;el.focus();const range=document.createRange();range.selectNodeContents(el);const sel=window.getSelection();sel.removeAllRanges();sel.addRange(range);document.dispatchEvent(new Event('selectionchange'));},text);
  }
  const pop=page.getByRole('region',{name:'划词翻译'});
  for(const s of ['12.34，99%','two words','查看这个商品的详细描述']){
    await select(s);await page.waitForTimeout(440);
    if(await pop.count() || calls.length)throw Error('发送了无效选区');
  }
  await select(words);await pop.getByText('请看商品详情').waitFor();
  if(calls.length!==1 || calls[0].text!==words || calls[0].target!=='zh')throw Error('翻译请求错误');
  await pop.getByLabel('翻译目标语言').selectOption('fr');await pop.getByText('Consultez les détails du produit').waitFor();
  await pop.getByRole('button',{name:'关闭翻译'}).click();
  await select('Bonjour tout le monde');await page.waitForTimeout(500);
  if(await pop.count() || calls.length!==2)throw Error('目标语言仍触发翻译');
  await select(words);await pop.getByText('Consultez les détails du produit').waitFor();
  if(calls.length!==2)throw Error('重复选择未使用缓存');
  await pop.getByLabel('翻译目标语言').selectOption('en');await pop.waitFor({state:'hidden'});
  await page.evaluate(()=>{const t=document.querySelector('#selection-fixture textarea');t.value='请查看这个商品的说明';t.focus();t.select();});
  await pop.waitFor();await page.waitForFunction(()=>document.querySelector('.translation-result')?.textContent?.includes('Consultez'));
  await pop.getByLabel('翻译目标语言').selectOption('zh');await pop.waitFor({state:'hidden'});
  const count=calls.length;
  await page.evaluate(()=>{const input=document.querySelector('#selection-fixture input');input.value='test example password field';input.focus();input.select();});
  await page.waitForTimeout(450);if(await pop.count() || calls.length!==count)throw Error('敏感输入触发翻译');
  await page.evaluate(()=>{const d=document.querySelector('#selection-fixture dialog');d.showModal();const p=d.querySelector('p');p.focus();const r=document.createRange();r.selectNodeContents(p);const s=window.getSelection();s.removeAllRanges();s.addRange(r);});
  await page.locator('#selection-fixture dialog .selection-translation').getByText('请看商品详情').waitFor();
  await page.evaluate(()=>document.querySelector('#selection-fixture dialog').close());await pop.waitFor({state:'hidden'});
}
