import { shortVideoTime } from './videoTime';
import { AiCopyLabel } from './AiCopyLabel';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { accountName, accountPath, message, post, useRemote } from './BusinessAccounts';
import type { BusinessAccount, Registry } from './BusinessAccounts';
import { ErrorBox, Loading, SafeImg } from './components';
import { imgSrc } from './api';
import { csvText } from './validation';
import { BusinessPublish } from './BusinessPublish';
import type { PublishMaterial } from './api';

interface Video {item_id:string; create_time?:string|number; caption?:string; thumbnail_url?:string; share_url?:string; video_views?:number; likes?:number; comments?:number; shares?:number; average_time_watched?:number; full_video_watched_rate?:number}
interface Comment {comment_id:string; text?:string; display_name?:string; username?:string; profile_image?:string; liked?:boolean; owner?:boolean; status?:string; replies?:number; likes?:number; image_url?:string}
interface Page {cursor?:number|string; has_more?:boolean}
interface Metrics {metrics?:{date:string;video_views?:number;profile_views?:number;likes?:number;comments?:number;shares?:number}[]}
const privacyLink = '/content-ops#accounts';

function Pages({page,cursor,onChange}:{page?:Page;cursor:string;onChange:(id:string)=>void}){
  const [prev,setPrev]=useState<string[]>([]);
  if (!prev.length && !page?.has_more) return null;
  return <nav className="biz-pager" aria-label="翻页"><button className="btn small" disabled={!prev.length} onClick={()=>{onChange(prev[prev.length-1]);setPrev(prev.slice(0,-1));}}>上一页</button>
    <span>第 {prev.length+1} 页</span><button className="btn small" disabled={!page?.has_more || page.cursor==null || String(page.cursor)===cursor} onClick={()=>{setPrev([...prev,cursor]);onChange(String(page!.cursor));}}>下一页</button></nav>;
}
function Prompt({children}:{children:ReactNode}){return <div className="biz-empty">{children} <a href={privacyLink}>管理授权</a></div>;}
function views(n?:number){return n==null?'—':n.toLocaleString();}
function cover(v:Video){return <SafeImg className="biz-cover" src={imgSrc(v.thumbnail_url)} alt="作品封面"/>;}
const workCounts = [
  {field:'video_views', label:'观看次数', path:'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z'},
  {field:'likes', label:'点赞数', path:'M20.8 4.8a5.5 5.5 0 0 0-7.8 0L12 5.9l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.4a5.5 5.5 0 0 0 0-7.8Z'},
  {field:'comments', label:'评论数', path:'M21 11.5a8.5 8.5 0 0 1-8.5 8.5 10 10 0 0 1-4-.8L3 21l1.6-5.4A8.5 8.5 0 1 1 21 11.5Z'},
] as const;
const shortCount = new Intl.NumberFormat('zh-CN', {notation:'compact', maximumFractionDigits:1});

