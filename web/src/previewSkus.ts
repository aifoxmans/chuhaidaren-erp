import { useMemo, useState } from 'react';
import type { ProductDetail, ProductSku } from './api';

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function strOf(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  return '';
}

interface AttrPair {
  name: string;
  value: string;
}

/** SKU 的规格键值对（兼容 ERP attr_vals 与 TikTok sales_attributes 两种形态） */
export function skuAttrs(sku: ProductSku): AttrPair[] {
  const av = sku.attr_vals;
  if (Array.isArray(av)) {
    const out: AttrPair[] = [];
    for (const a of av) {
      const r = asRecord(a);
      if (!r) continue;
      const name = strOf(r.attrName) || strOf(r.name);
      const value = strOf(r.attrVal) || strOf(r.value) || strOf(r.value_name);
      if (name || value) out.push({ name, value });
    }
    return out;
  }
  const r = asRecord(av);
  if (r) {
    return Object.entries(r).map(([name, v]) => ({ name, value: strOf(v) }));
  }
  return [];
}

export function usePreviewSkus(product: ProductDetail | null) {
  const [pvSel, setPvSel] = useState<Record<string, string>>({});
  const attrGroups = useMemo(() => {
    const groups = new Map<string, string[]>();
    if (product) {
      for (const sku of product.skus) {
        for (const a of skuAttrs(sku)) {
          if (!a.name) continue;
          const arr = groups.get(a.name) ?? [];
          if (!arr.includes(a.value)) arr.push(a.value);
          groups.set(a.name, arr);
        }
      }
    }
    return [...groups.entries()].map(([name, options]) => ({ name, options }));
  }, [product]);

  const pvSku = useMemo(() => {
    if (!product) return null;
    const sel = Object.entries(pvSel);
    if (sel.length === 0) return null;
    return (
      product.skus.find((sku) => {
        const attrs = skuAttrs(sku);
        return sel.every(([n, v]) => attrs.some((a) => a.name === n && a.value === v));
      }) ?? null
    );
  }, [product, pvSel]);

  return { attrGroups, pvSku, pvSel, setPvSel };
}
