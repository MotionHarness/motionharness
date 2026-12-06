import type {CompositionDocument} from '@motionharness/core/composition';
import type {ListedTimeMarker} from '@motionharness/core/composition-markers';

type MarkerDocument=Pick<CompositionDocument,'revision'|'timeMarkers'>;
export interface MarkerCreation<Document extends MarkerDocument=CompositionDocument> {
 marker:ListedTimeMarker;
 saving:boolean;
 error?:string;
 saved?:Document;
 save():Promise<Document>;
}

/** One stable ID and one in-flight request, including retries after a lost reply. */
export function createMarkerCreation<Document extends MarkerDocument=CompositionDocument>(marker:ListedTimeMarker,options:{
 read():{document:Document;buildId:string};
 submit():Promise<{document:Document}>;
 changed(creation:MarkerCreation<Document>):void;
}):MarkerCreation<Document>{
 const buildId=options.read().buildId;
 let pending:Promise<Document>|undefined;
 const creation:MarkerCreation<Document>={marker,saving:false,async save(){
  if(pending)return pending;
  const current=options.read();
  if(current.buildId!==buildId)throw new Error('Source changed; inspect before editing');
  // Polling may have received a successful save whose HTTP receipt was lost.
  if(current.document.timeMarkers?.[marker.id])return current.document;
  if(creation.saved)return creation.saved;
  creation.saving=true;creation.error=undefined;options.changed(creation);
  pending=Promise.resolve().then(options.submit).then(result=>{creation.saved=result.document;return result.document;}).catch(cause=>{
   creation.error=String(cause);throw cause;
  }).finally(()=>{pending=undefined;creation.saving=false;options.changed(creation);});
  return pending;
 }};
 return creation;
}
