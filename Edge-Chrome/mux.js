import {Input, BlobSource, MP4, MPEG_TS, ADTS, Output, Mp4OutputFormat, StreamTarget,
  EncodedPacketSink, EncodedVideoPacketSource, EncodedAudioPacketSource} from './mediabunny.mjs';

// Only local Blobs are accepted. No URL sources, decoders or encoders.
const open=file=>new Input({formats:[MP4,MPEG_TS,ADTS],source:new BlobSource(file)});
export async function inspectMedia(file,{seconds=0,needAudio=false,signal}={}){
  signal?.throwIfAborted();
  const input=open(file);
  try{
    const v=await input.getPrimaryVideoTrack(),a=await input.getPrimaryAudioTrack();
    if(!v)throw Error('未找到视频轨道');
    if(needAudio&&!a)throw Error('缺少清单指定的音轨');
    let duration=0;
    for(const track of [v,a].filter(Boolean)){
      const start=await track.getFirstTimestampOrNull();
      const end=await track.computeDuration();
      const length=end-start;
      if(start==null||!Number.isFinite(length)||length<=0)throw Error('音视频轨道为空或时长无效');
      const expected=track===v?seconds:duration;
      if(expected>0&&Math.abs(length-expected)>Math.max(1.5,Math.min(8,expected*.008)))
        throw Error((track===v?'视频与清单':'音频与画面')+'时长不符（'+length.toFixed(1)+' / '+expected.toFixed(1)+' 秒）');
      if(track===v)duration=length;
      signal?.throwIfAborted();
    }
    return {duration,hasAudio:!!a};
  }finally{input.dispose()}
}
export async function remux(video,audio,writable,signal,progress=()=>{}){
  const input=open(video),sound=audio?open(audio):input;
  let output;
  try{
    const v=await input.getPrimaryVideoTrack(),a=await sound.getPrimaryAudioTrack();
    if(!v)throw Error('没有可用的视频轨道。请检查是否选中了音频清单。');
    if(audio&&!a)throw Error('独立音频清单中没有可用音轨。');
    const format=new Mp4OutputFormat({fastStart:false});
    const tracks=[];
    for(const t of [v,a].filter(Boolean)){
      const codec=await t.getCodec(),config=await t.getDecoderConfig();
      if(!codec||!format.getSupportedCodecs().includes(codec)||!config)throw Error('当前编码不支持直接封装为 MP4。');
      const source=t===v?new EncodedVideoPacketSource(codec):new EncodedAudioPacketSource(codec);
      const first=await t.getFirstTimestampOrNull();
      if(first===null)throw Error('媒体轨道为空。');
      tracks.push({t,source,config,first});
    }
    const target=new StreamTarget(writable,{chunked:true,chunkSize:2*1024*1024});
    output=new Output({format,target});
    output.addVideoTrack(tracks[0].source,{rotation:await v.getRotation()});
    if(a)output.addAudioTrack(tracks[1].source);
    const start=Math.min(...tracks.map(x=>x.first));
    const independent=audio&&Math.abs(tracks[0].first-tracks[1].first)>2;
    signal.throwIfAborted();
    await output.start();
    let bytes=0,last=0;
    const total=video.size+(audio?.size||0);
    await Promise.all(tracks.map(async({t,source,config,first})=>{
      const base=independent?first:start;
      let meta={decoderConfig:config};
      for await(const packet of new EncodedPacketSink(t).packets()){
        signal.throwIfAborted();
        await source.add(packet.clone({timestamp:packet.timestamp-base}),meta);
        meta=undefined;
        bytes+=packet.byteLength;
        if(performance.now()-last>300){progress(Math.min(.99,bytes/total));last=performance.now()}
      }
      source.close();
    }));
    signal.throwIfAborted();
    await output.finalize();
    progress(1);
    return {hasAudio:!!a};
  }catch(e){
    if(output&&output.state!=='finalized')await output.cancel().catch(()=>{});
    await writable.abort().catch(()=>{});
    throw e;
  }finally{
    input.dispose();if(audio)sound.dispose();
  }
}
