import type { NativeExportCodec, NativeExportFormat } from '@motionharness/sdk/host/render';
import type { StudioExportCapabilities } from './export-actions.js';

export const exportFormats = {
 mp4:{label:'MP4',detail:'视频',title:'导出 MP4',ext:'mp4',mime:'video/mp4'},
 mov:{label:'ProRes',detail:'MOV',title:'导出 ProRes',ext:'mov',mime:'video/quicktime'},
 png:{label:'PNG',detail:'单帧',title:'导出单帧 PNG',ext:'png',mime:'image/png'},
 gif:{label:'GIF',detail:'动图',title:'导出 GIF 动图',ext:'gif',mime:'image/gif'},
 webp:{label:'WebP',detail:'动图',title:'导出动态 WebP',ext:'webp',mime:'image/webp'},
 apng:{label:'APNG',detail:'动图',title:'导出 APNG',ext:'apng',mime:'image/apng'},
 'png-sequence':{label:'PNG 序列',detail:'ZIP',title:'导出 PNG 序列',ext:'zip',mime:'application/zip'},
 wav:{label:'WAV',detail:'混音',title:'导出 WAV 混音',ext:'wav',mime:'audio/wav'},
} as const satisfies Record<NativeExportFormat,{label:string;detail:string;title:string;ext:string;mime:string}>;

export const isExportFormat=(value:unknown):value is NativeExportFormat=>typeof value==='string' && Object.hasOwn(exportFormats,value);
export function formatAvailable(format:NativeExportFormat,caps?:StudioExportCapabilities) {
 if(format==='png')return true;
 if(format==='mp4')return caps?.formats ? caps.formats.includes('mp4'):true;
 if(format==='mov')return caps?.proRes===true||caps?.proRes422===true;
 return caps?.formats?.includes(format)===true;
}
export const alphaImages: readonly NativeExportFormat[]=['gif','webp','apng','png-sequence'];
export const is422=(codec:string)=>codec==='prores-422'||codec==='prores-422-hq';

const codecLabels:Record<NativeExportCodec,string>={
 h264:'H.264',hevc:'H.265','prores-422':'ProRes 422','prores-422-hq':'ProRes 422 HQ',
 'prores-4444':'ProRes 4444','prores-4444-xq':'ProRes 4444 XQ',
};
export function outputLabel(format:NativeExportFormat,codec?:NativeExportCodec) {
 if(format==='mp4')return 'MP4 · '+codecLabels[codec??'h264'];
 if(format==='mov')return codecLabels[codec??'prores-4444'];
 return exportFormats[format].label;
}
