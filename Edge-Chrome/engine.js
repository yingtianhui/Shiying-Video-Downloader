import {api,fileBase,pattern,size,time} from './common.js';
import {parse} from './hls.js';
import {dash} from './dash.js';
import {order} from './quality.js';
import {transfer,readList,delay,receive} from './transfer.js';
import {remux,inspectMedia} from './mux.js';
import {meter,remaining} from './meter.js';
import {coverFromFile} from './cover.js';

export const isList=t=>['mpd','m3u8'].includes(t.fmt);
const check=t=>t.ctrl.signal.throwIfAborted();
async function allow(t,urls){
  const all=[...new Set(urls.map(pattern))];
  if(all.length>24)throw Error('清单涉及过多来源。');
  const missing=[];
  for(const origin of all)if(!await api.permissions.contains({origins:[origin]}))missing.push(origin);
  check(t);
  if(missing.length)await t.grant(missing);
  check(t);
}
async function playlist(t,url){
  await allow(t,[url]);
  t.note('正在解析清单');
  const {text,base}=await readList(url,t.ctrl.signal);
  return /^\s*#EXTM3U/.test(text)?parse(text,base):dash(text,base);
}
async function plan(t,preview){
  let data=await playlist(t,t.url),level,external,bitrate=0,depth=0;
  while(data.choices){
    if(++depth>4)throw Error('清单嵌套过深。');
    const options=order(data.choices,t.pref);
    const variant=options[0];
    if(depth===1)t.levels(options);
    if(variant.height)level=variant.height;
    if(variant.bitrate)bitrate=variant.bitrate;
    if(variant.audio)external=variant.audio;
    data=variant.parts?variant:await playlist(t,variant.url);
  }
  let audio;
  if(external){
    audio=external.parts?external:await playlist(t,external.url);
    if(!audio.parts)throw Error('音轨清单结构不支持。');
    if(audio.ext==='ts')audio.ext='audio';
  }
  if(preview){
    const cut=list=>({...list,parts:list.parts.slice(0,list.ext==='mp4'?3:2)});
    data=cut(data);if(audio)audio=cut(audio);
  }
  const tracks=audio?[data,audio]:[data];
  const parts=tracks.flatMap(x=>x.parts);
  await allow(t,parts.map(p=>p.url));
  const estimate=bitrate&&data.seconds?'约 '+size((bitrate+(audio?.bitrate||0))*data.seconds/8):'';
  t.describe([level?level+'p':'',data.seconds?time(data.seconds):'',audio?'音画合并':'',estimate].filter(Boolean).join(' · '));
  return {video:data,audio,level,count:parts.length,estimated:bitrate*data.seconds/8};
}
const tmp=async()=> (await navigator.storage.getDirectory()).getDirectoryHandle('shiying-v2',{create:true});
export async function cleanTemp(){
  const dir=await tmp();
  for await(const [key] of dir.entries()){
    if(/^part-[a-f0-9-]{36}$/.test(key))await dir.removeEntry(key).catch(()=>{});
  }
}
async function scratch(t){
  const dir=await tmp(),key='part-'+crypto.randomUUID();
  const handle=await dir.getFileHandle(key,{create:true});
  t.cleanup.push(()=>dir.removeEntry(key).catch(()=>{}));
  return handle;
}
async function destination(t,filename){
  check(t);

  const dir=t.directory;
  const dot=filename.lastIndexOf('.');
  return navigator.locks.request('shiying-name',async()=>{
    for(let i=0;i<1000;i++){
      const name=i?filename.slice(0,dot)+' ('+i+')'+filename.slice(dot):filename;
      try{await dir.getFileHandle(name)}
      catch(e){
        if(e.name!=='NotFoundError')throw e;
        check(t);
        return dir.getFileHandle(name,{create:true});
      }
    }
    throw Error('同名文件过多，请更改文件名。');
  });
}

