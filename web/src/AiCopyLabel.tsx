import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import DOMPurify from 'dompurify';
import { request } from './api';

type Context = Record<string, string | null | undefined>;
interface Props {
  id: string; label: string; value: string; onApply: (text: string) => void; context: Context;
  limit?: number; html?: boolean; disabled?: boolean; required?: boolean; scope?: string;
  extra?: React.ReactNode;
}

export function visibleCopy(html: string) {
  const template = document.createElement('template');
  template.innerHTML = html;
  template.content.querySelectorAll('p,div,li,br,h1,h2,h3,h4').forEach(el => el.after('\n'));
  return (template.content.textContent || '').trim();
}

function prepare(value: string, html: boolean) {
  if (!html) return { parts: [value], apply: (parts: string[]) => parts[0] };
  const template = document.createElement('template');
  template.innerHTML = DOMPurify.sanitize(value);
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) nodes.push(walker.currentNode as Text);
  return {
    parts: nodes.length ? nodes.map(n => n.data.trim()) : [''],
    apply(parts: string[]) {
      nodes.forEach((node, i) => { node.data = node.data.replace(/\S[\s\S]*\S|\S/, () => parts[i]); });
      if (!nodes.length) {
        const p = document.createElement('p'); p.textContent = parts[0]; template.content.append(p);
      }
      return template.innerHTML;
    },
  };
}

export function AiCopyLabel({ id, label, value, onApply, context, limit = 24000, html = false, disabled, required, scope, extra }: Props) {
  const [session, setSession] = useState<string | null>(null);
  const inputs = Object.fromEntries(Object.entries(context).filter(([,v]) => v?.trim())
    .map(([key,v]) => [key, Array.from(v!).slice(0,2000).join('')]));
  const snapshot = JSON.stringify([scope, label, value, inputs, limit, html]);
  useEffect(() => { setSession(null); }, [snapshot]);
  return <span className="copy-field-label">
    <label htmlFor={id} className={required ? 'req' : undefined}>{label}</label>
    <button type="button" className="copy-ai-icon" disabled={disabled} aria-label={'AI 优化 · ' + label} title={'AI 优化 · ' + label}
      aria-haspopup="dialog" onClick={() => setSession(snapshot)}>
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M6 1.5 7.4 6l4.6 1.5-4.6 1.6L6 13.5 4.4 9.1 0 7.5 4.4 6zM12.8 0l.8 2.3 2.4.8-2.4.8-.8 2.4-.8-2.4-2.3-.8 2.3-.8z"/></svg>AI
    </button>
    {extra}
    {session === snapshot && !disabled && createPortal(<CopySuggestion field={label} value={value} context={inputs} html={html} limit={limit}
      onClose={() => setSession(null)} onApply={text => { onApply(text); setSession(null); }}/>, document.body)}
  </span>;
}

function CopySuggestion({ field, value, context, html, limit, onClose, onApply }: {
  field: string; value: string; context: Record<string,string>; html: boolean; limit: number;
  onClose: () => void; onApply: (value: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [suggestion, setSuggestion] = useState('');
  const [error, setError] = useState('');
  const ctx = JSON.stringify(context);
  useEffect(() => {
    const panel = dialog.current!;
    panel.showModal();
    return () => panel.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    async function run() {
      setSuggestion(''); setError('');
      const { parts, apply } = prepare(value, html);
      if (!parts.some(p => p.trim()) && !Object.keys(JSON.parse(ctx)).length) {
        setError('请先填写原文或相关内容，再进行优化。'); return;
      }
      try {
        const data = await request<{parts: string[]}>('/api/ai/copy/rewrite', {
          method:'POST', headers:{Accept:'text/event-stream'}, signal:controller.signal,
          body:JSON.stringify({field, parts, context:JSON.parse(ctx), limit}),
        });
        if (!controller.signal.aborted) setSuggestion(apply(data.parts));
      } catch(e) { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'AI 优化失败，请重试'); }
    }
    const timeout = window.setTimeout(() => {controller.abort(); setError('AI 优化超时，请重试');}, 155000);
    const start = window.setTimeout(() => void run().finally(() => clearTimeout(timeout)), 0);
    return () => { clearTimeout(start); clearTimeout(timeout); controller.abort(); };
  }, [field, value, ctx, html, limit, attempt]);
  return <dialog ref={dialog} className="copy-suggestion" aria-modal="true" role="dialog" aria-label={'AI 优化 · ' + field}
    onKeyDown={e => e.stopPropagation()} onCancel={e => {e.preventDefault(); onClose();}}>
    <header><h3>AI 优化 · {field}</h3><button type="button" className="btn small" onClick={onClose} aria-label="关闭建议">×</button></header>
    {value && <details><summary>查看原文</summary><p>{html ? visibleCopy(value) : value}</p></details>}
    {suggestion ? <p className="copy-suggestion-text">{html ? visibleCopy(suggestion) : suggestion}</p>
      : error ? <p role="alert">{error}</p> : <p role="status">正在结合上下文优化…</p>}
    <footer><button type="button" className="btn" onClick={onClose}>取消</button>
      {(error || suggestion) && <button type="button" className="btn" onClick={() => { setSuggestion(''); setError(''); setAttempt(n => n + 1); }}>重新优化</button>}
      <button type="button" className="btn teal" disabled={!suggestion} onClick={() => onApply(suggestion)}>采用建议</button></footer>
  </dialog>;
}
