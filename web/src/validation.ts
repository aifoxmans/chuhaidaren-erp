export function skuInputError(price: string, stock: string, requirePrice = true): string {
  if (!stock.trim() || !Number.isSafeInteger(Number(stock)) || Number(stock) < 0) return '库存必须是大于或等于 0 的整数，不能为空';
  if (!price.trim() && !requirePrice) return '';
  if (!price.trim() || !Number.isFinite(Number(price)) || Number(price) < 0) return '售价必须是大于或等于 0 的数字，不能为空';
  return '';
}

export function priceRangeError(min: string, max: string): string {
  if ([min, max].some((v) => v !== '' && (!Number.isFinite(Number(v)) || Number(v) < 0))) return '价格必须是大于或等于 0 的数字';
  return min !== '' && max !== '' && Number(min) > Number(max) ? '最低价格不能高于最高价格' : '';
}

export function isHttpUrl(value: string): boolean {
  try { return ['http:', 'https:'].includes(new URL(value).protocol); }
  catch { return false; }
}

export function localDate(value: Date): string {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
}

export function dateRangeError(start: string, end: string): string {
  const valid = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value));
  if (!valid(start) || !valid(end)) return '请选择完整的起止日期';
  return start > end ? '开始日期不能晚于结束日期' : '';
}

/** Quote all cells (including headings) and neutralize spreadsheet formulas. */
export function csvText(rows: Record<string, unknown>[]): string {
  const keys = [...new Set(rows.flatMap(Object.keys))];
  const escape = (value: unknown) => {
    let text = value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
    if (typeof value !== 'number' && /^[\s\uFEFF]*[=+@-]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  };
  return '\uFEFF' + [keys.map(escape).join(','), ...rows.map((row) => keys.map((key) => escape(row[key])).join(','))].join('\r\n');
}
