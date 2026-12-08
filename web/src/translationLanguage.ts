export const languages:Record<string,string>={zh:'中文',en:'英语',ja:'日语',ko:'韩语',es:'西班牙语',fr:'法语',de:'德语',it:'意大利语',pt:'葡萄牙语',id:'印尼语',vi:'越南语',th:'泰语',ru:'俄语',ar:'阿拉伯语'};
type SegmenterCtor=new(locale?:string,options?:{granularity:'word'})=>{segment:(text:string)=>Iterable<{segment:string;isWordLike:boolean}>};
const Segmenter=(Intl as unknown as {Segmenter?:SegmenterCtor}).Segmenter;
const segmenter=Segmenter?new Segmenter(undefined,{granularity:'word'}):null;

export function eligibleWords(value:string){
  if(!value || /^(?:https?:\/\/|www\.)\S+$/i.test(value))return false;
  const words=segmenter?segmenter.segment(value):Array.from(value.matchAll(/[\p{L}\p{M}]+/gu),m=>({segment:m[0],isWordLike:true}));
  let n=0;for(const w of words)if(w.isWordLike && /\p{L}/u.test(w.segment) && ++n>2)return true;
  return false;
}
const scripts:ReadonlyArray<[string,RegExp]>=[['ja',/[\p{Script=Hiragana}\p{Script=Katakana}]/gu],['ko',/\p{Script=Hangul}/gu],['zh',/\p{Script=Han}/gu],['th',/\p{Script=Thai}/gu],['ar',/\p{Script=Arabic}/gu]];
export async function needsTranslation(text:string,target:string){
  if(!eligibleWords(text))return false;
  text=text.slice(0,4000);
  const letters=text.match(/\p{L}/gu)?.length || 1;
  const kanji=(text.match(scripts[2][1]) || []).length;
  for(const [lang,script] of scripts){
    const count=(text.match(script)||[]).length;
    if(count && (count+(lang==='ja'?kanji:0))/letters>=0.5)return lang!==target;
  }
  const latin=(text.match(/\p{Script=Latin}/gu)||[]).length/letters;
  if(latin>=0.8 && ['zh','ja','ko','ar','ru','th'].includes(target))return true;
  const {detectAll}=await import('tinyld');
  const guesses=detectAll(text);
  if(!guesses.length || guesses[0].lang===target)return false;
  // On a short selection, suppress the popup when the target is also a plausible interpretation.
  return guesses[0].accuracy>=0.08 && !guesses.some(g=>g.lang===target && g.accuracy>=guesses[0].accuracy*0.55);
}

// Keep paragraph and sentence boundaries when a selection exceeds the gateway request size.
export function translationChunks(text:string):string[]{
  const pieces:string[]=[];
  let rest=text;
  while(rest.length>8000){
    const window=rest.slice(0,8000);
    const breaks=[window.lastIndexOf('\n'),Math.max(...['。','！','？','. ','! ','? '].map(v=>window.lastIndexOf(v))),window.lastIndexOf(' ')];
    let end=(breaks.find(i=>i>=4000) ?? 7999)+1;
    if(/[\uD800-\uDBFF]/.test(window[end-1]))end--;
    pieces.push(rest.slice(0,end));rest=rest.slice(end);
  }
  if(rest)pieces.push(rest);
  return pieces;
}
