import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from './api';
import type { PublishMaterial } from './api';

export function materialInfo(m: PublishMaterial) {
  const domains = [...new Set(m.urls.flatMap(url => {
    try { return [new URL(url).host]; } catch { return []; }
  }))].join('、') || '待确认';
  return m.expires_at
    ? `素材域名 ${domains} · 链接有效至 ${new Date(m.expires_at * 1000).toLocaleString()}`
    : `历史原图域名 ${domains} · 有效期由图片来源决定`;
}

export function MaterialActions({ source, id, kind, publishLinks=true }: { publishLinks?:boolean; source: string; id: string; kind: string }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [fallback, setFallback] = useState('');
  const path = '/content-ops?' + new URLSearchParams({ source, material: id });
  async function copy() {
    setBusy(true);
    setNote('');
    setFallback('');
    try {
      const material = await api.material(source, id);
      const links = material.urls.join('\n');
      try {
        await navigator.clipboard.writeText(links);
        setNote('已复制 · ' + materialInfo(material));
      } catch {
        setFallback(links);
        setNote('请选中并复制下方链接 · ' + materialInfo(material));
      }
    } catch (err) {
      setNote(err instanceof Error ? err.message : '读取素材失败，请重试');
    } finally {
      setBusy(false);
    }
  }
  return <div className="material-actions">
    <div><button className="btn small" disabled={busy} onClick={copy}>{busy?'读取中…':'复制素材链接'}</button>
      {publishLinks && <Link className="btn small" to={path + '&flow=traffic'}>自然流量发布</Link>}
      {publishLinks && kind === 'video' && <Link className="btn small" to={path + '&flow=shoppable'}>带货视频发布</Link>}
    </div>
    {note && <small role="status">{note}</small>}
    {fallback && <textarea aria-label="素材原片链接" className="input" readOnly value={fallback} onFocus={e=>e.target.select()}/>}
  </div>;
}
