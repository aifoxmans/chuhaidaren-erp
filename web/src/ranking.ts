/** Recognize list containers without mistaking nested product/metric arrays for rows. */
export function rankingItems(value: unknown, kind: string, depth = 3): Record<string, unknown>[] | null {
  if (Array.isArray(value)) return value.filter((v) => v !== null && typeof v === 'object' && !Array.isArray(v));
  if (!value || typeof value !== 'object' || depth === 0) return null;
  const record = value as Record<string, unknown>;
  for (const key of [kind, 'items', 'list', 'data']) {
    if (!(key in record)) continue;
    const found = rankingItems(record[key], kind, depth - 1);
    if (found !== null) return found;
  }
  return null;
}

export function rankingTitle(record: Record<string, unknown>): string {
  for (const key of ['title', 'video_title', 'product_name', 'product_title', 'room_title', 'live_title', 'name', 'creator_name', 'nickname', 'nick_name', 'user_name']) {
    if (typeof record[key] === 'string' && record[key]) return record[key] as string;
  }
  return '(无标题)';
}

/** Rows without a platform ID need stable local bookmark keys across ranking order changes. */
export function rankingKey(record: Record<string, unknown>, kind: string): string {
  for (const key of ['video_id', 'creator_id', 'product_id', 'live_id', 'room_id', 'id', 'open_id']) {
    if ((typeof record[key] === 'string' && record[key]) || typeof record[key] === 'number') return String(record[key]);
  }
  const identity = JSON.stringify([kind, rankingTitle(record), record.product_infos ?? []]);
  let hash = 2166136261;
  for (let i = 0; i < identity.length; i++) hash = Math.imul(hash ^ identity.charCodeAt(i), 16777619);
  return `${kind}-local-${(hash >>> 0).toString(16)}`;
}
