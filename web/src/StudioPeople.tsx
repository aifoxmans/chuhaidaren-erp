import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AccountAvatar, businessOption, creatorOption } from './AccountPicker';
import { useRemote, message, type Registry } from './BusinessAccounts';
import { api, request, type Creator } from './api';
import { useDialog } from './hooks';
import { ErrorBox } from './components';
import type { Person, Binding } from './studioCasting';
import './studioLibraries.css';

export function LibraryPanel({
  title,
  close,
  children,
  busy = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  busy?: boolean;
}) {
  const ref = useDialog(true, () => {
    if (!busy) close();
  });
  return createPortal(
    <div
      className="sl-mask"
      onMouseDown={(e) => {
        if (!busy && e.target === e.currentTarget) close();
      }}
    >
      <div className="sl-panel" ref={ref} aria-label={title}>
        <header>
          <h2>{title}</h2>
          <button className="sl-close" type="button" disabled={busy} aria-label="关闭" onClick={close}>
            ×
          </button>
        </header>
        {children}
      </div>
    </div>,
    document.body,
  );
}

function readFile(file: File, limit: number) {
  if (file.size > limit * 1024 * 1024) throw Error('文件不能超过 ' + limit + ' MB');
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(Error('文件读取失败'));
    reader.readAsDataURL(file);
  });
}

function PersonEditor({
  person,
  done,
  cancel,
}: {
  person?: Person;
  done: (id?: string) => void;
  cancel: () => void;
}) {
  const creators = useRemote<Creator[]>('/api/creators');
  const business = useRemote<Registry>('/api/business/accounts');
  const accounts = [
    ...(creators.data || []).map(creatorOption),
    ...(business.data?.accounts || []).map(businessOption),
  ];
  const [name, setName] = useState(person?.name || '');
  const [description, setDescription] = useState(person?.description || '');
  const [portrait, setPortrait] = useState(person?.portrait || '');
  const [photo, setPhoto] = useState('');
  const [voice, setVoice] = useState(person?.voice || '');
  const [timbre, setTimbre] = useState('nova');
  const [bindings, setBindings] = useState<Binding[]>(person?.bindings || []);
  const [mode, setMode] = useState('upload');
  const [busy, setBusy] = useState(''),
    [error, setError] = useState('');
  const [deleting, setDeleting] = useState(false);
  async function run(label: string, action: () => Promise<void>) {
    setBusy(label);
    setError('');
    try {
      await action();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy('');
    }
  }
  function upload(label: string, accept: string, limit: number, set: (value: string) => void) {
    return (
      <label className="btn small sl-file">
        {label}
        <input
          type="file"
          aria-label={label}
          accept={accept}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void run('读取素材', async () => set(await readFile(file, limit)));
          }}
        />
      </label>
    );
  }
  async function save() {
    const form = new FormData();
    form.append('metadata', JSON.stringify({ id: person?.id, name, description, bindings, remove_voice: !voice }));
    for (const [key, url] of [
      ['portrait', portrait],
      ['voice', voice],
    ]) {
      if (url.startsWith('data:')) form.append(key, await (await fetch(url)).blob(), key);
    }
    const result = await request<{ id: string }>('/api/studio/cast', { method: 'POST', body: form });
    done(result.id);
  }
  return (
    <LibraryPanel title={person ? '编辑人物' : '新建人物'} close={cancel} busy={!!busy}>
      <fieldset className="sl-edit" disabled={!!busy}>
        <label>
          人物名称
          <input
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={60}
            placeholder="例如 Mia · 日常穿搭"
          />
        </label>
        <label>
          人物描述
          <textarea
            className="input"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={1000}
            placeholder="描述外形、服装、气质和说话语气"
            rows={3}
          />
        </label>
        <section>
          <div className="sl-row">
            <strong>人物三视图</strong>
            <small>正面 · 侧面 · 背面</small>
          </div>
          <div className="sl-tabs">
            {[
              ['upload', '上传三视图'],
              ['photo', '授权照片生成'],
              ['text', '文字生成'],
            ].map(([id, label]) => (
              <button type="button" key={id} aria-pressed={mode === id} onClick={() => setMode(id)}>
                {label}
              </button>
            ))}
          </div>
          {portrait && <img className="sl-sheet" src={portrait} alt="人物三视图预览" />}
          <div className="sl-row">
            {mode === 'upload' ? (
              upload(portrait ? '更换三视图' : '选择三视图', 'image/png,image/jpeg,image/webp', 20, setPortrait)
            ) : (
              <>
                {mode === 'photo' && (
                  <>
                    {photo && <img className="sl-thumb" src={photo} alt="授权照片" />}
                    {upload(photo ? '更换照片' : '选择授权照片', 'image/png,image/jpeg,image/webp', 10, setPhoto)}
                  </>
                )}
                <button
                  type="button"
                  className="btn small teal"
                  disabled={!description.trim() || (mode === 'photo' && !photo)}
                  onClick={() =>
                    void run('生成三视图', async () => {
                      const result = await api.post<{ url: string }>('/api/studio/portrait', {
                        description,
                        photo: mode === 'photo' ? photo : undefined,
                      });
                      setPortrait(result.url);
                    })
                  }
                >
                  生成三视图
                </button>
              </>
            )}
            <small>{mode === 'upload' ? 'JPG / PNG / WebP · 20 MB 以内' : '使用 AI 设置中的图片模型'}</small>
          </div>
        </section>
        <section>
          <div className="sl-row">
            <strong>音色音频</strong>
            <small>MP3 / WAV · 10 MB 以内</small>
          </div>
          {voice && (
            <div className="sl-row">
              <audio src={voice} controls preload="none" />
              <button type="button" className="btn small" onClick={() => setVoice('')}>
                移除音频
              </button>
            </div>
          )}
          <div className="sl-row">
            {upload('上传音频', 'audio/mpeg,audio/wav,.wav', 10, setVoice)}
            <select
              className="input"
              aria-label="合成音色"
              value={timbre}
              onChange={(e) => setTimbre(e.target.value)}
            >
              {['nova', 'shimmer', 'alloy', 'echo', 'onyx'].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
            <button
              type="button"
              className="btn small"
              disabled={!description.trim()}
              onClick={() =>
                void run('生成音色', async () => {
                  const result = await api.post<{ url: string }>('/api/studio/voice', {
                    voice: timbre,
                    description,
                  });
                  setVoice(result.url);
                })
              }
            >
              生成音色
            </button>
          </div>
        </section>
        <section>
          <div className="sl-row">
            <strong>绑定发布账号</strong>
            <small>设为默认后，选择该账号时自动带出</small>
          </div>
          <ErrorBox message={creators.error || business.error || ''} />
          {!accounts.length && <small>暂无可绑定账号，可先保存人物。</small>}
          {accounts.map((a) => {
            const bound = bindings.find((b) => b.account === a.id);
            return (
              <label className="sl-row sl-account" key={a.id}>
                <AccountAvatar account={a} />
                <span>
                  {a.name}
                  <small>{a.kind === 'creator' ? '带货达人' : '自然流量'}</small>
                </span>
                <select
                  className="input"
                  value={bound ? (bound.primary ? 'primary' : 'bound') : 'none'}
                  onChange={(e) => {
                    const next = bindings.filter((b) => b.account !== a.id);
                    if (e.target.value !== 'none')
                      next.push({ account: a.id, primary: e.target.value === 'primary' });
                    setBindings(next);
                  }}
                >
                  <option value="none">未绑定</option>
                  <option value="bound">绑定</option>
                  <option value="primary">设为默认</option>
                </select>
              </label>
            );
          })}
        </section>
      </fieldset>
      <ErrorBox message={error} />
      <footer>
        {person && (
          <button
            className="btn sl-danger"
            disabled={!!busy}
            onClick={() =>
              deleting
                ? void run('删除', async () => {
                    await request('/api/studio/cast/' + person.id, { method: 'DELETE' });
                    done();
                  })
                : setDeleting(true)
            }
          >
            {deleting ? '确认删除并解绑' : '删除人物'}
          </button>
        )}
        <button className="btn" disabled={!!busy} onClick={cancel}>
          返回
        </button>
        <button
          className="btn teal"
          disabled={!!busy || !name.trim() || !description.trim() || !portrait}
          onClick={() => void run('保存', save)}
        >
          {busy ? '正在' + busy + '…' : '保存人物'}
        </button>
      </footer>
    </LibraryPanel>
  );
}

