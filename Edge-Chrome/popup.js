import {api,$,element,fileBase,pattern,time} from './common.js';
let tab;
function notify(text){
  $('notice').textContent=text;
  $('notice').hidden=!text;
}
function empty(message,reason) {
  $('empty').hidden=false;
  $('message').textContent=message;
  $('reason').textContent=reason;
}

import {preferences} from './quality.js';
import {showCover} from './cover.js';
let rows=[];
async function deliver(tasks,mode){
  const key='inbox-'+crypto.randomUUID();
  if(tasks.length)await api.storage.session.set({[key]:{tasks,mode,created:Date.now()}});
  let id;
  try{id=await api.runtime.sendMessage({action:'showManager'})}catch{}
  if(Number.isInteger(id)){
    try{
      const t=await api.tabs.update(id,{active:true});
      await api.windows.update(t.windowId,{focused:true});
      return;
    }catch{}
  }
  await api.tabs.create({url:api.runtime.getURL('manager.html')});
}
function count(){
  const n=rows.filter(r=>r.pick.checked).length;
  $('all').checked=!!n&&n===rows.length;
  $('all').indeterminate=!!n&&n<rows.length;
  $('batch').disabled=$('draft').disabled=!n;
  $('batch').textContent=n?'批量下载 ('+n+')':'批量下载';
}
async function send(group,mode){
  try{
    const tasks=group.map(({item,input})=>{
      const {url,fmt,height,hint,duration,frameId,thumb}=item;
      const name=fileBase(input.value);
      return {id:crypto.randomUUID(),url,fmt,height:height||hint||0,duration,frameId,tabId:tab.id,
        name,thumb:thumb||'',poster:item.poster||'',pref:$('pref').value};
    });
    await deliver(tasks,mode);
  }catch{notify('无法加入管理器，请减少选中数量后重试。')}
}
function row(item,index){
  const card=$('entry').content.firstElementChild.cloneNode(true);
  const u=new URL(item.url),blob=u.protocol==='blob:';
  let path=u.pathname.split('/').pop();
  try{path=decodeURIComponent(path)}catch{}
  const title=item.title||tab.title||path||'网页视频';
  const input=card.querySelector('.filename'),pick=card.querySelector('.pick');
  input.value=fileBase(title)+(index&&!item.title?' - '+(index+1):'');
  input.title='点击修改文件名，后缀自动添加';input.placeholder='输入文件名';
  const entry={pick,input,item};rows.push(entry);pick.onchange=count;
  const domain=card.querySelector('.domain');
  domain.textContent=[item.playing?'正在播放':item.source,blob?new URL(u.origin).host:u.host,blob?'仅当前页有效':path].filter(Boolean).join(' · ');
  domain.title=domain.textContent;
  const tags=card.querySelector('.tags');
  const stream=['m3u8','mpd'].includes(item.fmt);
  tags.append(element('span','tag'+(stream?' stream':''),item.fmt==='m3u8'?'HLS':item.fmt==='mpd'?'DASH':item.fmt.toUpperCase()||'视频'));
  const q=item.height||item.hint;
  if(q)tags.append(element('span',String(q)===$('pref').value?'tag fullhd':'',q+'p'+(item.height?'':'*')));
  if(item.duration)tags.append(element('span','',time(item.duration)));
  const preview=card.querySelector('.preview');
  showCover(preview,item.thumb,item.poster);
  preview.onclick=()=>send([entry],'preview');
  const copy=card.querySelector('.copy');copy.hidden=blob;
  copy.onclick=async()=>{
    try{await navigator.clipboard.writeText(item.url);notify('已复制链接，请留意地址可能含临时凭证。')}
    catch{notify('复制失败，请重试。')}
  };
  card.querySelector('.go').onclick=()=>send([entry],'start');
  $('list').append(card);
}
function embedButtons(results){
  const known=new Set(results.map(r=>r.origin));
  const origins=[...new Set(results.flatMap(r=>r.embeds))].filter(o=>!known.has(o));
  $('frames').hidden=!origins.length;
  for (const origin of origins){
    const box=element('div','row');
    box.append(element('span','clip',origin));
    const b=element('button','','授权扫描');
    b.onclick=async()=>{
      try{if(await api.permissions.request({origins:[pattern(origin)]}))await scan();
      else notify('未授权，已跳过此域名。')}catch{notify('无法访问这个嵌入页面。')}
    };
    box.append(b);$('origins').append(box);
  }
}
async function scan(){
  $('refresh').disabled=true;rows=[];count();
  $('list').replaceChildren();$('origins').replaceChildren();$('frames').hidden=true;
  $('count').textContent='0';$('hint').textContent='';notify('');
  empty('正在扫描当前页…','');
  try{
    [tab]=await api.tabs.query({active:true,currentWindow:true});
    if(!tab?.id||!/^https?:\/\//i.test(tab.url||'')){
      empty('请打开普通网页','浏览器内部页面、本地文件和扩展页面无法扫描。');return;
    }
    $('site').textContent=new URL(tab.url).host;
    const run=allFrames=>api.scripting.executeScript({target:{tabId:tab.id,allFrames},files:['scan.js']});
    const frames=await run(true).catch(()=>run(false));
    const data=frames.map(f=>{
      if(f.result)for(const i of f.result.items)i.frameId=f.frameId;
      return f.result;
    }).filter(Boolean);
    if(!data.length)throw Error();
    embedButtons(data);
    const unique=new Map();
    const target=Number($('pref').value)||Infinity;
    const rank=i=>(i.height||i.hint)===target?0:i.playing?1:['播放器','临时文件'].includes(i.source)?2:['m3u8','mpd'].includes(i.fmt)?3:i.source==='资源'?4:5;
    for(const item of data.flatMap(r=>r.items).sort((a,b)=>rank(a)-rank(b)||(b.height||b.hint||0)-(a.height||a.hint||0))){
      if(!unique.has(item.url))unique.set(item.url,item);
    }
    const items=[...unique.values()].slice(0,150);
    $('count').textContent=items.length;
    $('hint').textContent=unique.size>150?'仅显示前 150 项':items.length?'可直接编辑文件名':'';
    $('empty').hidden=!!items.length;
    items.forEach(row);count();
    if(!items.length){
      if(data.some(r=>r.protectedMedia))empty('检测到受保护的播放器','不支持下载 DRM 加密视频。');
      else if(data.some(r=>r.hasBlob))empty('播放器使用了临时地址','请播放几秒后重新扫描，尝试查找原始视频或 HLS 清单。');
      else empty('暂未发现视频','先播放视频几秒，再点击「重新扫描」。');
    }
  }catch{empty('无法扫描此页面','请在普通网页上打开扩展，并检查浏览器的网站访问权限。')}
  finally{$('refresh').disabled=false}
}

$('all').onchange=()=>{for(const r of rows)r.pick.checked=$('all').checked;count()};
$('batch').onclick=()=>send(rows.filter(r=>r.pick.checked),'start');
$('draft').onclick=()=>send(rows.filter(r=>r.pick.checked),'draft');
$('manage').onclick=()=>deliver([],'draft');
$('refresh').onclick=scan;
preferences($('pref'),(await api.storage.local.get('quality')).quality);
$('pref').onchange=async()=>{
  await api.storage.local.set({quality:$('pref').value});
  $('hint').textContent='已保存画质偏好';
};
scan();
