export const levels=[['1080','1080p'],['720','720p'],['1440','1440p · 2K'],['2160','2160p · 4K'],['best','最高画质']];
export function preferences(menu,selected){
  menu.replaceChildren(...levels.map(([k,v])=>new Option(v,k)));
  menu.value=selected||'1080';
}
export function order(choices,pref){
  const target=Number(pref)||Infinity;
  function rank(c){return !c.height?3:c.height===target?0:c.height<target?1:2}
  return [...choices].sort((a,b)=>rank(a)-rank(b)||(rank(a)===2?a.height-b.height:b.height-a.height)||b.bitrate-a.bitrate);
}
