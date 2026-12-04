import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api';
import type { OptimizeRecord } from '../api';
import { ErrorBox, Loading } from '../components';

interface Ctx {
  product: { id: string; title: string; description: string; status: string; scope: string; tiktok_product_id: string | null };
  official: Record<string, unknown>;
}

function seoWords(official: Record<string, unknown>): string[] {
  try {
    const products = (official.seo_words as { products?: { seo_words?: { text: string }[] }[] } | undefined)?.products ?? [];
    return products.flatMap((p) => (p.seo_words ?? []).map((w) => w.text)).filter(Boolean);
  } catch {
    return [];
  }
}

export default function Optimize() {
  const { id = '' } = useParams<{ id: string }>();
  const [ctx, setCtx] = useState<Ctx | null>(null);
  const [records, setRecords] = useState<OptimizeRecord[]>([]);
  const [extra, setExtra] = useState('');
  const [recordId, setRecordId] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [usedWords, setUsedWords] = useState<string[]>([]);
  const [notes, setNotes] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [c, r] = await Promise.all([api.optimizeContext(id), api.optimizeRecords(id)]);
      setCtx(c);
      setRecords(r.items);
      setEditTitle(c.product.title);
      setEditDesc(c.product.description);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function generate() {
    setBusy(true);
    setError('');
    setMsg('');
    try {
      const r = await api.optimizeGenerate(id, extra || undefined);
      setRecordId(r.record_id);
      setEditTitle(r.after.title);
      setEditDesc(r.after.description);
      setUsedWords(r.used_words ?? []);
      setNotes(typeof r.notes === 'string' ? r.notes : '');
      setWarnings(r.warnings ?? []);
      // Refresh history only: reloading context here overwrote the newly
      // generated title/description with the old product text.
      const records = await api.optimizeRecords(id);
      setRecords(records.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成失败');
    } finally {
      setBusy(false);
    }
  }

  async function apply() {
    if (!recordId) return;
    if (!editTitle.trim() || editTitle.trim().length > 255) { setError('商品标题须为 1–255 个字符'); return; }
    if (!window.confirm('确认将右侧内容回写？站点商品会直接提交到 TikTok，草稿商品更新本地数据。')) return;
    setBusy(true);
    setError('');
    setMsg('');
    try {
      const r = await api.optimizeApply(recordId, editTitle, editDesc);
      setWarnings(r.warnings ?? []);
      setMsg('已回写');
      setRecordId('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '回写失败');
    } finally {
      setBusy(false);
    }
  }

  async function rollback(rid: string) {
    if (!window.confirm('确认回滚到优化前版本？站点商品会再次回写旧标题/描述到 TikTok。')) return;
    setBusy(true);
    setError('');
    try {
      await api.optimizeRollback(rid);
      setMsg('已回滚');
      setRecordId('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '回滚失败');
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <Loading />;
  if (!ctx) return <ErrorBox message={error || '商品不存在'} />;

  const words = seoWords(ctx.official);
  const officialErrors = (ctx.official.errors as Record<string, string> | undefined) ?? {};

  return (
    <div>
      <p><Link to={`/products/${id}`}>← 返回商品详情</Link></p>
      <h1 className="page-title">AI 优化</h1>
      <p className="page-desc">
        {ctx.product.scope === 'site' ? '站点商品：官方诊断/SEO/推荐 + AI 生成，确认后回写 TikTok。' : '草稿商品：仅 AI 生成，确认后更新本地草稿。'}所有回写均需人工确认，并留版本可回滚。
      </p>
      <ErrorBox message={error} />
      {msg && <div className="alert success">{msg}</div>}

      {ctx.product.scope === 'site' && (
        <div className="card">
          <h3>官方输入（Product Optimization）</h3>
          {words.length > 0 && (
            <div style={{ marginBottom: 10 }}>
              <span className="sub-text dark">SEO 推荐词：</span>{' '}
              {words.map((w) => (
                <span key={w} className="badge" style={{ marginRight: 6 }}>
                  {w}
                </span>
              ))}
            </div>
          )}
          {Object.entries(officialErrors).map(([k, v]) => (
            <div key={k} className="sub-text">
              {k}：{v}
            </div>
          ))}
          {!!ctx.official.suggestions && (
            <details>
              <summary>官方推荐标题/描述</summary>
              <pre className="payload" style={{ maxWidth: '100%' }}>{JSON.stringify(ctx.official.suggestions, null, 2)}</pre>
            </details>
          )}
          {!!ctx.official.diagnose && (
            <details>
              <summary>官方诊断结果</summary>
              <pre className="payload" style={{ maxWidth: '100%' }}>{JSON.stringify(ctx.official.diagnose, null, 2)}</pre>
            </details>
          )}
          {words.length === 0 && !ctx.official.suggestions && !ctx.official.diagnose && (
            <div className="sub-text">暂无官方数据（见上方说明）</div>
          )}
        </div>
      )}

      <div className="card">
        <h3>前后对比（右侧可编辑，确认后才回写）</h3>
        <div className="compare-grid">
          <div>
            <div className="form-row">
              <label>原标题</label>
              <textarea className="input" rows={3} readOnly value={ctx.product.title} />
            </div>
            <div className="form-row">
              <label>原描述</label>
              <textarea className="input" rows={12} readOnly value={ctx.product.description} />
            </div>
          </div>
          <div>
            <div className="form-row">
              <label>优化标题</label>
              <textarea className="input" rows={3} value={editTitle} onChange={(e) => setEditTitle(e.target.value)} />
              <div className="sub-text">{editTitle.length} / 255</div>
            </div>
            <div className="form-row">
              <label>优化描述（HTML）</label>
              <textarea className="input" rows={12} value={editDesc} onChange={(e) => setEditDesc(e.target.value)} />
            </div>
          </div>
        </div>
        {usedWords.length > 0 && (
          <div style={{ marginBottom: 8 }}>
            <span className="sub-text dark">AI 植入词：</span>{' '}
            {usedWords.map((w) => (
              <span key={w} className="badge green" style={{ marginRight: 6 }}>
                {w}
              </span>
            ))}
          </div>
        )}
        {notes && <div className="sub-text" style={{ marginBottom: 8 }}>AI 说明：{notes}</div>}
        {warnings.length > 0 && (
          <div className="alert warn">敏感词提示（请人工核对后再提交）：{warnings.join('、')}</div>
        )}
        <div className="form-row">
          <label>补充要求（可选，给 AI 的额外指令）</label>
          <input className="input" placeholder="如：突出圣诞季送礼场景" value={extra} onChange={(e) => setExtra(e.target.value)} />
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn" disabled={busy} onClick={() => void generate()}>
            {busy ? '处理中…' : recordId ? '重新生成' : '生成 AI 优化稿'}
          </button>
          <button className="btn primary" disabled={busy || !recordId} onClick={() => void apply()}>
            确认并回写
          </button>
        </div>
      </div>

      <div className="card">
        <h3>优化记录</h3>
        {records.length === 0 && <div className="empty">暂无记录</div>}
        {records.map((r) => (
          <div key={r.id} style={{ borderBottom: '1px solid #eef0f3', padding: '8px 0' }}>
            <span className="badge">{r.status}</span>{' '}
            <span className="sub-text">{new Date(r.created_at).toLocaleString('zh-CN', { hour12: false })}</span>{' '}
            <span>
              {r.before.title} → {r.after?.title ?? ''}
            </span>{' '}
            {r.status === 'applied' && (
              <button className="btn small" disabled={busy} onClick={() => void rollback(r.id)}>
                回滚
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
