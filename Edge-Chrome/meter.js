import {size} from './common.js';
export function remaining(s){
  if(!(s>=0)||!Number.isFinite(s))return '估算中';
  const n=Math.ceil(s);
  if(n<60)return Math.max(1,n)+' 秒';
  if(n<3600)return Math.floor(n/60)+' 分 '+n%60+' 秒';
  return Math.floor(n/3600)+' 小时 '+Math.floor(n/60)%60+' 分';
}
export function meter(){
  let time,previous,rate=0;
  return (bytes,total,reset=false,now=performance.now())=>{
    if(reset||time===undefined||bytes<previous){
      previous=bytes;rate=0;time=now;
    }
    const ms=now-time;
    if(ms>=600){
      const instant=(bytes-previous)*1000/ms;
      rate=rate?rate*.7+instant*.3:instant;
      time=now;previous=bytes;
    }
    const eta=rate>0&&total>bytes?remaining((total-bytes)/rate):'估算中';
    return {rate,eta,speed:rate>0?size(rate)+'/s':''};
  };
}
