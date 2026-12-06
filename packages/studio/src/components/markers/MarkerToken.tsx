import {MARKER_COLORS} from '@motionharness/ui/marker';
export const markerColor=(marker:{color?:string})=>marker.color??MARKER_COLORS[0].value;
export {MARKER_COLORS,MarkerToken,markerInk,markerNumberLabel,markerTone,type MarkerTokenState} from '@motionharness/ui/marker';
