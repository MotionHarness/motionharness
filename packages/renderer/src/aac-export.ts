import {AdtsOutputFormat,AudioSampleSource,EncodedAudioPacketSource,NullTarget,Output,type AudioSample,type EncodedPacket} from 'mediabunny';

/** The pinned FFmpeg AAC-LC encoder has one 1024-sample priming frame.
 * Its extension currently numbers packets from zero. Correct those timestamps
 * before MP4 muxing so the standard edit list removes priming and tail padding.
 * The same portable encoder is used on every export host. */
export async function createAacExport(duration:number,sampleRate:number){
  const {registerAacEncoder}=await import('@mediabunny/aac-encoder');registerAacEncoder();
  const packets=new EncodedAudioPacketSource('aac');
  const queue:{packet:EncodedPacket;meta?:EncodedAudioChunkMetadata}[]=[];
  const source=new AudioSampleSource({codec:'aac',bitrate:192000,onEncodedPacket(packet,meta){queue.push({packet,meta});}});
  // This target drives the public encoder API without retaining a second file.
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
