import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, imgSrc } from './api';
import { useRemote, message } from './BusinessAccounts';
import { SafeImg, ErrorBox } from './components';
import { LibraryPanel } from './StudioPeople';
import type { StudioReference } from './studioReference';

export interface Template {
  video_id: string;
  title: string;
  cover?: string;
  s3_cover_url?: string;
  poster_url?: string;
  market?: string;
  views?: string;
  count: number;
  board?: { id: string; script?: string };
  stats?: { label: string; value: string }[];
  results: {
    caption: string;
    status: string;
    hours?: number;
    metrics?: { video_views?: number; views?: number; sku_orders?: number; items_sold?: number };
  }[];
}
export function templateClip(t: Template): StudioReference {
  return {
    title: t.title,
    videoId: t.video_id,
    image: t.s3_cover_url || t.poster_url || t.cover || '',
    embedded: true,
    url: 'https://www.tiktok.com/player/v1/' + t.video_id,
    boardId: t.board?.id,
  };
}

export function TemplateList({
  useTemplate,
  changed,
}: {
  useTemplate?: (ref: StudioReference) => void;
  changed?: () => void;
}) {
  const [revision, reload] = useState(0);
  const { data, error } = useRemote<Template[]>('/api/studio/templates', revision);
  const [query, setQuery] = useState(''),
    [failure, setFailure] = useState('');
  async function remove(key: string) {
    try {
      await api.oppFavoriteRemove('trend_videos', key);
      reload((n) => n + 1);
      changed?.();
    } catch (e) {
      setFailure(message(e));
    }
  }
  const matches = data?.filter((t) =>
    [t.title, t.market, t.video_id].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <div className="sl-templates">
      <input
        className="input"
        type="search"
        value={query}
        placeholder="搜索视频、市场或作品 ID"
        onChange={(e) => setQuery(e.target.value)}
      />
      <ErrorBox message={error || failure} />
      {!data && !error && <small>正在读取模板…</small>}
      {matches?.map((t) => {
        const source = templateClip(t);
        const valid = /^\d{15,25}$/.test(t.video_id);
        return (
          <article key={t.video_id}>
            <div className="sl-cover">{source.image && <SafeImg src={imgSrc(source.image)} alt="" />}</div>
            <div className="sl-body">
              <strong>{t.title}</strong>
              <div className="sl-meta">
                {t.market && <span>{t.market}</span>}
                {t.views && <span>{t.views} 播放</span>}
                {Array.isArray(t.stats) &&
                  t.stats.slice(0, 3).map((stat) => (
                    <span key={stat.label}>
                      {stat.label} {stat.value}
                    </span>
                  ))}
                <span>已生成 {t.count} 条</span>
              </div>
              {t.board?.script && (
                <details>
                  <summary>查看分镜</summary>
                  <p>{t.board.script}</p>
                </details>
              )}
              {!!t.results.length && (
                <details>
                  <summary>发布表现 · {t.results.length}</summary>
                  {t.results.map((r, i) => (
                    <p key={i}>
                      {r.caption} ·{' '}
                      {r.metrics
                        ? r.hours +
                          ' 小时 · 播放 ' +
                          (r.metrics.video_views ?? r.metrics.views ?? '—') +
                          ' · 成交 ' +
                          (r.metrics.sku_orders ?? r.metrics.items_sold ?? '—')
                        : '暂无回传数据'}
                    </p>
                  ))}
                </details>
              )}
              <div className="sl-row">
                {valid &&
                  (useTemplate ? (
                    <button className="btn small teal" onClick={() => useTemplate(source)}>
                      复刻
                    </button>
                  ) : (
                    <Link className="btn small teal" to={'/content?template=' + t.video_id}>
                      复刻
                    </Link>
                  ))}
                {valid && (
                  <a href={source.url} target="_blank" rel="noopener noreferrer">
                    查看原片 ↗
                  </a>
                )}
                <button className="sl-link" onClick={() => void remove(t.video_id)}>
                  移出模板库
                </button>
              </div>
            </div>
          </article>
        );
      })}
      {matches?.length === 0 && (
        <p className="sl-empty">{query ? '没有匹配的模板' : '在热榜中将视频存入模板库，即可在这里复用。'}</p>
      )}
    </div>
  );
}
export function TemplateLibrary({
  useTemplate,
  close,
}: {
  useTemplate: (ref: StudioReference) => void;
  close: () => void;
}) {
  return (
    <LibraryPanel title="爆款模板库" close={close}>
      <TemplateList useTemplate={useTemplate} />
    </LibraryPanel>
  );
}
