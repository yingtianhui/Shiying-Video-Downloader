export function resolve(raw,base) {
  const u=new URL(raw,base);
  if(!/^https?:$/.test(u.protocol)||u.username||u.password||raw.includes('{$'))
    throw Error('清单中的地址格式不支持。');
  if(base.startsWith('https:')&&u.protocol!=='https:')throw Error('已停止加载不安全的 HTTP 分段。');
  return u.href;
}
function attrs(line) {
  const out=Object.create(null);
  for(const match of line.slice(line.indexOf(':')+1).matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g))
    out[match[1]]=match[2].replace(/^"|"$/g,'');
  return out;
}
function makePart(raw,base,range,previous){
  const url=resolve(raw,base);
  if(range===undefined)return {url};
  const m=/^(\d+)(?:@(\d+))?$/.exec(range);
  const start=m?.[2]!==undefined?Number(m[2]):previous?.url===url?previous.end+1:NaN;
  const length=Number(m?.[1]),end=start+length-1;
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||length<=0)throw Error('无法确定分段的字节范围。');
  return {url,start,end};
}
export function parse(text,base) {
  const lines=text.trim().split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
  if(lines[0]!=='#EXTM3U')throw Error('没有获取到有效的 M3U8 清单，地址可能已过期。');
  const variants=[],parts=[],external=new Map();
  let map,range,seconds=0,waiting=false;
  for(const s of lines) {
    if(/^#EXT-X-(SESSION-)?KEY:/.test(s)&&attrs(s).METHOD!=='NONE')throw Error('视频已加密，暂不支持下载。');
    if(s.startsWith('#EXT-X-MEDIA:')){
      const a=attrs(s);
      if(a.TYPE==='AUDIO'&&a.URI&&a['GROUP-ID']){
        const prior=external.get(a['GROUP-ID']);
        const score=a.DEFAULT==='YES'?2:a.AUTOSELECT==='YES'?1:0;
        if(!prior||prior.score<score)external.set(a['GROUP-ID'],{url:resolve(a.URI,base),name:a.NAME||a.LANGUAGE||'默认音轨',score});
      }
    }
  }
  for(let i=1;i<lines.length;i++){
    const s=lines[i];
    if(s.startsWith('#EXT-X-STREAM-INF:')){
      const a=attrs(s),raw=lines[++i];
      if(!raw||raw.startsWith('#'))throw Error('清晰度列表不完整。');
      const bitrate=Number(a.BANDWIDTH)||0;
      const dims=/^(\d{1,5})x(\d{1,5})$/i.exec(a.RESOLUTION||'');
      const height=dims?Math.min(+dims[1],+dims[2]):0;
      const label=[height?height+'p':'分辨率未知',dims?dims[1]+' × '+dims[2]:'',
        bitrate?Math.round(bitrate/1000)+' kbps':''].filter(Boolean).join(' · ');
      const audio=external.get(a.AUDIO);
      variants.push({url:resolve(raw,base),label,height,bitrate,audio});
    }else if(s.startsWith('#EXT-X-MAP:')){
      const a=attrs(s);
      if(!a.URI||parts.length||map)throw Error('此视频包含多个或无效的初始化分段。');
      map=makePart(a.URI,base,a.BYTERANGE);
    }else if(s.startsWith('#EXT-X-BYTERANGE:'))range=s.split(':')[1];
    else if(s.startsWith('#EXTINF:')){
      if(waiting)throw Error('视频分段清单不完整。');
      waiting=true;seconds+=parseFloat(s.slice(8))||0;
    }else if(/^#EXT-X-(DISCONTINUITY|GAP|I-FRAMES-ONLY|SKIP)(:|$)/.test(s))throw Error('不支持有缺口、时间跳变或仅含关键帧的清单。');
    else if(!s.startsWith('#')){
      if(!waiting)throw Error('无法识别此清单中的视频分段。');
      parts.push(makePart(s,base,range,parts.at(-1)));
      range=undefined;waiting=false;
    }
  }
  if(variants.length){
    const choices=variants.sort((a,b)=>
      Number(b.height===1080)-Number(a.height===1080)||b.height-a.height||b.bitrate-a.bitrate);
    return {choices};
  }
  if(!lines.includes('#EXT-X-ENDLIST'))throw Error('这是直播或尚未结束的点播，无法保存完整视频。');
  if(!parts.length||waiting||range!==undefined)throw Error('清单为空或分段不完整。');
  if(parts.length>100000)throw Error('视频超过 100,000 个分段，无法在浏览器中合并。');
  return {parts:map?[map,...parts]:parts,ext:map?'mp4':'ts',seconds};
}
export function validate(bytes,ext,index,length=bytes.length){
  if(ext==='audio'&&length>7&&((bytes[0]===255&&(bytes[1]&246)===240)||
      String.fromCharCode(...bytes.subarray(0,3))==='ID3'))return;
  if(ext==='audio')ext='ts';
  if(ext==='ts'){
    if(length>=376&&bytes[0]===71&&bytes[188]===71&&length%188===0)return;
  }else{
    const box=String.fromCharCode(...bytes.subarray(4,8));
    if(bytes.length>8&&(index===0?['ftyp','moov']:['styp','moof','sidx','emsg','prft','free']).includes(box))return;
  }
  throw Error('第 '+(index+1)+' 段数据不完整或格式不支持，已停止合并。');
}
