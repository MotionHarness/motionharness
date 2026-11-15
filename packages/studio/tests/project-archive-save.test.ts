// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {saveProjectFile} from '../src/studio/project-download.js';
import {createStandardAudioLayout} from '../src/standard/audio-layout.js';

afterEach(()=>vi.unstubAllGlobals());

it('does not write an archive if a note becomes unsaved while the destination picker is open',async()=>{
 const createWritable=vi.fn(),download=vi.fn(async()=>new Blob(['project']));
 let saved=true;
 vi.stubGlobal('showSaveFilePicker',vi.fn(async()=>{
  saved=false;return {name:'example.vmg',createWritable};
 }));
 await expect(saveProjectFile({name:'example',prepare:async()=>{if(!saved)throw Error('Note still needs retry');},download})).rejects.toThrow('Note still needs retry');
 expect(download).not.toHaveBeenCalled();expect(createWritable).not.toHaveBeenCalled();
});


it('does not request an archive or open its destination before this page confirms layout saving',async()=>{
 let reject!:(error:Error)=>void;
 const write=new Promise<void>((_,no)=>{reject=no;}),store=createStandardAudioLayout(()=>write);
 store.sync([{src:'one.wav'}],'a'.repeat(64),[{index:0,label:'one',start:0,end:1}],undefined,true);
 const picker=vi.fn(),download=vi.fn(async()=>new Blob(['project']));vi.stubGlobal('showSaveFilePicker',picker);
 const saving=saveProjectFile({name:'example',prepare:store.flush,download});
 await Promise.resolve();expect(picker).not.toHaveBeenCalled();expect(download).not.toHaveBeenCalled();
 reject(new Error('layout storage failed'));await expect(saving).rejects.toThrow('显示行保存失败');
 expect(picker).not.toHaveBeenCalled();expect(download).not.toHaveBeenCalled();store.dispose();
});
