import { useCallback, useEffect, useState } from 'react';
import { api, formatTime } from '../api';
import type { OrderDetail as OrderDetailType, OrderListItem, Shop } from '../api';
import { ErrorBox, Loading, Pagination, StatusBadge } from '../components';

const PAGE_SIZE = 20;

export default function Orders() {
  const [items, setItems] = useState<OrderListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [shopId, setShopId] = useState('');
  const [shops, setShops] = useState<Shop[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const [detail, setDetail] = useState<OrderDetailType | null>(null);
  const [detailError, setDetailError] = useState('');
  const [detailLoading, setDetailLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.orders({
        shop_id: shopId || undefined,
        status: status || undefined,
        q: q || undefined,
        page,
        page_size: PAGE_SIZE,
      });
      setItems(res.items);
      setTotal(res.total);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [shopId, status, q, page]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    api
      .shops()
      .then(setShops)
      .catch(() => setShops([]));
  }, []);

  async function openDetail(id: string) {
    setDetail(null);
    setDetailError('');
    setDetailLoading(true);
    try {
      setDetail(await api.order(id));
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : '加载订单详情失败');
    } finally {
      setDetailLoading(false);
    }
  }

  return (
    <div>
      <h1 className="page-title">订单列表</h1>
      <ErrorBox message={error} />
      <div className="toolbar">
        <input
          className="input"
          placeholder="搜索订单号 / 买家"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
          style={{ width: 260 }}
        />
        <input
          className="input"
          placeholder="订单状态（可选）"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
          style={{ width: 180 }}
        />
        <select
          className="input"
          value={shopId}
          onChange={(e) => {
            setShopId(e.target.value);
            setPage(1);
          }}
        >
          <option value="">全部店铺</option>
          {shops.map((s) => (
            <option key={s.id} value={s.id}>
              {s.shop_name || s.shop_id_external}
            </option>
          ))}
        </select>
        <button className="btn" onClick={() => void load()}>
          刷新
        </button>
      </div>
      {loading ? (
        <Loading />
      ) : (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>TikTok 订单号</th>
                <th>状态</th>
                <th>金额</th>
                <th>商品件数</th>
                <th>买家</th>
                <th>下单时间</th>
                <th>同步时间</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && (
                <tr>
                  <td colSpan={7}>
                    <div className="empty">暂无订单</div>
                  </td>
                </tr>
              )}
              {items.map((o) => (
                <tr key={o.id} className="clickable" onClick={() => void openDetail(o.id)}>
                  <td className="mono">{o.tiktok_order_id}</td>
                  <td>
                    <StatusBadge status={o.status} />
                  </td>
                  <td>
                    {o.currency} {o.total_amount}
                  </td>
                  <td>{o.item_count}</td>
                  <td>{o.buyer_name ?? '-'}</td>
                  <td>{formatTime(o.platform_create_time)}</td>
                  <td>{formatTime(o.synced_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pagination page={page} pageSize={PAGE_SIZE} total={total} onChange={setPage} />
        </div>
      )}

      {(detailLoading || detail || detailError) && (
        <div className="modal-mask" onClick={() => !detailLoading && setDetail(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>订单详情</h3>
              <button className="btn small" onClick={() => setDetail(null)}>
                关闭
              </button>
            </div>
            {detailLoading && <Loading />}
            <ErrorBox message={detailError} />
            {detail && (
              <div>
                <dl className="kv">
                  <dt>TikTok 订单号</dt>
                  <dd className="mono">{detail.tiktok_order_id}</dd>
                  <dt>状态</dt>
                  <dd>
                    <StatusBadge status={detail.status} />
                  </dd>
                  <dt>金额</dt>
                  <dd>
                    {detail.currency} {detail.total_amount}
                  </dd>
                  <dt>买家</dt>
                  <dd>{detail.buyer_name ?? '-'}</dd>
                  <dt>下单时间</dt>
                  <dd>{formatTime(detail.platform_create_time)}</dd>
                  <dt>同步时间</dt>
                  <dd>{formatTime(detail.synced_at)}</dd>
                </dl>
                <table className="tbl">
                  <thead>
                    <tr>
                      <th>商品</th>
                      <th>卖家 SKU</th>
                      <th>数量</th>
                      <th>单价</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.items.map((it, i) => (
                      <tr key={i}>
                        <td>
                          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                            {it.image_url ? (
                              <img className="thumb" src={it.image_url} alt="" />
                            ) : null}
                            <span>{it.product_name}</span>
                          </div>
                        </td>
                        <td className="mono">{it.seller_sku ?? '-'}</td>
                        <td>{it.quantity}</td>
                        <td>{it.price}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
