import { useEffect, useState } from 'react';
import { getStoredUser, type AdminTenant } from './api';
import { message, useRemote } from './BusinessAccounts';
import { ErrorBox } from './components';
import { providers, root, send } from './potential';
interface Rule {
  tenant_id: string;
  providers: string[];
  daily_calls: number;
  monthly_micros: number;
}
export function PotentialSettings() {
  const [rev, setRev] = useState(0),
    [tenant, setTenant] = useState(getStoredUser()?.tenant_id || ''),
    [provider, setProvider] = useState('shortvid'),
    [key, setKey] = useState('');
  const settings = useRemote<{ configured: string[]; budgets: Rule[]; auto_probe_enabled: boolean }>(root + '/admin', rev),
    tenants = useRemote<AdminTenant[]>('/api/admin/tenants');
  const [allowed, setAllowed] = useState<string[]>([]),
    [daily, setDaily] = useState(0),
    [monthly, setMonthly] = useState(0),
    [note, setNote] = useState(''),
    [busy, setBusy] = useState(false),
    [autoProbe, setAutoProbe] = useState<boolean>(),
    [probeError, setProbeError] = useState('');
  useEffect(() => {
    if (settings.data) setAutoProbe(settings.data.auto_probe_enabled);
  }, [settings.data]);
  useEffect(() => {
    const rule = settings.data?.budgets.find((b) => b.tenant_id === tenant);
    setAllowed(rule?.providers || []);
    setDaily(rule?.daily_calls || 0);
    setMonthly((rule?.monthly_micros || 0) / 1e6);
  }, [tenant, settings.data]);
  async function save(path: string, value: unknown) {
    setBusy(true);
    try {
      await send(path, 'PUT', value);
      setNote('已保存');
      setKey('');
      setRev((n) => n + 1);
    } catch (e) {
      setNote(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function toggleAutoProbe(enabled: boolean) {
    setBusy(true);
    setProbeError('');
    try {
      setAutoProbe(await send<boolean>('/admin/auto-probe', 'PUT', { enabled }));
    } catch (e) {
      setProbeError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card pc-settings">
      <h3>潜力热榜数据源</h3>
      <ErrorBox message={settings.error || tenants.error || ''} />
      <div className="pc-probe-setting">
        <div>
          <strong id="pc-probe-label">潜力内容自动复测</strong>
          <p id="pc-probe-help">对所有租户生效。开启后，系统会在搜索或订阅采集后的 6 小时、24 小时复查入选视频，使用租户采集额度。关闭会取消排队中的复测，重新开启仅对新批次生效。</p>
        </div>
        <button type="button" role="switch" className="pc-probe-switch"
          aria-labelledby="pc-probe-label" aria-describedby="pc-probe-help"
          aria-checked={autoProbe === true} disabled={busy || !settings.data || autoProbe === undefined}
          onClick={() => void toggleAutoProbe(!autoProbe)}>
          <span aria-hidden="true" />
          {autoProbe === undefined ? '读取中' : autoProbe ? '已开启' : '已关闭'}
        </button>
      </div>
      <ErrorBox message={probeError} />
      <form
        className="pc-line"
        onSubmit={(e) => {
          e.preventDefault();
          void save('/admin/key', { provider, key });
        }}
      >
        <label>
          供应商
          <select
            className="input"
            value={provider}
            onChange={(e) => {
              setProvider(e.target.value);
              setKey('');
            }}
          >
            {Object.entries(providers).map(([v, t]) => (
              <option key={v} value={v}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label>
          API Key · {settings.data?.configured.includes(provider) ? '已配置' : '待配置'}
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
        </label>
        <button className="btn" disabled={busy}>
          保存凭据
        </button>
      </form>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save('/admin/budget', {
            tenant_id: tenant,
            providers: allowed,
            daily_calls: daily,
            monthly_micros: Math.round(monthly * 1e6),
          });
        }}
      >
        <div className="pc-line">
          <label>
            授权租户
            <select className="input" required value={tenant} onChange={(e) => setTenant(e.target.value)}>
              <option value="">选择租户</option>
              {tenants.data?.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          {Object.entries(providers).map(([v, t]) => (
            <label key={v}>
              <span>
                <input
                  type="checkbox"
                  checked={allowed.includes(v)}
                  onChange={(e) =>
                    setAllowed(e.target.checked ? [...allowed, v] : allowed.filter((p) => p !== v))
                  }
                />{' '}
                {t}
              </span>
            </label>
          ))}
          <label>
            每日调用上限
            <input
              className="input"
              type="number"
              required
              min="0"
              max="100000"
              value={daily}
              onChange={(e) => setDaily(+e.target.value)}
            />
          </label>
          <label>
            每月美元上限
            <input
              className="input"
              type="number"
              required
              min="0"
              max="1000000"
              step="0.000001"
              value={monthly}
              onChange={(e) => setMonthly(+e.target.value)}
            />
          </label>
          <button className="btn" disabled={busy || !settings.data || !tenant}>
            保存租户额度
          </button>
        </div>
      </form>
      <span role="status">{note}</span>
    </section>
  );
}
