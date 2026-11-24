import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, imgSrc } from '../api';
import type { OptimizerProduct, OptimizerResult, Shop } from '../api';
import { ErrorBox, Loading, Pagination } from '../components';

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

export default function Optimizer() {
  const [shops, setShops] = useState<Shop[]>([]);
  const [shopId, setShopId] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<OptimizerResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toggling, setToggling] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.optimizerProducts({
        shop_id: shopId || undefined,
        q: q || undefined,
        page,
        page_size: PAGE_SIZE,
      });
      setData(r);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [shopId, q, page]);

  useEffect(() => {
    (async () => {
      try {
        const s = await api.shops();
        setShops(s);
      } catch {
        /* shop filter is optional */
      }
    })();
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggleAi(p: OptimizerProduct) {
    setToggling(p.id);
    try {
      if (p.ai_enabled) {
        await api.oppFavoriteRemove('ai_enabled', p.id);
      } else {
        await api.oppFavoriteAdd({
          kind: 'ai_enabled',
          item_key: p.id,
          payload: { title: p.title },
        });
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
          <div>
            <div className="muted opt-stat-note">
              官方页的 GMV 增长率 / 搜索曝光 / 转化率提升来自平台归因数据，ERP
              暂无对应接口；单品的官方诊断、SEO 词与优化建议在「优化」页内实时获取。
            </div>
          </div>
        </div>
      </div>

      <div className="card ai-banner">
        ✦ 试试 AI 优化功能 — 提升商品曝光度和转化率。点任意商品的「优化」，结合官方
        SEO 词、优化建议与诊断结果生成新标题/描述，对比确认后回写平台。
      </div>

      <div className="toolbar">
        <input
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
          placeholder="商品名称或 ID"
          style={{ width: 240 }}
        />
        <select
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
        <button className="btn" onClick={() => void load()}>
          ⟳ 刷新
        </button>
      </div>

      <p className="muted" style={{ marginTop: 0 }}>
        「发品质量 / 待改进部分」为 ERP 本地规则评估（图片少于 3 张 → 图片；标题少于
        40 字 → 商品名称；描述少于 100 字 → 描述），与官方诊断口径可能不同。
      </p>

      {loading && !data ? (
        <Loading />
      ) : (
        <>
          <table className="table">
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
                        <img className="thumb" src={imgSrc(p.main_image_url)} alt="" />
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
                      disabled={toggling === p.id}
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
                    <Link className="btn teal" to={`/products/${p.id}/optimize`}>
                      优化
                    </Link>
                  </td>
                </tr>
              ))}
              {(data?.items ?? []).length === 0 && (
                <tr>
                  <td colSpan={8} className="muted" style={{ textAlign: 'center' }}>
                    暂无站点商品（先在商品管理同步产品）
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <Pagination
            page={page}
            pageSize={PAGE_SIZE}
            total={data?.total ?? 0}
            onChange={setPage}
          />
        </>
      )}
    </div>
  );
}
