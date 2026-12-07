import { AiCopyLabel } from '../AiCopyLabel';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { Shop } from '../api';
import { ErrorBox, Loading } from '../components';

interface Participant {
  role?: string;
  nickname?: string;
  avatar?: string;
  im_user_id?: string;
}

interface Conversation {
  id: string;
  unread_count?: number;
  can_send_message?: boolean;
  create_time?: number;
  participants?: Participant[];
  latest_message?: ChatMessage;
}

interface ChatMessage {
  id?: string;
  type?: string;
  content?: string;
  plaintext?: string;
  create_time?: number;
  sender?: { role?: string; nickname?: string };
}

function asRecord(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}

function messageText(m: ChatMessage): string {
  if (m.plaintext && m.plaintext.trim()) return m.plaintext;
  if (m.content) {
    try {
      const parsed = JSON.parse(m.content) as Record<string, unknown>;
      if (typeof parsed.content === 'string' && parsed.content) return parsed.content;
      if (typeof parsed.text === 'string' && parsed.text) return parsed.text;
    } catch {
      return m.content;
    }
  }
  return m.type ? `[${m.type}]` : '[消息]';
}

function fmtTime(ts?: number): string {
  if (!ts) return '';
  return new Date(ts * 1000).toLocaleString('zh-CN', { hour12: false });
}

function buyerOf(c: Conversation): Participant | undefined {
  return (c.participants ?? []).find((p) => p.role === 'BUYER') ?? (c.participants ?? [])[0];
}

