import { RichTextEditor } from './RichTextEditor';
import { AiCopyLabel, ListingReview, prepare, visibleCopy } from './AiCopyLabel';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, request, formatDateTime } from './api';
import type { OptimizeRecord } from './api';
import { ErrorBox, Loading } from './components';
import { ProductPreviewLayout, useOptimizationPhonePreview } from './ProductPreviewLayout';
import { RichDescription } from './RichDescription';
import { useLatestRequest } from './hooks';

type Context = Awaited<ReturnType<typeof api.optimizeContext>>;
type Draft = { id: string; title: string; description: string; usedWords: string[]; notes: string };
const statusLabel: Record<string, string> = { draft: '待确认', confirmed: '待回写', applied: '已回写', rolled_back: '已回滚' };

export default function OptimizationWorkspace({ id, onApplied, onDirtyChange }: { id: string; onApplied?: () => void; onDirtyChange?: (dirty: boolean) => void }) {
  const [ctx, setCtx] = useState<Context | null>(null);
  const [records, setRecords] = useState<OptimizeRecord[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [extra, setExtra] = useState('');
  const [review,setReview]=useState(false);
  const [preview, setPreview] = useState(false);
  const [originalHtml, setOriginalHtml] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);
  const beginRequest = useLatestRequest();
  const load = useCallback(async () => {
    const current = beginRequest();
    setLoading(true); setError('');
    try {
      const [c, r] = await Promise.all([api.optimizeContext(id,true), api.optimizeRecords(id)]);
      if (current()) {
        setCtx(c);setRecords(r.items);
        setDraft({id:'',title:c.product.title,description:c.product.description,usedWords:[],notes:''});
        if(c.product.scope==='site')void api.optimizeContext(id).then(full=>{if(current())setCtx(old=>old?{...old,official:full.official}:old);}).catch(()=>{});
      }
    } catch (e) { if (current()) setError(e instanceof Error ? e.message : '加载失败'); }
    finally { if (current()) setLoading(false); }
  }, [id, beginRequest]);
  useEffect(() => { setCtx(null); setDraft(null); setDirty(false); setWarnings([]); setMessage(''); setReview(false); void load(); }, [load]);
  useEffect(() => { onDirtyChange?.(dirty || !!pending); }, [dirty, pending, onDirtyChange]);
  useEffect(() => {
    if (!dirty && !pending) return;
    const guard = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', guard);
    const guardLink = (e: MouseEvent) => {
      if ((e.target as Element).closest('a[href]') && !window.confirm(pending ? '操作仍在处理中，确认离开？' : '编辑尚未保存，确认离开？')) { e.preventDefault(); e.stopPropagation(); }
    };
    document.addEventListener('click', guardLink, true);
    return () => { window.removeEventListener('beforeunload', guard); document.removeEventListener('click', guardLink, true); };
  }, [dirty, pending]);
  const canReplace = () => !dirty || window.confirm('当前修改尚未保存，确认替换编辑内容？');
  async function refreshHistory() {
    try { setRecords((await api.optimizeRecords(id)).items); }
    catch { setError('内容已保存，但记录刷新失败。请稍后重试刷新记录。'); }
  }
  async function generate(system:string,inputs:Record<string,string>,signal:AbortSignal) {
    setPending('generate'); setError(''); setMessage('');
    try {
      const r = await api.optimizeGenerate(id,{confirmed:true,system_prompt:system,reference_inputs:inputs,template_html:draft?.description},signal);
      setDraft({ id: r.record_id, ...r.after, usedWords: r.used_words ?? [], notes: typeof r.notes === 'string' ? r.notes : '' });
      setDirty(false); setPreview(false); setWarnings(r.warnings ?? []);
      setMessage('优化稿已生成并保存，请核对标题和描述后再回写。');
      await refreshHistory();
    } finally { setPending(''); }
  }
  function resume(r: OptimizeRecord) {
    if (!r.after || !canReplace()) return;
    setDraft({ id: r.id, ...r.after, usedWords: r.after.used_words ?? [], notes: r.after.notes ?? '' });
    setWarnings([]); setDirty(false); setPreview(false); setError(''); setMessage('已载入历史草稿。');
  }
  function edit(key: 'title' | 'description', value: string) { if (draft) { setDraft({ ...draft, [key]: value }); setDirty(true); setMessage(''); } }
  async function save(apply: boolean) {
    if (!draft) return;
    const title = draft.title.trim();
    if (!title || Array.from(title).length > 255) { setError('商品标题须为 1–255 个字符'); return; }
    if (apply && !window.confirm(ctx?.product.scope === 'site' ? '确认将所见标题和描述回写到 TikTok？' : '确认更新本地商品的标题和描述？')) return;
    setPending(apply ? 'apply' : 'save'); setError(''); setMessage('');
    try {
      let recordId=draft.id;
      if(!recordId){const saved=await request<{id:string}>('/api/products/'+id+'/optimize/records',{method:'POST',body:JSON.stringify({title,description:draft.description,original_title:ctx?.product.title,original_description:ctx?.product.description})});recordId=saved.id;setDraft({...draft,id:recordId});setDirty(false);}
      if (apply) {
        const r = await api.optimizeApply(recordId, title, draft.description);
        setWarnings(r.warnings ?? []); setDraft({...draft,id:'',title}); setDirty(false);
        setCtx(c => c ? { ...c, product: { ...c.product, title, description: draft.description } } : c);
        setMessage('已回写，当前商品内容已更新。'); onApplied?.();
      } else {
        if(draft.id)await api.optimizeSaveDraft(recordId, title, draft.description); setDirty(false); setMessage('草稿已保存，可随时继续编辑。');
      }
      await refreshHistory();
    } catch (e) { setError(e instanceof Error ? e.message : '保存失败，编辑内容已保留'); }
    finally { setPending(''); }
  }
  async function rollback(r: OptimizeRecord) {
    if (!canReplace() || !window.confirm('确认恢复该记录优化前的标题和描述？站点商品会同步回写 TikTok。')) return;
    setPending(r.id); setError(''); setMessage('');
    try {
      await api.optimizeRollback(r.id); setDraft({id:'',...r.before,usedWords:[],notes:''}); setDirty(false); setWarnings([]);
      setCtx(c => c ? { ...c, product: { ...c.product, ...r.before } } : c);
      setMessage('已回滚到优化前版本。'); onApplied?.(); await refreshHistory();
    } catch (e) { setError(e instanceof Error ? e.message : '回滚失败'); }
    finally { setPending(''); }
  }
  const phone = useOptimizationPhonePreview(id, draft?.title ?? ctx?.product.title, draft?.description ?? ctx?.product.description);
  if (loading && !ctx) return <div className="optimization-workspace">
    <ProductPreviewLayout key={id} preview={phone} version="当前商品"><Loading /></ProductPreviewLayout>
  </div>;
  if (!ctx) return <><ErrorBox message={error || '未找到商品'} /><button className="btn" onClick={() => void load()}>重新加载</button></>;
  const copyContext = {商品:ctx.product.title,原商品描述:visibleCopy(ctx.product.description || ''),优化标题:draft?.title,优化描述:visibleCopy(draft?.description || ''),补充要求:extra};
  const site = ctx.product.scope === 'site';
  const seo = ctx.official.seo_words as { products?: { seo_words?: { text: string }[] }[] } | undefined;
  const words = [...new Set((seo?.products ?? []).flatMap(p => (p.seo_words ?? []).map(w => w.text)).filter(Boolean))];
  const officialErrors = Object.entries((ctx.official.errors ?? {}) as Record<string, string>);
  const draftCount = records.filter(r => ['draft', 'confirmed'].includes(r.status)).length;
  const recentDraft=records.find(r=>r.after && ['draft','confirmed'].includes(r.status) && r.before.title===ctx.product.title && r.before.description===ctx.product.description);
  const busy = !!pending;
  return <div className="optimization-workspace">
    <div className="workspace-eyebrow">商品管理 / {site ? 'TikTok 站点商品' : '本地商品'}</div>
    <h1 className="page-title">商品 AI 优化</h1><p className="optimization-product-title" title={ctx.product.title}>{ctx.product.title}</p>
    <ErrorBox message={error} />{message && <div className="alert success" role="status">{message}</div>}
    <ProductPreviewLayout key={id} version={draft?.id || dirty ? '优化稿' : '当前商品'} preview={phone}>
    <section className="card optimization-brief">
      <div className="workspace-section-heading"><h2>商品文案</h2><div className="workspace-actions">{recentDraft && draft?.id!==recentDraft.id && <button className="btn small" disabled={busy} onClick={()=>resume(recentDraft)}>继续上次草稿</button>}<Link className="btn small" to={'/products/' + id + '/edit'}>编辑图片与属性</Link><button className="btn primary" disabled={busy} onClick={()=>{if(canReplace())setReview(true);}}>{pending === 'generate' ? 'AI 生成中…' : draft?.id ? '重新生成优化稿' : '生成 AI 优化稿'}</button></div></div>
      <details className="optimization-settings"><summary>优化要求与平台建议</summary>
      <AiCopyLabel id={'extra-' + id} label="补充要求" scope={id} value={extra} onApply={setExtra} context={copyContext} disabled={busy}/>
      <textarea id={'extra-' + id} className="input" rows={2} value={extra} disabled={busy} onChange={e => setExtra(e.target.value)} placeholder="例如：突出送礼场景，保留尺寸和材质，使用商品销售地区的语言。" />
      <div className="workspace-section-heading"><span className="muted">{words.length ? '官方 SEO 推荐词：' : site ? '结合可用的平台建议生成文案' : '根据现有商品资料生成文案'}{words.map(w => <span key={w} className="sc-chip">{w}</span>)}</span></div>
      {site && <details className="official-inputs"><summary>官方诊断与建议{officialErrors.length ? ' · 部分数据暂不可用' : ''}</summary>
        {officialErrors.map(([key, value]) => <p key={key} className="muted">{({ diagnose: '商品诊断', seo_words: 'SEO 关键词', suggestions: '优化建议' } as Record<string, string>)[key] || '平台数据'}：{value}</p>)}
        {['suggestions', 'diagnose'].filter(key => !!ctx.official[key]).map(key => <details key={key}><summary>{key === 'diagnose' ? '诊断结果' : '优化建议'}</summary><pre className="payload">{JSON.stringify(ctx.official[key], null, 2)}</pre></details>)}
      </details>}
      </details>
    </section>
    <div className="optimization-editor">
      <section className="card optimization-draft">
        <div className="workspace-section-heading"><h2>编辑商品文案</h2><span className="badge">{dirty ? '修改未保存' : draft?.id ? '草稿已保存' : '当前商品'}</span></div>
        {!draft ? <div className="optimization-empty"><strong>准备好再回写</strong><p>生成新稿，或从下方 {draftCount} 条待确认记录中继续编辑。</p><p className="muted">标题和描述会在这里完整展示，生成不会修改商品。</p></div> : <>
          <div className="form-row"><AiCopyLabel id={'title-' + id} label="优化标题" scope={id} value={draft.title} onApply={v => edit('title', v)} context={copyContext} disabled={busy} limit={255}/><textarea id={'title-' + id} className="input" rows={2} value={draft.title} disabled={busy} onChange={e => edit('title', e.target.value)} /><span className={'char-count' + (Array.from(draft.title).length > 255 ? ' opt-warn' : '')}>{Array.from(draft.title).length} / 255</span></div>
          <div className="workspace-section-heading"><AiCopyLabel id={'description-' + id} label="商品描述" scope={id} value={draft.description} onApply={v => edit('description', v)} context={copyContext} disabled={busy} html/><button className="btn small" onClick={() => setPreview(!preview)}>{preview ? '可视化编辑' : '编辑 HTML 源码'}</button></div>
          {!preview ? <RichTextEditor id={'description-'+id} label="编辑商品描述" value={draft.description} onChange={v=>edit('description',v)} disabled={busy}/> : <textarea id={'description-' + id} className="input optimization-description-input" rows={14} value={draft.description} disabled={busy} onChange={e => edit('description', e.target.value)} />}
          {!!draft.usedWords.length && <p>{draft.usedWords.map(w => <span className="sc-chip" key={w}>{w}</span>)}</p>}
          {draft.notes && <p className="muted">{draft.notes}</p>}
        </>}
      </section>
    </div>
    {!!warnings.length && <div className="alert warn">请核对文案中的敏感词：{warnings.join('、')}</div>}
    <div className="optimization-actions"><span>{dirty ? '有未保存的编辑' : draft?.id ? '草稿已保存' : '可直接编辑，也可生成 AI 优化稿'}</span><div className="workspace-actions"><button className="btn" disabled={busy || !draft || !dirty} onClick={() => void save(false)}>{pending === 'save' ? '保存中…' : '保存草稿'}</button><button className="btn primary" disabled={busy || (!draft?.id && !dirty)} onClick={() => void save(true)}>{pending === 'apply' ? '回写中…' : site ? '确认并回写 TikTok' : '确认更新本地商品'}</button></div></div>
    <details className="card optimization-original"><summary>对照商品原文</summary>        <h3>商品标题</h3><p className="optimization-title-copy">{ctx.product.title}</p>
        <div className="workspace-section-heading"><h3>商品描述</h3><button className="btn small" onClick={() => setOriginalHtml(!originalHtml)}>{originalHtml ? '预览描述' : '查看 HTML'}</button></div>
        {originalHtml ? <pre className="optimization-source">{ctx.product.description || '暂无描述'}</pre> : <RichDescription html={ctx.product.description} title="当前商品描述" />}
</details>
    <section className="card optimization-history">
      <div className="workspace-section-heading"><h2>优化记录 <span className="muted">{records.length}</span></h2><button className="btn small" disabled={busy} onClick={() => void refreshHistory()}>刷新记录</button></div>
      {!records.length && <div className="empty">暂无优化记录</div>}
      {records.map(r => <article key={r.id} className="optimization-record"><div><span className="badge">{statusLabel[r.status] || r.status}</span> <span className="sub-text">{formatDateTime(r.created_at)}</span><p>{r.after?.title || r.before.title}</p><details><summary>查看版本对比</summary><div className="compare-grid"><div><h3>优化前</h3><p>{r.before.title}</p><RichDescription html={r.before.description} title="历史优化前描述" /></div><div><h3>优化后</h3><p>{r.after?.title}</p><RichDescription html={r.after?.description || ''} title="历史优化后描述" /></div></div></details></div><div className="workspace-actions">{['draft', 'confirmed'].includes(r.status) && r.after && <button className="btn" disabled={busy} onClick={() => resume(r)}>继续编辑</button>}{r.status === 'applied' && <button className="btn" disabled={busy} onClick={() => void rollback(r)}>回滚此版本</button>}</div></article>)}
    </section>
    </ProductPreviewLayout>
    {review && <ListingReview value={ctx.product.title+'\n'+visibleCopy(ctx.product.description)} onClose={()=>{if(!pending)setReview(false);}} onGenerate={generate}
      context={Object.fromEntries(Object.entries({
        商品标题:ctx.product.title,商品描述:draft&&draft.description!==ctx.product.description?JSON.stringify({parts:prepare(draft.description,true).parts}):ctx.product.model_description ?? visibleCopy(ctx.product.description),
        ...Object.fromEntries(Object.entries(ctx.official).filter(([k,v])=>k!=='errors' && v!=null).map(([k,v])=>[({seo_words:'官方 SEO 推荐词',suggestions:'官方商品建议',diagnose:'官方商品诊断'} as Record<string,string>)[k] || k,JSON.stringify(v)])),
        当前草稿标题:draft?.title,当前草稿描述:draft?.id?visibleCopy(draft.description):'',补充要求:extra,
      }).filter(([,v])=>v?.trim()).map(([k,v])=>[k,Array.from(v!).slice(0,24000).join('')]))}/>}
  </div>;
}
