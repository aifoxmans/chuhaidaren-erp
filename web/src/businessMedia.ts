import { request } from './api';
import type { Registry } from './BusinessAccounts';

export function businessHandle(row:Record<string,unknown>):string {
  const handle=row.user_name || row.username || [row.creator_name,row.nick_name].find(v=>typeof v==='string' && v.startsWith('@'));
  return typeof handle==='string'?handle.replace(/^@/,'').toLowerCase():'';
}

export async function ownedMedia(ids:string[],handles:string[]=[]) {
  const covers=new Map<string,string>(), avatars=new Map<string,string>();
  const wanted=[...new Set(ids.filter(id=>/^\d{15,25}$/.test(id)))];
  if(!wanted.length && !handles.length)return {covers,avatars};
  const registry=await request<Registry>('/api/business/accounts');
  for (const a of registry.accounts.filter(a=>a.ready)) {
    const path='/api/business/accounts/'+a.id;
    let profile=a.profile;
    const handle=profile.username?.replace(/^@/,'').toLowerCase();
    if(handle && handles.includes(handle)){
      if (!a.profile_at || Date.parse(a.profile_at)<Date.now()-3600000) {
        profile=await request<typeof profile>(path+'/profile',{method:'POST'}).catch(()=>profile);
      }
      if(profile.profile_image && profile.username?.replace(/^@/,'').toLowerCase()===handle) avatars.set(handle,profile.profile_image);
    }
    if(!a.scopes.includes('video.list'))continue;
    const missing=wanted.filter(id=>!covers.has(id));
    for(let i=0;i<missing.length;i+=20){
      const batch=missing.slice(i,i+20);
      const page=await request<{videos?:{item_id:string;thumbnail_url?:string;poster_url?:string}[]}>(path+'/videos?ids='+batch.join(',')).catch(()=>null);
      for(const v of page?.videos||[]) {
        const cover=v.poster_url || v.thumbnail_url;
        if(batch.includes(v.item_id)&&cover) covers.set(v.item_id,cover);
      }
    }
  }
  return {covers,avatars};
}
