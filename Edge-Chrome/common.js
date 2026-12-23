export const api=globalThis.browser || globalThis.chrome;
export const $=id=>document.getElementById(id);
export function element(tag, cls, text) {
  const e=document.createElement(tag);
  if (cls) e.className=cls;
  if (text) e.textContent=text;
  return e;
}
export function fileBase(text){
  const clean=String(text||'').trim().replace(/\.(?:mp4|m3u8|webm|mkv|mov|avi|flv|ogv|m4v|mpd|ts)$/i,'')
    .replace(/[\\/:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ')
    .replace(/\s+/g,' ').trim().replace(/^[. ]+/,'');
  const name=Array.from(clean).slice(0,58).join('').replace(/[ .]+$/,'')||'网页视频';
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)?'_'+name:name;
}
export function pattern(raw){
  const u=new URL(raw);
  if(!/^https?:$/.test(u.protocol)||u.username||u.password)throw Error('地址格式不支持');
  return u.protocol+'//'+u.hostname+'/*';
}
export function time(s){
  const n=Math.floor(s);
  return [Math.floor(n/3600)||null,Math.floor(n/60)%60,n%60].filter(v=>v!==null)
    .map((v,i)=>i ? String(v).padStart(2,'0'):v).join(':');
}
export function size(n){
  if(n>=1073741824)return (n/1073741824).toFixed(2)+' GB';
  return n>=1048576?(n/1048576).toFixed(1)+' MB':Math.ceil(n/1024)+' KB';
}
