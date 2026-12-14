import { useCallback, useEffect, useRef, useState } from 'react';
import { OrderSyncButton } from '../OrderSyncButton';
import { api, formatDateTime, formatMoney, formatTime, imgSrc } from '../api';
import type {
  OfficialOrderItem,
  OrderDetail as OrderDetailType,
  OrderTab,
  OrderTabCounts,
  Shop,
} from '../api';
import { ErrorBox, Loading, Pagination, SafeImg, StatusBadge } from '../components';
import { useDebouncedValue, useDialog, useLatestRequest } from '../hooks';

const PAGE_SIZE = 100;

const ORDER_TABS: { key: OrderTab; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'unpaid', label: '待支付' },
  { key: 'awaiting_shipment', label: '待发货' },
  { key: 'shipped', label: '已发货' },
  { key: 'completed', label: '已完成' },
  { key: 'cancelled', label: '已取消' },
];

const EMPTY_COUNTS: OrderTabCounts = {
  all: 0,
  unpaid: 0,
  awaiting_shipment: 0,
  shipped: 0,
  completed: 0,
  cancelled: 0,
};

export default function Orders() {
  const [items, setItems] = useState<OfficialOrderItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [tab, setTab] = useState<OrderTab>('awaiting_shipment');
  const [counts, setCounts] = useState<OrderTabCounts>(EMPTY_COUNTS);
  const [pendingAwaiting, setPendingAwaiting] = useState(0);
  const [q, setQ] = useState('');
  const [shopId, setShopId] = useState('');
  const [shops, setShops] = useState<Shop[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const [detail, setDetail] = useState<OrderDetailType | null>(null);
  const [detailError, setDetailError] = useState('');
  const [detailLoading, setDetailLoading] = useState(false);
  const [recipientBusy, setRecipientBusy] = useState(false);
  const [pkgInput, setPkgInput] = useState('');
  const [opsBusy, setOpsBusy] = useState('');
  const [opsMsg, setOpsMsg] = useState('');
  const [recipientError, setRecipientError] = useState('');
  const detailVersion = useRef(0);
  const beginListRequest = useLatestRequest();
  const query = useDebouncedValue(q.trim());
  const detailOpen = detailLoading || !!detail || !!detailError;
  function closeDetail() {
    if (opsBusy) return;
    detailVersion.current += 1;
    setDetail(null);
    setDetailError('');
    setDetailLoading(false);
    setRecipientBusy(false);
    setRecipientError('');
    setPkgInput('');
    setOpsMsg('');
  }
  const dialogRef = useDialog(detailOpen, closeDetail);
  useEffect(() => () => { detailVersion.current += 1; }, []);

  async function runPackageOp(orderId: string, kind: 'combine' | 'uncombine' | 'deliver') {
    const ids = [...new Set(pkgInput.split(/[\s,，]+/).map((x) => x.trim()).filter(Boolean))];
    if (kind === 'combine' && ids.length < 2) {
      setOpsMsg('合并需要至少两个包裹 ID（逗号分隔）');
      return;
    }
    if (kind === 'uncombine' && ids.length !== 1) {
      setOpsMsg('拆分请只填一个包裹 ID');
      return;
    }
    if (kind === 'deliver' && ids.length < 1) {
      setOpsMsg('请填包裹 ID');
      return;
    }
    if (!window.confirm('确认执行该履约操作？操作将直接提交到 TikTok 平台。')) return;
    setOpsBusy(kind);
    setOpsMsg('');
    try {
      if (kind === 'combine') {
        await api.opsCombinePackages(orderId, ids);
        setOpsMsg('包裹已合并');
      } else if (kind === 'uncombine') {
        await api.opsUncombinePackage(orderId, ids[0]);
        setOpsMsg('包裹已拆分');
      } else {
        await api.opsDeliverPackages(orderId, {
          packages: ids.map((id) => ({ package_id: id, delivery_status: 'DELIVERED' })),
        });
        setOpsMsg('配送状态已更新');
      }
    } catch (err) {
      setOpsMsg(err instanceof Error ? err.message : '操作失败');
    } finally {
      setOpsBusy('');
    }
  }

  const load = useCallback(async (quiet = false) => {
    const isCurrent = beginListRequest();
    if (!quiet) setLoading(true);
    try {
      const res = await api.ordersOfficial({
        tab,
        shop_id: shopId || undefined,
        q: query || undefined,
        page,
        page_size: PAGE_SIZE,
      });
      if (!isCurrent()) return;
      setItems(res.items);
      setTotal(res.total);
      setCounts(res.counts);
      setPendingAwaiting(res.pending_stats?.awaiting_shipment ?? 0);
      setError('');
    } catch (err) {
      if (isCurrent()) setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [tab, shopId, query, page, beginListRequest]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (loading || detailOpen || !!opsBusy) return;
    let active = false;
    const timer = window.setInterval(async () => {
      if (document.hidden || active) return;
      active = true;
      try { await load(true); } finally { active = false; }
    }, 15000);
    return () => window.clearInterval(timer);
  }, [load, loading, detailOpen, opsBusy]);

  useEffect(() => {
    api
      .shops()
      .then(setShops)
      .catch(() => setShops([]));
  }, []);

  async function refreshRecipient(id: string) {
    const version = detailVersion.current;
    setRecipientBusy(true);
    setRecipientError('');
    try {
      const info = await api.refreshRecipient(id);
      if (version === detailVersion.current) setDetail((d) => (d && d.id === id ? { ...d, recipient_info: info } : d));
    } catch (err) {
      if (version === detailVersion.current) setRecipientError(err instanceof Error ? err.message : '收件信息拉取失败');
    } finally {
      if (version === detailVersion.current) setRecipientBusy(false);
    }
  }

  async function openDetail(id: string) {
    const version = ++detailVersion.current;
    setDetail(null);
    setDetailError('');
    setDetailLoading(true);
    setPkgInput('');
    setOpsMsg('');
    setRecipientError('');
    try {
      const d = await api.order(id);
      if (version !== detailVersion.current) return;
      setDetail(d);
    } catch (err) {
      if (version === detailVersion.current) setDetailError(err instanceof Error ? err.message : '加载订单详情失败');
    } finally {
      if (version === detailVersion.current) setDetailLoading(false);
    }
  }

  function changeTab(key: OrderTab) {
    setTab(key);
    setPage(1);
  }

  return (
    <div>
      <h1 className="page-title">订单列表</h1>

      <div className="pending-bar">
        <div className="pending-title">待处理</div>
        <div className="pending-grid">
          <div className="pending-item">
            <div className="p-label">待发货 / 待揽收</div>
            <div className="p-num">{pendingAwaiting}</div>
          </div>
          <div className="pending-item">
            <div className="p-label">24 小时内自动取消</div>
            <div className="p-num">--</div>
          </div>
          <div className="pending-item">
            <div className="p-label">备货超时</div>
            <div className="p-num">--</div>
          </div>
          <div className="pending-item">
            <div className="p-label">已申请取消</div>
            <div className="p-num">--</div>
          </div>
          <div className="pending-item">
            <div className="p-label">已申请退货/退款</div>
            <div className="p-num">--</div>
          </div>
        </div>
        <div className="pending-foot">履约表现：--</div>
      </div>

      <div className="tabs">
        {ORDER_TABS.map((t) => (
          <button
            key={t.key}
            className={tab === t.key ? 'active' : ''}
            onClick={() => changeTab(t.key)}
          >
            {t.label}
            {t.key !== 'all' && counts[t.key] > 0 ? (
              <span className="tab-num">{counts[t.key]}</span>
            ) : null}
          </button>
        ))}
      </div>

      <ErrorBox message={error} />
      <div className="toolbar">
        <input
          className="input"
          placeholder="搜索订单号"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
          style={{ width: 260 }}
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
        <span className="muted">找到 {total} 个订单</span>
        <span className="spacer" />
        <OrderSyncButton shops={shops} shopId={shopId} onComplete={() => void load()}/>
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
                <th>订单</th>
                <th>客户</th>
                <th>商品</th>
                <th>订单状态</th>
                <th>物流方式</th>
                <th>物流选项</th>
                <th>合计</th>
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
              {items.map((o) => {
                const logisticsLine = [o.logistics.provider, o.logistics.tracking_number]
                  .filter(Boolean)
                  .join(', ');
                return (
                  <tr key={o.id} className="clickable" onClick={() => void openDetail(o.id)}>
                    <td>
                      <button className="link-btn mono" aria-label={`查看订单 ${o.tiktok_order_id}`} onClick={(e) => { e.stopPropagation(); void openDetail(o.id); }}>{o.tiktok_order_id}</button>
                      <div className="sub-text">{formatDateTime(o.platform_create_time)}</div>
                    </td>
                    <td>{o.buyer_name || o.buyer_uid || '--'}</td>
                    <td>
                      <div className="cell-flex">
                        {o.first_item.image_url ? (
                          <SafeImg className="thumb" src={imgSrc(o.first_item.image_url)} alt="" />
                        ) : (
                          <div className="thumb" />
                        )}
                        <span>{o.total_qty} 件商品</span>
                      </div>
                    </td>
                    <td>{o.status_label}</td>
                    <td>
                      <div>{o.logistics.type_label || '--'}</div>
                      {logisticsLine ? (
                        <div className="sub-text truncate-line" title={logisticsLine}>
                          {logisticsLine}
                        </div>
                      ) : null}
                      {o.logistics.delivery_deadline ? (
                        <div className="sub-text">送达截止：{o.logistics.delivery_deadline}</div>
                      ) : null}
                    </td>
                    <td>{o.logistics.delivery_option || '--'}</td>
                    <td>{formatMoney(o.currency, o.total_amount)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <Pagination page={page} pageSize={PAGE_SIZE} total={total} onChange={setPage} />
        </div>
      )}

      {detailOpen && (
        <div className="modal-mask" onClick={closeDetail}>
          <div ref={dialogRef} className="modal" aria-label="订单详情" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>订单详情</h3>
              <button className="btn small" disabled={!!opsBusy} onClick={closeDetail}>
                关闭
              </button>
            </div>
            {detailLoading && <Loading />}
            <ErrorBox message={detailError} />
            <ErrorBox message={recipientError} />
            {detail && (
              <div>
                {!detail.recipient_info && <button className="btn small" disabled={recipientBusy} onClick={() => void refreshRecipient(detail.id)}>{recipientBusy ? '拉取中…' : '拉取收件信息'}</button>}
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
                  {detail.recipient_info && detail.recipient_info.recipient ? (
                    <>
                      <dt>收件信息（履约侧）</dt>
                      <dd>
                        {detail.recipient_info.recipient.name ?? '-'}
                        {detail.recipient_info.recipient.phone_number
                          ? ` · ${detail.recipient_info.recipient.phone_number}`
                          : ''}
                        <div className="sub-text">
                          {[
                            detail.recipient_info.recipient.address_detail ||
                              detail.recipient_info.recipient.address_line1,
                            detail.recipient_info.recipient.address_line2,
                            detail.recipient_info.recipient.city,
                            detail.recipient_info.recipient.state,
                            detail.recipient_info.recipient.zipcode,
                          ]
                            .filter(Boolean)
                            .join(', ') || '-'}
                        </div>
                        <div className="sub-text">
                          {detail.recipient_info.still_masked
                            ? '平台在履约侧仍返回脱敏值（多为 TikTok 物流订单）'
                            : '已获取完整收件信息'}
                          {' · '}
                          <button
                            className="link-btn"
                            disabled={recipientBusy}
                            onClick={() => void refreshRecipient(detail.id)}
                          >
                            {recipientBusy ? '拉取中…' : '重新拉取'}
                          </button>
                          {detail.recipient_info.label_url ? (
                            <>
                              {' · '}
                              <a href={detail.recipient_info.label_url} target="_blank" rel="noreferrer">
                                查看面单
                              </a>
                            </>
                          ) : null}
                        </div>
                      </dd>
                    </>
                  ) : null}
                  <dt>履约操作</dt>
                  <dd>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      <input
                        className="input"
                        placeholder="包裹 ID（多个用逗号分隔）"
                        value={pkgInput}
                        onChange={(e) => setPkgInput(e.target.value)}
                        style={{ minWidth: 240 }}
                      />
                      <button className="btn small" disabled={opsBusy !== ''} onClick={() => void runPackageOp(detail.id, 'combine')}>
                        合并包裹
                      </button>
                      <button className="btn small" disabled={opsBusy !== ''} onClick={() => void runPackageOp(detail.id, 'uncombine')}>
                        拆分包裹
                      </button>
                      <button className="btn small" disabled={opsBusy !== ''} onClick={() => void runPackageOp(detail.id, 'deliver')}>
                        标记已送达
                      </button>
                    </div>
                    {opsMsg && <div className="sub-text">{opsMsg}</div>}
                  </dd>
                  {detail.recipient ? (
                    <>
                      <dt>收件人（平台脱敏）</dt>
                      <dd>
                        {detail.recipient.name ?? '-'}
                        {detail.recipient.phone_number ? ` · ${detail.recipient.phone_number}` : ''}
                        <div className="sub-text">
                          {[detail.recipient.address_detail || detail.recipient.address_line1, detail.recipient.city, detail.recipient.state, detail.recipient.zipcode]
                            .filter(Boolean)
                            .join(', ') || '-'}
                        </div>
                      </dd>
                    </>
                  ) : null}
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
                          <div className="cell-flex">
                            {it.image_url ? (
                              <SafeImg className="thumb" src={imgSrc(it.image_url)} alt="" />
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
