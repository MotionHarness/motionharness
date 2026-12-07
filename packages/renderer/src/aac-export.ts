import {AdtsOutputFormat,AudioSampleSource,EncodedAudioPacketSource,NullTarget,Output,type AudioSample,type EncodedPacket} from 'mediabunny';

export async function createAacExport(duration:number,sampleRate:number){
  const {registerAacEncoder}=await import('@mediabunny/aac-encoder');registerAacEncoder();
  const packets=new EncodedAudioPacketSource('aac');
  const queue:{packet:EncodedPacket;meta?:EncodedAudioChunkMetadata}[]=[];
  const source=new AudioSampleSource({codec:'aac',bitrate:192000,onEncodedPacket(packet,meta){queue.push({packet,meta});}});
  const encoding=new Output({format:new AdtsOutputFormat(),target:new NullTarget()});encoding.addAudioTrack(source);await encoding.start();
  const drain=async()=>{
    for(const {packet,meta} of queue.splice(0)){
      const timestamp=packet.timestamp-1024/sampleRate;
      if(timestamp>=duration)continue;
      await packets.add(packet.clone({timestamp,duration:Math.min(packet.duration,duration-timestamp)}),meta);
    }
  };
  return {packets,
    async add(sample:AudioSample){await source.add(sample);await drain();},
    async close(){source.close();await encoding.finalize();await drain();packets.close();},
    async dispose(){if(!['canceled','finalized'].includes(encoding.state))await encoding.cancel();queue.length=0;},
  };
}
