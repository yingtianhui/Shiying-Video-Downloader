import {resolve} from './hls.js';
const all=(e,t)=>[...e.children].filter(x=>x.localName===t);
const first=(e,t)=>all(e,t)[0];
const attr=(e,k)=>e?.getAttribute(k);
const seconds=s=>{
  const m=/^PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/.exec(s||'');
  return m?(+m[1]||0)*3600+(+m[2]||0)*60+(+m[3]||0):0;
};
function representation(nodes,url,duration){
  const rep=nodes.at(-1),set=nodes.at(-2);
  const prop=k=>attr(rep,k)||attr(set,k);
  const mime=prop('mimeType')||'';
  const type=prop('contentType')||mime.split('/')[0];
  if(!['audio','video'].includes(type)||(mime&&!mime.endsWith('/mp4')))return;
  let base=url;
  const templates=[];
  for(const node of nodes){
    const path=first(node,'BaseURL')?.textContent.trim();
    if(path)base=resolve(path,base);
    const t=first(node,'SegmentTemplate');
    if(t)templates.unshift(t);
  }
  const get=k=>templates.map(t=>attr(t,k)).find(v=>v!==null);
  const bitrate=+prop('bandwidth')||0;
  const id=attr(rep,'id');
  const parts=[];
  if(!templates.length){
    if(!first(rep,'BaseURL')||nodes.some(n=>first(n,'SegmentList')))return;
    parts.push({url:base});
  }else{
    const scale=+get('timescale')||1;
    let number=+(get('startNumber')??1),time=0;
    const media=get('media'),init=get('initialization');
    if(!init||!media)return;
    function emit(pattern){
      const path=pattern.replace(/\$(RepresentationID|Time|Number|Bandwidth)(?:%0(\d{1,2})d)?\$/g,
        (_,k,d)=>String(({RepresentationID:id,Time:time,Number:number,Bandwidth:bitrate})[k]).padStart(+d||0,'0'));
      if(parts.length>100000||/\$\w+/.test(path))throw Error('DASH 片段模板或分段数量不支持。');
      parts.push({url:resolve(path,base)});
    }
    emit(init);
    const timeline=templates.map(t=>first(t,'SegmentTimeline')).find(Boolean);
    const rows=timeline?all(timeline,'S'):[];
    if(rows.length){
      rows.forEach((row,i)=>{
        time=+(attr(row,'t')??time);
        const d=+attr(row,'d');
        const repeat=+attr(row,'r')||0;
        const count=repeat===-1?Math.ceil((+(attr(rows[i+1],'t')??duration*scale)-time)/d):repeat+1;
        if(d<=0||!Number.isSafeInteger(count)||count<1||count>100000)throw Error('DASH 时间轴不完整。');
        for(let k=0;k<count;k++){emit(media);time+=d;number++}
      });
    }else{
      const d=+get('duration');
      if(!duration||!(d>0))return;
      for(let i=0;i<Math.ceil(duration*scale/d);i++){emit(media);time+=d;number++}
    }
  }
  const height=Math.min(+prop('width'),+prop('height'))||+prop('height')||0;
  return {type,bitrate,height,parts,ext:'mp4',seconds:duration,
    label:[height?height+'p':'原画',bitrate?Math.round(bitrate/1000)+' kbps':''].filter(Boolean).join(' · ')};
}
export function dash(text,url){
  if(/<!DOCTYPE|<!ENTITY/i.test(text))throw Error('不支持此 XML 文档。');
  const root=new DOMParser().parseFromString(text,'application/xml').documentElement;
  if(root.localName!=='MPD'||attr(root,'type')==='dynamic')throw Error('仅支持静态 DASH 点播清单。');
  if(root.getElementsByTagNameNS('*','ContentProtection').length)throw Error('不支持加密的 DASH 视频。');
  const periods=all(root,'Period');
  if(periods.length!==1)throw Error('仅支持单个时段的 DASH 点播。');
  const p=periods[0],duration=seconds(attr(p,'duration'))||seconds(attr(root,'mediaPresentationDuration'));
  const sets=all(p,'AdaptationSet');
  const tracks=sets.flatMap(set=>all(set,'Representation').map(rep=>representation([root,p,set,rep],url,duration))).filter(Boolean);
  const audio=tracks.filter(r=>r.type==='audio').sort((a,b)=>b.bitrate-a.bitrate)[0];
  if(!audio&&sets.some(s=>attr(s,'contentType')==='audio'||attr(s,'mimeType')?.startsWith('audio/')))
    throw Error('该 DASH 音轨格式暂不支持合并。');
  const choices=tracks.filter(r=>r.type==='video').map(r=>({...r,audio}));
  if(!choices.length)throw Error('未找到支持的 DASH MP4 轨道。');
  return {choices};
}
