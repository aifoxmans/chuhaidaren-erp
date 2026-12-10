import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useRemote } from './BusinessAccounts';
import { ErrorBox } from './components';
import { WorkDetail, type Detail } from './PotentialContent';
import { count, date, providers, root, type Work } from './potential';

type Entry = Pick<
  Work,
  'video_id' | 'market' | 'posted_at' | 'observed_at' | 'title' | 'author' | 'views' | 'shares' | 'provider'
> & { keyword: string };
export function PotentialArchive() {
  const [params, setParams] = useSearchParams();
  const [keyword, setKeyword] = useState(params.get('keyword') || '');
  const [selection, setSelection] = useState<Entry | null>(null),
    [rev, setRev] = useState(0);
  const selected = useRemote<Detail>(
    selection ? root + '/works/' + selection.video_id + '?market=' + selection.market : '',
    rev,
  );
  const filters = new URLSearchParams(params);
  filters.delete('section');
  const archive = useRemote<{ items: Entry[]; total: number }>(root + '/archive?' + filters.toString(), rev);
  const page = Number(params.get('page') || 1),
    total = archive.data?.total;
  function change(key: string, value: string) {
    setParams((prev) => {
      if (value) prev.set(key, value);
      else prev.delete(key);
      if (key !== 'page') prev.delete('page');
      return prev;
    });
  }
  return (
    <section className="pc-board">
      <form
        className="pc-controls pc-line"
        onSubmit={(e) => {
          e.preventDefault();
          change('keyword', keyword.trim());
        }}
      >
        <label className="pc-grow">
          搜索作品、作者或命中词
          <input
            className="input"
            maxLength={100}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="标题、@账号、作品 ID、采集关键词"
          />
        </label>
        <label>
          市场
          <input
            className="input pc-market"
            placeholder="全部"
            aria-label="档案市场"
            maxLength={2}
            value={params.get('market') || ''}
            onChange={(e) => change('market', e.target.value.toUpperCase())}
          />
        </label>
        <label>
          供应商
          <select
            className="input"
            value={params.get('provider') || ''}
            onChange={(e) => change('provider', e.target.value)}
          >
            <option value="">全部</option>
            {Object.entries(providers).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          采集起日（UTC）
          <input
            className="input"
            type="date"
            value={params.get('start') || ''}
            onChange={(e) => change('start', e.target.value)}
          />
        </label>
        <label>
          采集止日（UTC）
          <input
            className="input"
            type="date"
            min={params.get('start') || undefined}
            value={params.get('end') || ''}
            onChange={(e) => change('end', e.target.value)}
          />
        </label>
        <button className="btn teal">查询档案</button>
      </form>
      <div className="pc-head">
        <h3>已采集作品 {total != null && <small>{total}</small>}</h3>
        {params.has('batch') && (
          <button className="btn" onClick={() => change('batch', '')}>
            清除批次筛选
          </button>
        )}
      </div>
      <ErrorBox message={archive.error || selected.error || ''} />
      {archive.data ? (
        <>
          <div className="pc-scroll">
            <table className="tbl">
              <thead>
                <tr>
                  <th>作品 / 作者</th>
                  <th>来源与命中词</th>
                  <th>最近匹配的采集时间</th>
                  <th>发布时间</th>
                  <th>播放</th>
                  <th>转发</th>
                </tr>
              </thead>
              <tbody>
                {archive.data.items.map((w) => (
                  <tr key={w.video_id}>
                    <td>
                      <button className="pc-work-link" onClick={() => setSelection(w)}>
                        {w.title || w.video_id}
                      </button>
                      <small>@{w.author || '未知作者'}</small>
                    </td>
                    <td>
                      {w.market} · {providers[w.provider]}
                      <small>{w.keyword || '地区热门'}</small>
                    </td>
                    <td>{date(w.observed_at)}</td>
                    <td>{date(w.posted_at)}</td>
                    <td>{count(w.views)}</td>
                    <td>{count(w.shares)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!archive.data.items.length && <p className="pc-empty">没有符合条件的已采集作品</p>}
          {(page > 1 || archive.data.total > 40) && (
            <div className="pc-line">
              <button className="btn" disabled={page <= 1} onClick={() => change('page', String(page - 1))}>
                上一页
              </button>
              <span>
                {page} / {Math.max(1, Math.ceil(archive.data.total / 40))}
              </span>
              <button
                className="btn"
                disabled={page * 40 >= archive.data.total}
                onClick={() => change('page', String(page + 1))}
              >
                下一页
              </button>
            </div>
          )}
        </>
      ) : (
        !archive.error && <p>正在读取档案…</p>
      )}
      {selection && !selected.data && !selected.error && <p role="status">正在读取作品观测…</p>}
      {selected.data && selection && (
        <WorkDetail
          key={selection.video_id}
          snapshot={selected.data}
          w={selected.data.item}
          brief=""
          onClose={() => setSelection(null)}
          onChange={() => setRev((v) => v + 1)}
        />
      )}
    </section>
  );
}