async function fetchTrack(t,list,base,prev,count,prefix,estimated){
  check(t);
  const handle=await scratch(t),sink=await handle.createWritable();
  const sample=meter();
  let last=0,lastReset=t.resumeId;
  const ui={
    paused:()=>t.paused,ready:()=>t.ready(),
    stopForRetry:(index,reason)=>t.hold('第 '+(index+1)+' 段校验或传输失败，'+reason+'。可继续重试。'),
    retry:(index,k)=>t.note('正在重试第 '+(index+1)+' 段 · '+k+' / 3'),
    progress(done,bytes,force,committed){
      if(t.paused)return;
      const now=performance.now();
      if(!force&&now-last<300)return;
      last=now;
      const fraction=(base+done)/count;
      const approx=list.ext==='range'?estimated:done>=2?committed/done*(count-base):estimated;
      const sampleNow=sample(bytes,approx,lastReset!==t.resumeId,now);
      lastReset=t.resumeId;
      const eta=base+done<count?'下载剩余约 '+sampleNow.eta:'';
      t.note([prefix,(base+done)+' / '+count+' 段',size(prev+bytes),sampleNow.speed].filter(Boolean).join(' · '),fraction*.85,
        sampleNow.eta==='估算中'?'估算中':eta);
    }
  };
  try{
    const n=await transfer(list,sink,t.ctrl.signal,ui,t.concurrency);
    check(t);
    await sink.close();
    const file=await handle.getFile();
    if(file.size!==n)throw Error('分段汇总长度与写入文件不符。');
    return file;
  }catch(e){await sink.abort().catch(()=>{});throw e}
}
async function download(t,url,name,expected=0){
  check(t);
  const id=await api.downloads.download({url,filename:name,conflictAction:'uniquify'});
  t.downloadId=id;
  const signal=t.ctrl.signal,sample=meter();
  let lastReset=t.resumeId;
  if(signal.aborted)await api.downloads.cancel(id).catch(()=>{});
  while(true){
    check(t);
    const [d]=await api.downloads.search({id});
    if(d?.state==='complete'){
      t.output=d.filename.split(/[\\/]/).pop();
      const bytes=d.fileSize>0?d.fileSize:d.bytesReceived;
      if(!d.exists||bytes<=0||/^(text\/html|application\/json)/i.test(d.mime||''))throw Error('保存结果异常，可能是空文件、登录页面或失效链接。');
      if(expected&&bytes!==expected)throw Error('保存后的文件大小与合并结果不一致。');
      if(!expected){
        if(d.totalBytes>0&&d.totalBytes!==d.bytesReceived)throw Error('下载字节数与浏览器报告的总长度不符。');
        t.verified=d.totalBytes>0?'长度已核对':'浏览器已保存，来源未提供总长度';
      }
      return bytes;
    }
    if(!d||d.state==='interrupted')throw Error('浏览器下载中断，请检查下载记录或重新获取链接。');
    if(!t.paused){
      const f=d.totalBytes>0?d.bytesReceived/d.totalBytes:0;
      const {eta,speed}=sample(d.bytesReceived,d.totalBytes,lastReset!==t.resumeId);
      lastReset=t.resumeId;
      const fallback=(Date.parse(d.estimatedEndTime)-Date.now())/1000;
      const left=eta==='估算中'&&fallback>0?remaining(fallback):eta;
      const msg=[expected?'正在保存':'下载中',size(d.bytesReceived)+(d.totalBytes>0?' / '+size(d.totalBytes):''),speed].filter(Boolean).join(' · ');
      t.note(msg,expected ? .97+f*.03 : f,left==='估算中'?(d.totalBytes>0?'估算中':'总长度未知'):'剩余约 '+left);
    }
    await delay(480,signal);
  }
}
async function save(t,file,filename){
  check(t);
  t.busy(true);
  t.note('正在保存文件',.98);
  if(t.directory){
    const dest=await destination(t,filename);
    const sink=await dest.createWritable();
    await file.stream().pipeTo(sink,{signal:t.ctrl.signal});
    if((await dest.getFile()).size!==file.size)throw Error('保存后文件大小不一致。');
    t.output=dest.name;
    return file.size;
  }
  const url=URL.createObjectURL(file.slice(0,file.size,filename.endsWith('.ts')?'video/mp2t':'video/mp4'));
  try{return await download(t,url,filename,file.size)}
  finally{URL.revokeObjectURL(url)}
}
async function verify(t,file,seconds,needAudio,mp4){
  t.note('正在校验文件、轨道和时长',.97);
  try{
    const result=await inspectMedia(file,{signal:t.ctrl.signal,seconds,needAudio});
    t.verified=(result.hasAudio?'音视频':'视频')+(seconds?'及时长已核对':'轨道已核对');
  }catch(e){
    check(t);
    throw Error('完整性检查失败，未保存。'+e.message);
  }
  if(mp4)await coverFromFile(t.q('.poster'),file).catch(()=>{});
}
async function listTask(t,preview){
  const {video,audio,count,estimated}=await plan(t,preview);
  const mux=!!audio||video.ext==='ts'&&(preview||t.auto);
  const v=await fetchTrack(t,video,0,0,count,preview?'读取预览':'下载视频',estimated);
  let file=v,ext=video.ext,needAudio=!!audio;
  if(mux){
    const a=audio?await fetchTrack(t,audio,video.parts.length,v.size,count,'下载音轨',audio.bitrate*audio.seconds/8):null;
    await t.ready();
    t.busy(true);
    const dest=await scratch(t);
    const sink=await dest.createWritable();
    const begin=performance.now();
    try{
      const result=await remux(v,a,sink,t.ctrl.signal,x=>{
        const elapsed=(performance.now()-begin)/1000;
        const eta=x>.015&&x<1?'处理剩余约 '+remaining(elapsed*(1-x)/x):'';
        t.note((audio?'合并音视频':'转封装 MP4')+' · '+Math.floor(100*x)+'%',.85+.12*x,eta);
      });
      needAudio=result.hasAudio||needAudio;
      file=await dest.getFile();ext='mp4';
      if(!file.size)throw Error('媒体轨道为空。');
    }catch(e){
      await sink.abort().catch(()=>{});
      check(t);
      if(audio||preview||video.ext!=='ts')throw Error('无法合并音视频。'+e.message);
      t.warning='转封装失败，保留原 TS';file=v;ext='ts';
    }
  }
  check(t);
  if(preview)return file.slice(0,file.size,'video/mp4');
  t.busy(true);
  await verify(t,file,video.seconds,needAudio,ext==='mp4');
  return save(t,file,fileBase(t.name)+'.'+ext);
}
async function ranges(t){
  if(!t.parallelDirect||t.concurrency<2)return null;
  const ctrl=new AbortController(),signal=t.ctrl.signal;
  const abort=()=>ctrl.abort();
  const timeout=setTimeout(abort,12000);
  signal.addEventListener('abort',abort,{once:true});
  try{
    check(t);
    const response=await fetch(t.url,{headers:{Range:'bytes=0-0'},signal:ctrl.signal,credentials:'omit',
      cache:'no-store',referrerPolicy:'no-referrer'});
    const h=response.headers;
    const total=Number(/^bytes 0-0\/(\d+)$/.exec(h.get('content-range'))?.[1]);
    const etag=h.get('etag');
    const field=etag&&/^".*"$/.test(etag)?'etag':'last-modified';
    const validator=h.get(field);
    const block=4*1024*1024;
    if(response.status!==206||!Number.isSafeInteger(total)||total<4*block||!validator||
      field==='last-modified'&&!Number.isFinite(Date.parse(validator))||
      h.has('content-encoding')&&h.get('content-encoding')!=='identity')return null;
    const width=Math.max(block,Math.ceil(total/50000));
    const parts=[];
    for(let start=0;start<total;start+=width)
      parts.push({url:t.url,start,end:Math.min(start+width,total)-1,total,field,validator});
    return {parts,total,ext:'range'};
  }catch{check(t);return null}
  finally{clearTimeout(timeout);signal.removeEventListener('abort',abort);ctrl.abort()}
}
async function directTransfer(t,name){
  await allow(t,[t.url]);
  const list=await ranges(t);
  if(list){
    t.describe([t.height?t.height+'p':'',Math.min(list.parts.length,t.concurrency)+' 路并发',size(list.total)].filter(Boolean).join(' · '));
    const file=await fetchTrack(t,list,0,0,list.parts.length,'下载直链',list.total);
    t.busy(true);
    if(file.size!==list.total)throw Error('直链总长度校验失败。');
    t.verified='分块和总长度已核对';
    if(['mp4','m4v'].includes(t.fmt))await verify(t,file,t.duration||0,false,true);
    return save(t,file,name);
  }
  if(!t.directory)return download(t,t.url,name);
  t.describe('单路下载');
  const handle=await scratch(t);
  const sink=await handle.createWritable();
  const sample=meter();
  let bytes=0,last=0,reset=t.resumeId,expected=0;
  try{
    await receive({url:t.url},t.ctrl.signal,async (chunk,total)=>{
      await t.ready();check(t);
      await sink.write(chunk);bytes+=chunk.length;expected=total;
      const now=performance.now();
      if(now-last<300)return;
      last=now;
      const {eta,speed}=sample(bytes,total,reset!==t.resumeId);
      reset=t.resumeId;
      t.note(['下载中',size(bytes)+(total?' / '+size(total):''),speed].filter(Boolean).join(' · '),
        total ? .95*bytes/total : 0,total?(eta==='估算中'?eta:'剩余约 '+eta):'总长度未知');
    });
    await sink.close();
  }catch(e){await sink.abort().catch(()=>{});throw e}
  t.busy(true);
  const file=await handle.getFile();
  if(file.size!==bytes)throw Error('直链文件写入长度不符。');
  t.verified=expected?'长度已核对':'已核对本地写入长度';
  if(['mp4','m4v'].includes(t.fmt))await verify(t,file,t.duration||0,false,true);
  return save(t,file,name);
}
async function localBlob(t,preview,name){
  const [answer]=await api.scripting.executeScript({
    target:{tabId:t.tabId,frameIds:[t.frameId]},args:[t.url,preview,name],
    func:async(url,preview,filename)=>{
      if(!url.startsWith('blob:')||new URL(url).origin!==location.origin)return false;
      const r=await fetch(url);if(!r.ok)return false;
      r.body?.cancel().catch(()=>{});
      if(preview){
        const dialog=document.createElement('dialog'),v=document.createElement('video'),b=document.createElement('button');
        v.src=url;v.controls=true;v.style.cssText='width:min(80vw,840px);max-height:70vh;display:block';
        b.textContent='关闭预览';b.onclick=()=>dialog.close();dialog.onclose=()=>{v.pause();dialog.remove()};
        dialog.append(v,b);document.body.append(dialog);dialog.showModal();
      }else{
        const a=document.createElement('a');a.href=url;a.download=filename;a.click();
      }
      return true;
    }
  });
  if(!answer?.result)throw Error('临时文件失效，请回到网页重新扫描。');
  if(preview)await api.tabs.update(t.tabId,{active:true});
  else t.warning='已请求保存，请到浏览器下载记录中确认';
}
export async function processTask(t,preview){
  if(isList(t))return listTask(t,preview);
  const name=fileBase(t.name)+'.'+(t.fmt||'mp4');
  if(t.url.startsWith('blob:'))return localBlob(t,preview,name);
  if(preview)return t.url;
  if(t.directory||t.parallelDirect&&t.concurrency>1)return directTransfer(t,name);
  return download(t,t.url,name);
}