export default function Support() {
  const [shops, setShops] = useState<Shop[]>([]);
  const [shopId, setShopId] = useState('');
  const [convs, setConvs] = useState<Conversation[]>([]);
  const [convNext, setConvNext] = useState('');
  const [activeId, setActiveId] = useState('');
  const [msgs, setMsgs] = useState<ChatMessage[]>([]);
  const [msgNext, setMsgNext] = useState('');
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const threadRef = useRef<HTMLDivElement>(null);

  const loadConversations = useCallback(
    async (sid: string, pageToken?: string) => {
      if (!sid) return;
      setBusy(true);
      setError('');
      try {
        const v = asRecord(await api.supportConversations(sid, pageToken));
        const list = (v.conversations as Conversation[] | undefined) ?? [];
        setConvs((prev) => (pageToken ? [...prev, ...list] : list));
        setConvNext(typeof v.next_page_token === 'string' ? v.next_page_token : '');
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载会话失败');
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const loadMessages = useCallback(
    async (sid: string, cid: string, pageToken?: string) => {
      setBusy(true);
      setError('');
      try {
        const v = asRecord(await api.supportMessages(sid, cid, pageToken));
        const list = ((v.messages as ChatMessage[] | undefined) ?? []).slice().reverse();
        setMsgs((prev) => (pageToken ? [...list, ...prev] : list));
        setMsgNext(typeof v.next_page_token === 'string' ? v.next_page_token : '');
        if (!pageToken) {
          api.supportMarkRead(sid, cid).catch(() => undefined);
          setConvs((prev) => prev.map((c) => (c.id === cid ? { ...c, unread_count: 0 } : c)));
          requestAnimationFrame(() => {
            const el = threadRef.current;
            if (el) el.scrollTop = el.scrollHeight;
          });
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载消息失败');
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  useEffect(() => {
    (async () => {
      try {
        const s = await api.shops();
        setShops(s);
        if (s.length > 0) {
          setShopId(s[0].id);
          await loadConversations(s[0].id);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载失败');
      } finally {
        setLoading(false);
      }
    })();
  }, [loadConversations]);

  async function openConversation(c: Conversation) {
    setActiveId(c.id);
    setMsgs([]);
    setMsgNext('');
    await loadMessages(shopId, c.id);
  }

  async function send() {
    const text = draft.trim();
    if (!text || !activeId || sending) return;
    setSending(true);
    setError('');
    try {
      await api.supportSend(shopId, activeId, text);
      setDraft('');
      await loadMessages(shopId, activeId);
      void loadConversations(shopId);
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送失败');
    } finally {
      setSending(false);
    }
  }

  if (loading) return <Loading />;

  const active = convs.find((c) => c.id === activeId);

  return (
    <div>
      <h1 className="page-title">客服工作台</h1>
      <p className="page-desc">买家即时消息（Customer Service）：查看会话、读取消息、以客服身份回复。打开会话即标记已读；平台每日调用配额 10000 次，请勿频繁刷新。</p>
      <ErrorBox message={error} />
      <div className="card" style={{ marginBottom: 12 }}>
        <div className="toolbar" style={{ gap: 8, marginBottom: 0 }}>
          <select
            className="input"
            value={shopId}
            onChange={(e) => {
              setShopId(e.target.value);
              setActiveId('');
              setMsgs([]);
              void loadConversations(e.target.value);
            }}
            style={{ minWidth: 200 }}
          >
            {shops.length === 0 && <option value="">暂无店铺</option>}
            {shops.map((s) => (
              <option key={s.id} value={s.id}>
                {s.shop_name || s.shop_id_external}
              </option>
            ))}
          </select>
          <button className="btn" disabled={!shopId || busy} onClick={() => void loadConversations(shopId)}>
            {busy ? '加载中…' : '刷新会话'}
          </button>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
        <div className="card" style={{ width: 330, flexShrink: 0, padding: 0, overflow: 'hidden' }}>
          {convs.length === 0 && <div className="empty">暂无会话</div>}
          {convs.map((c) => {
            const buyer = buyerOf(c);
            return (
              <div
                key={c.id}
                onClick={() => void openConversation(c)}
                style={{
                  padding: '10px 12px',
                  borderBottom: '1px solid var(--border, #eee)',
                  cursor: 'pointer',
                  background: c.id === activeId ? 'rgba(127,127,127,0.12)' : undefined,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {buyer?.nickname || '买家'}
                  </strong>
                  {(c.unread_count ?? 0) > 0 && (
                    <span style={{ background: '#e5484d', color: '#fff', borderRadius: 10, padding: '0 7px', fontSize: 12 }}>
                      {c.unread_count}
                    </span>
                  )}
                </div>
                <div className="sub-text" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {c.latest_message ? messageText(c.latest_message) : '（暂无消息）'}
                </div>
                <div className="sub-text">{fmtTime(c.latest_message?.create_time ?? c.create_time)}</div>
              </div>
            );
          })}
          {convNext && (
            <button className="btn" style={{ margin: 10 }} disabled={busy} onClick={() => void loadConversations(shopId, convNext)}>
              加载更多会话
            </button>
          )}
        </div>
        <div className="card" style={{ flex: 1, minWidth: 0 }}>
          {!active && <div className="empty">从左侧选择一个会话</div>}
          {active && (
            <>
              <div style={{ fontWeight: 600, marginBottom: 8 }}>
                {buyerOf(active)?.nickname || '买家'}
                {active.can_send_message === false && <span className="sub-text">（该会话不可发送消息）</span>}
              </div>
              {msgNext && (
                <button className="btn small" disabled={busy} onClick={() => void loadMessages(shopId, active.id, msgNext)}>
                  加载更早消息
                </button>
              )}
              <div
                ref={threadRef}
                style={{ maxHeight: 480, overflowY: 'auto', padding: '10px 2px', display: 'flex', flexDirection: 'column', gap: 8 }}
              >
                {msgs.map((m, i) => {
                  const mine = m.sender?.role !== 'BUYER';
                  return (
                    <div key={m.id ?? i} style={{ alignSelf: mine ? 'flex-end' : 'flex-start', maxWidth: '78%' }}>
                      <div
                        style={{
                          padding: '8px 11px',
                          borderRadius: 10,
                          background: mine ? '#2f6fed' : 'rgba(127,127,127,0.16)',
                          color: mine ? '#fff' : undefined,
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-word',
                        }}
                      >
                        {messageText(m)}
                      </div>
                      <div className="sub-text" style={{ textAlign: mine ? 'right' : 'left' }}>
                        {m.sender?.nickname || (mine ? '客服' : '买家')} · {fmtTime(m.create_time)}
                      </div>
                    </div>
                  );
                })}
                {msgs.length === 0 && <div className="empty">暂无消息</div>}
              </div>
              <AiCopyLabel id="support-reply" label="客服回复" scope={active.id} value={draft} onApply={setDraft} limit={2000} disabled={sending}
                context={{近期对话:msgs.slice(-5).map(m => (m.sender?.role || '') + ' ' + messageText(m).slice(0,350)).join('\n')}}/>
              <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                <textarea id="support-reply"
                  className="input"
                  rows={2}
                  style={{ flex: 1, resize: 'vertical' }}
                  placeholder="输入回复内容，Enter 发送（Shift+Enter 换行）"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void send();
                    }
                  }}
                />
                <button className="btn primary" disabled={sending || !draft.trim()} onClick={() => void send()}>
                  {sending ? '发送中…' : '发送'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
