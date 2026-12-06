import {expect,it} from 'vitest';
import {studioPresentation} from '../src/studio/presentation.js';
it('distinguishes saved data from old/failed/preparing previews and export pause',()=>{
 const target={buildId:'b',generation:'2',revision:3,time:1},base={target,save:{phase:'saved',pending:0,savedRevision:3} as const,locked:false,sourceCurrent:true,displayed:{...target,draft:false}};
 expect(studioPresentation(base)).toMatchObject({saveLabel:'已保存',previewPhase:'ready'});
 expect(studioPresentation({...base,displayed:{...base.displayed,revision:2}})).toMatchObject({savePhase:'saved',previewPhase:'pending'});
 expect(studioPresentation({...base,save:{...base.save,savedRevision:4}})).toMatchObject({previewPhase:'pending'});
 expect(studioPresentation({...base,requested:{generation:'3',revision:3}})).toMatchObject({previewPhase:'pending'});
 expect(studioPresentation({...base,frameError:'failed'})).toMatchObject({savePhase:'saved',previewPhase:'error'});
 expect(studioPresentation({...base,sourceCurrent:false})).toMatchObject({previewPhase:'source-stale'});
 expect(studioPresentation({...base,preparing:true})).toMatchObject({previewPhase:'preparing'});
 expect(studioPresentation({...base,draft:true})).toMatchObject({saveLabel:'未保存',previewPhase:'draft'});
 expect(studioPresentation({...base,locked:true})).toMatchObject({previewPhase:'paused'});
 expect(studioPresentation({...base,documentConflict:{message:'External changes'}})).toMatchObject({savePhase:'conflict',saveError:'External changes'});
});
