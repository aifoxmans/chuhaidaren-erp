import { NavLink, Navigate, Outlet, Route, Routes, useNavigate } from 'react-router-dom';
import { clearAuth, getStoredTenant, getStoredUser, getToken } from './api';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Platforms from './pages/Platforms';
import Shops from './pages/Shops';
import Products from './pages/Products';
import ProductDetail from './pages/ProductDetail';
import Orders from './pages/Orders';
import TenantPage from './pages/Tenant';

function RequireAuth() {
  if (!getToken()) return <Navigate to="/login" replace />;
  return <Outlet />;
}

function Layout() {
  const navigate = useNavigate();
  const user = getStoredUser();
  const tenant = getStoredTenant();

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
          <NavLink to="/" end className={navClass}>
            概览
          </NavLink>
          <NavLink to="/platforms" className={navClass}>
            平台管理
          </NavLink>
          <NavLink to="/shops" className={navClass}>
            店铺授权
          </NavLink>
          <NavLink to="/products" className={navClass}>
            商品列表
          </NavLink>
          <NavLink to="/orders" className={navClass}>
            订单列表
          </NavLink>
          <NavLink to="/tenant" className={navClass}>
            租户设置
          </NavLink>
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
          <Route path="/" element={<Dashboard />} />
          <Route path="/platforms" element={<Platforms />} />
          <Route path="/shops" element={<Shops />} />
          <Route path="/products" element={<Products />} />
          <Route path="/products/:id" element={<ProductDetail />} />
          <Route path="/orders" element={<Orders />} />
          <Route path="/tenant" element={<TenantPage />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
