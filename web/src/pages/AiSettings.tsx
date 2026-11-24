import { useEffect, useState } from 'react';
import { api } from '../api';
import { ErrorBox, Loading } from '../components';

export default function AiSettings() {
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [keyMasked, setKeyMasked] = useState('');
  const [hasKey, setHasKey] = useState(false);
  const [textModel, setTextModel] = useState('gemini-3-flash-preview');
  const [imageModel, setImageModel] = useState('gpt-image-2');
  const [videoModel, setVideoModel] = useState('doubao-seedance-2-0-fast-260128');
  const [budget, setBudget] = useState('');
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const s = await api.aiSettings();
        setBaseUrl(s.base_url);
        setKeyMasked(s.api_key_masked);
        setHasKey(s.has_api_key);
        setTextModel(s.text_model);
        setImageModel(s.image_model);
        setVideoModel(s.video_model);
        setBudget(s.budget_monthly !== null && s.budget_monthly !== undefined ? String(s.budget_monthly) : '');
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载失败');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  async function save() {
    setBusy(true);
    setError('');
    setMsg('');
    try {
      const s = await api.saveAiSettings({
        base_url: baseUrl,
        api_key: apiKey || undefined,
        text_model: textModel,
        image_model: imageModel,
        video_model: videoModel,
        budget_monthly: budget ? Number(budget) : null,
      });
      setKeyMasked(s.api_key_masked);
      setHasKey(s.has_api_key);
      setApiKey('');
      setMsg('已保存');
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setBusy(true);
    setError('');
    setMsg('');
    try {
      const r = await api.testAiSettings();
      setMsg(`连通正常（模型 ${r.model} 回复：${r.reply}）`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '连通测试失败');
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <Loading />;

  return (
    <div>
      <h1 className="page-title">AI 设置</h1>
      <p className="page-desc">AI 网关（OverseasAPI）对接配置。API Key 加密存储，页面只显示掩码；留空保存表示不更换 Key。</p>
      <ErrorBox message={error} />
      {msg && <div className="alert success">{msg}</div>}
      <div className="card" style={{ maxWidth: 640 }}>
        <div className="form-row">
          <label>网关地址（Base URL）</label>
          <input className="input" placeholder="如 https://aiid.edu.kg（以平台文档为准）" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
        </div>
        <div className="form-row">
          <label>API Key{hasKey ? `（当前：${keyMasked}）` : '（未配置）'}</label>
          <input className="input" type="password" placeholder={hasKey ? '留空不更换' : 'sk-…'} value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
        </div>
        <div className="form-row">
          <label>文案模型（/v1/chat/completions）</label>
          <input className="input" value={textModel} onChange={(e) => setTextModel(e.target.value)} />
        </div>
        <div className="form-row">
          <label>图片模型（异步 /v1/responses）</label>
          <input className="input" value={imageModel} onChange={(e) => setImageModel(e.target.value)} />
        </div>
        <div className="form-row">
          <label>视频模型（异步 /v1/videos）</label>
          <input className="input" value={videoModel} onChange={(e) => setVideoModel(e.target.value)} />
        </div>
        <div className="form-row">
          <label>月度预算（可选，用于费用告警）</label>
          <input className="input" type="number" min="0" placeholder="不限" value={budget} onChange={(e) => setBudget(e.target.value)} />
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn primary" disabled={busy} onClick={() => void save()}>
            保存
          </button>
          <button className="btn" disabled={busy || !hasKey} onClick={() => void test()}>
            测试连通
          </button>
        </div>
      </div>
    </div>
  );
}
