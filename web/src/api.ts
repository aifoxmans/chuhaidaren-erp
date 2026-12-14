// 跨西行 ERP 后端 API 封装：统一响应 {code,msg,data}，JWT 存 localStorage(kxx_token)

export interface User {
  id: string;
  email: string;
  role: string;
  tenant_id: string;
  is_platform_admin?: boolean;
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

export interface AppProxy {mode:'default'|'custom'|'direct'; endpoint?:string}
export interface ShopRule {tenant_id:string; shop_id:string}
export interface PlatformApp {
  name:string;
  allowed_tenants:string[];
  allowed_shops:ShopRule[];
  proxy:AppProxy;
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

/** 授权店铺时可选的平台应用（租户可见，不含敏感信息） */
export interface AuthorizeApp {
  id: string;
  region: string;
  platform_code: string;
  name: string;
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
  webhook_status?: string;
  webhook_error?: string | null;
  webhook_checked_at?: string | null;
}

export interface Creator {
  id: string;
  creator_open_id: string;
  username: string;
  nickname: string;
  avatar_url: string;
  selection_region: string;
  status: string;
  authorized_at: string | null;
  token_expires_at: string | null;
}

export interface ShowcaseProduct extends Record<string, unknown> {
  id: string;
  title?: string;
  addition?: { customized_main_images?: unknown };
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
  id: string;
  sku_code: string;
  attr_vals: unknown;
  image_url: string | null;
  price_sale: number | null;
  price_cost: number | null;
  price_buy?: number | null;
  stock: number;
}

export interface ProductDetail extends ProductListItem {
  tiktok_product_id?: string | null;
  description?: string | null;
  desc_html?: string | null;
  images?: string[];
  variants?: unknown;
  skus: ProductSku[];
  shop_id?: string;
  category_name?: string | null;
  brand?: string;
  package?: {
    length: number | null;
    width: number | null;
    height: number | null;
    weight: number | null;
  } | null;
  video_url?: string | null;
  raw_payload?: Record<string, unknown> | null;
}

export interface EditProductPartResult {
  part: string;
  ok: boolean;
  error?: string;
  note?: string;
}

export interface EditProductResult {
  results: EditProductPartResult[];
  local_only: boolean;
  site_writeback: boolean;
}

export interface OptimizerProduct {
  id: string;
  title: string;
  description: string;
  images: string[];
  main_image_url: string;
  tiktok_product_id: string | null;
  currency: string;
  price_min: number | null;
  stock_total: number;
  image_count: number;
  quality: string;
  issues: string[];
  sold_count: number;
  orders_count: number;
  last_opt_status: string | null;
  ai_enabled: boolean;
}

export interface OptimizerResult {
  items: OptimizerProduct[];
  total: number;
  page: number;
  page_size: number;
  stats: {
    optimized_products: number;
    total_records: number;
    draft_records: number;
  };
}

export interface OppFavorite {
  id: string;
  kind: string;
  item_key: string;
  payload: Record<string, unknown>;
  status: string | null;
  created_at: string;
}

export interface OppKeyword {
  text: string;
  product_count: number;
  products: { id: string; title: string; image: string }[];
}

export interface PublishMaterial {
  display_title?: string;
  cover_url?: string | null;
  product?: {id:string; title:string; main_image_url:string; images?:unknown} | null;
  source_url?: string | null;
  id: string;
  kind: 'video' | 'photo';
  caption: string;
  urls: string[];
  product_id?: string | null;
  anchor?: string | null;
  expires_at: number | null;
  ai_generated?: boolean;
}

export interface WorkAsset {
  publishable: boolean;
  used?: boolean;
  source: string;
  id: string;
  kind: string;
  title: string;
  url: string | null;
  cover_url?: string | null;
  status: string;
  created_at: string;
}

export interface BrandProfile {
  id: string;
  shop_id: string | null;
  name: string;
  logo_url: string;
  primary_color: string;
  visual_keywords: string;
  positioning: string;
  tone: string;
  audience: string;
  banned_words: string;
  notes: string;
  updated_at: string;
}

export interface BrandBody {
  shop_id?: string | null;
  name: string;
  logo_url?: string;
  primary_color?: string;
  visual_keywords?: string;
  positioning?: string;
  tone?: string;
  audience?: string;
  banned_words?: string;
  notes?: string;
}

export interface ProductKnowledge {
  product_id: string;
  selling_points: string;
  scenarios: string;
  audience: string;
  faq: string;
  materials: string;
  updated_at: string | null;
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

export interface OrderRecipient {
  name?: string;
  phone_number?: string;
  address_detail?: string;
  address_line1?: string;
  address_line2?: string;
  city?: string;
  state?: string;
  district?: string;
  zipcode?: string;
  region_code?: string;
  [key: string]: unknown;
}

export interface RecipientInfo {
  recipient: OrderRecipient | null;
  label_url: string;
  package_id: string;
  sources: string[];
  still_masked: boolean;
  fetched_at: string;
}

export interface OrderDetail extends OrderListItem {
  recipient?: OrderRecipient | null;
  recipient_info?: RecipientInfo | null;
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
  trigger?: string | null;
  status: string;
  fetched_count?: number;
  upserted_count?: number;
  error?: string | null;
  message?: string | null;
  created_at?: string;
  started_at?: string | null;
  finished_at?: string | null;
}

export type SyncTrigger = 'manual' | 'scheduled' | 'webhook' | 'auth' | 'token_refresh';

export interface ApiLog {
  id: string;
  shop_id: string | null;
  direction: string;
  endpoint: string;
  method: string;
  trigger: string;
  platform_code: string;
  http_status: number | null;
  success: boolean;
  error: string | null;
  duration_ms: number | null;
  created_at: string;
}

export interface AdminApiLog extends ApiLog {
  tenant_name: string;
}

export interface WebhookEvent {
  id: string;
  event_type: string;
  shop_id_external: string | null;
  signature_valid: boolean;
  processed: boolean;
  sync_status: string | null;
  attempts: number;
  error: string | null;
  next_attempt_at: string | null;
  payload: unknown;
  created_at: string;
}

export interface AdminWebhookEvent extends WebhookEvent {
  tenant_name: string;
}

export interface AdminSyncJob {
  id: string;
  tenant_name: string;
  shop_id: string | null;
  kind: string;
  trigger: string;
  status: string;
  fetched_count: number;
  upserted_count: number;
  error: string | null;
  created_at: string;
}

export interface AdminOverview {
  tenants: number;
  shops: number;
  products: number;
  orders: number;
  api_logs_24h: number;
  api_log_failures_24h: number;
  webhook_events_24h: number;
  pending_jobs: number;
  failed_jobs_24h: number;
}

export interface AdminTenant {
  id: string;
  name: string;
  slug: string;
  status: string;
  created_at: string;
  user_count: number;
  shop_count: number;
}

export interface AdminShop {
  tenant_id: string;
  id: string;
  tenant_name: string;
  platform_code: string;
  shop_id_external: string;
  shop_name: string;
  region: string;
  status: string;
  last_product_sync_at: string | null;
  last_order_sync_at: string | null;
  token_expires_at: string | null;
}

export interface AdminProduct {
  id: string;
  tenant_name: string;
  shop_name: string;
  title: string;
  status: ProductStatus;
  source: string;
  price_min: number | null;
  price_max: number | null;
  stock_total: number;
  main_image_url: string | null;
  updated_at: string;
}

export interface AdminOrder {
  id: string;
  tenant_name: string;
  shop_name: string;
  tiktok_order_id: string;
  status: string;
  currency: string;
  total_amount: number;
  platform_create_time: string | null;
  platform_update_time: string | null;
}

export interface SchedulerItem {
  shop_id: string;
  tenant_name: string;
  shop_name: string;
  status: string;
  last_product_sync_at: string | null;
  last_order_sync_at: string | null;
  pending_jobs: number;
}

export interface PageResult<T> {
  items: T[];
  total: number;
}

// ---- 官方卖家中心风格：订单列表 ----
export type OrderTab =
  | 'all'
  | 'unpaid'
  | 'awaiting_shipment'
  | 'shipped'
  | 'completed'
  | 'cancelled';

export interface OrderTabCounts {
  all: number;
  unpaid: number;
  awaiting_shipment: number;
  shipped: number;
  completed: number;
  cancelled: number;
}

export interface OrderLogistics {
  type_label: string;
  provider: string;
  tracking_number: string;
  delivery_option: string;
  delivery_deadline: string;
}

export interface OfficialOrderItem {
  id: string;
  tiktok_order_id: string;
  status: string;
  status_label: string;
  tab: string;
  currency: string;
  total_amount: number | null;
  buyer_name: string;
  buyer_uid: string;
  platform_create_time: string | null;
  fulfillment_type: string;
  item_count: number;
  total_qty: number;
  first_item: { product_name: string; image_url: string };
  logistics: OrderLogistics;
}

export interface OfficialOrdersResult {
  items: OfficialOrderItem[];
  total: number;
  page: number;
  page_size: number;
  counts: OrderTabCounts;
  pending_stats: { awaiting_shipment: number };
}

// ---- 官方卖家中心风格：站点商品列表 ----
export type ProductTab =
  | 'all'
  | 'live'
  | 'review'
  | 'attention'
  | 'deactivated'
  | 'tikdraft'
  | 'deleted';

export interface ProductTabCounts {
  all: number;
  live: number;
  review: number;
  attention: number;
  deactivated: number;
  tikdraft: number;
  deleted: number;
}

export interface SiteProductSku {
  id: string;
  sku_code: string;
  tiktok_sku_id: string | null;
  attr_vals: unknown;
  price_sale: number | null;
  stock: number;
  image_url: string | null;
}

export interface SiteProductItem {
  id: string;
  title: string;
  main_image_url: string | null;
  currency: string;
  tiktok_product_id: string | null;
  tiktok_status: string | null;
  price_min: number | null;
  price_max: number | null;
  promo_price: number | null;
  stock_total: number;
  shop_name: string;
  updated_at: string;
  sku_count: number;
  sold_count: number;
  sales_amount: number | null;
  skus: SiteProductSku[];
}

export interface SiteProductsResult {
  items: SiteProductItem[];
  total: number;
  page: number;
  page_size: number;
  tab_counts: ProductTabCounts;
  soldout_count: number;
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

