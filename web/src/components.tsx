export function Loading() {
  return <div className="empty">加载中…</div>;
}

export function ErrorBox({ message }: { message: string }) {
  if (!message) return null;
  return <div className="alert error">{message}</div>;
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
};

export function statusLabel(status: string): string {
  return STATUS_LABEL[status] ?? status;
}

export function StatusBadge({ status }: { status: string }) {
  let cls = 'badge';
  if (['active', 'authorized', 'enabled', 'success', 'succeeded', 'completed', 'site_product'].includes(status)) {
    cls += ' green';
  } else if (['failed', 'expired', 'disabled'].includes(status)) {
    cls += ' red';
  } else if (['pending', 'running', 'pending_publish'].includes(status)) {
    cls += ' orange';
  } else if (status === 'draft') {
    cls += ' gray';
  }
  return <span className={cls}>{statusLabel(status)}</span>;
}
