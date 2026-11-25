import { Fragment, useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { AdminTenant } from '../api';
import { TENANT_GROUPS } from '../App';
import { ErrorBox, Loading } from '../components';

interface Row {
  scope: string;
  menu_key: string;
}

export default function MenuConfig() {
  const [tenants, setTenants] = useState<AdminTenant[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [scope, setScope] = useState<string>('global');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [t, m] = await Promise.all([api.adminTenants(), api.adminMenuConfig()]);
      setTenants(t);
      setRows(m.items);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const globalOff = new Set(rows.filter((r) => r.scope === 'global').map((r) => r.menu_key));
  const scopeOff = new Set(rows.filter((r) => r.scope === scope).map((r) => r.menu_key));

  async function toggle(menuKey: string, currentlyDisabled: boolean) {
    setBusy(menuKey);
    setError('');
    setNotice('');
    try {
      await api.adminMenuConfigSet(scope, menuKey, !currentlyDisabled);
      setNotice(
        `${currentlyDisabled ? '已开启' : '已禁用'}：${menuKey}（范围：${scope === 'global' ? '全局' : '该租户'}）。导航在下一次页面切换时即时生效。`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBusy('');
    }
  }

  function Toggle({ menuKey, indent }: { menuKey: string; indent?: boolean }) {
    const inScope = scopeOff.has(menuKey);
    const inGlobal = scope !== 'global' && globalOff.has(menuKey);
    const effectiveOff = inScope || inGlobal;
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginLeft: indent ? 24 : 0 }}>
        <button
          className={`sc-toggle${effectiveOff ? '' : ' on'}`}
          disabled={busy !== '' || inGlobal}
          title={inGlobal ? '已被全局禁用，租户级无法覆盖' : inScope ? '点击开启' : '点击禁用'}
          onClick={() => void toggle(menuKey, inScope)}
        >
          <span className="sc-toggle-dot" />
        </button>
        <span className="sub-text">
          {inGlobal ? '全局已禁用' : effectiveOff ? '已禁用' : '已开启'}
        </span>
      </span>
    );
  }

  return (
    <div>
      <h1 className="page-title">菜单权限配置</h1>
      <div className="sub-text" style={{ marginBottom: 12 }}>
        平台超管可禁用业务菜单（店铺/商品/订单/内容/数据/客服/AI）：全局禁用对所有租户生效；租户级禁用只对所选租户生效（在超管的租户视角下也跟随该租户）。禁用后导航隐藏、直达链接也会被拦截。平台管理/系统日志菜单不在可禁用范围，保证本页始终可达。注：这是菜单层权限，数据接口仍按原有租户隔离与超管规则运行。
      </div>
      <ErrorBox message={error} />
      {notice && <div className="alert success">{notice}</div>}
      <div className="toolbar">
        <span>配置范围</span>
        <select value={scope} onChange={(e) => setScope(e.target.value)} style={{ minWidth: 220 }}>
          <option value="global">全局（所有租户）</option>
          {tenants.map((t) => (
            <option key={t.id} value={t.id}>
              租户：{t.name}
            </option>
          ))}
        </select>
        <div className="spacer" />
        <button className="btn" onClick={() => void load()}>刷新</button>
      </div>
      {loading ? (
        <Loading />
      ) : (
        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
          <table className="table">
            <thead>
              <tr><th>菜单</th><th>类型</th><th>状态（{scope === 'global' ? '全局' : '所选租户'}）</th></tr>
            </thead>
            <tbody>
              {TENANT_GROUPS.map((g) => (
                <Fragment key={`g-${g.label}`}>
                  <tr style={{ background: '#f9fafb' }}>
                    <td style={{ fontWeight: 700 }}>{g.label}</td>
                    <td className="muted">菜单组</td>
                    <td><Toggle menuKey={`g:${g.label}`} /></td>
                  </tr>
                  {g.items.map((it) => (
                    <tr key={`i-${it.to}`}>
                      <td style={{ paddingLeft: 28 }}>{it.label} <span className="sub-text">{it.to}</span></td>
                      <td className="muted">子菜单</td>
                      <td><Toggle menuKey={`i:${it.to}`} indent /></td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
