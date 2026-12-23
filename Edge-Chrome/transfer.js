// Network reads overlap. Only the head of the window is allowed to write.
import {validate} from './hls.js';

export async function receive(part,signal,onChunk){
  signal.throwIfAborted();
  const local=new AbortController(),stop=()=>local.abort();
  let timer;
  const reset=()=>{clearTimeout(timer);timer=setTimeout(stop,45000)};
  signal.addEventListener('abort',stop,{once:true});
  const ranged=part.start!==undefined;
  try{
    reset();
    const headers=ranged?{Range:'bytes='+part.start+'-'+part.end}:{};
    if(part.validator)headers['If-Range']=part.validator;
    const r=await fetch(part.url,{signal:local.signal,credentials:'omit',cache:'no-store',
      referrerPolicy:'no-referrer',headers});
    if(!r.ok)throw Error('服务器返回 HTTP '+r.status);
    if(ranged&&(r.status!==206||!r.headers.get('content-range')?.startsWith('bytes '+part.start+'-'+part.end+'/')))
      throw Error('服务器没有返回指定范围的数据');
    if(!ranged&&r.status===206)throw Error('服务器只返回了部分数据');
    if(part.total){
      const tag=r.headers.get(part.field);
      if(r.headers.get('content-range')!=='bytes '+part.start+'-'+part.end+'/'+part.total||
        (tag&&tag!==part.validator)||r.headers.has('content-encoding')&&r.headers.get('content-encoding')!=='identity')
        throw Error('远端文件版本、长度或编码发生变化，请重新开始');
    }
    const expected=ranged?part.end-part.start+1:r.headers.has('content-encoding')?0:Number(r.headers.get('content-length'));
    if(/^(?:text\/html|application\/json)/i.test(r.headers.get('content-type')||''))throw Error('视频地址返回了网页或错误信息');
    const reader=r.body.getReader();
    let n=0;
    while(true){
      reset();
      const {done,value}=await reader.read();
      clearTimeout(timer);
      if(done)break;
      n+=value.byteLength;
      await onChunk(value,expected);
    }
    signal.throwIfAborted();
    if(!n||expected&&n!==expected)throw Error('分段长度与服务器声明不符');
    return r.url;
  }catch(e){
    signal.throwIfAborted();
    if(local.signal.aborted)throw Error('读取超时');
    if(e instanceof TypeError)throw Error('网络连接失败');
    throw e;
  }finally{
    clearTimeout(timer);signal.removeEventListener('abort',stop);stop();
  }
}

export async function readList(url,signal){
  const decoder=new TextDecoder();
  let text='',length=0;
  const base=await receive({url},signal,chunk=>{
    length+=chunk.byteLength;
    if(length>16*1024*1024)throw Error('清单超过 16 MB。');
    text+=decoder.decode(chunk,{stream:true});
  });
  return {base,text:text+decoder.decode()};
}

export function delay(ms,signal){
  signal.throwIfAborted();
  return new Promise((ok,fail)=>{
    const abort=()=>{clearTimeout(id);fail(signal.reason)};
    const id=setTimeout(()=>{signal.removeEventListener('abort',abort);ok()},ms);
    signal.addEventListener('abort',abort,{once:true});
  });
}


// Each lane holds at most 2 MiB of buffered data plus its current network chunk.
// A slow first response applies backpressure to later segments, even for huge parts.
export async function transfer({parts,ext},sink,signal,ui,concurrency=4){
  const width=Math.min(8,Math.max(1,Math.trunc(concurrency)||4));
  const group=new AbortController(),abort=()=>group.abort();
  signal.throwIfAborted();
  signal.addEventListener('abort',abort,{once:true});
  const lanes=[];
  let committed=0,index=0,next=0;
  function report(force=false){
    const pending=lanes.reduce((sum,lane)=>sum+lane.length,0);
    ui.progress(index,committed+pending,force,committed);
  }
  function start(i){
    let allow;
    const turn=new Promise(r=>allow=r);
    const lane={allow,length:0};
    const run=async()=>{
      const buffer=new Uint8Array(2*1024*1024),head=new Uint8Array(376);
      let failures=0;
      while(true){
        let pos=0,wrote=false,writeError=false;
        lane.length=0;
        const flush=async()=>{
          if(!pos)return;
          await turn;
          group.signal.throwIfAborted();
          try{await sink.write(buffer.subarray(0,pos));wrote=true}
          catch(e){writeError=true;throw e}
          pos=0;
        };
        try{
          await receive(parts[i],group.signal,async chunk=>{
            if(lane.length<head.length)head.set(chunk.subarray(0,head.length-lane.length),lane.length);
            if(ext==='ts'||ext==='audio'&&head[0]===71){
              for(let p=(188-lane.length%188)%188;p<chunk.length;p+=188){
                if(chunk[p]!==71)throw Error('TS 数据包同步字节异常');
              }
            }
            lane.length+=chunk.length;
            let cursor=0;
            while(cursor<chunk.length){
              const count=Math.min(buffer.length-pos,chunk.length-cursor);
              buffer.set(chunk.subarray(cursor,cursor+count),pos);
              pos+=count;cursor+=count;
              if(pos===buffer.length)await flush();
            }
            report();
          });
          if(ext!=='range')validate(head.subarray(0,Math.min(head.length,lane.length)),ext,i,lane.length);
          await flush();
          return;
        }catch(e){
          await turn;
          group.signal.throwIfAborted();
          if(writeError)throw Error('写入失败，请检查磁盘空间和文件夹权限。');
          if(wrote){await sink.truncate(committed);await sink.seek(committed)}
          lane.length=0;
          report(true);
          if(++failures>3){
            failures=0;
            ui.stopForRetry(i,e.message);
          }else{
            ui.retry(i,failures);
            await delay(1000*2**(failures-1),group.signal);
          }
          await ui.ready();
          group.signal.throwIfAborted();
        }
      }
    };
    lane.result=run().then(()=>null,e=>e);
    return lane;
  }
  try{
    while(index<parts.length){
      await ui.ready();
      signal.throwIfAborted();
      while(next<parts.length&&lanes.length<width)lanes.push(start(next++));
      const front=lanes[0];
      front.allow();
      const error=await front.result;
      if(error)throw error;
      signal.throwIfAborted();
      committed+=front.length;
      index++;lanes.shift();report(true);
    }
    await ui.ready();signal.throwIfAborted();
    return committed;
  }finally{
    signal.removeEventListener('abort',abort);
    abort();
    for(const l of lanes)l.allow();
    await Promise.all(lanes.map(l=>l.result));
  }
}
