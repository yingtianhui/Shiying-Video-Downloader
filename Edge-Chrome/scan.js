// Return serializable data from the isolated world of each accessible frame.
(async () => {
  const items = new Map(), embeds = new Set(), blobs = new Map();
  const types = {'video/mp4':'mp4','video/webm':'webm','video/ogg':'ogv','video/quicktime':'mov',
    'video/x-matroska':'mkv','video/x-msvideo':'avi','video/x-flv':'flv',
    'application/vnd.apple.mpegurl':'m3u8','application/x-mpegurl':'m3u8','application/dash+xml':'mpd'};
  const ext = /\.(mp4|webm|m4v|mov|ogv|mkv|avi|flv|m3u8|mpd)$/i;
  let protectedMedia=false,hasBlob=false;
  function cover(raw){
    if(!raw||raw.length>4096)return '';
    try{
      const url=new URL(raw,document.baseURI);
      return /^https?:$/.test(url.protocol)&&!url.username&&!url.password?url.href:'';
    }catch{return ''}
  }
  const mainPoster=cover(document.querySelector('meta[property="og:image"],meta[name="twitter:image"]')?.content);
  function add(raw,source,info={},mime=''){
    if (!raw || raw.length>16384 || items.size>=300) return;
    let u;
    try {u=new URL(raw,document.baseURI)} catch{return}
    if (u.protocol==='blob:') {
      if(source==='播放器'){
        hasBlob=true;
        if(u.origin===location.origin&&blobs.size<20) blobs.set(u.href,info);
      }
      return;
    }
    if (!/^https?:$/.test(u.protocol)||u.username||u.password) return;
    u.hash='';
    const suffix=ext.exec(u.pathname)?.[1]?.toLowerCase();
    const type=types[mime.split(';')[0].trim().toLowerCase()];
    const fmt = ['m3u8','mpd'].includes(type) ? type : suffix || type;
    if (!fmt && (source!=='播放器'||mime.startsWith('audio/')||/\.(m4s|ts|mp3|m4a|aac|html?|js|mp4v|cmfv|cmfa)$/i.test(u.pathname))) return;
    if (source==='资源' && /(?:^|[\/_.-])(?:init|seg(?:ment)?|chunk|frag(?:ment)?|part)[_.-]?\d*\.mp4$/i.test(u.pathname)) return;
    const prior=items.get(u.href);
    if (prior) {
      if(!prior.fmt && fmt) prior.fmt=fmt;
      if(info.playing || (!prior.height && info.height)) Object.assign(prior,info);
      if(info.hint&&!prior.height) prior.hint=info.hint;
      if(info.poster&&!prior.poster)prior.poster=info.poster;
      return;
    }
    items.set(u.href,{url:u.href,fmt:fmt||'',source,...info});
  }
  const roots=[document];
  for (const root of roots) {
    const walk=document.createTreeWalker(root,NodeFilter.SHOW_ELEMENT);
    for(let e=walk.nextNode(); e; e=walk.nextNode()) if(e.shadowRoot) roots.push(e.shadowRoot);
    for (const v of root.querySelectorAll('video')){
      if (v.mediaKeys) {protectedMedia=true;continue}
      const info={title:v.title||v.getAttribute('aria-label')||'',height:Math.min(v.videoWidth,v.videoHeight),
        duration:Number.isFinite(v.duration)?v.duration:0,playing:!v.paused&&!v.ended,
        poster:cover(v.poster||v.dataset.poster)||(document.querySelectorAll('video').length===1?mainPoster:'')};
      if(v.videoWidth&&v.videoHeight&&v.readyState>=2){
        try{
          const canvas=document.createElement('canvas');
          canvas.width=192;canvas.height=108;
          const scale=Math.max(192/v.videoWidth,108/v.videoHeight);
          canvas.getContext('2d').drawImage(v,(192-v.videoWidth*scale)/2,(108-v.videoHeight*scale)/2,v.videoWidth*scale,v.videoHeight*scale);
          info.thumb=canvas.toDataURL('image/jpeg',.7);
        }catch{}
      }
      add(v.currentSrc||v.src,'播放器',info);
      for(const s of v.querySelectorAll('source[src]')){
        const label=['size','res','label','data-quality','data-res','data-height'].map(a=>s.getAttribute(a)||'').join(' ');
        const hint=Number(label.match(/(?:^|\D)(2160|1440|1080|720|540|480|360|240)p?(?!\d)/i)?.[1])||0;
        add(s.src,'播放器',{title:info.title,hint,poster:info.poster,thumb:info.thumb},s.type);
      }
      if(v.dataset.src) add(v.dataset.src,'延迟加载');
    }
    for(const el of root.querySelectorAll('iframe[src]')){
      try{const u=new URL(el.src);if(/^https?:$/.test(u.protocol)&&u.origin!==location.origin)embeds.add(u.origin)}catch{}
    }
    for(const m of root.querySelectorAll('meta[property^="og:video"],meta[name="twitter:player:stream"],meta[itemprop="contentUrl"]'))
      add(m.content,'网页信息',{poster:mainPoster});
    for (const a of root.querySelectorAll('a[href]')){
      const img=a.querySelector('img');
      add(a.href,'链接',{title:a.innerText?.trim().slice(0,100)||img?.alt||'',
        poster:cover(a.dataset.poster||img?.currentSrc||img?.src||img?.dataset.src)});
    }
  }
  // Only real file blobs are readable. MediaSource handles are not files.
  await Promise.all([...blobs].map(async ([url,info])=>{
    try{
      const response=await fetch(url,{method:'GET',signal:AbortSignal.timeout(1500)});
      const fmt=types[response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()];
      response.body?.cancel().catch(()=>{});
      if(response.ok&&fmt&&!['mpd','m3u8'].includes(fmt))
        items.set(url,{url,source:'临时文件',fmt,...info});
    }catch{}
  }));
  for(const entry of performance.getEntriesByType('resource').reverse()){
    add(entry.name,'资源',{},entry.contentType||'');
  }
  const sole=items.size===1&&document.querySelectorAll('video').length===1?document.querySelector('video'):null;
  return {items:[...items.values()].map(i=>({...i,poster:i.poster||cover(sole?.poster)||(items.size===1?mainPoster:''),title:(i.title||'').slice(0,140)})),
    embeds:[...embeds].slice(0,12),origin:location.origin,protectedMedia,hasBlob};
})()
