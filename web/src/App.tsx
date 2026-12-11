import { PreviewDock } from './PreviewDock';
import { useEffect, useState } from 'react';
import { NavLink, Navigate, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { api, clearAuth, getStoredTenant, getStoredUser, getToken, getViewTenant, setViewTenant } from './api';
import type { AdminTenant } from './api';
import { SelectionTranslator } from './SelectionTranslator';
import { languages } from './translationLanguage';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Platforms from './pages/Platforms';
import Shops from './pages/Shops';
import Creators from './pages/Creators';
import Content from './pages/Content';
import DataCenter from './pages/DataCenter';
import Finance from './pages/Finance';
import Support from './pages/Support';
import AiSettings from './pages/AiSettings';
import AiTasks from './pages/AiTasks';
import Optimize from './pages/Optimize';
import Products from './pages/Products';
import ProductDetail from './pages/ProductDetail';
import ProductEdit from './pages/ProductEdit';
import Optimizer from './pages/Optimizer';
import Opportunities from './pages/Opportunities';
import Pricing from './pages/Pricing';
import Ratings from './pages/Ratings';
import MediaCenter from './pages/MediaCenter';
import Inventory from './pages/Inventory';
import Growth from './pages/Growth';
import SearchOpt from './pages/SearchOpt';
import MenuConfig from './pages/MenuConfig';
import Trending from './pages/Trending';
import ContentOps from './pages/ContentOps';
import Assets from './pages/Assets';
import Orders from './pages/Orders';
import TenantPage from './pages/Tenant';
import SyncJobs from './pages/SyncJobs';
import ApiLogs from './pages/ApiLogs';
import WebhookEvents from './pages/WebhookEvents';
import AdminOverview from './pages/admin/AdminOverview';
import AdminTenants from './pages/admin/AdminTenants';
import AdminShops from './pages/admin/AdminShops';
import AdminProducts from './pages/admin/AdminProducts';
import AdminOrders from './pages/admin/AdminOrders';
import AdminScheduler from './pages/admin/AdminScheduler';

function RequireAuth() {
  if (!getToken()) return <Navigate to="/login" replace />;
  return <Outlet />;
}

function RequireAdmin() {
  if (!getStoredUser()?.is_platform_admin) return <Navigate to="/shops" replace />;
  return <Outlet />;
}

/** 首页落点：超管看总览，普通租户直接进店铺页 */
function Home() {
  if (!getStoredUser()?.is_platform_admin) return <Navigate to="/shops" replace />;
  return <Dashboard />;
}

export interface MenuItem {
  to: string;
  label: string;
  end?: boolean;
}
export interface MenuGroup {
  label: string;
  items: MenuItem[];
}

export const TENANT_GROUPS: MenuGroup[] = [
  { label: '店铺', items: [
    { to: '/shops', label: '店铺授权' },
    { to: '/creators', label: '达人账号' },
  ]},
  {
    label: '商品',
    items: [
      { to: '/products', label: '商品管理' },
      { to: '/optimizer', label: '商品优化工具' },
      { to: '/opportunities', label: '商品机会' },
      { to: '/pricing', label: '定价机会' },
      { to: '/ratings', label: '商品评分' },
      { to: '/media', label: '媒体中心' },
      { to: '/inventory', label: '管理库存' },
      { to: '/growth', label: '商品成长' },
      { to: '/search-opt', label: '搜索优化' },
    ],
  },
  { label: '订单', items: [{ to: '/orders', label: '订单列表' }] },
  {
    label: '内容',
    items: [
      { to: '/trending', label: '潜力热榜' },
      { to: '/content', label: '创作发布' },
      { to: '/content-ops', label: '内容运营' },
      { to: '/assets', label: '资产资料' },
    ],
  },
  { label: '数据', items: [
    { to: '/data', label: '数据中心' },
    { to: '/finance', label: '财务' },
  ]},
  { label: '客服', items: [{ to: '/support', label: '客服工作台' }] },
  { label: 'AI', items: [
    { to: '/ai-settings', label: 'AI 设置' },
    { to: '/ai-tasks', label: 'AI 任务' },
  ]},
];

const ADMIN_GROUPS: MenuGroup[] = [
  { label: '平台管理', items: [
    { to: '/', label: '概览', end: true },
    { to: '/admin', label: '平台总览', end: true },
    { to: '/admin/tenants', label: '全部租户' },
    { to: '/admin/shops', label: '全部店铺' },
    { to: '/admin/products', label: '全部产品' },
    { to: '/admin/orders', label: '全部订单' },
    { to: '/admin/scheduler', label: '调度状态' },
    { to: '/platforms', label: '平台配置' },
    { to: '/admin/menu-config', label: '菜单权限' },
    { to: '/tenant', label: '租户设置' },
  ]},
  { label: '系统日志', items: [
    { to: '/admin/api-logs', label: 'API 日志（平台）' },
    { to: '/admin/webhooks', label: 'Webhook（平台）' },
    { to: '/admin/sync-jobs', label: '同步任务（平台）' },
    { to: '/api-logs', label: 'API 日志' },
    { to: '/webhooks', label: 'Webhook 事件' },
    { to: '/sync-jobs', label: '同步任务' },
  ]},
];

function itemActive(pathname: string, item: MenuItem): boolean {
  if (item.end) return pathname === item.to;
  return pathname === item.to || pathname.startsWith(item.to + '/');
}

function Layout() {
  const navigate = useNavigate();
  const location = useLocation();
  const user = getStoredUser();
  const tenant = getStoredTenant();
  const isAdmin = !!user?.is_platform_admin;
  const [tenants, setTenants] = useState<AdminTenant[]>([]);
  const viewTenant = getViewTenant();
  const targetKey='erp.translation.'+(viewTenant || tenant?.id || '')+'.'+(user?.id || '');
  const [translationTarget,setTranslationTarget]=useState(()=>{const v=localStorage.getItem(targetKey);return v && Object.prototype.hasOwnProperty.call(languages,v)?v:'zh';});
  function chooseLanguage(code:string){if(Object.prototype.hasOwnProperty.call(languages,code)){localStorage.setItem(targetKey,code);setTranslationTarget(code);}}
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const [disabledKeys, setDisabledKeys] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!isAdmin) return;
    api
      .adminTenants()
      .then(setTenants)
      .catch(() => undefined);
  }, [isAdmin]);

  // Menu permission config (platform admin): effective disabled keys for
  // this user (global + tenant). Refetched on navigation so changes made
  // in the config page apply immediately; the user menu closes on nav too.
  useEffect(() => {
    setUserMenuOpen(false);
    setOpenGroup(null);
    api
      .menuConfig()
      .then((r) => setDisabledKeys(new Set(r.disabled_keys)))
      .catch(() => undefined);
  }, [location.pathname]);

  useEffect(() => {
    const dismiss = (event: MouseEvent) => {
      if (!(event.target as Element).closest('.menu-group')) setOpenGroup(null);
      if (!(event.target as Element).closest('.topnav-right')) setUserMenuOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpenGroup(null); setUserMenuOpen(false); }
    };
    document.addEventListener('mousedown', dismiss);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('mousedown', dismiss); document.removeEventListener('keydown', escape); };
  }, []);

  const groupDisabled = (g: MenuGroup) => disabledKeys.has(`g:${g.label}`);
  const itemDisabled = (g: MenuGroup, it: MenuItem) =>
    groupDisabled(g) || disabledKeys.has(`i:${it.to}`);

  function logout() {
    clearAuth();
    navigate('/login', { replace: true });
  }

  function changeViewTenant(id: string) {
    setViewTenant(id);
    window.location.reload();
  }

  const visibleTenantGroups = TENANT_GROUPS.filter((g) => !groupDisabled(g))
    .map((g) => ({ ...g, items: g.items.filter((it) => !itemDisabled(g, it)) }))
    .filter((g) => g.items.length > 0);
  const groups = isAdmin ? [...visibleTenantGroups, ...ADMIN_GROUPS] : visibleTenantGroups;
  const currentEntry = TENANT_GROUPS.flatMap((g) =>
    g.items.map((it) => ({ g, it })),
  ).find(({ it }) => itemActive(location.pathname, it));
  const currentBlocked = currentEntry ? itemDisabled(currentEntry.g, currentEntry.it) : false;
  const viewTenantName = viewTenant ? tenants.find((t) => t.id === viewTenant)?.name : undefined;

  return (
    <PreviewDock key={viewTenant || "own"}><div className="layout">
      <header className="topnav">
        <div className="topnav-inner">
          <div className="brand">跨西行 ERP</div>
          <nav className="mainmenu">
            {groups.map((g) =>
              g.items.length === 1 ? (
                <NavLink
                  key={g.label}
                  to={g.items[0].to}
                  end={g.items[0].end}
                  className={({ isActive }) => `menu-top${isActive ? ' active' : ''}`}
                >
                  {g.items[0].label}
                </NavLink>
              ) : (
                <div
                  key={g.label}
                  className={`menu-group${g.items.some((it) => itemActive(location.pathname, it)) ? ' active' : ''}`}
                  data-open={openGroup === g.label}
                  onMouseEnter={() => setOpenGroup(g.label)}
                  onMouseLeave={() => setOpenGroup(null)}
                  onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOpenGroup(null); }}
                >
                  <button type="button" className="menu-top" aria-expanded={openGroup === g.label} aria-controls={`menu-${g.label}`} onClick={() => setOpenGroup(g.label)}>
                    {g.label}
                    <span className="caret">▾</span>
                  </button>
                  <div id={`menu-${g.label}`} className="submenu">
                    {g.items.map((it) => (
                      <NavLink key={it.to + it.label} to={it.to} end={it.end} className={({ isActive }) => (isActive ? 'active' : '')}>
                        {it.label}
                      </NavLink>
                    ))}
                  </div>
                </div>
              ),
            )}
          </nav>
          <div className="topnav-right">
            <span className="sc-menu-wrap">
              <button className="user-chip" aria-expanded={userMenuOpen} aria-label="账号菜单" onClick={() => setUserMenuOpen(!userMenuOpen)} title={user?.email ?? ''}>
                <span className="user-avatar">{(user?.email ?? '?').slice(0, 1).toUpperCase()}</span>
                <span className="user-chip-name">
                  {viewTenant ? `视角·${viewTenantName ?? '…'}` : (user?.email?.split('@')[0] ?? '')}
                </span>
                <span className="user-chip-caret">▾</span>
              </button>
              {userMenuOpen && (
                <>
                  <div className="menu-overlay" onClick={() => setUserMenuOpen(false)} />
                  <div className="sc-menu align-right user-menu">
                    <div className="user-menu-head">
                      <div className="user-menu-email">{user?.email ?? ''}</div>
                      <div className="sub-text">
                        {isAdmin ? '平台超管' : '租户用户'} · {tenant?.name ?? ''}
                        {viewTenant ? ` · 视角：${viewTenantName ?? '…'}` : ''}
                      </div>
                    </div>
                    {isAdmin && (
                      <label className="view-switch user-menu-switch" title="以所选租户的视角查看全部业务页面">
                        租户视角
                        <select value={viewTenant} onChange={(e) => changeViewTenant(e.target.value)}>
                          <option value="">平台自身</option>
                          {tenants
                            .filter((t) => t.id !== tenant?.id)
                            .map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.name}
                              </option>
                            ))}
                        </select>
                      </label>
                    )}
                    <label className="view-switch user-menu-switch">划词翻译语言<select aria-label="默认翻译目标语言" value={translationTarget} onChange={e=>chooseLanguage(e.target.value)}>
                      {Object.entries(languages).map(([code,name])=><option value={code} key={code}>{name}</option>)}</select></label>
                    <div className="sc-menu-sep" />
                    <button onClick={logout}>退出登录</button>
                  </div>
                </>
              )}
            </span>
          </div>
        </div>
      </header>
      <main className="content-wrap">
        <div className="content">
          {currentBlocked ? (
            <div className="card" style={{ textAlign: 'center', padding: 40 }}>
              <h3 style={{ marginTop: 0 }}>该功能已被禁用</h3>
              <p className="muted">
                「{currentEntry?.it.label}」已被平台管理员在菜单权限配置中禁用（全局或针对当前租户）。
                如需使用请联系平台管理员开启。
              </p>
            </div>
          ) : (
            <Outlet />
          )}
        </div>
      </main>
      <SelectionTranslator key={location.pathname+location.search+location.hash+targetKey} target={translationTarget} onTarget={chooseLanguage}/>
    </div></PreviewDock>
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route element={<RequireAuth />}>
        <Route element={<Layout />}>
          <Route path="/" element={<Home />} />
          <Route path="/shops" element={<Shops />} />
          <Route path="/creators" element={<Creators />} />
          <Route path="/content" element={<Content />} />
          <Route path="/trending" element={<Trending />} />
          <Route path="/content-ops" element={<ContentOps />} />
          <Route path="/assets" element={<Assets />} />
          <Route path="/data" element={<DataCenter />} />
          <Route path="/finance" element={<Finance />} />
          <Route path="/support" element={<Support />} />
          <Route path="/ai-settings" element={<AiSettings />} />
          <Route path="/ai-tasks" element={<AiTasks />} />
          <Route path="/products" element={<Products />} />
          <Route path="/products/:id" element={<ProductDetail />} />
          <Route path="/products/:id/edit" element={<ProductEdit />} />
          <Route path="/products/:id/optimize" element={<Optimize />} />
          <Route path="/optimizer" element={<Optimizer />} />
          <Route path="/opportunities" element={<Opportunities />} />
          <Route path="/pricing" element={<Pricing />} />
          <Route path="/ratings" element={<Ratings />} />
          <Route path="/media" element={<MediaCenter />} />
          <Route path="/inventory" element={<Inventory />} />
          <Route path="/growth" element={<Growth />} />
          <Route path="/search-opt" element={<SearchOpt />} />
          <Route path="/orders" element={<Orders />} />
          <Route element={<RequireAdmin />}>
            <Route path="/platforms" element={<Platforms />} />
            <Route path="/sync-jobs" element={<SyncJobs />} />
            <Route path="/api-logs" element={<ApiLogs />} />
            <Route path="/webhooks" element={<WebhookEvents />} />
            <Route path="/tenant" element={<TenantPage />} />
          </Route>
          <Route element={<RequireAdmin />}>
            <Route path="/admin" element={<AdminOverview />} />
            <Route path="/admin/tenants" element={<AdminTenants />} />
            <Route path="/admin/menu-config" element={<MenuConfig />} />
            <Route path="/admin/shops" element={<AdminShops />} />
            <Route path="/admin/products" element={<AdminProducts />} />
            <Route path="/admin/orders" element={<AdminOrders />} />
            <Route path="/admin/api-logs" element={<ApiLogs admin />} />
            <Route path="/admin/webhooks" element={<WebhookEvents admin />} />
            <Route path="/admin/sync-jobs" element={<SyncJobs admin />} />
            <Route path="/admin/scheduler" element={<AdminScheduler />} />
          </Route>
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
