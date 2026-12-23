import {api,$,element,fileBase,time,size} from './common.js';
import {preferences} from './quality.js';
import {processTask,isList,cleanTemp} from './engine.js';
import {folderStore} from './location.js';
import {captureCover,showCover} from './cover.js';

const queue=[],active=new Set();
let directory=null,filter='all',previewURL,previewCleanup=[],managerId;
const labels={waiting:'待下载',queued:'排队中',running:'进行中',paused:'已暂停',permission:'等待授权',done:'已完成',error:'未完成',preview:'预览中'};
const idle=t=>!t.ctrl;
const runnable=t=>idle(t)&&t.state!=='done';
function announce(msg){$('status').textContent=msg}
let authorized=false,remembered=false;
const rw={mode:'readwrite'};
function updateLocation(){
  $('location').textContent=directory?directory.name+' · '+(authorized?(remembered?'已记住保存目录':'本次使用'):'等待重新授权'):'保存到浏览器默认下载目录';
  $('folder').textContent=directory?'更换文件夹':'选择文件夹';
  $('reauth').hidden=!directory||authorized;
  $('forget').hidden=!directory;
}
async function choose(handle){
  directory=handle;authorized=!!handle;
  try{await folderStore(handle);remembered=!!handle;announce('')}
  catch{remembered=false;announce('浏览器无法更新保存目录记录，请检查存储权限。')}
  updateLocation();
  for(const t of queue)if(t.directoryWait)t.directoryWait(handle);
}
async function ensureFolder(t){
  if(!t.directory||t.mode==='preview'||t.url.startsWith('blob:'))return;
  const signal=t.ctrl.signal;
  const permission=await t.directory.queryPermission(rw).catch(()=>'denied');
  signal.throwIfAborted();
  if(permission==='granted')return;
  if(t.directory!==directory){t.directory=directory;return ensureFolder(t)}
  authorized=false;updateLocation();
  t.state='folder';t.note('请在上方重新授权保存目录、选择其他目录或恢复默认。');render(t);
  await new Promise((ok,fail)=>{
    const stop=()=>{t.directoryWait=null;fail(signal.reason)};
    signal.addEventListener('abort',stop,{once:true});
    t.directoryWait=dir=>{
      signal.removeEventListener('abort',stop);t.directoryWait=null;
      t.directory=dir;t.state='running';render(t);ok();
    };
  });
}
labels.folder='等待目录授权';
function summary(){
  const completed=queue.filter(t=>t.state==='done').length;
  const running=queue.filter(t=>t.ctrl).length;
  $('summary').textContent=queue.length+' 个任务  ·  '+running+' 个处理中  ·  '+completed+' 个已完成  ·  最多同时下载 2 个';
  $('start').disabled=!queue.some(runnable);
  $('clear').disabled=!completed;
  let visible=0;
  for(const t of queue){
    t.el.hidden=!(filter==='all'||filter===t.state||filter==='active'&&!!t.ctrl||filter==='waiting'&&runnable(t));
    if(!t.el.hidden)visible++;
  }
  $('empty').hidden=!!visible;
  $('empty').querySelector('h3').textContent=queue.length?'此分类暂无任务':'这里还没有任务';
}
function showFilter(which){
  filter=which;
  for(const b of $('filters').children)b.setAttribute('aria-pressed',String(b.dataset.filter===filter));
  summary();
}
function render(t){
  const q=t.q,b=q('.primary'),state=t.state;
  t.el.dataset.state=state;
  q('.badge').textContent=labels[state];
  q('.filename').disabled=!!t.ctrl||state==='done';
  q('.quality').disabled=!!t.ctrl||state==='done';
  q('.quality').hidden=!isList(t)||state==='done'||!!t.ctrl;
  q('.remove').textContent=t.ctrl?'取消':'移除';
  q('.poster').disabled=!!t.ctrl;
  q('.permission').hidden=state!=='permission';
  b.hidden=false;b.disabled=false;
  if(state==='done'){
    b.textContent='所在位置';b.hidden=!t.downloadId;
  }else if(!t.ctrl)b.textContent=state==='error'?'重试':'开始';
  else if(state==='paused')b.textContent='继续';
  else if(state==='running'&&!t.locked)b.textContent='暂停';
  else b.hidden=true;
  summary();
}
function note(t,msg,value,eta=''){
  t.q('.detail').textContent=msg;
  t.q('.eta').textContent=eta;
  if(Number.isFinite(value)){
    t.q('progress').value=Math.min(1,Math.max(0,value));
    t.q('.pct').textContent=Math.min(100,Math.floor(value*100))+'%';
  }
}
function persist(t){
  const data={...t.original,name:t.name,pref:t.pref};
  if(t.state==='done')return api.storage.session.remove('pending-'+t.id);
  return api.storage.session.set({['pending-'+t.id]:data});
}
function remove(t){
  if(t.ctrl)return;
  const i=queue.indexOf(t);
  if(i!==-1)queue.splice(i,1);
  t.el.remove();api.storage.session.remove('pending-'+t.id);summary();
}
function add(data){
  const el=$('item').content.firstElementChild.cloneNode(true);
  const q=sel=>el.querySelector(sel);
  const t={...data,original:data,state:'waiting',q,el,cleanup:[]};
  const list=isList(t);
  t.note=(msg,value,eta)=>note(t,msg,value,eta);
  t.describe=desc=>{q('.desc').textContent=desc;q('.desc').title=desc};
  t.busy=busy=>{t.locked=busy;render(t)};
  t.levels=choices=>{
    const menu=q('.quality');
    const preferred=menu.value;
    const values=new Set([...menu.options].map(o=>o.value));
    for(const c of choices)if(c.height&&!values.has(String(c.height))){
      menu.add(new Option(c.height+'p',String(c.height)));values.add(String(c.height));
    }
    menu.value=preferred;
    menu.title='片源提供的画质：'+choices.map(c=>c.label).join('、');
  };
  t.grant=origins=>new Promise((ok,fail)=>{
    const signal=t.ctrl.signal;
    signal.throwIfAborted();
    t.state='permission';t.origins=origins;
    q('.origins').textContent='仅授权可信的视频来源 · '+origins.map(u=>u.replace('/*','')).join('、');
    t.note('需要访问媒体来源。授权后，同一来源的等待任务会自动继续。');
    const cancel=()=>fail(signal.reason);
    signal.addEventListener('abort',cancel,{once:true});
    t.resolvePermission=approved=>{
      signal.removeEventListener('abort',cancel);
      t.resolvePermission=null;t.origins=null;
      t.state=t.mode==='preview'?'preview':'running';render(t);
      if(approved)ok();else fail(Error('未授权访问视频来源。'));
    };
    render(t);
  });
  q('.permission button').onclick=async()=>{
    try{
      const result=await api.permissions.request({origins:t.origins});
      if(!result)t.resolvePermission?.(false);
      for(const task of queue){
        if(task.state==='permission'&&await api.permissions.contains({origins:task.origins}))task.resolvePermission?.(true);
      }
    }catch{t.resolvePermission?.(false)}
  };
  t.hold=message=>{
    if(t.ctrl.signal.aborted)return;
    t.paused=true;t.state='paused';t.note(message);render(t);
  };
  t.ready=async()=>{
    const signal=t.ctrl.signal;signal.throwIfAborted();
    if(!t.paused)return;
    await new Promise((resolve,reject)=>{
      const stop=()=>reject(signal.reason);
      t.wake=()=>{signal.removeEventListener('abort',stop);t.wake=null;resolve()};
      signal.addEventListener('abort',stop,{once:true});
    });
  };
  const input=q('.filename');
  input.value=t.name;input.title='点击修改文件名，后缀自动添加';
  input.onchange=()=>{t.name=input.value=fileBase(input.value);persist(t)};
  const select=q('.quality');
  select.hidden=!list;
  if(list)preferences(select,t.pref);
  select.onchange=()=>{t.pref=select.value;persist(t)};
  q('.tag').textContent=t.fmt==='m3u8'?'HLS':t.fmt==='mpd'?'DASH':t.fmt.toUpperCase()||'视频';
  q('.host').textContent=new URL(t.url).host||'网页临时文件';
  t.describe([t.height?t.height+'p':'',t.duration?time(t.duration):''].filter(Boolean).join(' · '));
  t.note(list?'可修改名称和画质，点击左侧播放键预览':'保留原画质 · 点击名称可编辑');
  showCover(q('.poster'),t.thumb,t.poster);
  q('.zoom').onclick=()=>{
    const img=q('.poster img');
    if(!img)return;
    $('artwork').src=img.src;$('artName').textContent=t.name;$('art').showModal();
  };
  q('.primary').onclick=async()=>{
    try{
      if(t.state==='done')return await api.downloads.show(t.downloadId);
      if(!t.ctrl)return schedule(t,'start');
      if(t.paused){
        if(t.downloadId!=null)await api.downloads.resume(t.downloadId);
        t.resumeId++;t.paused=false;t.state='running';t.note('继续下载');t.wake?.();render(t);
      }else{
        if(t.downloadId!=null)await api.downloads.pause(t.downloadId);
        if(t.ctrl)t.hold(t.downloadId!=null?'已暂停':'已暂停调度，已发出的请求可能继续接收少量数据。');
      }
    }catch{announce('浏览器无法暂停或继续此下载，请检查浏览器下载记录。')}
  };
  q('.remove').onclick=()=>{
    if(!t.ctrl)return remove(t);
    t.ctrl.abort();
    if(t.downloadId!=null)api.downloads.cancel(t.downloadId).catch(()=>{});
    if(!active.has(t)){t.ctrl=null;t.state='waiting';t.note('已取消排队',0);render(t)}
  };
  q('.poster').onclick=()=>schedule(t,'preview');
  queue.push(t);$('tasks').append(el);render(t);
  return t;
}
function schedule(t,mode){
  if(t.ctrl)return;
  t.mode=mode;t.previous=t.state;t.oldNote=t.q('.detail').textContent;t.oldId=t.downloadId;
  t.name=t.previous==='done'?t.name:fileBase(t.q('.filename').value);
  if(t.previous!=='done')t.q('.filename').value=t.name;
  t.directory=directory;t.auto=$('remux').checked;
  t.concurrency=Number($('threads').value);t.resumeId=0;t.verified='';
  t.parallelDirect=$('parallelDirect').checked;
  t.ctrl=new AbortController();t.paused=false;t.locked=false;
  t.warning='';t.downloadId=null;t.output=null;t.state='queued';
  t.note('等待空闲位置',0);
  render(t);pump();
}
function pump(){
  while(active.size<2){
    const t=queue.find(x=>x.state==='queued');
    if(!t)return;
    active.add(t);
    run(t);
  }
}
async function clean(list){for(const fn of list.splice(0))await fn()}
function closeViewer(){
  const player=$('player');player.pause();player.removeAttribute('src');player.load();
  if(previewURL)URL.revokeObjectURL(previewURL);
  previewURL=null;clean(previewCleanup);
}
function showPreview(t,source){
  closeViewer();
  previewCleanup=t.cleanup.splice(0);
  $('caption').textContent=t.name;
  $('videoNote').textContent=isList(t)?'片头预览 · 点击播放查看所选画质和音轨':'点击播放预览原视频';
  if(typeof source!=='string')previewURL=URL.createObjectURL(source);
  $('player').src=previewURL||source;
  $('player').onloadeddata=()=>{
    const player=$('player');
    const dims=player.videoWidth+' × '+player.videoHeight;
    $('videoNote').textContent=(isList(t)?'片头预览':'原片预览')+' · '+dims+' · '+time(player.duration);
    captureCover(t.q('.poster'),player);
  };
  if(!$('viewer').open)$('viewer').showModal();
}
async function run(t){
  const preview=t.mode==='preview';
  t.state=preview?'preview':'running';t.note(preview?'准备预览':'准备下载');render(t);
  try{
    await ensureFolder(t);
    t.ctrl.signal.throwIfAborted();
    const result=await processTask(t,preview);
    t.ctrl.signal.throwIfAborted();
    if(preview){
      if(result)showPreview(t,result);
      t.state=t.previous;t.downloadId=t.oldId;t.note(t.oldNote,t.state==='done'?1:0);
    }else{
      t.state='done';
      const desc=[t.warning,t.verified,t.output,typeof result==='number'?size(result):''].filter(Boolean).join(' · ');
      t.note(desc||'已提交下载',1);
      if(t.output)t.q('.filename').value=t.output;
      await persist(t);
    }
  }catch(e){
    const cancelled=t.ctrl.signal.aborted||e.name==='AbortError';
    t.state=preview?t.previous:cancelled?'waiting':'error';
    if(preview)t.downloadId=t.oldId;
    const reason=e.name==='QuotaExceededError'?'临时空间不足，请释放磁盘空间或选择保存文件夹。':e.message;
    t.note(cancelled?'已取消':(preview?'预览失败 · ':'')+reason,t.state==='done'?1:0);
  }finally{
    await clean(t.cleanup);
    t.ctrl=null;t.resolvePermission=null;t.wake=null;
    active.delete(t);render(t);pump();
  }
}
let reading=Promise.resolve();
function inbox(){
  reading=reading.then(async()=>{
    const items=await api.storage.session.get(null);
    for(const [key,batch] of Object.entries(items)){
      if(!key.startsWith('inbox-'))continue;
      const added=[];
      for(const item of batch.tasks){
        if(queue.some(t=>t.id===item.id))continue;
        const existing=queue.find(t=>t.url===item.url&&t.name===item.name&&t.pref===item.pref&&t.state!=='done');
        if(existing){added.push(existing);continue}
        const t=add(item);added.push(t);await persist(t);
      }
      await api.storage.session.remove(key);
      showFilter('all');
      if(batch.mode!=='draft')for(const t of added)schedule(t,batch.mode);
      added[0]?.el.scrollIntoView({block:'nearest'});
    }
  }).catch(()=>announce('读取队列失败，请重新打开管理器。'));
  return reading;
}
async function init(){
  managerId=(await api.tabs.getCurrent()).id;
  const settings=await api.storage.local.get(['quality','remux','threads','parallelDirect']);
  $('parallelDirect').checked=!!settings.parallelDirect;
  $('parallelDirect').onchange=()=>api.storage.local.set({parallelDirect:$('parallelDirect').checked});
  $('closeArt').onclick=()=>$('art').close();
  for(let i=1;i<=8;i++)$('threads').add(new Option(i+' 路',String(i)));
  $('threads').value=String(settings.threads||4);
  $('threads').onchange=()=>api.storage.local.set({threads:Number($('threads').value)});
  directory=await folderStore().catch(()=>null);
  remembered=!!directory;
  if(directory)authorized=await directory.queryPermission(rw).catch(()=>'denied')==='granted';
  preferences($('defaultQuality'),settings.quality);
  $('remux').checked=settings.remux!==false;
  $('defaultQuality').onchange=()=>{
    const quality=$('defaultQuality').value;
    api.storage.local.set({quality});
    for(const t of queue.filter(runnable)){
      if(isList(t)){t.pref=quality;t.q('.quality').value=quality;persist(t)}
    }
  };
  $('remux').onchange=()=>api.storage.local.set({remux:$('remux').checked});
  $('folder').onclick=async()=>{
    try{
      await choose(await window.showDirectoryPicker({mode:'readwrite',id:'shiying-output'}));
    }catch(e){if(e.name!=='AbortError')announce('无法使用这个文件夹，请选择有写入权限的普通目录。')}
  };
  $('forget').onclick=()=>choose(null);
  $('reauth').onclick=async()=>{
    try{
      const target=directory;
      if(await target.requestPermission(rw)==='granted'){await choose(target);return}
    }catch{}
    announce('没有取得写入权限，请更换文件夹或恢复默认。');
  };
  $('start').onclick=()=>{showFilter('all');queue.filter(runnable).forEach(t=>schedule(t,'start'))};
  $('clear').onclick=()=>queue.filter(t=>t.state==='done').forEach(remove);
  $('filters').onclick=e=>{if(e.target.dataset.filter)showFilter(e.target.dataset.filter)};
  $('close').onclick=()=>$('viewer').close();
  $('viewer').onclose=closeViewer;
  window.addEventListener('beforeunload',event=>{
    if(active.size){event.preventDefault();event.returnValue=''}
  });
  $('player').onerror=()=>{if($('player').hasAttribute('src'))$('videoNote').textContent='浏览器无法播放此视频，请检查编码、访问限制或链接有效期。'};
  updateLocation();summary();
  await cleanTemp().catch(()=>{});
  const data=await api.storage.session.get(null);
  for(const [k,v] of Object.entries(data))if(k.startsWith('pending-'))add(v);
  api.storage.onChanged.addListener((changes,area)=>{
    if(area==='session'&&Object.entries(changes).some(([k,c])=>k.startsWith('inbox-')&&c.newValue))inbox();
    if(area==='local'&&changes.quality)$('defaultQuality').value=changes.quality.newValue;
  });
  api.runtime.onMessage.addListener((m,s,respond)=>{
    if(m.action==='showManager'&&s.id===api.runtime.id){respond(managerId);inbox()}
  });
  await inbox();
  await new Promise(()=>{});
}
navigator.locks.request('shiying-manager',{ifAvailable:true},async lock=>{
  if(lock)return init();
  const id=await api.runtime.sendMessage({action:'showManager'}).catch(()=>null);
  if(id){await api.tabs.update(id,{active:true});window.close()}
  else announce('管理器正在启动，请切换到已打开的拾影标签页。');
}).catch(e=>announce('管理器初始化失败 · '+e.message));
