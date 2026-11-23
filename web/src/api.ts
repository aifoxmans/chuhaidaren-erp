// 跨西行 ERP 后端 API 封装：统一响应 {code,msg,data}，JWT 存 localStorage(kxx_token)

export interface User {
  id: string;
  email: string;
  role: string;
  tenant_id: string;
}

export interface Tenant {
  id: string;
  name: string;
  slug: string;
  plugin_api_key_prefix?: string;
  created_at?: string;
}

export interface AuthResult {
  token: string;
  user: User;
  tenant: Tenant;
}

export interface Platform {
  id: string;
  code: string;
  name: string;
  enabled: boolean;
  created_at: string;
}

export interface PlatformApp {
  id: string;
  platform_id: string;
  region: string;
  app_key: string;
  service_id: string;
  api_base_url: string;
  auth_base_url: string;
  redirect_url: string;
  status: string;
}

export interface Shop {
  id: string;
  platform_code: string;
  shop_id_external: string;
  shop_name: string;
  region: string;
  status: string;
  authorized_at: string | null;
  token_expires_at: string | null;
}

export type ProductStatus = 'draft' | 'pending_publish' | 'site_product';

export interface ProductListItem {
  id: string;
  title: string;
  main_image_url: string | null;
  currency: string;
  price_min: number | null;
  price_max: number | null;
  stock_total: number;
  status: ProductStatus;
  source: string;
  shop_name: string;
  ext_code: string | null;
  from_plat: string | null;
  sku_count: number;
  updated_at: string;
}

export interface ProductSku {
  sku_code: string;
  attr_vals: unknown;
  image_url: string | null;
  price_sale: number | null;
  price_cost: number | null;
  stock: number;
}

export interface ProductDetail extends ProductListItem {
  description?: string | null;
  images?: string[];
  variants?: unknown;
  skus: ProductSku[];
  shop_id?: string;
}

export interface OrderListItem {
  id: string;
  tiktok_order_id: string;
  status: string;
  currency: string;
  total_amount: number;
  item_count: number;
  buyer_name: string | null;
  platform_create_time: string | null;
  synced_at: string | null;
  shop_id?: string;
  shop_name?: string;
}

export interface OrderItem {
  product_name: string;
  seller_sku: string | null;
  quantity: number;
  price: number;
  image_url: string | null;
}

export interface OrderDetail extends OrderListItem {
  items: OrderItem[];
}

export interface SyncJob {
  id: string;
  job_id?: string;
  shop_id?: string;
  shop_name?: string;
  type?: string;
  job_type?: string;
  kind?: string;
  status: string;
  message?: string | null;
  created_at?: string;
  started_at?: string | null;
  finished_at?: string | null;
}

export interface PageResult<T> {
  items: T[];
  total: number;
}

export interface TenantMe {
  tenant: Tenant;
  users: User[];
}

interface ApiEnvelope<T> {
  code: number;
  msg: string;
  data: T;
}

export const TOKEN_KEY = 'kxx_token';
const USER_KEY = 'kxx_user';
const TENANT_KEY = 'kxx_tenant';

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function saveAuth(result: AuthResult): void {
  localStorage.setItem(TOKEN_KEY, result.token);
  localStorage.setItem(USER_KEY, JSON.stringify(result.user));
  localStorage.setItem(TENANT_KEY, JSON.stringify(result.tenant));
}

export function clearAuth(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
  localStorage.removeItem(TENANT_KEY);
}

export function getStoredUser(): User | null {
  const raw = localStorage.getItem(USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as User;
  } catch {
    return null;
  }
}

export function getStoredTenant(): Tenant | null {
  const raw = localStorage.getItem(TENANT_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Tenant;
  } catch {
    return null;
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string> | undefined) ?? {}),
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const resp = await fetch(path, { ...options, headers });
  if (resp.status === 401) {
    clearAuth();
    if (window.location.pathname !== '/login') {
      window.location.href = '/login';
    }
    throw new Error('登录已过期，请重新登录');
  }
  let body: ApiEnvelope<T>;
  try {
    body = (await resp.json()) as ApiEnvelope<T>;
  } catch {
    throw new Error(`请求失败（HTTP ${resp.status}）`);
  }
  if (body.code !== 0) {
    throw new Error(body.msg || `请求失败（code=${body.code}）`);
  }
  return body.data;
}

function qs(params: Record<string, string | number | undefined | null>): string {
  const sp = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  });
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, {
      method: 'POST',
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  patch: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PATCH', body: JSON.stringify(body ?? {}) }),

  login: (email: string, password: string) =>
    request<AuthResult>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  register: (tenantName: string, email: string, password: string) =>
    request<AuthResult>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ tenant_name: tenantName, email, password }),
    }),

  platforms: () => request<Platform[]>('/api/platforms'),
  createPlatform: (code: string, name: string) =>
    api.post<Platform>('/api/platforms', { code, name }),
  platformApps: () => request<PlatformApp[]>('/api/platform-apps'),

  shops: () => request<Shop[]>('/api/shops'),
  tiktokAuthorizeUrl: (platformAppId: string) =>
    api.post<{ url: string }>('/api/shops/tiktok/authorize-url', {
      platform_app_id: platformAppId,
    }),
  refreshShopToken: (id: string) => api.post<Shop>(`/api/shops/${id}/refresh-token`),
  syncProducts: (id: string) =>
    api.post<{ job_id: string; status: string }>(`/api/shops/${id}/sync/products`),
  syncOrders: (id: string) =>
    api.post<{ job_id: string; status: string }>(`/api/shops/${id}/sync/orders`),

  products: (params: {
    status?: string;
    shop_id?: string;
    q?: string;
    page?: number;
    page_size?: number;
  }) => request<PageResult<ProductListItem>>(`/api/products${qs(params)}`),
  product: (id: string) => request<ProductDetail>(`/api/products/${id}`),
  setProductStatus: (id: string, status: ProductStatus) =>
    api.patch<ProductDetail>(`/api/products/${id}/status`, { status }),

  orders: (params: {
    shop_id?: string;
    status?: string;
    q?: string;
    page?: number;
    page_size?: number;
  }) => request<PageResult<OrderListItem>>(`/api/orders${qs(params)}`),
  order: (id: string) => request<OrderDetail>(`/api/orders/${id}`),

  syncJobs: () => request<PageResult<SyncJob> | SyncJob[]>('/api/sync-jobs'),

  tenantMe: () => request<TenantMe>('/api/tenant/me'),
  rotatePluginKey: () =>
    api.post<{ plugin_api_key: string }>('/api/tenant/plugin-key/rotate'),
};

export function formatTime(value: string | null | undefined): string {
  if (!value) return '-';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString('zh-CN', { hour12: false });
}

export function formatPrice(
  currency: string | null | undefined,
  min: number | null | undefined,
  max?: number | null | undefined,
): string {
  if (min === null || min === undefined) return '-';
  const cur = currency ?? '';
  if (max !== null && max !== undefined && max !== min) {
    return `${cur} ${min} ~ ${max}`;
  }
  return `${cur} ${min}`;
}

/** 把 attr_vals（可能是对象/字符串）渲染为可读文本 */
export function attrValsText(value: unknown): string {
  if (value === null || value === undefined) return '-';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(attrValsText).join(' / ');
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => `${k}: ${attrValsText(v)}`)
      .join('，');
  }
  return String(value);
}