function WorkCounts({video, compact=false}:{video:Video; compact?:boolean}) {
  return <span className="biz-work-counts">{workCounts.map(({field,label,path}) => {
    const count=video[field];
    const exact=count==null?'暂无数据':Number(count).toLocaleString('zh-CN');
    return <span className="biz-count" key={field} role="img" aria-label={label+' '+exact} title={label+' '+exact}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path}/></svg>
      {count==null?'—':compact?shortCount.format(count):exact}
    </span>;
  })}</span>;
}
function PublishedTime({value}:{value:Video['create_time']}) {
  const time=shortVideoTime(value);
  return time ? <time dateTime={time.iso} title={time.full} aria-label={'发布于 '+time.full}>{time.label}</time> : null;
}
function exportRows(rows:Video[]) {
  const blob=new Blob([csvText(rows.map(v=>({'作品 ID':v.item_id,'文案':v.caption??'','发布时间':shortVideoTime(v.create_time)?.full || '','播放':v.video_views??'','点赞':v.likes??'','评论':v.comments??'','分享':v.shares??''})))],{type:'text/csv;charset=utf-8'});
  const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='TikTok-本页作品.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function AccountInsights({id}:{id:string}){
  const [days,setDays]=useState(7);
  const {data,error}=useRemote<Metrics>(accountPath(id)+'/insights?days='+days);
  const utcDay=(daysAgo:number)=>new Date(Date.now()-daysAgo*86400000).toISOString().slice(0,10);
  const start=utcDay(days),end=utcDay(1);
  const daily=(data?.metrics || []).filter(m=>m.date>=start && m.date<=end).sort((a,b)=>b.date.localeCompare(a.date));
  return <section><header className="biz-heading"><h4>账号每日表现</h4><select aria-label="账号分析日期" className="input" value={days} onChange={e=>setDays(+e.target.value)}><option value={7}>近 7 个完整 UTC 日</option><option value={30}>近 30 个完整 UTC 日</option></select></header>
    <ErrorBox message={error||''}/>{data && (daily.length?<div className="tbl-wrap biz-metrics"><table className="tbl"><thead><tr>{['日期','播放','主页访问','点赞','评论','分享'].map(v=><th key={v}>{v}</th>)}</tr></thead>
    <tbody>{daily.map(m=><tr key={m.date}><td>{m.date}</td>{[m.video_views,m.profile_views,m.likes,m.comments,m.shares].map((n,i)=><td key={i}>{views(n)}</td>)}</tr>)}</tbody></table></div>:<p className="muted">平台尚未返回所选期间的账号指标。</p>)}</section>;
}
function CommentList({id,video,caption,parent,manage,onReplies}:{id:string;video:string;caption?:string;parent?:string;manage:boolean;onReplies:(id:string)=>void}){
  const [cursor,setCursor]=useState(''),[rev,setRev]=useState(0),[busy,setBusy]=useState(''),[error,setError]=useState(''),[reply,setReply]=useState(''),[draft,setDraft]=useState('');
  const path=accountPath(id)+'/comments';
  const page=useRemote<Page & {comments?:Comment[]}>(path+'?'+new URLSearchParams({video_id:video,...(parent?{comment_id:parent}:{}),...(cursor?{cursor}:{})}),rev);
  async function act(c:Pick<Comment,'comment_id'>,action:string){
    if(action==='delete'&&!window.confirm('永久删除这条由账号发表的评论？'))return;
    setBusy(c.comment_id);setError('');
    try{await post(path,{video_id:video,comment_id:c.comment_id,action,text:['reply','create'].includes(action)?draft:undefined});setReply('');setDraft('');setRev(n=>n+1);}
    catch(e){setError(message(e));}finally{setBusy('');}
  }
  return <section className="biz-comments"><header className="biz-heading"><h4>{parent?'评论回复':'作品评论'}</h4><button className="btn small" onClick={()=>setRev(v=>v+1)}>刷新评论</button></header>
    {manage && !parent && (reply==='new'?<form className="biz-inline" onSubmit={e=>{e.preventDefault();void act({comment_id:'new'},'create');}}>
      <AiCopyLabel id="work-comment" label="作品评论内容" scope={video} value={draft} onApply={setDraft} context={{作品文案:caption}} disabled={!!busy}/>
      <input id="work-comment" className="input" aria-label="作品评论内容" autoFocus value={draft} onChange={e=>setDraft(e.target.value)}/>
      <button className="btn small teal" disabled={!draft.trim()||!!busy}>发表评论</button><button type="button" className="btn small" onClick={()=>setReply('')}>取消</button>
    </form>:<button className="btn small" onClick={()=>{setReply('new');setDraft('');}}>写评论</button>)}
    <ErrorBox message={error||page.error||''}/>{!page.data && !page.error && <Loading/>}
    {page.data && !page.data.comments?.length && <div className="biz-empty">{parent?'这条评论暂无回复。':'这条作品暂无评论。'}</div>}
    {page.data?.comments?.map(c=><article key={c.comment_id} className="biz-comment"><SafeImg className="biz-avatar" src={imgSrc(c.profile_image)} alt=""/>
      <div className="biz-grow"><strong>{c.display_name||c.username||'TikTok 用户'}</strong>{c.status==='HIDDEN' && <small> · 已隐藏</small>}
        <p>{c.text || '图片评论'}</p>{c.image_url && <SafeImg className="biz-cover" src={imgSrc(c.image_url)} alt="评论图片"/>}
        <div className="biz-tools">{!parent && !!c.replies && <button onClick={()=>onReplies(c.comment_id)}>查看回复（{c.replies}）</button>}
        {manage && <><button disabled={!!busy} onClick={()=>{setReply(c.comment_id);setDraft('');}}>回复</button>
        <button disabled={!!busy} onClick={()=>void act(c,c.liked?'unlike':'like')}>{c.liked?'取消点赞':'点赞'} {views(c.likes)}</button>
        <button disabled={!!busy} onClick={()=>void act(c,c.status==='HIDDEN'?'unhide':'hide')}>{c.status==='HIDDEN'?'恢复显示':'隐藏'}</button>
        {c.owner && <button disabled={!!busy} onClick={()=>void act(c,'delete')}>删除</button>}</>}</div>
        {reply===c.comment_id && <form className="biz-inline" onSubmit={e=>{e.preventDefault();void act(c,'reply');}}>
          <AiCopyLabel id={'comment-reply-'+c.comment_id} label="回复内容" scope={c.comment_id} value={draft} onApply={setDraft} context={{作品文案:caption,对方评论:c.text}} disabled={!!busy}/>
          <input id={'comment-reply-'+c.comment_id} className="input" aria-label="回复内容" value={draft} onChange={e=>setDraft(e.target.value)} autoFocus/>
          <button className="btn teal small" disabled={!draft.trim()||!!busy}>发送回复</button><button type="button" className="btn small" onClick={()=>setReply('')}>取消</button></form>}
      </div></article>)}
    <Pages page={page.data} cursor={cursor} onChange={setCursor}/></section>;
}
function CommentWorks({rows,selected,onSelect}:{rows:Video[];selected?:string;onSelect:(id:string)=>void}) {
  const wall=useRef<HTMLDivElement>(null);
  const [columns,setColumns]=useState(1);
  useEffect(()=>{
    const el=wall.current;
    if(!el)return;
    const measure=()=>setColumns(Math.max(1,Math.min(4,Math.floor((el.clientWidth+9)/128))));
    measure();
    const observer=new ResizeObserver(measure);observer.observe(el);
    return ()=>observer.disconnect();
  },[]);
  return <div ref={wall} className="biz-work-masonry" style={{gridTemplateColumns:'repeat('+columns+',minmax(0,1fr))'}}>
    {Array.from({length:columns},(_,col)=><div key={col}>{rows.filter((_,i)=>i%columns===col).map(v=>
      <button key={v.item_id} type="button" aria-pressed={v.item_id===selected} onClick={()=>onSelect(v.item_id)}>
        <span className="biz-work-cover">{cover(v)}<PublishedTime value={v.create_time}/><WorkCounts video={v} compact/></span>
        <span className="biz-work-caption">{v.caption || v.item_id}</span>
      </button>)}</div>)}
  </div>;
}
function Videos({a,comments}:{a:BusinessAccount;comments:boolean}){
  const [cursor,setCursor]=useState(''),[rev,setRev]=useState(0),[selected,setSelected]=useState(''),[parent,setParent]=useState('');
  const canList=a.scopes.includes('video.list'),canComment=a.scopes.includes('comment.list');
  const page=useRemote<Page & {videos?:Video[]}>(canList?accountPath(a.id)+'/videos'+(cursor?'?cursor='+encodeURIComponent(cursor):''):'',rev);
  const rows=page.data?.videos||[];
  const video=rows.some(v=>v.item_id===selected)?selected:rows[0]?.item_id;
  return <>{!comments && a.scopes.includes('user.insights') && <AccountInsights id={a.id}/>}
    {!canList?<Prompt>读取账号作品需要 video.list 权限。</Prompt>:comments&&!canComment?<Prompt>查看评论需要 comment.list 权限。</Prompt>:<>
    <div className={comments?'biz-interaction':''}><div className={comments?'biz-works-pane':''}>
    <header className="biz-heading"><h4>{comments?'选择作品':'公开作品'}</h4><div className="biz-inline"><button className="btn small" onClick={()=>setRev(n=>n+1)}>刷新作品</button>
      {!comments && <button className="btn small" disabled={!rows.length} onClick={()=>exportRows(rows)}>导出本页 CSV</button>}</div></header>
    <ErrorBox message={page.error||''}/>{!page.data && !page.error && <Loading/>}
    {page.data && !rows.length && <div className="biz-empty">TikTok 未返回公开作品。</div>}
    {comments ? <CommentWorks rows={rows} selected={video} onSelect={id=>{setSelected(id);setParent('');}}/> : rows.length>0 && <div className="tbl-wrap"><table className="tbl"><thead><tr>{['作品','分享',...(a.scopes.includes('video.insights')?['平均观看（秒）']:[])].map(x=><th key={x}>{x}</th>)}</tr></thead>
      <tbody>{rows.map(v=><tr key={v.item_id}><td><div className="biz-video">{cover(v)}
        <div>{v.share_url?.startsWith('https://')?<a href={v.share_url} target="_blank" rel="noreferrer">{v.caption||v.item_id}</a>:v.caption||v.item_id}
          <div className="biz-public-time"><PublishedTime value={v.create_time}/></div><WorkCounts video={v}/></div></div></td>
        <td>{views(v.shares)}</td>{a.scopes.includes('video.insights') && <td>{views(v.average_time_watched)}</td>}</tr>)}</tbody></table></div>}
    <Pages page={page.data} cursor={cursor} onChange={v=>{setCursor(v);setSelected('');setParent('');}}/>
    </div>{comments && <aside className="biz-comments-pane" aria-label="所选作品评论">{video?<>{parent && <button className="btn small" onClick={()=>setParent('')}>返回全部评论</button>}
      <CommentList caption={rows.find(v=>v.item_id===video)?.caption} key={video+parent} id={a.id} video={video} parent={parent} manage={a.scopes.includes('comment.list.manage')} onReplies={setParent}/></>:<p className="biz-empty">选择作品后查看评论。</p>}</aside>}</div>
    </>}</>;
}
export function BusinessContent({mode,source}:{mode:'publish'|'comments'|'perf';source?:PublishMaterial}){
  const [chosen,setChosen]=useState('');
  const reg=useRemote<Registry>('/api/business/accounts');
  const a=reg.data?.accounts.find(a=>a.id===chosen)||reg.data?.accounts.find(a=>a.ready)||reg.data?.accounts[0];
  return <section className="card biz-panel"><header className="biz-heading"><div><h3>{{publish:'自然流量发布',comments:'账号作品评论',perf:'自然流量表现'}[mode]}</h3>
    <p>{{publish:'发布到 TikTok 账号，或先发送到账号草稿箱。',comments:'按作品查看、回复和管理评论。',perf:'查看账号与公开作品的 TikTok 指标。'}[mode]}</p></div>
    {a && <select aria-label="运营账号" className="input" value={a.id} onChange={e=>setChosen(e.target.value)}>{reg.data?.accounts.map(v=><option key={v.id} value={v.id}>{accountName(v)}</option>)}</select>}</header>
    <ErrorBox message={reg.error||''}/>{!reg.data&&!reg.error&&<Loading/>}
    {reg.data && (!a || !a.ready ? <Prompt>{a?'当前账号需重新授权。':reg.data.configured?'连接 TikTok 账号后可在此操作。':'平台尚未配置 Business 开发者应用。'}</Prompt> :
      mode==='publish'?<BusinessPublish key={a.id+(source?.id||'')} account={a} source={source}/>:<Videos key={a.id+mode} a={a} comments={mode==='comments'}/>)}
  </section>;
}
