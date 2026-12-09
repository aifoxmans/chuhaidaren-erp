export function shortVideoTime(value?:string|number,now=new Date()) {
  if(value==null || value==='')return null;
  const raw=String(value).trim();
  const timestamp=/^\d+$/.test(raw)?Number(raw)*(raw.length<=10?1000:1):Date.parse(raw.replace(' ','T'));
  const date=new Date(timestamp);
  if(!Number.isFinite(timestamp) || !Number.isFinite(date.getTime()))return null;
  const clock=date.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
  const yesterday=new Date(now);yesterday.setDate(now.getDate()-1);
  const label=date.toDateString()===now.toDateString()?'今天 '+clock:date.toDateString()===yesterday.toDateString()?'昨天 '+clock:
    (date.getFullYear()===now.getFullYear()?'':date.getFullYear()+'/')+(date.getMonth()+1)+'/'+date.getDate();
  return {label,iso:date.toISOString(),full:date.toLocaleString('zh-CN',{hour12:false})};
}
