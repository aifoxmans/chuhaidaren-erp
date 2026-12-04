import { useEffect, useState } from 'react';
import type { ImgHTMLAttributes } from 'react';
import { extractImageUrl, imgSrc } from './api';

export function Loading() {
  return <div className="empty" role="status" aria-live="polite">加载中…</div>;
}

/** 灰色占位图（图片加载失败/无图时展示，避免破图图标） */
export const IMG_PLACEHOLDER =
  'data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'120\' height=\'120\'%3E%3Crect width=\'120\' height=\'120\' fill=\'%23eef0f3\'/%3E%3Cg fill=\'none\' stroke=\'%239ca3af\' stroke-width=\'3\'%3E%3Crect x=\'28\' y=\'32\' width=\'64\' height=\'52\' rx=\'4\'/%3E%3Ccircle cx=\'44\' cy=\'48\' r=\'5\'/%3E%3Cpath d=\'M32 80 L52 60 L66 72 L76 62 L88 76\'/%3E%3C/g%3E%3C/svg%3E';

/** Prefer supplied CDN alternatives before displaying a placeholder. */
export function SafeImg({ fallbackSrcs = [], ...props }: ImgHTMLAttributes<HTMLImageElement> & { fallbackSrcs?: string[] }) {
  const sources = [...new Set([props.src, ...fallbackSrcs].filter((src): src is string => !!src))];
  return <ImageWithFallback key={JSON.stringify(sources)} {...props} sources={sources} />;
}

function ImageWithFallback({ sources, ...props }: ImgHTMLAttributes<HTMLImageElement> & { sources: string[] }) {
  const [index, setIndex] = useState(0);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    // A connection timeout can take a minute. Bound each candidate when
    // alternatives exist; lazy images must wait until actually requested.
    if (sources.length < 2 || index >= sources.length || loaded || props.loading === 'lazy') return;
    const timer = window.setTimeout(() => { setLoaded(false); setIndex(index + 1); }, 8000);
    return () => window.clearTimeout(timer);
  }, [index, loaded, sources.length, props.loading]);
  return (
    <img
      key={index}
      {...props}
      referrerPolicy={props.referrerPolicy ?? 'no-referrer'}
      src={sources[index] || IMG_PLACEHOLDER}
      alt={props.alt ?? ''}
      onLoad={(e) => { setLoaded(true); props.onLoad?.(e); }}
      onError={(e) => {
        setLoaded(false);
        if (index < sources.length) setIndex(index + 1);
        props.onError?.(e);
      }}
    />
  );
}

export function ErrorBox({ message }: { message: string }) {
  if (!message) return null;
  return <div className="alert error" role="alert">{message}</div>;
}

export function Pagination({
  page,
  pageSize,
  total,
  onChange,
}: {
  page: number;
  pageSize: number;
  total: number;
  onChange: (page: number) => void;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="pagination">
      <span className="muted">
        共 {total} 条，第 {page} / {totalPages} 页
      </span>
      <button className="btn small" disabled={page <= 1} onClick={() => onChange(page - 1)}>
        上一页
      </button>
      <button
        className="btn small"
        disabled={page >= totalPages}
        onClick={() => onChange(page + 1)}
      >
        下一页
      </button>
    </div>
  );
}

const STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  pending_publish: '待发布',
  site_product: '站点产品',
  active: '已启用',
  authorized: '已授权',
  enabled: '已启用',
  disabled: '已禁用',
  pending: '处理中',
  running: '执行中',
  success: '成功',
  succeeded: '成功',
  completed: '已完成',
  failed: '失败',
  expired: '已过期',
  posting: '发布中',
  processing: '处理中',
  UNPAID: '待支付',
  AWAITING_SHIPMENT: '待发货',
  AWAITING_COLLECTION: '待揽收',
  IN_TRANSIT: '运输中',
  DELIVERED: '已送达',
  COMPLETED: '已完成',
  CANCELLED: '已取消',
};

export function statusLabel(status: string): string {
  return STATUS_LABEL[status] ?? status;
}

const TRIGGER_LABEL: Record<string, string> = {
  manual: '手动',
  scheduled: '定时',
  webhook: 'Webhook',
  auth: '授权',
  token_refresh: '令牌刷新',
};

export function triggerLabel(trigger: string | null | undefined): string {
  if (!trigger) return '-';
  return TRIGGER_LABEL[trigger] ?? trigger;
}

