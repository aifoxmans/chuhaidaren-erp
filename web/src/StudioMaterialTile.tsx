import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { imgSrc } from './api';
import type { VideoAsset } from './api';
import { SafeImg } from './components';

const paths = {
  upload: 'M12 16V3m-5 5 5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  link: 'm10 14 4-4m-6 2-2 2a3.5 3.5 0 0 0 5 5l3-3m2-4 2-2a3.5 3.5 0 0 0-5-5l-3 3',
  gallery: 'M4 4h16v16H4zM5 17l4-5 4 4 3-3 4 4M15 8h.01',
  film: 'M3 6h13v12H3zM16 10l5-3v10l-5-3',
  replace: 'M4 10a8 8 0 0 1 13.5-4L20 9m0-5v5h-5M20 14a8 8 0 0 1-13.5 4L4 15m5 0H4v5',
  remove: 'M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 10v7m4-7v7',
  play: 'm9 5 10 7-10 7z',
  sound: 'M3 10v4m4-8v12m5-16v20m5-16v12m4-8v4',
  close: 'm6 6 12 12M6 18 18 6',
  check: 'm4 12 5 5L20 6',
  remix: 'M4 4h11v3M4 8V4m4 5h12v11H8zM12 12l4 2.5-4 2.5z',
} as const;
export function MaterialIcon({name}:{name:keyof typeof paths}) {
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill={name==='play'?'currentColor':'none'}
    stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]}/></svg>;
}

interface TileProps {
  id:string; asset:VideoAsset; index:number; sortable:boolean; frame:boolean; pending?:boolean; poster?:string;
  replace:()=>void; remove:()=>void; preview:()=>void;
}
export function StudioMaterialTile({id,asset,index,sortable,frame,pending,poster,replace,remove,preview}:TileProps) {
  const {attributes,listeners,setNodeRef,setActivatorNodeRef,transform,transition,isDragging} = useSortable({id,disabled:!sortable});
  const pos = index+1;
  const kindName = {image:'图片',video:'视频',audio:'音频'}[asset.kind];
  return <li ref={setNodeRef} className={'studio-material-tile material-'+asset.kind} data-dragging={isDragging || undefined}
    style={{transform:CSS.Transform.toString(transform),transition}}>
    {asset.kind==='image' ? <SafeImg src={imgSrc(asset.url)} alt={'素材 '+pos} draggable={false}/> :
      pending ? (poster && <SafeImg src={imgSrc(poster)} alt="" draggable={false}/>) :
      asset.kind==='video' ? <video src={asset.url} playsInline preload="metadata" muted aria-label={'视频素材 '+pos}/> :
      <div className="studio-sound-art" aria-hidden="true"><MaterialIcon name="sound"/></div>}
    {sortable && <button type="button" className="studio-material-drag" ref={setActivatorNodeRef} {...attributes} {...listeners}
      aria-label={'拖动'+kindName+'素材 '+pos+' 排序'}/>}
    {pending ? <button type="button" className="studio-pending-film" onClick={preview}><MaterialIcon name="upload"/>补充原片</button> : asset.kind!=='image' && <button type="button" className="studio-material-play" onClick={preview}
      title={'播放'+kindName} aria-label={'播放'+kindName+'素材 '+pos}><MaterialIcon name="play"/></button>}
    {frame && <small className="studio-frame-role">{index?'尾帧':'首帧'}</small>}
    <div className="studio-tile-tools">
      <button type="button" title="替换素材" aria-label={'替换素材 '+pos} onClick={replace}><MaterialIcon name="replace"/></button>
      <button type="button" title="移除素材" aria-label={'移除素材 '+pos} onClick={remove}><MaterialIcon name="remove"/></button>
    </div>
  </li>;
}
