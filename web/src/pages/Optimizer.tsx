import OptimizationWorkspace from '../OptimizationWorkspace';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, imgSrc } from '../api';
import type {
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

function OptimizeDrawer({ product, onClose, onApplied }: { product: OptimizerProduct; onClose: () => void; onApplied: () => void }) {
  const [dirty, setDirty] = useState(false);
  const close = () => { if (!dirty || window.confirm('操作正在进行或编辑尚未保存，确认关闭？')) onClose(); };
  const ref = useDialog(true, close);
  return <><div className="sc-drawer-mask" onClick={close} /><div ref={ref} aria-label="商品优化" className="sc-drawer optimization-drawer"><div className="sc-drawer-head"><span>商品优化工作台</span><button className="btn" onClick={close} aria-label="关闭商品优化">关闭</button></div><div className="sc-drawer-body"><OptimizationWorkspace id={product.id} onApplied={onApplied} onDirtyChange={setDirty} /></div></div></>;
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
      <p className="page-desc">检查商品资料，生成优化稿，审阅后回写并保留版本记录。</p>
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
              暂无对应接口；单品官方诊断、SEO 词与优化建议可在优化工作台查看。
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
