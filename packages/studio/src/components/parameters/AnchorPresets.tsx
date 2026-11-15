import { useState } from 'react';
import { Button } from '@motionharness/ui/button';
import { useStudioI18n } from '../../lib/i18n.js';
const points=[['左上',0,0],['上中',.5,0],['右上',1,0],['左中',0,.5],['中心',.5,.5],['右中',1,.5],['左下',0,1],['下中',.5,1],['右下',1,1]] as const;
/** Fractions describe the nine preset positions only; callers resolve a pixel pivot. */
export function AnchorPresets({disabled,selected,change}:{disabled:boolean;selected?:{x:number;y:number};change(anchor:{x:number;y:number}):Promise<void>}){
 const {text}=useStudioI18n(),[busy,setBusy]=useState(false),[error,setError]=useState('');
 return <div className="studio-anchor-presets"><div role="group" aria-label={text('锚点定位')}>{points.map(([label,x,y])=><Button data-telemetry-id="components.parameters.anchor-presets.button.001" key={label} size="icon-xs" variant="outline" disabled={disabled||busy} aria-label={text('锚点：{0}',[text(label)])} aria-pressed={selected ? selected.x===x&&selected.y===y : undefined} title={text(label)} onClick={()=>{setBusy(true);setError('');void change({x,y}).catch(cause=>setError(String(cause))).finally(()=>setBusy(false));}}>·</Button>)}</div>{error&&<p role="alert">{text(error)}</p>}</div>;
}
