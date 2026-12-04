import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, formatDateTime, imgSrc } from '../api';
import type {
  OptimizeRecord,
  OptimizerProduct,
  OptimizerResult,
  Shop,
} from '../api';
import { ErrorBox, Loading, Pagination, SafeImg } from '../components';
import { useDebouncedValue, useDialog, useLatestRequest } from '../hooks';

const PAGE_SIZE = 50;

function QualityBar({ quality }: { quality: string }) {
  const level = quality === '优质' ? 3 : quality === '一般' ? 2 : 1;
  return (
    <span className="opt-quality">
      <span className="opt-q-label">{quality}</span>
      <span className="opt-segbar">
        {[1, 2, 3].map((i) => (
          <span
            key={i}
            className={`opt-seg${i <= level ? ` on lv${level}` : ''}`}
          />
        ))}
      </span>
    </span>
  );
}

function QualityProgress({ quality }: { quality: string }) {
  const steps = ['低质', '一般', '优质'];
  const idx = steps.indexOf(quality);
  return (
    <div className="opt-progress">
      {steps.map((s, i) => (
        <span key={s} className={`opt-step${i <= idx ? ' on' : ''}${i === idx ? ' cur' : ''}`}>
          {s}
        </span>
      ))}
    </div>
  );
}

interface GenState {
  recordId: string;
  title: string;
  description: string;
  usedWords: string[];
  warnings: string[];
  notes: string;
}

