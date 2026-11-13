import {Help} from '@motionharness/ui/help';
import type {ReactNode} from 'react';
/** Internal menu boundary; explanatory content and focus behavior are shared. */
export function InfoHelp(props:{label:string;description:string|readonly string[];children?:ReactNode}){
 return <Help {...props} telemetryId={props.children?"timeline.help":"components.common.info-help.button.001"} triggerClassName="studio-info-help" contentClassName={props.children?'studio-timeline-help':'studio-info-tooltip'}/>;
}