const DIRECTION_LABEL: Record<string, string> = {
  outbound: '出站',
  inbound: '入站',
  request: '出站',
  response: '入站',
};

export function directionLabel(direction: string | null | undefined): string {
  if (!direction) return '-';
  return DIRECTION_LABEL[direction] ?? direction;
}

/** Webhook payload 折叠展示（对象转格式化 JSON，字符串原样） */
export function PayloadView({ payload }: { payload: unknown }) {
  if (payload === null || payload === undefined) return <span className="muted">-</span>;
  const text =
    typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2) ?? String(payload);
  return (
    <details>
      <summary className="payload-toggle">查看 payload</summary>
      <pre className="payload">{text}</pre>
    </details>
  );
}

export function StatusBadge({ status }: { status: string }) {
  let cls = 'badge';
  if (['active', 'authorized', 'enabled', 'success', 'succeeded', 'completed', 'site_product'].includes(status)) {
    cls += ' green';
  } else if (['failed', 'expired', 'disabled'].includes(status)) {
    cls += ' red';
  } else if (['pending', 'running', 'pending_publish', 'posting', 'processing'].includes(status)) {
    cls += ' orange';
  } else if (status === 'draft') {
    cls += ' gray';
  }
  return <span className={cls}>{statusLabel(status)}</span>;
}

function findArray(data: unknown, depth: number): Record<string, unknown>[] | null {
  if (Array.isArray(data)) {
    return data.length > 0 && typeof data[0] === 'object' && data[0] !== null
      ? (data as Record<string, unknown>[])
      : null;
  }
  if (depth <= 0 || typeof data !== 'object' || data === null) return null;
  for (const v of Object.values(data as Record<string, unknown>)) {
    const found = findArray(v, depth - 1);
    if (found) return found;
  }
  return null;
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') {
    const s = JSON.stringify(v);
    return s.length > 80 ? `${s.slice(0, 80)}…` : s;
  }
  return String(v);
}

const IMAGE_KEY = /image|cover|avatar|thumbnail|poster|photo/i;

/** If a cell value carries an image (flat URL string, or a nested image
 *  object like product_image {urls[], thumb_urls[]}), return its URL. */
function cellImageUrl(k: string, v: unknown): string {
  if (typeof v === 'string') {
    if (!v.startsWith('http')) return '';
    if (IMAGE_KEY.test(k) || /\.(jpe?g|png|webp|gif)(\?|$)/i.test(v) || imgSrc(v) !== v) return v;
    return '';
  }
  if (v && typeof v === 'object') {
    const direct = extractImageUrl(v as Record<string, unknown>);
    if (direct) return direct;
    return extractImageUrl({ wrap: v } as Record<string, unknown>);
  }
  return '';
}

function cellContent(k: string, v: unknown) {
  const url = cellImageUrl(k, v);
  if (url) return <SafeImg className="thumb" src={imgSrc(url)} alt="" />;
  return cellText(v);
}

/// Renders platform analytics/finance payloads whose exact shape varies by
/// endpoint: a table for the first list of objects found, key/value rows for
/// flat objects, raw JSON as the fallback. Nothing is hidden or invented.
export function GenericData({ data }: { data: unknown }) {
  if (data === null || data === undefined) return <div className="empty">暂无数据</div>;
  const arr = findArray(data, 2);
  if (arr) {
    const keys: string[] = [];
    for (const row of arr) {
      for (const k of Object.keys(row)) {
        if (!keys.includes(k)) keys.push(k);
      }
    }
    // Image columns first so they survive the 9-column cap, then cap.
    keys.sort((a, b) => Number(IMAGE_KEY.test(b)) - Number(IMAGE_KEY.test(a)));
    keys.splice(9);
    return (
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              {keys.map((k) => (
                <th key={k}>{k}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {arr.slice(0, 100).map((row, i) => (
              <tr key={i}>
                {keys.map((k) => (
                  <td key={k}>{cellContent(k, row[k])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (typeof data === 'object') {
    const entries = Object.entries(data as Record<string, unknown>);
    return (
      <dl className="detail-list">
        {entries.map(([k, v]) => (
          <div key={k} style={{ display: 'contents' }}>
            <dt>{k}</dt>
            <dd>{cellContent(k, v)}</dd>
          </div>
        ))}
      </dl>
    );
  }
  return <div>{String(data)}</div>;
}