  setViewTenant('');}

export function getStoredUser(): User | null {
  const raw = localStorage.getItem(USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as User;
  } catch {
    return null;
  }
}

const VIEW_TENANT_KEY = 'kxx_view_tenant';

/** Platform-admin tenant view: when set, every API call carries the
 *  x-view-tenant header and the backend serves that tenant's data. */
export function getViewTenant(): string {
  try {
    return localStorage.getItem(VIEW_TENANT_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setViewTenant(id: string): void {
  try {
    if (id) localStorage.setItem(VIEW_TENANT_KEY, id);
    else localStorage.removeItem(VIEW_TENANT_KEY);
  } catch {
    /* storage unavailable */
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

export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = {
    ...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
    ...((options.headers as Record<string, string> | undefined) ?? {}),
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const vt = getViewTenant();
  if (vt) headers['x-view-tenant'] = vt;

  const resp = await fetch(path, { ...options, headers });
  if (resp.status === 401 && path.startsWith('/api/auth/')) {
    // Login/register failures are credential errors, not an expired session:
    // surface the server's message （邮箱或密码不正确） instead of the misleading
    // session-expired text.
    let msg = '邮箱或密码不正确';
    try {
      const b = (await resp.json()) as ApiEnvelope<unknown>;
      if (b?.msg) msg = b.msg;
    } catch {
      /* keep default */
    }
    throw new Error(msg);
  }
  if (resp.status === 401) {
    clearAuth();
    if (window.location.pathname !== '/login') {
      window.location.href = '/login';
    }
    throw new Error('登录已过期，请重新登录');
  }
  let body: ApiEnvelope<T>;
  try {
    if (resp.headers.get('Content-Type')?.startsWith('text/event-stream')) {
      // Caption requests send keep-alive comments and one final JSON event.
      const event = (await resp.text()).split(/\r?\n/).find(line => line.startsWith('data:'));
      if (!event) throw new Error();
      body = JSON.parse(event.slice(5)) as ApiEnvelope<T>;
    } else {
      body = (await resp.json()) as ApiEnvelope<T>;
    }
  } catch {
    throw new Error(`请求失败（HTTP ${resp.status}）`);
  }
  if (!resp.ok || !body || body.code !== 0) {
    throw new Error(body?.msg || `请求失败（HTTP ${resp.status}）`);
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


export interface ContentPost {
  linked_product?: {id:string;title:string} | null;
  id: string;
  creator_id: string | null;
  kind: string;
  caption: string;
  product_id_external: string;
  anchor_title: string;
  tiktok_video_id: string | null;
  status: string;
  precheck_status: string | null;
  error: string | null;
  file_id: string;
  payload?: { photo_object?:string|null; flow?: StudioFlow; business_account_id?:string|null; material_id?:string; image_urls?: string[]; source_url?: string; stored_media?: boolean; studio?: boolean; mode?: string; ai_task_id?: string|null; catalog_id?: string; product_title?: string; shop_name?: string; precheck?: boolean } | null;
  cover_url?: string | null;
  created_at: string;
}

export interface OptimizeRecord {
  id: string;
  status: string;
  before: { title: string; description: string };
  after: { title: string; description: string; used_words?: string[]; notes?: string } | null;
  created_at: string;
}

export interface AiTask {
  submission_uncertain?: boolean;
  remix_stage?:'original'|'smart'|'retry';
  remix_error?:string;
  studio_input?: VideoGeneration | null;
  id: string;
  kind: string;
  model: string;
  gateway_task_id: string | null;
  status: string;
  input_ref: string | null;
  result_url: string | null;
  error: string | null;
  created_at: string;
}

export type StudioFlow = 'shoppable' | 'traffic';
export interface VideoGeneration {
  person_id?:string;
  remix?:{source_id:string;video_id?:string;smart:boolean;brief:string;market?:string;language?:string};
  trend_refs?:string[];
  request_id: string;
  product_id?: string;
  flow?: StudioFlow;
  prompt: string;
  ratio: string;
  resolution: string;
  duration: number;
  first_frame?: string;
  last_frame?: string;
  model?: string;
  mode?: VideoMode;
  assets?: VideoAsset[];
}

export type VideoMode = 'text' | 'frames' | 'reference';
export type MediaKind = 'image' | 'video' | 'audio';
export interface VideoAsset { kind: MediaKind; url: string }
export interface VideoVariant { model:string; resolution:string; durations:number[]; capabilities?:VideoCapabilities }
export interface VideoCapabilities {
  max_reference_video_seconds?:number;
  modes:VideoMode[]; frames:number; images:number; videos:number; audio:number; total:number;
  requires_visual?:boolean; limit_sources?:string[]; reference_doc?:string;
  minimum?:[number,number,number]; video_edit?:{min_images:number;max_images:number};
}
export interface VideoProfile extends VideoCapabilities {
  variants?: VideoVariant[]; vendor?:string; vendor_icon?:string; icon?:string;
  id: string; ratios: string[]; resolutions: string[]; durations: number[];
}

export async function studioVideo(id: string, generated: boolean, signal?: AbortSignal): Promise<Blob> {
  const token = getToken(), tenant = getViewTenant();
  const response = await fetch(`/api/${generated ? 'ai/videos' : 'content/studio'}/${encodeURIComponent(id)}/media`, {
    signal, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(tenant ? { 'x-view-tenant': tenant } : {}) },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw Error(body?.msg || '视频读取失败');
  }
  return response.blob();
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
  authorizeApps: (kind = 'seller') => request<AuthorizeApp[]>('/api/shops/tiktok/apps?kind='+kind),
  tiktokAuthorizeUrl: (platformAppId: string) =>
    api.post<{ url: string }>('/api/shops/tiktok/authorize-url', {
      platform_app_id: platformAppId,
    }),
  refreshShopToken: (id: string) => api.post<Shop>(`/api/shops/${id}/refresh-token`),
  syncProducts: (id: string) =>
    api.post<{ job_id: string; status: string }>(`/api/shops/${id}/sync/products`),
  syncOrders: (id: string) =>
    api.post<{ job_id: string; status: string }>(`/api/shops/${id}/sync/orders`),

  creators: () => request<Creator[]>('/api/creators'),
  creatorAuthorizeUrl: (platformAppId: string) =>
    api.post<{ url: string }>('/api/creators/tiktok/authorize-url', {
      platform_app_id: platformAppId,
    }),
  refreshCreatorToken: (id: string) =>
    api.post<{ creator_id: string; refreshed: boolean }>(`/api/creators/${id}/refresh-token`),
  refreshCreatorProfile: (id: string) =>
    api.post<{ creator_id: string; username: string; avatar_url: string; selection_region: string }>(
      `/api/creators/${id}/refresh-profile`,
    ),

  creatorShowcase: (id: string, pageToken?: string) =>
    request<{ products?: ShowcaseProduct[]; next_page_token?: string }>(`/api/creators/${id}/showcase${qs({ page_token: pageToken })}`),
  creatorShopProducts: (id: string, q = '', pageToken?: string) =>
    request<unknown>(`/api/creators/${id}/shop-products${qs({ q, page_token: pageToken })}`),
  uploadContentVideo: async (creatorId: string, file: File) => {
    const fd = new FormData();
    fd.append('creator_id', creatorId);
    fd.append('file', file);
    const token = getToken();
    const resp = await fetch('/api/content/upload', {
      method: 'POST',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(getViewTenant() ? { 'x-view-tenant': getViewTenant() } : {}),
      },
      body: fd,
    });
    const body = (await resp.json().catch(() => null)) as { code?: number; msg?: string; data?: { file_id: string } } | null;
    if (!resp.ok || !body || body.code !== 0 || !body.data) {
      throw new Error(body?.msg || `上传失败（HTTP ${resp.status}）`);
    }
    return body.data;
  },
  deleteWork: (source:string,id:string) => request('/api/assets/works/'+encodeURIComponent(source)+'/'+encodeURIComponent(id),{method:'DELETE'}),
  deleteTask: (id:string) => request('/api/content/posts/'+encodeURIComponent(id),{method:'DELETE'}),
  deleteKnowledge: (id:string) => request('/api/assets/knowledge/'+encodeURIComponent(id),{method:'DELETE'}),
  taskMaterial: (id:string,signal:AbortSignal) => request<PublishMaterial>('/api/content/posts/'+encodeURIComponent(id)+'/material',{signal}),
  contentPosts: (params?: { history?:'true'; flow?:StudioFlow; status?: string; kind?: string; product_id?: string; tiktok_video_id?: string; offset?: number }) =>
    request<ContentPost[]>(`/api/content/posts${qs(params ?? {})}`),
  studioSubmit: (form: FormData) => request<{ id: string; status: string; warning?: string }>('/api/content/studio', { method: 'POST', body: form }),
  studioAction: (id: string, action: 'publish' | 'precheck', creator_id?: string,business_account_id?:string) =>
    api.post<{ id: string }>(`/api/content/studio/${id}/action`, { action, creator_id, business_account_id }),
  generateVideo: (input: VideoGeneration) => api.post<{ id: string }>('/api/ai/videos', input),
  generateVideoWithFiles: (form: FormData) => request<{ id: string }>('/api/ai/videos/with-files', {method:'POST',body:form}),
  videoModels: (cachedOnly=false) => request<{models:VideoProfile[];source:'gateway'|'presets';syncing?:boolean;synced_at?:string;duration_ms?:number;error?:string}>('/api/ai/video-models'+(cachedOnly?'?cached_only=true':'')),
  createContentPostFromLink: (body: {
    creator_id: string;
    url: string;
    title: string;
    product_id: string;
    anchor_title: string;
    precheck: boolean;
  }) => api.post<{ id: string; status: string }>('/api/content/posts/from-link', body),
  createContentPost: (body: {
    creator_id: string;
    file_id: string;
    title: string;
    product_id: string;
    anchor_title: string;
    precheck: boolean;
  }) => api.post<{ id: string; status: string }>('/api/content/posts', body),
  refreshContentPostStatus: (id: string) =>
    api.post<{ id: string; status: string }>(`/api/content/posts/${id}/refresh-status`),

  analyticsShopPerformance: (shopId: string, start: string, end: string) =>
    request<unknown>(`/api/analytics/shop-performance?shop_id=${shopId}&start_date=${start}&end_date=${end}`),
  analyticsShopProducts: (shopId: string, start: string, end: string) =>
    request<unknown>(`/api/analytics/shop-products?shop_id=${shopId}&start_date=${start}&end_date=${end}`),
  analyticsShopVideos: (shopId: string, start: string, end: string) =>
    request<unknown>(`/api/analytics/shop-videos?shop_id=${shopId}&start_date=${start}&end_date=${end}`),
  analyticsBestselling: (
    shopId: string,
    kind: string,
    date: string,
    timeSlot = '7D',
    authorType?: string,
  ) =>
    request<unknown>(
      `/api/analytics/bestselling?shop_id=${shopId}&kind=${kind}&date=${date}&time_slot=${timeSlot}${authorType ? `&author_type=${authorType}` : ''}`,
    ),
  analyticsLiveRoom: (creatorId: string, liveId: string) =>
    request<unknown>(`/api/analytics/live-room?creator_id=${creatorId}&live_id=${encodeURIComponent(liveId)}`),
  creatorMedia: (shopId: string, openId: string, name: string) =>
    request<{ image_url?: string; username?: string; status: string; source?: string; message?: string }>(`/api/analytics/creator-media${qs({ shop_id: shopId, open_id: openId || undefined, name: name || undefined })}`),

  financeStatements: (shopId: string, days = 30) =>
    request<unknown>(`/api/finance/statements?shop_id=${shopId}&days=${days}`),
  financePayments: (shopId: string, days = 30) =>
    request<unknown>(`/api/finance/payments?shop_id=${shopId}&days=${days}`),
  financeWithdrawals: (shopId: string) =>
    request<unknown>(`/api/finance/withdrawals?shop_id=${shopId}`),

  optimizeContext: (id: string, local=false) =>
    request<{
      product: { id: string; title: string; description: string; model_description?:string; status: string; scope: string; tiktok_product_id: string | null };
      official: Record<string, unknown>;
    }>(`/api/products/${id}/optimize/context${local?"?local=true":""}`),
  optimizeGenerate: (id:string,body:{confirmed:true;system_prompt:string;reference_inputs:Record<string,string>;template_html?:string},signal:AbortSignal) =>
    request<{
      record_id: string;
      after: { title: string; description: string };
      used_words: string[];
      notes: string;
      warnings: string[];
    }>(`/api/products/${id}/optimize/generate`, {method:'POST',body:JSON.stringify(body),signal}),
  optimizeRecords: (id: string) => request<{ items: OptimizeRecord[] }>(`/api/products/${id}/optimize/records`),
  optimizeApply: (rid: string, title: string, description: string) =>
    api.post<{ applied: boolean; warnings: string[] }>(`/api/optimize/records/${rid}/apply`, { title, description }),
  optimizeSaveDraft: (rid: string, title: string, description: string) =>
    api.post<{ saved: boolean }>(`/api/optimize/records/${rid}/draft`, { title, description }),
  optimizeRollback: (rid: string) => api.post<{ rolled_back: boolean }>(`/api/optimize/records/${rid}/rollback`),
  aiSettings: () =>
    request<{
      base_url: string;
      api_key_masked: string;
      has_api_key: boolean;
      text_model: string;
      image_model: string;
      video_model: string;
      budget_monthly: number | null;
    }>('/api/ai/settings'),
  saveAiSettings: (body: {
    base_url: string;
    api_key?: string;
    text_model: string;
    image_model: string;
    video_model: string;
    budget_monthly: number | null;
  }) =>
    request<{
      base_url: string;
      api_key_masked: string;
      has_api_key: boolean;
      text_model: string;
      image_model: string;
      video_model: string;
      budget_monthly: number | null;
    }>('/api/ai/settings', { method: 'PUT', body: JSON.stringify(body) }),
  testAiSettings: () => api.post<{ reply: string; model: string }>('/api/ai/settings/test'),
  aiTasks: (params?: { flow?:StudioFlow; product_id?: string; offset?: number; studio?: 'true' }) => request<{ items: AiTask[] }>(`/api/ai/tasks${qs(params ?? {})}`),
  supportConversations: (shopId: string, pageToken?: string) =>
    request<unknown>(
      `/api/support/conversations?shop_id=${shopId}${pageToken ? `&page_token=${encodeURIComponent(pageToken)}` : ''}`,
    ),
  supportMessages: (shopId: string, cid: string, pageToken?: string) =>
    request<unknown>(
      `/api/support/conversations/${encodeURIComponent(cid)}/messages?shop_id=${shopId}${pageToken ? `&page_token=${encodeURIComponent(pageToken)}` : ''}`,
    ),
  supportMarkRead: (shopId: string, cid: string) =>
    api.post<unknown>(`/api/support/conversations/${encodeURIComponent(cid)}/read`, { shop_id: shopId }),
  supportSend: (shopId: string, cid: string, text: string) =>
    api.post<unknown>(`/api/support/conversations/${encodeURIComponent(cid)}/send`, { shop_id: shopId, text }),
  opsDeleteProduct: (id: string) => api.post<unknown>(`/api/ops/products/${id}/delete`),
  opsRecoverProduct: (id: string) => api.post<unknown>(`/api/ops/products/${id}/recover`),
  opsDeactivateActivity: (shopId: string, activityId: string) =>
    api.post<unknown>(`/api/ops/promotions/${shopId}/activities/${encodeURIComponent(activityId)}/deactivate`),
  opsRemoveActivityProducts: (shopId: string, activityId: string, productIds: string[]) =>
    api.post<unknown>(`/api/ops/promotions/${shopId}/activities/${encodeURIComponent(activityId)}/remove-products`, {
      product_ids: productIds,
    }),
  opsCombinePackages: (orderId: string, packageIds: string[]) =>
    api.post<unknown>(`/api/ops/orders/${orderId}/packages/combine`, { package_ids: packageIds }),
  opsUncombinePackage: (orderId: string, packageId: string) =>
    api.post<unknown>(`/api/ops/orders/${orderId}/packages/uncombine`, { package_id: packageId }),
  opsDeliverPackages: (orderId: string, body: unknown) =>
    api.post<unknown>(`/api/ops/orders/${orderId}/packages/deliver`, body),

  products: (params: {
    status?: string;
    shop_id?: string;
    q?: string;
    page?: number;
    page_size?: number;
  }) => request<PageResult<ProductListItem>>(`/api/products${qs(params)}`),
  /** 官方卖家中心风格站点商品列表（按 TikTok 生命周期 tab） */
  productsOfficial: (params: {
    tab?: string;
    shop_id?: string;
    q?: string;
    page?: number;
    page_size?: number;
    sort?: string;
    stock?: string;
    price_min?: number;
    price_max?: number;
    quality?: string;
  }) => request<SiteProductsResult>(`/api/products${qs(params)}`),
  product: (id: string) => request<ProductDetail>(`/api/products/${id}`),
  cloneProduct: (id: string, request_id: string) =>
    api.post<{ id: string }>(`/api/products/${id}/clone`, {request_id}),
  editProduct: (
    id: string,
    body: {
      title?: string;
      description?: string;
      description_html?: string;
      skus?: { sku_id: string; price?: number; stock?: number }[];
      attributes?: {
        id: string;
        name?: string;
        values: { id?: string; name: string }[];
      }[];
      package?: {
        weight_value?: string;
        weight_unit?: string;
        length?: string;
        width?: string;
        height?: string;
        dim_unit?: string;
      };
      compliance?: Record<string, boolean>;
      local_only?: boolean;
    },
  ) => api.post<EditProductResult>(`/api/products/${id}/edit`, body),
  optimizerProducts: (params: {
    shop_id?: string;
    q?: string;
    page?: number;
    page_size?: number;
    quality?: string;
    issue?: string;
  }) =>
    request<OptimizerResult>(`/api/optimizer/products${qs(params)}`),
  oppFavorites: (kind?: string) =>
    request<{ items: OppFavorite[] }>(`/api/opportunities/favorites${qs({ kind })}`),
  oppFavoriteAdd: (body: {
    kind: string;
    item_key: string;
    payload?: Record<string, unknown>;
    status?: string;
  }) => api.post<{ id: string }>('/api/opportunities/favorites', body),
  oppFavoriteRemove: (kind: string, itemKey: string) =>
    request<{ removed: number }>(
      `/api/opportunities/favorites${qs({ kind, item_key: itemKey })}`,
      { method: 'DELETE' },
    ),
  oppKeywords: (shopId: string) =>
    request<{ keywords: OppKeyword[]; products_checked?: number; note?: string }>(
      `/api/opportunities/keywords${qs({ shop_id: shopId })}`,
    ),
  assetWorks: (offset = 0) => request<{ items: WorkAsset[]; more: boolean }>(`/api/assets/works?offset=${offset}`),
  materialSelection: (source:string,id:string,signal?:AbortSignal) =>
    request<Omit<PublishMaterial,'urls'|'expires_at'>>('/api/assets/materials/'+encodeURIComponent(source)+'/'+encodeURIComponent(id),{signal}),
  material: (source: string, id: string, signal?: AbortSignal) =>
    request<PublishMaterial>(`/api/assets/materials/${encodeURIComponent(source)}/${encodeURIComponent(id)}`, {method:'POST',signal}),
  uploadMaterial: (file: File) => {
    const body = new FormData();
    body.set('file', file);
    return request<PublishMaterial>('/api/assets/upload', {method:'POST',body});
  },
  brands: () => request<{ items: BrandProfile[] }>('/api/assets/brands'),
  brandCreate: (body: BrandBody) =>
    api.post<{ id: string }>('/api/assets/brands', body),
  brandUpdate: (id: string, body: BrandBody) =>
    request<{ updated: number }>(`/api/assets/brands/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  brandDelete: (id: string) =>
    request<{ removed: number }>(`/api/assets/brands/${id}`, { method: 'DELETE' }),
  knowledgeGet: (productId: string) =>
    request<ProductKnowledge>(`/api/assets/knowledge/${productId}`),
  knowledgePut: (
    productId: string,
    body: Omit<ProductKnowledge, 'product_id' | 'updated_at'>,
  ) =>
    request<{ saved: boolean }>(`/api/assets/knowledge/${productId}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  publishProduct: (id: string) => api.post<{ tiktok_product_id: string }>(`/api/products/${id}/publish`),
  setProductStatus: (id: string, status: ProductStatus) =>
    api.patch<ProductDetail>(`/api/products/${id}/status`, { status }),

  orders: (params: {
    shop_id?: string;
    status?: string;
    q?: string;
    page?: number;
    page_size?: number;
  }) => request<PageResult<OrderListItem>>(`/api/orders${qs(params)}`),
  /** 官方卖家中心风格订单列表（带 tab / counts / pending_stats / 物流字段） */
  ordersOfficial: (params: {
    tab?: string;
    shop_id?: string;
    q?: string;
    page?: number;
    page_size?: number;
  }) => request<OfficialOrdersResult>(`/api/orders${qs(params)}`),
  order: (id: string) => request<OrderDetail>(`/api/orders/${id}`),
  refreshRecipient: (id: string) =>
    request<RecipientInfo>(`/api/orders/${id}/recipient/refresh`, { method: 'POST' }),

  syncJobs: () => request<PageResult<SyncJob> | SyncJob[]>('/api/sync-jobs'),

  apiLogs: (params: { success?: string; q?: string }) =>
    request<PageResult<ApiLog>>(`/api/api-logs${qs(params)}`),
  webhookEvents: () => request<PageResult<WebhookEvent>>('/api/webhook-events'),

  // 平台超管（仅 is_platform_admin 的 JWT 可用）
  adminOverview: () => request<AdminOverview>('/api/admin/overview'),
  adminTenants: () => request<AdminTenant[]>('/api/admin/tenants'),
  menuConfig: () => request<{ disabled_keys: string[] }>('/api/menu-config'),
  adminMenuConfig: () =>
    request<{ items: { scope: string; menu_key: string }[] }>('/api/admin/menu-config'),
  adminMenuConfigSet: (scope: string, menu_key: string, disabled: boolean) =>
    request<{ scope: string; menu_key: string; disabled: boolean }>('/api/admin/menu-config', {
      method: 'PUT',
      body: JSON.stringify({ scope, menu_key, disabled }),
    }),
  adminRotateTenantPluginKey: (tenantId: string) =>
    api.post<{ plugin_api_key: string; plugin_api_key_prefix: string }>(
      `/api/admin/tenants/${tenantId}/plugin-key/rotate`,
    ),
  adminShops: () => request<AdminShop[]>('/api/admin/shops'),
  adminProducts: (params: { status?: string; q?: string }) =>
    request<PageResult<AdminProduct>>(`/api/admin/products${qs(params)}`),
  adminOrders: (params: { q?: string }) =>
    request<PageResult<AdminOrder>>(`/api/admin/orders${qs(params)}`),
  adminApiLogs: (params: { success?: string; q?: string }) =>
    request<PageResult<AdminApiLog>>(`/api/admin/api-logs${qs(params)}`),
  adminWebhookEvents: () => request<PageResult<AdminWebhookEvent>>('/api/admin/webhook-events'),
  adminSyncJobs: () => request<PageResult<AdminSyncJob>>('/api/admin/sync-jobs'),
  adminScheduler: () => request<PageResult<SchedulerItem>>('/api/admin/scheduler'),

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

const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: '$',
  CNY: '¥',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  KRW: '₩',
  SGD: 'S$',
  AUD: 'A$',
  CAD: 'C$',
  HKD: 'HK$',
  THB: '฿',
  VND: '₫',
  MYR: 'RM',
  IDR: 'Rp',
  PHP: '₱',
};

/** 货币符号（未知币种回退为币种代码） */
export function currencySymbol(currency: string | null | undefined): string {
  if (!currency) return '';
  return CURRENCY_SYMBOLS[currency.toUpperCase()] ?? `${currency} `;
}

/** 金额：货币符号 + 两位小数，如 $21.05 */
export function formatMoney(
  currency: string | null | undefined,
  amount: number | null | undefined,
): string {
  if (amount === null || amount === undefined) return '-';
  return `${currencySymbol(currency)}${amount.toFixed(2)}`;
}

/** 时间格式化为 YYYY-MM-DD HH:mm（官方列表风格） */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '-';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 把 attr_vals（可能是对象/字符串）渲染为可读文本 */
export function attrValsText(value: unknown): string {
  if (value === null || value === undefined) return '-';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(attrValsText).join(' / ');
  if (typeof value === 'object') {
    const pair = value as Record<string, unknown>;
    if (typeof pair.attrName === 'string' && pair.attrVal != null) return `${pair.attrName}: ${String(pair.attrVal)}`;
    return Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => `${k}: ${attrValsText(v)}`)
      .join('，');
  }
  return String(value);
}

/** Image URL for direct browser loading. Per Elon (2026-12-04) the user's
 *  browser can reach TikTok's image CDNs directly, so images are NOT routed
 *  through the ERP's /img-proxy anymore (the backend endpoint stays, unused
 *  by the frontend). The only rewrite kept: http CDN URLs are upgraded to
 *  https, because the ERP is served over https and browsers block plain-http
 *  images as mixed content. */
export function imgSrc(u: string | null | undefined): string {
  if (!u) return '';
  try {
    const url = new URL(u);
    const cdn = /(^|\.)(ibyteimg\.com|byteimg\.com|tiktokcdn\.com|tiktokcdn-us\.com|ttcdn\.com|ttcdn-us\.com|snssdk\.com|muscdn\.com|ibytedtos\.com)$/;
    if (cdn.test(url.hostname) && url.protocol === 'http:') {
      url.protocol = 'https:';
      return url.toString();
    }
  } catch {
    /* not an absolute URL: pass through */
  }
  return u;
}

/**
 * Extract an image URL from an analytics/API record. TikTok returns image
 * fields in several shapes: a plain URL string, or an object like
 * product_image: { urls: [...], thumb_urls: [...] } (verified live on the
 * bestselling endpoint, 2026-11-25), or an array of either. Checks the
 * common field names first, then falls back to any nested urls/thumb_urls.
 */
export function extractImageUrl(o: Record<string, unknown>): string {
  const fromValue = (v: unknown): string => {
    if (typeof v === 'string') return v.startsWith('http') ? v : '';
    if (Array.isArray(v)) {
      for (const el of v) {
        const s = fromValue(el);
        if (s) return s;
      }
      return '';
    }
    if (v && typeof v === 'object') {
      const r = v as Record<string, unknown>;
      return (
        fromValue(r['urls']) ||
        fromValue(r['thumb_urls']) ||
        fromValue(r['url']) ||
        fromValue(r['cover']) ||
        fromValue(r['cover_url'])
      );
    }
    return '';
  };
  const keys = [
    'product_image',
    'cover_url',
    'cover',
    'image_url',
    'main_image_url',
    'product_image_url',
    'image',
    'images',
    'thumbnail_url',
    'thumbnail',
    'avatar_url',
    'avatar',
  ];
  for (const k of keys) {
    const s = fromValue(o[k]);
    if (s) return s;
  }
  for (const v of Object.values(o)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const s = fromValue(v);
      if (s) return s;
    }
  }
  return '';
}
