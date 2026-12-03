import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, saveAuth } from '../api';

function Ico({ d, children }: { d?: string; children?: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {d ? <path d={d} /> : children}
    </svg>
  );
}

const ICONS = {
  plane:
    'M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z',
  globe: '',
  package:
    'M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z',
  bag: 'M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z',
  trend: 'M16 7h6v6',
  chart: '',
  msg: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
  zap: 'M13 2 3 14h9l-1 8 10-12h-9l1-8z',
  video: 'M23 7l-7 5 7 5V7z',
};

function GlobeIco() {
  return (
    <Ico>
      <circle cx="12" cy="12" r="10" />
      <path d="M2 12h20" />
      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
    </Ico>
  );
}

function TrendIco() {
  return (
    <Ico>
      <path d="M16 7h6v6" />
      <path d="m22 7-8.5 8.5-5-5L2 17" />
    </Ico>
  );
}

function PackageIco() {
  return (
    <Ico>
      <path d={ICONS.package} />
      <path d="M3.3 7 12 12l8.7-5" />
      <path d="M12 22V12" />
    </Ico>
  );
}

function VideoIco() {
  return (
    <Ico>
      <path d={ICONS.video} />
      <rect x="1" y="5" width="15" height="14" rx="2" />
    </Ico>
  );
}

const FEATURES: { icon: ReactNode; title: string; desc: string }[] = [
  { icon: <PackageIco />, title: '商品与订单', desc: '商品、库存、定价与订单履约一站管理' },
  { icon: <VideoIco />, title: '达人与内容', desc: '达人合作、带货视频与图文内容运营' },
  { icon: <TrendIco />, title: '数据与财务', desc: '店铺表现、带货热榜与财务对账' },
  { icon: <Ico d={ICONS.msg} />, title: '客服工作台', desc: '店铺会话与消息集中处理' },
  { icon: <Ico d={ICONS.zap} />, title: 'AI 优化', desc: '标题、图片与详情的 AI 优化建议' },
];

const ROUTES = ['深圳', '义乌', '洛杉矶', '纽约', '伦敦', '法兰克福', '马德里', '吉隆坡', '胡志明市', '曼谷', '东京', '墨西哥城'];

export default function Login() {
  const navigate = useNavigate();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [tenantName, setTenantName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const result =
        mode === 'login'
          ? await api.login(email, password)
          : await api.register(tenantName, email, password);
      saveAuth(result);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-split">
      {/* 左侧品牌区 */}
      <aside className="login-brand-side">
        <div className="lbs-dots" />
        <svg className="lbs-map" viewBox="0 0 640 300" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
          <path className="route-line" d="M470 190 C 400 90, 250 60, 120 90" />
          <path className="route-line d2" d="M470 190 C 380 150, 260 170, 150 210" />
          <path className="route-line d3" d="M470 190 C 430 120, 380 80, 300 60" />
          <g className="map-dot">
            <circle cx="470" cy="190" r="5" />
            <circle className="pulse" cx="470" cy="190" r="5" />
          </g>
          <g className="map-dot">
            <circle cx="120" cy="90" r="4" />
            <circle className="pulse" cx="120" cy="90" r="4" />
          </g>
          <g className="map-dot">
            <circle cx="150" cy="210" r="4" />
            <circle className="pulse" cx="150" cy="210" r="4" />
          </g>
          <g className="map-dot">
            <circle cx="300" cy="60" r="4" />
            <circle className="pulse" cx="300" cy="60" r="4" />
          </g>
        </svg>
        <div className="lbs-chip c1"><Ico d={ICONS.plane} /></div>
        <div className="lbs-chip c2"><PackageIco /></div>
        <div className="lbs-chip c3"><GlobeIco /></div>
        <div className="lbs-chip c4"><Ico d={ICONS.bag} /></div>

        <div className="lbs-content">
          <div className="lbs-logo fade-up">
            <div className="lbs-mark">跨</div>
            <div>
              <div className="lbs-name">跨西行 ERP</div>
              <div className="lbs-domain">erp.kuaxixing.com</div>
            </div>
          </div>

          <h1 className="lbs-title fade-up d1">
            TikTok Shop
            <br />
            一站式跨境运营平台
          </h1>
          <p className="lbs-sub fade-up d2">
            从商品、订单到达人内容与客服，一个后台管好全球店铺生意。
          </p>

          <ul className="lbs-features">
            {FEATURES.map((f, i) => (
              <li key={f.title} className="fade-up" style={{ animationDelay: `${0.25 + i * 0.12}s` }}>
                <span className="lbs-fico">{f.icon}</span>
                <span>
                  <strong>{f.title}</strong>
                  <em>{f.desc}</em>
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div className="lbs-ticker" aria-hidden="true">
          <div className="lbs-track">
            {[...ROUTES, ...ROUTES].map((city, i) => (
              <span key={i} className="lbs-city">
                <Ico d={ICONS.plane} />
                {city}
              </span>
            ))}
          </div>
        </div>
      </aside>

      {/* 右侧表单区 */}
      <main className="login-form-side">
        <div className="login-form-box fade-up">
          <div className="lfb-brand">
            <div className="lbs-mark small">跨</div>
            <div>
              <div className="lfb-name">跨西行 ERP</div>
              <div className="lfb-sub">TikTok Shop 一站式跨境运营平台</div>
            </div>
          </div>
          <h2 className="lfb-title">{mode === 'login' ? '欢迎回来' : '创建账号'}</h2>
          <p className="lfb-hint">
            {mode === 'login' ? '登录后继续管理你的店铺' : '注册后即可授权店铺并开始使用'}
          </p>
          <div className="tabs">
            <button
              type="button"
              className={mode === 'login' ? 'active' : ''}
              onClick={() => setMode('login')}
            >
              登录
            </button>
            <button
              type="button"
              className={mode === 'register' ? 'active' : ''}
              onClick={() => setMode('register')}
            >
              注册
            </button>
          </div>
          {error && <div className="alert error">{error}</div>}
          <form onSubmit={onSubmit}>
            {mode === 'register' && (
              <div className="form-row">
                <label>租户名称</label>
                <input
                  className="input"
                  value={tenantName}
                  onChange={(e) => setTenantName(e.target.value)}
                  placeholder="例如：跨西行"
                  required
                />
              </div>
            )}
            <div className="form-row">
              <label>邮箱</label>
              <input
                className="input"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                required
              />
            </div>
            <div className="form-row">
              <label>密码</label>
              <input
                className="input"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="请输入密码"
                required
              />
            </div>
            <button className="btn primary lfb-submit" type="submit" disabled={busy}>
              {busy ? '提交中…' : mode === 'login' ? '登录' : '注册并登录'}
            </button>
          </form>
          <div className="lfb-foot">© 重庆跨西行科技有限公司</div>
        </div>
      </main>
    </div>
  );
}