export function PeopleLibrary({
  people,
  selected,
  account,
  onChange,
  close,
  refresh,
}: {
  people: Person[];
  selected?: Person;
  account: string;
  onChange: (id: string) => void;
  close: () => void;
  refresh: () => void;
}) {
  const [edit, setEdit] = useState<Person | null>();
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (notice && people.some((p) => p.id === notice)) setNotice('');
  }, [notice, people]);
  if (edit !== undefined)
    return (
      <PersonEditor
        person={edit || undefined}
        cancel={() => setEdit(undefined)}
        done={(id) => {
          if (!id && edit?.id === selected?.id) onChange('');
          setNotice(id || '');
          refresh();
          setEdit(undefined);
        }}
      />
    );
  const matches = people.filter((p) => p.name.includes(query.trim()) || p.description.includes(query.trim()));
  return (
    <LibraryPanel title="人物库" close={close}>
      <div className="sl-row">
        <input
          type="search"
          className="input"
          value={query}
          placeholder="搜索人物或描述"
          onChange={(e) => setQuery(e.target.value)}
        />
        <button className="btn teal" onClick={() => setEdit(null)}>
          ＋ 新建人物
        </button>
      </div>
      <div className="sl-gallery">
        {matches.map((p) => {
          const binding = p.bindings.find((b) => b.account === account);
          return (
            <article key={p.id} className={p.id === selected?.id ? 'is-selected' : ''}>
              <img src={p.portrait} alt={p.name + '三视图'} />
              <div>
                <div className="sl-row">
                  <strong>{p.name}</strong>
                  {binding && <em>{binding.primary ? '账号默认' : '已绑定'}</em>}
                </div>
                <p>{p.description}</p>
                {p.voice && <audio controls src={p.voice} preload="none" />}
                <div className="sl-row">
                  <button className="btn small" onClick={() => setEdit(p)}>
                    编辑与绑定
                  </button>
                  <button
                    className="btn small teal"
                    onClick={() => {
                      onChange(p.id);
                      close();
                    }}
                  >
                    {selected?.id === p.id ? '已选用' : '选用'}
                  </button>
                </div>
              </div>
            </article>
          );
        })}
      </div>
      {!matches.length && (
        <p className="sl-empty">
          {notice
            ? '正在更新人物库…'
            : query
              ? '没有匹配的人物'
              : '添加三视图、人物描述和音色，为发布账号设置默认出镜人物。'}
        </p>
      )}
    </LibraryPanel>
  );
}
