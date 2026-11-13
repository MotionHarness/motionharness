import {expect,it} from 'vitest';
import {AudioSample,BufferSource,BufferTarget,Input,Mp4OutputFormat,Output,ALL_FORMATS,EncodedPacketSink} from 'mediabunny';
import {createAacExport} from '../src/aac-export.js';
import {addAacRollRecovery} from '../src/mp4-audio-metadata.js';
it('encodes AAC with exact presentation duration and a trim for its priming frame',async()=>{
  const rate=48000,duration=.137,target=new BufferTarget(),output=new Output({format:new Mp4OutputFormat({fastStart:'in-memory'}),target});
  const audio=await createAacExport(duration,rate);output.addAudioTrack(audio.packets);await output.start();
  try{
    const sample=new AudioSample({format:'f32-planar',data:Float32Array.from({length:Math.round(rate*duration)*2},(_,i)=>Math.sin(i/11)*.25),numberOfChannels:2,sampleRate:rate,timestamp:0});
    try{await audio.add(sample);}finally{sample.close();}
    await audio.close();await output.finalize();
    const corrected=addAacRollRecovery(target.buffer!);
    expect(addAacRollRecovery(corrected)).toBe(corrected);
    const input=new Input({formats:ALL_FORMATS,source:new BufferSource(corrected)});
    try{const track=(await input.getAudioTracks())[0];expect(await track.computeDuration()).toBeCloseTo(duration,6);expect(await track.getFirstTimestamp()).toBeCloseTo(-1024/rate,6);const first=await new EncodedPacketSink(track).getFirstPacket();expect(first).not.toBeNull();}
    finally{input.dispose();}
  }finally{await audio.dispose();if(output.state!=='finalized')await output.cancel();}
},15000);

it('patches reserved AAC metadata without moving encoded media or its chunk offsets', async () => {
  const { aacRollRecoveryPatch } = await import('../src/mp4-audio-metadata.js');
  const rate = 48000, duration = .137, target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'reserve' }), target });
  const audio = await createAacExport(duration, rate);
  output.addAudioTrack(audio.packets, { maximumPacketCount: 40 }); await output.start();
  try {
    const sample = new AudioSample({ format: 'f32-planar', data: new Float32Array(Math.round(rate * duration) * 2), numberOfChannels: 2, sampleRate: rate, timestamp: 0 });
    try { await audio.add(sample); } finally { sample.close(); }
    await audio.close(); await output.finalize();
    const original = new Uint8Array(target.buffer!), patch = await aacRollRecoveryPatch(new Blob([target.buffer!]));
    expect(patch).toBeDefined();
    const corrected = original.slice(); corrected.set(patch!.bytes, patch!.position);
    expect(await aacRollRecoveryPatch(new Blob([corrected]))).toBeUndefined();
    const input = new Input({ formats: ALL_FORMATS, source: new BufferSource(corrected) });
    try {
      const track = (await input.getAudioTracks())[0];
      expect(await track.computeDuration()).toBeCloseTo(duration, 6);
      const packet = await new EncodedPacketSink(track).getFirstPacket(); expect(packet?.data.length).toBeGreaterThan(0);
      expect(await track.getFirstTimestamp()).toBeCloseTo(-1024 / rate, 6);
    } finally { input.dispose(); }
  } finally { await audio.dispose(); if (output.state !== 'finalized') await output.cancel(); }
}, 15000);
