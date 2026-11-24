import { NavLink, Navigate, Outlet, Route, Routes, useNavigate } from 'react-router-dom';
import { clearAuth, getStoredTenant, getStoredUser, getToken } from './api';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Platforms from './pages/Platforms';
import Shops from './pages/Shops';
import Creators from './pages/Creators';
import Content from './pages/Content';
import DataCenter from './pages/DataCenter';
import Finance from './pages/Finance';
import Support from './pages/Support';
import Products from './pages/Products';
import ProductDetail from './pages/ProductDetail';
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

function Layout() {
  const navigate = useNavigate();
  const user = getStoredUser();
  const tenant = getStoredTenant();
  const isAdmin = !!user?.is_platform_admin;

  function logout() {
    clearAuth();
    navigate('/login', { replace: true });
  }

  const navClass = ({ isActive }: { isActive: boolean }) => (isActive ? 'active' : '');

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">跨西行 ERP</div>
        <nav>
          {isAdmin && (
            <>
              <NavLink to="/" end className={navClass}>
                概览
              </NavLink>
              <NavLink to="/platforms" className={navClass}>
                平台管理
              </NavLink>
            </>
          )}
          <NavLink to="/shops" className={navClass}>
            店铺授权
          </NavLink>
          <NavLink to="/creators" className={navClass}>
            达人账号
          </NavLink>
          <NavLink to="/content" className={navClass}>
            内容发布
          </NavLink>
          <NavLink to="/data" className={navClass}>
            数据中心
          </NavLink>
          <NavLink to="/finance" className={navClass}>
            财务
          </NavLink>
          <NavLink to="/support" className={navClass}>
            客服工作台
          </NavLink>
          <NavLink to="/products" className={navClass}>
            商品列表
          </NavLink>
          <NavLink to="/orders" className={navClass}>
            订单列表
          </NavLink>
          {isAdmin && (
            <>
              <NavLink to="/sync-jobs" className={navClass}>
                同步任务
              </NavLink>
              <NavLink to="/api-logs" className={navClass}>
                API 日志
              </NavLink>
              <NavLink to="/webhooks" className={navClass}>
                Webhook 事件
              </NavLink>
              <NavLink to="/tenant" className={navClass}>
                租户设置
              </NavLink>
              <div className="nav-group">平台管理</div>
              <NavLink to="/admin" end className={navClass}>
                平台总览
              </NavLink>
              <NavLink to="/admin/tenants" className={navClass}>
                全部租户
              </NavLink>
              <NavLink to="/admin/shops" className={navClass}>
                全部店铺
              </NavLink>
              <NavLink to="/admin/products" className={navClass}>
                全部产品
              </NavLink>
              <NavLink to="/admin/orders" className={navClass}>
                全部订单
              </NavLink>
              <NavLink to="/admin/api-logs" className={navClass}>
                API 日志（平台）
              </NavLink>
              <NavLink to="/admin/webhooks" className={navClass}>
                Webhook（平台）
              </NavLink>
              <NavLink to="/admin/sync-jobs" className={navClass}>
                同步任务（平台）
              </NavLink>
              <NavLink to="/admin/scheduler" className={navClass}>
                调度状态
              </NavLink>
            </>
          )}
        </nav>
        <div className="side-foot">erp.kuaxixing.com</div>
      </aside>
      <div className="main">
        <header className="topbar">
          <span className="tenant-name">{tenant?.name ?? '跨西行 ERP'}</span>
          <span className="user-box">
            <span>{user?.email ?? ''}</span>
            <button className="btn small" onClick={logout}>
              退出登录
            </button>
          </span>
        </header>
        <div className="content">
          <Outlet />
        </div>
      </div>
    </div>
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
          <Route path="/data" element={<DataCenter />} />
          <Route path="/finance" element={<Finance />} />
          <Route path="/support" element={<Support />} />
          <Route path="/products" element={<Products />} />
          <Route path="/products/:id" element={<ProductDetail />} />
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
