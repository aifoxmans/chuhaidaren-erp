/// <reference types="vite/client" />
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import type { VideoProfile } from './api';
import agnes from './assets/video-models/agnes.png';
import sandai from './assets/video-models/sandai.svg';
import happyhorse from './assets/video-models/happyhorse.svg';
import './VideoModelPicker.css';

const artwork = import.meta.glob<string>(
  '/node_modules/@lobehub/icons-static-svg/icons/{alibabacloud-color,bytedance-color,doubao-color,gemini-color,google-color,grok,kling-color,meta-color,minimax-color,openai,qwen-color,sora-color,vidu-color,xai}.svg',
  { eager: true, query: '?url', import: 'default' },
);
const icons = Object.fromEntries(Object.entries(artwork).map(([path, url]) => [
  path.split('/').pop()!.replace(/(-color)?\.svg$/, ''), url,
]));
Object.assign(icons, { agnes, sandai, happyhorse });

function Mark({icon, name}: {icon?: string; name: string}) {
  const src = icons[(icon || '').split('.')[0].toLowerCase()];
  return <span className="video-model-mark" aria-hidden="true">
    {src ? <img src={src} alt=""/> : name.slice(0, 1).toUpperCase()}
  </span>;
}

const strokes = {
  search: 'M15 15l4.5 4.5M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0Z',
  chevron: 'm6.5 9 5.5 5.5L17.5 9',
  check: 'm5 12 4.2 4.2L19 6.8',
  grid: 'M3.5 3.5h7v7h-7zM14 3.5h6.5v7H14zM3.5 14h7v6.5h-7zM14 14h6.5v6.5H14z',
  clear: 'm6 6 12 12M18 6 6 18',
};
function Glyph({name}: {name: keyof typeof strokes}) {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={strokes[name]}/></svg>;
}

interface Props {
  models: VideoProfile[];
  selected?: VideoProfile;
  defaultId: string;
  onChange: (id: string) => void;
}

