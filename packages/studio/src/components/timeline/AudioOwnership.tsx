import {useMemo,useState} from 'react';
import type {CompositionDocument} from '@motionharness/core/composition';
import type {CompositionSchema} from '@motionharness/sdk';
import type {CompositionOperation} from '@motionharness/core/composition-commands';
import {audioOwnerChoices,audioOwnerLabel,audioReparentReason,audioReparentOperation} from '../../studio/audio-ownership.js';
import {useStudioI18n} from '../../lib/i18n.js';
export function AudioOwnership({document,schema,id,locked,commit}:{document:CompositionDocument;schema:CompositionSchema;id:string;locked:boolean;commit(operations:CompositionOperation[],revision:number):Promise<unknown>}){
 const {text}=useStudioI18n(),[pending,setPending]=useState(false),[error,setError]=useState('');
 const model=useMemo(()=>({label:audioOwnerLabel(document,schema,id),reason:audioReparentReason(document,schema,id),choices:audioOwnerChoices(document,schema,id)}),[document,schema,id]);
 const reason=model.reason??(!model.choices.some(choice=>!choice.reason)?'没有可保留时间位置的目标组。':undefined);
 return <div className="studio-audio-ownership"><label>{text('所属组')}<strong>{text(model.label)}</strong></label>
  <select aria-label={text('更改所属组…')} title={reason?text(reason):text('保留工程时间位置')} disabled={locked||pending||Boolean(reason)} value="" onChange={event=>{const owner=event.target.value;if(!owner)return;setPending(true);setError('');void commit([audioReparentOperation(id,owner)],document.revision).catch(error=>setError(String(error))).finally(()=>setPending(false));}}>
   <option value="">{text('更改所属组…')}</option>{model.choices.map(choice=><option key={choice.id} value={choice.id} disabled={Boolean(choice.reason)}>{text(choice.label)}{choice.reason?` · ${text(choice.reason)}`:''}</option>)}
  </select>{reason&&<small>{text(reason)}</small>}{error&&<small role="alert">{error}</small>}
 </div>;
}
