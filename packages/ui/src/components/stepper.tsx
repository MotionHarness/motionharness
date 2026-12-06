import type {ComponentProps,ReactNode} from 'react';
import {Check} from 'lucide-react';

export type StepperStage='done'|'current'|'failed'|'pending';

/** Numbered steps toward one outcome: done steps are ticked, the current one is lit,
 * a failed step is marked. It lays itself out by its own width (2, 3 or 6 columns)
 * unless `columns` pins it. A cancelled flow keeps its place but ticks nothing. */
export function Stepper({steps,current,failed=false,cancelled=false,label,completedLabel,message,columns,style,...props}:Omit<ComponentProps<'div'>,'children'>&{
 steps:ReactNode[];current:number;failed?:boolean;cancelled?:boolean;label:string;
 /** Read after a done step by screen readers. */
 completedLabel:string;message?:ReactNode;columns?:number;
}){
 const stage=(index:number):StepperStage=>index<current?(cancelled?'pending':'done'):index>current?'pending':failed?'failed':'current';
 return <div {...props} data-slot="stepper" data-columns={columns?'':undefined} style={columns?{...style,['--mh-stepper-columns' as string]:columns}:style}>
  <ol aria-label={label}>
   {steps.map((step,index)=>{const value=stage(index);return <li key={index} data-stage={value} aria-current={index===current?'step':undefined}>
    <span data-slot="stepper-icon" aria-hidden="true">{value==='done'?<Check size={13}/>:index+1}</span>
    <span data-slot="stepper-label">{step}</span>
    {value==='done'&&<span className="sr-only">{completedLabel}</span>}
   </li>;})}
  </ol>
  {message&&<p role="status" data-slot="stepper-message">{message}</p>}
 </div>;
}
