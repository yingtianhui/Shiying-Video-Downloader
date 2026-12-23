export function showCover(btn,thumb,poster){
  function load(src,next){
    if(!src||!/^https?:\/\/|^data:image\/(?:jpeg|webp|png);base64,/i.test(src)){
      if(next)load(next);return;
    }
    const img=new Image();
    img.alt='视频封面';img.referrerPolicy='no-referrer';img.decoding='async';
    img.onerror=()=>{if(next)load(next)};
    img.onload=()=>{if(!btn.querySelector('img'))btn.prepend(img)};
    img.src=src;
  }
  load(poster,thumb);
}
export function captureCover(btn,player){
  if(!player.videoWidth||btn.querySelector('img'))return;
  try{
    const c=document.createElement('canvas');c.width=384;c.height=216;
    const k=Math.max(c.width/player.videoWidth,c.height/player.videoHeight);
    c.getContext('2d').drawImage(player,(c.width-player.videoWidth*k)/2,(c.height-player.videoHeight*k)/2,player.videoWidth*k,player.videoHeight*k);
    showCover(btn,c.toDataURL('image/jpeg',.8));
  }catch{}
}
export async function coverFromFile(btn,file){
  if(btn.querySelector('img')||!file.size)return;
  const v=document.createElement('video'),url=URL.createObjectURL(file.slice(0,file.size,'video/mp4'));
  try{
    await new Promise(resolve=>{
      const timer=setTimeout(resolve,2400);
      const end=()=>{clearTimeout(timer);resolve()};
      v.muted=true;v.preload='auto';
      v.onloadedmetadata=()=>{if(v.duration>.2&&isFinite(v.duration))v.currentTime=Math.min(2,v.duration*.15)};
      v.onloadeddata=()=>{if(!v.seeking)end()};
      v.onseeked=end;v.onerror=end;v.src=url;
    });
    captureCover(btn,v);
  }finally{v.removeAttribute('src');v.load();URL.revokeObjectURL(url)}
}
