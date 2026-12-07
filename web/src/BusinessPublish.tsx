import { AiCopyLabel } from './AiCopyLabel';
import { useCaptionAssist } from './CaptionAssist';
import { materialInfo } from './MaterialActions';
import { Link } from 'react-router-dom';
import { useRef, useState } from 'react';
import { accountName, accountPath, message, post, useRemote } from './BusinessAccounts';
import type { BusinessAccount } from './BusinessAccounts';
import type { PublishMaterial } from './api';
import { api, formatTime } from './api';
import { ErrorBox } from './components';
import { isHttpUrl } from './validation';
import { isTikTokPage } from './studioReference';

type Privacy = {privacy_level_options?:string[]; comment_disabled?:boolean; max_video_post_duration_sec?:number};
type Task = {id:string;caption:string;kind:string;status:string;reason:string;created_at:string;trackable:boolean;draft:boolean};
const visibility:Record<string,string>={PUBLIC_TO_EVERYONE:'所有人',MUTUAL_FOLLOW_FRIENDS:'互关好友',FOLLOWER_OF_CREATOR:'关注者',SELF_ONLY:'仅自己'};
const labels:Record<string,string>={SUBMITTING:'正在提交，勿重复发送',PROCESSING:'平台处理中',PROCESSING_DOWNLOAD:'平台正在下载素材',PROCESSING_UPLOAD:'平台正在上传',PUBLISH_COMPLETE:'已发布',SEND_TO_USER_INBOX:'已送达 TikTok 草稿箱',FAILED:'发布失败',UNKNOWN:'提交结果待核实'};
export function BusinessPublish({account:a,source}:{account:BusinessAccount;source?:PublishMaterial}){
  const path=accountPath(a.id);
  const canPublish=a.scopes.includes('video.publish'),canDraft=a.scopes.includes('video.upload');
  const [draft,setDraft]=useState(canDraft),[kind,setKind]=useState(source?.kind==='photo'?'photo':'video');
  const [links,setLinks]=useState(source?.urls.join('\n')||''),[caption,setCaption]=useState(source?.caption||'');
  const [title,setTitle]=useState(''),[level,setLevel]=useState(''),[brand,setBrand]=useState(false),[branded,setBranded]=useState(false);
  const [ai,setAi]=useState(!!source?.ai_generated),[allow,setAllow]=useState(true),[busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [revision,setRevision]=useState(0);
  const retryId=useRef<{key:string;id:string}>();
  const policy=useRemote<Privacy>(!draft && canPublish?path+'/privacy':'');
  const history=useRemote<Task[]>(path+'/posts',revision);
  const urls=links.split(/\r?\n/).map(v=>v.trim()).filter(Boolean);
  const photo=kind==='photo';
  const commentsAvailable=policy.data?.comment_disabled===false;
  const assist = useCaptionAssist({source:{kind:photo?'photo':'video',urls},context:[title,caption].filter(Boolean).join('\n'),disabled:!!busy,onApply:setCaption});
  const copyContext = {图文标题:title,作品文案:caption,账号:accountName(a),素材文案:source?.caption};
  const sharePage=urls.some(isTikTokPage);
  const valid=urls.length>0 && urls.length<=(photo?35:1) && !sharePage && urls.every(isHttpUrl) &&
    (draft?canDraft:canPublish && !!policy.data?.privacy_level_options?.includes(photo?level:'PUBLIC_TO_EVERYONE'));
  async function upload(files: File[]) {
    if (!files.length || busy) return;
    if (photo && urls.length+files.length>35) {setError('每篇图文最多使用 35 张图片');return;}
    setBusy('upload');setError('');setNotice('');
    let count=0;
    try {
      for (const file of files) {
        if (file.size>(photo?20:100)*1024*1024) throw new Error(photo?'每张图片最多 20 MB':'视频最多 100 MB');
        const m=await api.uploadMaterial(file);
        if (m.kind!==kind) throw new Error('文件类型与当前发布类型不符，请重新选择');
        setLinks(prev=>photo?[prev.trim(),...m.urls].filter(Boolean).join('\n'):m.urls[0]);
        count++;
      }
      setNotice(`已存入素材库并带入 ${count} 个文件。`);
    } catch(e) {setError((count?`已带入 ${count} 张图片。`:'')+message(e));}
    finally {setBusy('');}
  }
  async function submit(){
    if (!valid || busy) return;
    const target=draft?'发送到 TikTok 草稿箱':photo?'发布图文（'+visibility[level]+'）':'公开发布视频';
    if (!window.confirm('确认使用 '+accountName(a)+' '+target+'？')) return;
    const body={kind,urls,caption,title,draft,privacy_level:level,brand,branded,ai,allow_comment:allow};
    const key=JSON.stringify(body);
    if (retryId.current?.key!==key) retryId.current={key,id:crypto.randomUUID()};
    setBusy('submit');setError('');setNotice('');
    try{
      const res=await post<{status:string;reason?:string}>(path+'/posts',{id:retryId.current.id,...body});
      setNotice((labels[res.status]||res.status)+(res.reason?' · '+res.reason:''));
      if (res.status==='FAILED')retryId.current=undefined;
      else if(res.status==='PROCESSING'){setLinks('');setTitle('');setCaption('');retryId.current=undefined;}
    }catch(e){setError(message(e));}finally{setBusy('');setRevision(n=>n+1);}
  }
  async function check(task:Task){
    setBusy(task.id);setError('');
    try{await post(path+'/posts/'+task.id+'/status');setRevision(n=>n+1);}
    catch(e){setError(message(e));}finally{setBusy('');}
  }
  return <div className="biz-publish-grid"><div className="biz-form">
    {source && <div className="biz-note">已带入{source.kind==='photo'?'图片':'视频原片'}。{materialInfo(source)}</div>}
    <div className="seg-ctrl"><button disabled={!!busy} className={!photo?'active':''} onClick={()=>{if(photo){setKind('video');setLinks('');}}}>视频</button>
      <button disabled={!!busy} className={photo?'active':''} onClick={()=>{if(!photo){setKind('photo');setLinks('');}}}>图文</button></div>
    <label>发布方式<select className="input" value={draft?'draft':'publish'} onChange={e=>setDraft(e.target.value==='draft')}>
      {canDraft && <option value="draft">发送到 TikTok 草稿箱</option>}{canPublish && <option value="publish">{photo?'直接发布图文':'直接公开发布视频'}</option>}</select></label>
    {!canDraft && !canPublish && <p className="biz-note">请重新授权发布或草稿权限。</p>}
    <label>{photo?'图片网址（每行一张，最多 35 张）':'视频原片网址'}<textarea className="input" rows={photo?4:2} value={links} onChange={e=>setLinks(e.target.value)} placeholder={photo?'https://…/photo.jpg':'https://…/video.mp4'}/></label>
    <div><label className="btn small">{busy==='upload'?'正在上传…':'上传至素材库并填入'}<input type="file" hidden disabled={!!busy} multiple={photo}
      accept={photo?'image/jpeg,image/webp':'video/mp4,video/quicktime,video/webm'} onChange={e=>{const files=Array.from(e.target.files||[]);e.target.value='';void upload(files);}}/></label>
      {' '}<Link to="/assets">打开创作素材库</Link></div>
    <small className="muted">TikTok 会直接读取文件。请在 Business 应用验证素材域名或网址前缀。{photo?'支持 JPG、JPEG、WebP 图片。':'支持 MP4、MOV 或 WebM 原片。'}{!photo && policy.data?.max_video_post_duration_sec?' 该账号最长 '+policy.data.max_video_post_duration_sec+' 秒。':''}</small>
    {sharePage && <ErrorBox message="检测到 TikTok 分享或播放页面，请填写素材文件的直接网址。"/>}
    {photo && <div className="copy-field"><AiCopyLabel id="biz-photo-title" label="图文标题" scope={a.id} value={title} onApply={setTitle} context={copyContext} limit={90} disabled={!!busy}/><input id="biz-photo-title" className="input" maxLength={90} value={title} onChange={e=>setTitle(e.target.value)}/></div>}
    {(!draft||photo) && <><div className="copy-field"><AiCopyLabel id="biz-caption" label="作品文案" scope={a.id + kind} value={caption} onApply={setCaption} context={copyContext} limit={photo?4000:2200} disabled={!!busy} extra={assist.trigger}/><textarea id="biz-caption" className="input" rows={3} maxLength={photo?4000:2200} value={caption} onChange={e=>setCaption(e.target.value)}/></div>
      {assist.feedback}</>}
    {!draft && <>{photo && <label>可见范围<select className="input" value={level} onChange={e=>setLevel(e.target.value)}><option value="">选择可见范围</option>
      {policy.data?.privacy_level_options?.map(v=><option key={v} value={v}>{visibility[v]||v}</option>)}</select></label>}
      {!photo && policy.data && !policy.data.privacy_level_options?.includes('PUBLIC_TO_EVERYONE') && <p className="biz-note">此账号不支持公开视频，请选择草稿箱。</p>}
      <div className="biz-checks"><label><input type="checkbox" checked={brand} onChange={e=>setBrand(e.target.checked)}/>推广自有品牌</label>
        <label><input type="checkbox" checked={branded} onChange={e=>setBranded(e.target.checked)}/>品牌合作</label>
        <label><input type="checkbox" checked={ai} onChange={e=>setAi(e.target.checked)}/>含 AI 生成内容</label>
        <label><input type="checkbox" checked={allow && commentsAvailable} disabled={!commentsAvailable} onChange={e=>setAllow(e.target.checked)}/>允许评论</label></div></>}
    <ErrorBox message={policy.error||error}/>{notice && <p className="biz-note" role="status">{notice}</p>}
    <button className="btn teal" disabled={!!busy||!valid} onClick={()=>void submit()}>{busy==='submit'?'提交中…':draft?'发送到 TikTok 草稿箱':photo?'确认发布图文':'确认公开发布视频'}</button>
  </div><aside><header className="biz-heading"><h4>账号发布记录</h4><button className="btn small" onClick={()=>setRevision(n=>n+1)}>刷新列表</button></header>
    <ErrorBox message={history.error||''}/>{history.data?.length===0 && <div className="biz-empty">此账号暂无 ERP 发布记录。</div>}
    {history.data?.map(t=><article key={t.id} className="biz-task"><strong>{t.caption||(t.kind==='photo'?'图文作品':'视频作品')}</strong><p>{formatTime(t.created_at)} · {t.draft?'草稿箱':'直接发布'}</p>
      <div className="biz-inline"><span>{labels[t.status]||t.status}</span>{t.trackable && !['PUBLISH_COMPLETE','FAILED','SEND_TO_USER_INBOX'].includes(t.status) && <button className="btn small" disabled={!!busy} onClick={()=>void check(t)}>查询平台状态</button>}</div>
      {t.reason && <small>{t.reason}</small>}{['UNKNOWN','SUBMITTING'].includes(t.status)&&<small>请先到 TikTok 核实是否收到作品，再决定是否重新提交。</small>}</article>)}</aside></div>;
}
