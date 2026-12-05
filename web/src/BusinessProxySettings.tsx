import { useEffect, useState } from 'react';
import { request } from './api';
import { ErrorBox } from './components';

type Mode = 'default' | 'direct' | 'custom';
interface Settings { mode: Mode; endpoint: string; default_endpoint: string }
const path = '/api/business/proxy';
const labels = {default:'部署默认', custom:'指定代理', direct:'直连'};
const failure = (e: unknown) => e instanceof Error ? e.message : '请求失败，请重试';

export function BusinessProxySettings() {
  const [saved, setSaved] = useState<Settings>();
  const [mode, setMode] = useState<Mode>('default');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [revision, reload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    request<Settings>(path, {signal:controller.signal, cache:'no-store'})
      .then(s => {if (!controller.signal.aborted) {setSaved(s); setMode(s.mode);}})
      .catch(e => {if (!controller.signal.aborted) setError(failure(e));});
    return () => controller.abort();
  }, [revision]);
  function clear() {setNotice(''); setError('');}
  async function submit(test: boolean) {
    clear(); setBusy(test ? 'test' : 'save');
    const body = JSON.stringify({mode, url:mode === 'custom' ? url.trim() : ''});
    try {
      if (test) {
        const r = await request<{elapsed_ms:number}>(path+'/test', {method:'POST', body});
        setNotice('已连通 TikTok Business API，耗时 '+r.elapsed_ms+' ms。');
      } else {
        const s = await request<Settings>(path, {method:'PUT', body});
        setSaved(s); setMode(s.mode); setUrl(''); setNotice('已保存，新请求将使用此线路。');
      }
    } catch (e) {setError(failure(e));} finally {setBusy('');}
  }
  const disabled = !saved || !!busy || (mode === 'custom' && !url.trim() && saved.mode !== 'custom');
  return <section className="biz-proxy" aria-label="Business API 出站代理">
    <h4>Business API 出站代理</h4>
    {saved && <p className="muted">当前线路 · {labels[saved.mode]}{saved.mode !== 'direct' && ' · '+saved.endpoint}</p>}
    <fieldset disabled={!saved || !!busy}><legend>连接方式</legend>
      {(['default','custom','direct'] as const).map(m => <label key={m}>
        <input type="radio" name="business-proxy-mode" checked={mode===m} onChange={() => {setMode(m); setUrl(''); clear();}}/>{labels[m]}
      </label>)}
    </fieldset>
    {mode === 'custom' && <label className="biz-proxy-url">代理地址
      <input className="input" type="password" autoComplete="new-password" disabled={!!busy} value={url} maxLength={2048}
        placeholder={saved?.mode === 'custom' ? '留空沿用已保存的代理' : 'http://proxy.example:10809'}
        onChange={e => {setUrl(e.target.value); clear();}}/>
      <small>支持 HTTP、HTTPS 和带用户名密码的代理地址。</small>
    </label>}
    {mode === 'default' && saved && <p className="muted">部署默认线路 · {saved.default_endpoint}</p>}
    <div className="biz-inline"><button className="btn" disabled={disabled} onClick={()=>void submit(true)}>{busy === 'test' ? '测试中…' : '测试连接'}</button>
      <button className="btn teal" disabled={disabled} onClick={()=>void submit(false)}>{busy === 'save' ? '保存中…' : '保存代理设置'}</button></div>
    <ErrorBox message={error}/>{!saved && error && <button className="btn small" onClick={()=>{clear(); reload(v=>v+1);}}>重新加载</button>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