function OptimizeDrawer({
  product,
  onClose,
  onApplied,
}: {
  product: OptimizerProduct;
  onClose: () => void;
  onApplied: () => void;
}) {
  const [tab, setTab] = useState<'fix' | 'view'>('fix');
  const [gen, setGen] = useState<GenState | null>(null);
  const [generating, setGenerating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [records, setRecords] = useState<OptimizeRecord[] | null>(null);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const drawerRef = useDialog(true, () => { if (!submitting) onClose(); });
  const p = product;
  const hasTextIssues = p.issues.includes('商品名称') || p.issues.includes('描述');
  const images = p.images.length > 0 ? p.images : p.main_image_url ? [p.main_image_url] : [];

  const loadRecords = useCallback(async () => {
    try {
      const r = await api.optimizeRecords(p.id);
      setRecords(r.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载优化记录失败');
      setRecords((previous) => previous ?? []);
    }
  }, [p.id]);

  useEffect(() => {
    if (tab === 'view' && records === null) void loadRecords();
  }, [tab, records, loadRecords]);

  async function generate() {
    setGenerating(true);
    setError('');
    setDone('');
    try {
      const r = await api.optimizeGenerate(p.id);
      setGen({
        recordId: r.record_id,
        title: r.after.title,
        description: r.after.description,
        usedWords: r.used_words,
        warnings: r.warnings,
        notes: r.notes,
      });
      setRecords(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成失败');
    } finally {
      setGenerating(false);
    }
  }

  async function submit() {
    if (!gen) return;
    if (!gen.title.trim() || gen.title.trim().length > 255) { setError('商品标题须为 1–255 个字符'); return; }
    if (!window.confirm('确认把优化后的标题/描述回写到 TikTok 商品？')) return;
    setSubmitting(true);
    setError('');
    try {
      await api.optimizeApply(gen.recordId, gen.title, gen.description);
      setDone('已提交回写。可在「查看」页签看优化记录。');
      setGen(null);
      onApplied();
      void loadRecords();
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交失败');
    } finally {
      setSubmitting(false);
    }
  }

  async function rollback(r: OptimizeRecord) {
    if (submitting || generating) return;
    if (!window.confirm('回滚这条优化记录？将恢复优化前的标题/描述。')) return;
    setSubmitting(true);
    setError('');
    try {
      await api.optimizeRollback(r.id);
      setGen(null);
      setDone('已回滚到优化前版本。');
      onApplied();
      await loadRecords();
    } catch (err) {
      setError(err instanceof Error ? err.message : '回滚失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <div className="sc-drawer-mask" onClick={onClose} />
      <div ref={drawerRef} aria-label="商品优化" className="sc-drawer" style={{ width: 560 }}>
        <div className="sc-drawer-head">
          <div className="cell-flex" style={{ minWidth: 0 }}>
            {images[0] ? (
              <SafeImg className="thumb" src={imgSrc(images[0])} alt="" />
            ) : (
              <div className="thumb" />
            )}
            <div style={{ minWidth: 0 }}>
              <div className="truncate-line" style={{ maxWidth: 380 }} title={p.title}>
                {p.title}
              </div>
              <div className="sub-text">
                ID:{p.tiktok_product_id ?? '--'} · 商品信息质量：{p.quality}
              </div>
            </div>
          </div>
          <button className="btn" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="tabs sc-tabs" style={{ padding: '0 18px', marginBottom: 0 }}>
          <button className={tab === 'fix' ? 'active' : ''} onClick={() => setTab('fix')}>
            优化 {p.issues.length > 0 ? p.issues.length : ''}
          </button>
          <button className={tab === 'view' ? 'active' : ''} onClick={() => setTab('view')}>
            查看
          </button>
        </div>
        <div className="sc-drawer-body">
          <ErrorBox message={error} />
          {done && <div className="alert success">{done}</div>}
          {tab === 'fix' && (
            <>
              <QualityProgress quality={p.quality} />
              {p.issues.length === 0 && (
                <div className="empty">暂无待改进部分，该商品发品质量已是优质。</div>
              )}
              {p.issues.includes('图片') && (
                <div className="opt-sec">
                  <div className="opt-sec-title">
                    图片 <span className="opt-warn">⚠ 图片少于 3 张或未突出商品主要优点</span>
                  </div>
                  <div className="img-strip">
                    {images.map((u, i) => (
                      <span className="img-cell" key={i}>
                        <SafeImg src={imgSrc(u)} alt="" />
                        {i === 0 && <span className="main-tag">主图</span>}
                      </span>
                    ))}
                    {images.length === 0 && <span className="muted">暂无图片</span>}
                  </div>
                  <div className="field-hint">
                    当前 {p.image_count} 张。补图与图片 AI 优化在完整模式中处理（AI 图片为后续阶段）。
                  </div>
                </div>
              )}
              {hasTextIssues && (
                <>
                  {p.issues.includes('商品名称') && (
                    <div className="opt-sec">
                      <div className="opt-sec-title">
                        商品名称 <span className="opt-warn">⚠ 标题过短，未覆盖搜索关键词</span>
                      </div>
                      <div className="opt-cur">{p.title}</div>
                      {gen && (
                        <>
                          <input
                            className="input"
                            style={{ width: '100%', marginTop: 8 }}
                            value={gen.title}
                            onChange={(e) => setGen({ ...gen, title: e.target.value })}
                          />
                          <div className="char-count">{gen.title.length}/255</div>
                        </>
                      )}
                    </div>
                  )}
                  {p.issues.includes('描述') && (
                    <div className="opt-sec">
                      <div className="opt-sec-title">
                        描述 <span className="opt-warn">⚠ 描述过短，缺少卖点与场景信息</span>
                      </div>
                      <div className="opt-cur">{p.description || '（无描述）'}</div>
                      {gen && (
                        <textarea
                          className="input"
                          style={{ width: '100%', marginTop: 8 }}
                          rows={6}
                          value={gen.description}
                          onChange={(e) => setGen({ ...gen, description: e.target.value })}
                        />
                      )}
                    </div>
                  )}
                  {!gen ? (
                    <button className="btn teal" onClick={() => void generate()} disabled={generating}>
                      {generating ? 'AI 生成中…' : '✦ AI 生成优化（结合官方 SEO 词/建议/诊断）'}
                    </button>
                  ) : (
                    <div className="opt-gen-meta">
                      {gen.usedWords.length > 0 && (
                        <div>
                          <span className="muted">采用关键词：</span>
                          {gen.usedWords.map((w) => (
                            <span className="sc-chip" key={w} style={{ marginRight: 6 }}>
                              {w}
                            </span>
                          ))}
                        </div>
                      )}
                      {gen.notes && <div className="muted">{gen.notes}</div>}
                      {gen.warnings.map((w) => (
                        <div key={w} className="opt-warn">
                          ⚠ {w}
                        </div>
                      ))}
                      <button className="link-btn teal" onClick={() => void generate()} disabled={generating}>
                        {generating ? '重新生成中…' : '重新生成'}
                      </button>
                    </div>
                  )}
                </>
              )}
              <div style={{ marginTop: 14 }}>
                <Link className="link-btn teal" to={`/products/${p.id}/optimize`}>
                  打开完整模式（官方输入明细 / 前后对比 / 记录管理）→
                </Link>
              </div>
            </>
          )}
          {tab === 'view' && (
            <>
              <div className="opt-stats-grid" style={{ gridTemplateColumns: '1fr 1fr', marginBottom: 12 }}>
                <div>
                  <div className="opt-stat-num">{p.orders_count}</div>
                  <div className="muted">订单数（本地同步）</div>
                </div>
                <div>
                  <div className="opt-stat-num">{p.sold_count}</div>
                  <div className="muted">已售件数（本地同步）</div>
                </div>
              </div>
              <div className="field-hint">
                官方「查看」的表现图来自平台归因数据，无开放接口；此处为 ERP 的优化记录。
              </div>
              {records === null ? (
                <Loading />
              ) : records.length === 0 ? (
                <div className="empty">暂无优化记录</div>
              ) : (
                <table className="table">
                  <thead>
                    <tr>
                      <th>日期</th>
                      <th>状态</th>
                      <th>优化前</th>
                      <th>优化后</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {records.map((r) => (
                      <tr key={r.id}>
                        <td>{formatDateTime(r.created_at)}</td>
                        <td>
                          {r.status === 'applied' ? '已回写' : r.status === 'draft' ? '待确认' : r.status}
                        </td>
                        <td>
                          <div className="truncate-line" style={{ maxWidth: 130 }} title={r.before.title}>
                            {r.before.title}
                          </div>
                        </td>
                        <td>
                          <div className="truncate-line" style={{ maxWidth: 130 }} title={r.after?.title ?? ''}>
                            {r.after?.title ?? '—'}
                          </div>
                        </td>
                        <td>
                          {r.status === 'applied' && (
                            <button className="btn small" onClick={() => void rollback(r)}>
                              回滚
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          )}
        </div>
        <div className="sc-drawer-foot" style={{ justifyContent: 'space-between' }}>
          <span className="muted">请在提交更改后离开本页面。</span>
          <span>
            <button className="btn" onClick={onClose} style={{ marginRight: 8 }}>
              关闭
            </button>
            <button
              className="btn teal"
              disabled={!gen || submitting || tab !== 'fix'}
              onClick={() => void submit()}
            >
              {submitting ? '提交中…' : '提交'}
            </button>
          </span>
        </div>
      </div>
    </>
  );
}

export default function Optimizer() {
  const [shops, setShops] = useState<Shop[]>([]);
  const [shopId, setShopId] = useState('');
  const [q, setQ] = useState('');
  const [quality, setQuality] = useState('');
  const [issue, setIssue] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<OptimizerResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toggling, setToggling] = useState('');
  const [drawer, setDrawer] = useState<OptimizerProduct | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [aiDefault, setAiDefault] = useState(false);
  const [aiModels, setAiModels] = useState<{ text: string; image: string; video: string } | null>(null);
  const settingsRef = useDialog(showSettings, () => setShowSettings(false));
  const beginRequest = useLatestRequest();
  const query = useDebouncedValue(q.trim());

  const load = useCallback(async () => {
    const isCurrent = beginRequest();
    setLoading(true);
    try {
      const r = await api.optimizerProducts({
        shop_id: shopId || undefined,
        q: query || undefined,
        page,
        page_size: PAGE_SIZE,
        quality: quality || undefined,
        issue: issue || undefined,
      });
      if (!isCurrent()) return;
      setData(r);
      setError('');
    } catch (err) {
      if (isCurrent()) setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [shopId, query, page, quality, issue, beginRequest]);

  useEffect(() => {
    (async () => {
      try {
        const s = await api.shops();
        setShops(s);
      } catch {
        /* shop filter is optional */
      }
      try {
        const favs = await api.oppFavorites('ai_enabled');
        setAiDefault(favs.items.some((f) => f.item_key === '__default__'));
      } catch {
        /* auxiliary */
      }
      try {
        const s = await api.aiSettings();
        setAiModels({
          text: s.text_model ?? '',
          image: s.image_model ?? '',
          video: s.video_model ?? '',
        });
      } catch {
        /* auxiliary */
      }
    })();
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggleAi(p: OptimizerProduct) {
    setToggling(p.id);
    try {
      await api.oppFavoriteAdd({
        kind: 'ai_enabled',
        item_key: p.id,
        payload: { title: p.title, enabled: !p.ai_enabled },
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setToggling('');
    }
  }

  async function toggleDefault() {
    if (toggling) return;
    setToggling('__default__');
    setError('');
    try {
      if (aiDefault) {
        await api.oppFavoriteRemove('ai_enabled', '__default__');
        setAiDefault(false);
      } else {
        await api.oppFavoriteAdd({
          kind: 'ai_enabled',
          item_key: '__default__',
          payload: { enabled: true },
        });
        setAiDefault(true);
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setToggling('');
    }
  }

  const stats = data?.stats;

  return (
    <div>
      <h1 className="page-title">商品优化工具</h1>
      <p className="page-desc">更新发品可以解决问题并实现你的目标。</p>
      <ErrorBox message={error} />

      <div className="card opt-stats">
        <div className="opt-stats-head">
          优化效果 <span className="muted">（ERP 本地统计，来自优化记录）</span>
        </div>
        <div className="opt-stats-grid">
          <div>
            <div className="opt-stat-num">{stats ? stats.optimized_products : '—'}</div>
            <div className="muted">已优化商品</div>
          </div>
          <div>
            <div className="opt-stat-num">{stats ? stats.total_records : '—'}</div>
            <div className="muted">优化记录总数</div>
          </div>
          <div>
            <div className="opt-stat-num">{stats ? stats.draft_records : '—'}</div>
            <div className="muted">待确认草稿</div>
          </div>
          <div className="opt-stat-note-wrap">
            <div className="muted opt-stat-note">
              官方页的 GMV 增长率 / 搜索曝光 / 转化率提升来自平台归因数据，ERP
              暂无对应接口；单品的官方诊断、SEO 词与优化建议在优化抽屉与完整模式内实时获取。
            </div>
          </div>
        </div>
      </div>

      <div className="card ai-banner">
        ✦ 试试全新的 AI 优化功能 — 提升商品曝光度和转化率。点任意商品的「优化」，在抽屉里按
        待改进部分逐项修复：AI 结合官方 SEO
        词、优化建议与诊断结果生成新标题/描述，确认后回写平台。
      </div>

      <div className="toolbar">
        <input className="input"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
          placeholder="商品名称或 ID"
          style={{ width: 220 }}
        />
        <select className="input"
          value={shopId}
          onChange={(e) => {
            setShopId(e.target.value);
            setPage(1);
          }}
        >
          <option value="">全部店铺</option>
          {shops.map((s) => (
            <option key={s.id} value={s.id}>
              {s.shop_name}
            </option>
          ))}
        </select>
        <select className="input"
          value={quality}
          onChange={(e) => {
            setQuality(e.target.value);
            setPage(1);
          }}
        >
          <option value="">发品质量（全部）</option>
          <option value="优质">优质</option>
          <option value="一般">一般</option>
          <option value="低质">低质</option>
        </select>
        <select className="input"
          value={issue}
          onChange={(e) => {
            setIssue(e.target.value);
            setPage(1);
          }}
        >
          <option value="">待改进部分（全部）</option>
          <option value="图片">图片</option>
          <option value="商品名称">商品名称</option>
          <option value="描述">描述</option>
        </select>
        <button className="btn" onClick={() => void load()}>
          ⟳ 刷新
        </button>
        <span className="spacer" />
        <button className="btn" onClick={() => setShowSettings(true)}>
          AI 优化工具设置
        </button>
      </div>

      <p className="muted" style={{ marginTop: 0 }}>
        「发品质量 / 待改进部分」为 ERP 本地规则评估（图片少于 3 张 → 图片；标题少于
        40 字 → 商品名称；描述少于 100 字 → 描述），与官方诊断口径可能不同；官方诊断在抽屉生成时实时拉取。
      </p>

      {loading && !data ? (
        <Loading />
      ) : (
        <>
          <div className="tbl-wrap"><table className="table">
            <thead>
              <tr>
                <th>商品</th>
                <th>发品质量</th>
                <th>AI 优化工具</th>
                <th>待改进部分</th>
                <th>订单数</th>
                <th>已售件数</th>
                <th>最近优化</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {(data?.items ?? []).map((p) => (
                <tr key={p.id}>
                  <td>
                    <div className="cell-flex">
                      {p.main_image_url ? (
                        <SafeImg className="thumb" src={imgSrc(p.main_image_url)} alt="" />
                      ) : (
                        <div className="thumb" />
                      )}
                      <div className="title-cell">
                        <div className="truncate-line" title={p.title}>
                          {p.title}
                        </div>
                        <div className="sub-text">
                          ID:{p.tiktok_product_id ?? '--'}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <QualityBar quality={p.quality} />
                  </td>
                  <td>
                    <button
                      type="button"
                      className={`sc-toggle${p.ai_enabled ? ' on' : ''}`}
                      disabled={!!toggling}
                      onClick={() => void toggleAi(p)}
                      title={p.ai_enabled ? '已启用' : '未启用'}
                    >
                      <span className="sc-toggle-dot" />
                    </button>
                    <span className="muted" style={{ marginLeft: 6 }}>
                      {p.ai_enabled ? '已启用' : '未启用'}
                    </span>
                  </td>
                  <td>
                    {p.issues.length === 0 ? (
                      <span className="muted">—</span>
                    ) : (
                      p.issues.map((i) => <div key={i}>• {i}</div>)
                    )}
                  </td>
                  <td>{p.orders_count}</td>
                  <td>{p.sold_count}</td>
                  <td className="muted">
                    {p.last_opt_status
                      ? p.last_opt_status === 'applied'
                        ? '已回写'
                        : p.last_opt_status === 'draft'
                          ? '有待确认草稿'
                          : p.last_opt_status
                      : '—'}
                  </td>
                  <td>
                    <button className="btn teal" onClick={() => setDrawer(p)}>
                      优化
                    </button>
                  </td>
                </tr>
              ))}
              {(data?.items ?? []).length === 0 && (
                <tr>
                  <td colSpan={8} className="muted" style={{ textAlign: 'center' }}>
                    暂无符合条件的站点商品
                  </td>
                </tr>
              )}
            </tbody>
          </table></div>
          <Pagination
            page={page}
            pageSize={PAGE_SIZE}
            total={data?.total ?? 0}
            onChange={setPage}
          />
        </>
      )}

      {drawer && (
        <OptimizeDrawer
          product={drawer}
          onClose={() => setDrawer(null)}
          onApplied={() => void load()}
        />
      )}

      {showSettings && (
        <>
          <div className="sc-drawer-mask" onClick={() => setShowSettings(false)} />
          <div ref={settingsRef} aria-label="AI 优化工具设置" className="sc-drawer" style={{ width: 440 }}>
            <div className="sc-drawer-head">
              <span>AI 优化工具设置</span>
              <button className="btn" onClick={() => setShowSettings(false)}>
                ×
              </button>
            </div>
            <div className="sc-drawer-body">
              <ErrorBox message={error} />
              <div className="opt-sec">
                <div className="opt-sec-title">新商品默认启用 AI 优化</div>
                <button
                  type="button"
                  className={`sc-toggle${aiDefault ? ' on' : ''}`}
                  aria-label="新商品默认启用 AI 优化"
                  aria-pressed={aiDefault}
                  disabled={!!toggling}
                  onClick={() => void toggleDefault()}
                >
                  <span className="sc-toggle-dot" />
                </button>
                <span className="muted" style={{ marginLeft: 8 }}>
                  {aiDefault ? '已开启' : '已关闭'}
                </span>
                <div className="field-hint">
                  开启后，未单独设置过的商品在列表中显示为「已启用」；单品开关可单独覆盖。与官方不同，ERP
                  的 AI 优化始终是「生成 → 人工确认 → 回写」，不会自动改动线上商品。
                </div>
              </div>
              <div className="opt-sec">
                <div className="opt-sec-title">当前模型（AI 设置）</div>
                {aiModels ? (
                  <table className="table">
                    <tbody>
                      <tr>
                        <td className="muted" style={{ width: 90 }}>文案</td>
                        <td>{aiModels.text || '—'}</td>
                      </tr>
                      <tr>
                        <td className="muted">图片</td>
                        <td>{aiModels.image || '—'}</td>
                      </tr>
                      <tr>
                        <td className="muted">视频</td>
                        <td>{aiModels.video || '—'}</td>
                      </tr>
                    </tbody>
                  </table>
                ) : (
                  <div className="muted">未能读取 AI 设置</div>
                )}
                <div style={{ marginTop: 10 }}>
                  <Link className="link-btn teal" to="/ai-settings">
                    去 AI 设置（网关地址 / Key / 模型）→
                  </Link>
                </div>
              </div>
            </div>
            <div className="sc-drawer-foot">
              <button className="btn" onClick={() => setShowSettings(false)}>
                关闭
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
