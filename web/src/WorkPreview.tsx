import { CopyWorkLink, sourceWorkLink } from './WorkActions';
import { useEffect, useRef, useState } from 'react';
import { api, imgSrc, type PublishMaterial, type WorkAsset } from './api';
import { SafeImg } from './components';
import { useDialog } from './hooks';
import { PhoneFrame } from './PhonePreview';
import { rankingSourceUrl } from './ranking';
import { MaterialIcon } from './StudioMaterialTile';
import { TikTokPlayer } from './StudioMedia';
import { StreamVideo } from './StudioVideoPlayer';
import { referenceSource } from './studioReference';
import { isHttpUrl } from './validation';

export function WorkPreviewButton({ work, onOpen }: { work: WorkAsset; onOpen: (w: WorkAsset) => void }) {
  const photo = work.kind === 'photo' || work.kind === 'image';
  const cover = work.cover_url || (photo && work.url && isHttpUrl(work.url) ? work.url : '');
  return <button type="button" className="work-preview-trigger" aria-haspopup="dialog"
    aria-label={'手机预览 · ' + (work.title || '无标题素材')} onClick={() => onOpen(work)}>
    <span className="work-preview-thumb">
      {cover ? <SafeImg src={imgSrc(cover)} alt="" loading="lazy"/> : <MaterialIcon name={photo ? 'gallery' : 'film'}/>}
    </span>
    <span className="work-preview-label"><strong title={work.title}>{work.title || '无标题素材'}</strong><small>手机预览 ›</small></span>
  </button>;
}

function Gallery({ urls, onRetry }: { urls: string[]; onRetry: () => void }) {
  const [index, setIndex] = useState(0);
  const [failed, setFailed] = useState(false);
  const touch = useRef<{x: number; y: number}>();
  function move(offset: number) {
    const next = Math.max(0, Math.min(urls.length - 1, index + offset));
    if (next !== index) { setIndex(next); setFailed(false); }
  }
  return <div className="work-gallery" tabIndex={urls.length > 1 ? 0 : undefined}
    aria-label="素材图片" onKeyDown={e => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); move(e.key === 'ArrowRight' ? 1 : -1); }
    }} onTouchStart={e => { touch.current = {x: e.touches[0].clientX, y: e.touches[0].clientY}; }}
    onTouchEnd={e => {
      if (!touch.current) return;
      const dx = e.changedTouches[0].clientX - touch.current.x, dy = e.changedTouches[0].clientY - touch.current.y;
      if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) move(dx < 0 ? 1 : -1);
      touch.current = undefined;
    }}>
    {failed ? <div className="work-preview-message" role="status">此图片暂时无法读取<button className="btn small" onClick={onRetry}>重试</button></div> :
      <img key={index} src={imgSrc(urls[index])} alt={`素材图片 ${index + 1}`} referrerPolicy="no-referrer" onError={() => setFailed(true)}/>}
    {urls.length > 1 && <nav className="work-gallery-nav" aria-label="图片翻页">
      <button aria-label="上一张" disabled={!index} onClick={() => move(-1)}>‹</button>
      <span aria-live="polite">{index + 1} / {urls.length}</span>
      <button aria-label="下一张" disabled={index === urls.length - 1} onClick={() => move(1)}>›</button>
    </nav>}
  </div>;
}

function Original({ work, retry }: { work: WorkAsset; retry: () => void }) {
  const [material, setMaterial] = useState<PublishMaterial>();
  const [error, setError] = useState('');
  const video = work.kind === 'video';
  const resolve = work.publishable && (!video || work.source === 'upload');
  useEffect(() => {
    if (!resolve) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      controller.abort();
      setError('读取素材超时，请重试');
    }, 20000);
    api.material(work.source, work.id, controller.signal).then(m => {
      if (controller.signal.aborted) return;
      if (!m.urls.length) throw new Error('此素材缺少原片地址');
      setMaterial(m);
    }).catch(e => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '读取素材失败'); })
      .finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [work.source, work.id, resolve]);

  if (error) return <div className="work-preview-message" role="alert">{error}<button className="btn small" onClick={retry}>重试</button></div>;
  if (resolve && !material) return <div className="work-preview-message" role="status">正在读取素材…</div>;
  const direct = work.url && isHttpUrl(work.url) ? work.url : '';
  if (video) {
    const source = referenceSource(direct, rankingSourceUrl({video_id: work.url}, 'videos'));
    if (work.publishable || (source.url && !source.embedded)) {
      return <StreamVideo autoPlay archiveId={work.source === 'post' && work.publishable ? work.id : undefined}
        generationId={work.source === 'ai_task' ? work.id : undefined}
        sourceUrl={material?.urls[0] || (!source.embedded ? source.url : undefined)} onRetry={retry}/>;
    }
    if (source.videoId) return <TikTokPlayer url={source.url} title={work.title || '已发布视频'}/>;
    if (source.embedded && source.url) return <div className="work-preview-message">此分享链接需在 TikTok 内播放<a href={source.url} target="_blank" rel="noreferrer">打开原视频 ↗</a></div>;
  } else if (work.kind === 'photo' || work.kind === 'image') {
    const urls = material?.urls ?? (direct ? [direct] : []);
    if (urls.length) return <Gallery urls={urls} onRetry={retry}/>;
  }
  return <div className="work-preview-message">
    {work.cover_url && <SafeImg src={imgSrc(work.cover_url)} alt="素材封面"/>}
    {work.cover_url ? '此记录仅有封面，未保存原片' : '此记录暂无可预览的素材'}
  </div>;
}

export function WorkPhone({work}:{work:WorkAsset}) {
  const [attempt,setAttempt]=useState(0);
  return <PhoneFrame dark><div className="work-preview-screen"><Original key={work.source+work.id+':'+attempt} work={work} retry={()=>setAttempt(n=>n+1)}/></div></PhoneFrame>;
}

export function WorkPreview({ work, onClose }: { work: WorkAsset; onClose: () => void }) {
  const panel = useDialog(true, onClose);

  return <div className="modal-mask work-preview-mask" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div ref={panel} className="work-preview-panel" aria-labelledby="work-preview-title">
      <header><h2 id="work-preview-title">素材手机预览</h2>
        <CopyWorkLink url={sourceWorkLink(work.url)}/><button type="button" className="studio-dialog-close" aria-label="关闭预览" onClick={onClose}><MaterialIcon name="close"/></button>
      </header>
      <WorkPhone work={work}/>
      <footer title={work.title}>{work.title || '无标题素材'}</footer>
    </div>
  </div>;
}
