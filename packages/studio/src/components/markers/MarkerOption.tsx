import {Checkbox} from '@motionharness/ui/checkbox';
import {Tooltip,TooltipContent,TooltipProvider,TooltipTrigger} from '@motionharness/ui/tooltip';

/** Shared compact options use the same checkbox and help bubble as parameter controls. */
export function MarkerOption({label,help,checked,onChange,disabled=false,mixed=false,telemetry}:{
 label:string;help:string;checked:boolean;onChange(checked:boolean):void;disabled?:boolean;mixed?:boolean;telemetry:string;
}){
 return <TooltipProvider delayDuration={350}><Tooltip><TooltipTrigger asChild>
  <label className="studio-marker-option" data-disabled={disabled||undefined}>
   <Checkbox checked={mixed?'indeterminate':checked} aria-label={label} disabled={disabled} data-telemetry-id={telemetry}
    onCheckedChange={()=>onChange(!checked)}/><span>{label}</span>
  </label>
 </TooltipTrigger><TooltipContent className="studio-marker-option-help" side="top" sideOffset={8} collisionPadding={12} showArrow={false}>{help}</TooltipContent></Tooltip></TooltipProvider>;
}