export function VideoModelPicker({models, selected, defaultId, onChange}: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [vendor, setVendor] = useState('');
  const [position, setPosition] = useState<CSSProperties>({});
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const groups = new Map<string, VideoProfile[]>();
  for (const model of models) {
    const key = model.vendor || '其他供应商';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(model);
  }
  const suppliers = [...groups].sort(([a], [b]) => a.localeCompare(b));
  const needle = query.trim().toLowerCase();
  const visible = suppliers.flatMap(([name, items]) => {
    if (vendor && name !== vendor) return [];
    const matches = items.filter(m => [m.id, name, ...m.resolutions, ...(m.variants || []).map(v => v.model)]
      .some(term => term.toLowerCase().includes(needle)));
    return matches.length ? [{name, items: matches}] : [];
  });
  const selectedVisible = visible.some(group => group.items.some(m => m.id === selected?.id));
  const tabStop = selectedVisible ? selected?.id : visible[0]?.items[0]?.id;

  useLayoutEffect(() => {
    if (!open) return;
    function place(event?: Event) {
      if (event?.target instanceof Node && panel.current?.contains(event.target)) return;
      const rect = trigger.current!.getBoundingClientRect();
      const width = Math.min(526, document.documentElement.clientWidth - 24);
      const left = Math.max(12, Math.min(rect.right - width, document.documentElement.clientWidth - width - 12));
      const viewport = window.visualViewport;
      const viewportTop = viewport?.offsetTop ?? 0;
      const below = viewportTop + (viewport?.height ?? window.innerHeight) - rect.bottom - 16;
      const above = rect.top - viewportTop - 16;
      const up = below < 355 && above > below;
      setPosition({left: left - rect.left, width, maxHeight: Math.min(426, Math.max(0, up ? above : below)),
        ...(up ? {bottom: 'calc(100% + 6px)'} : {top: 'calc(100% + 6px)'})});
    }
    place();
    window.visualViewport?.addEventListener('resize', place);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.visualViewport?.removeEventListener('resize', place);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const focus = window.matchMedia('(pointer: fine)').matches ? search.current : panel.current;
    focus?.focus({preventScroll: true});
    const picked = list.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (picked && list.current) {
      list.current.scrollTop += picked.getBoundingClientRect().top - list.current.getBoundingClientRect().top - 44;
    }
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  function show() {
    setQuery('');
    setVendor('');
    setOpen(true);
  }
  function close() {
    setOpen(false);
    trigger.current?.focus({preventScroll: true});
  }
  function navigate(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    const options = Array.from(list.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') || []);
    const index = options.indexOf(event.target as HTMLButtonElement);
    if (event.target === search.current && event.key === 'Enter') {
      event.preventDefault();
      options[0]?.click();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || (index >= 0 && ['Home', 'End'].includes(event.key))) {
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 :
        index < 0 ? (event.key === 'ArrowDown' ? 0 : options.length - 1) :
        index + (event.key === 'ArrowDown' ? 1 : -1);
      options[Math.max(0, Math.min(next, options.length - 1))]?.focus();
    }
  }
  function filterBy(name: string) {
    setVendor(name);
    if (list.current) list.current.scrollTop = 0;
  }
  return <div className="video-model-picker" ref={root}
    onBlur={e => {if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);}}>
    <button type="button" ref={trigger} className="video-model-trigger" aria-label="视频模型"
      aria-describedby={selected ? id + '-current' : undefined} aria-haspopup="dialog" aria-expanded={open}
      aria-controls={open ? id : undefined} disabled={!models.length}
      onClick={() => open ? close() : show()}
      onKeyDown={e => {if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {e.preventDefault(); show();}}}>
      {selected && <Mark name={selected.id} icon={selected.icon || selected.vendor_icon}/>}
      <span className="video-model-current" id={id + '-current'}>
        <strong>{selected?.id || '暂无可选模型'}</strong>{selected?.vendor && <small>{selected.vendor}</small>}
      </span>
      <Glyph name="chevron"/>
    </button>
    {open && <div ref={panel} id={id} role="dialog" aria-label="选择视频模型" tabIndex={-1}
      className="video-model-panel" style={position} onKeyDown={navigate}>
      <div className="video-model-search">
        <Glyph name="search"/>
        <input ref={search} aria-label="搜索模型" placeholder="搜索模型、供应商或分辨率" value={query}
          onChange={e => {setQuery(e.target.value); if (list.current) list.current.scrollTop = 0;}}/>
        {query && <button type="button" aria-label="清空搜索" onClick={() => {setQuery(''); search.current?.focus();}}>
          <Glyph name="clear"/></button>}
      </div>
      <div className="video-model-body">
        <div className="video-model-suppliers" role="group" aria-label="筛选供应商">
          <span className="video-model-rail-title">供应商</span>
          <button type="button" aria-pressed={!vendor} onClick={() => filterBy('')}>
            <Glyph name="grid"/><span>全部</span><small>{models.length}</small>
          </button>
          {suppliers.map(([name, items]) => <button type="button" aria-pressed={vendor === name}
            key={name} onClick={() => filterBy(name)}>
            <Mark name={name} icon={items[0].vendor_icon}/><span>{name}</span><small>{items.length}</small>
          </button>)}
        </div>
        <div ref={list} role="listbox" aria-label="可选视频模型" className="video-model-options">
          {visible.map(({name, items}) => <div role="group" aria-label={name} key={name}>
            <div className="video-model-vendor">{name}</div>
            {items.map(m => {
              const active = m.id === selected?.id;
              const preferred = m.id === defaultId || m.variants?.some(v => v.model === defaultId);
              return <button type="button" role="option" key={m.id} aria-label={m.id} aria-selected={active}
                aria-description={[preferred && '默认模型', ...m.resolutions].filter(Boolean).join('，')}
                tabIndex={m.id === tabStop ? 0 : -1}
                onClick={() => {onChange(m.id); close();}}>
                <Mark name={m.id} icon={m.icon || m.vendor_icon}/>
                <span className="video-model-details"><strong>{m.id}</strong>
                  <span className="video-model-specs">{preferred && <em>默认</em>}{m.resolutions.map(r => <small key={r}>{r}</small>)}</span>
                </span>
                {active && <span className="video-model-tick"><Glyph name="check"/></span>}
              </button>;
            })}
          </div>)}
          {!visible.length && <div className="video-model-empty"><span role="status">没有匹配的模型</span>
            <button type="button" onClick={() => {setQuery(''); filterBy(''); search.current?.focus();}}>清除筛选</button>
          </div>}
        </div>
      </div>
    </div>}
  </div>;
}
