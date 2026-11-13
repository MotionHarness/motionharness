/** Place a note in its host's CSS pixels, keeping its leader on the picked point. */
export function markerNoteLayout({x,y,width,height,areaWidth,areaHeight,top=16,centre=x}:{
 x:number;y:number;width:number;height:number;areaWidth:number;areaHeight:number;top?:number;centre?:number;
}){
 const bottom=areaHeight-16,reach=Math.max(0,width/2-24);
 const left=Math.max(16,Math.min(areaWidth-width-16,Math.max(x-reach,Math.min(x+reach,centre))-width/2));
 const below=y-height-12<top&&bottom-y>y-top;
 const at=Math.max(top,Math.min(bottom-height,below?y+12:y-height-12));
 const leader=below?at-y:y-at-height;
 return {below,shift:left+width/2-x,leader,tipHidden:leader<0};
}
