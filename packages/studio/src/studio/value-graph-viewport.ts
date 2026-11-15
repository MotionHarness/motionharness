export interface GraphValueRange {min:number;max:number}

/** Keep the value under the zoom anchor at the same screen position. */
export function zoomGraphValueRange(range:GraphValueRange,factor:number,anchor=(range.min+range.max)/2):GraphValueRange{
 const span=range.max-range.min;
 if(!Number.isFinite(factor)||factor<=0||!Number.isFinite(span)||span<=0)return range;
 const pivot=Math.max(range.min,Math.min(range.max,anchor)),fraction=(pivot-range.min)/span;
 const nextSpan=Math.max(Number.MIN_VALUE*32,Math.abs(pivot)*Number.EPSILON*32,span/factor);
 const next={min:pivot-fraction*nextSpan,max:pivot+(1-fraction)*nextSpan};
 return Number.isFinite(next.min)&&Number.isFinite(next.max)&&next.max>next.min?next:range;
}

/** A positive fraction reveals higher values without changing the scale. */
export function panGraphValueRange(range:GraphValueRange,fraction:number):GraphValueRange{
 const offset=(range.max-range.min)*fraction,next={min:range.min+offset,max:range.max+offset};
 return Number.isFinite(next.min)&&Number.isFinite(next.max)&&next.max>next.min?next:range;
}

export function graphValueTickLabel(value:number,span:number):string{
 const digits=Math.min(16,Math.max(6,Math.ceil(Math.log10(Math.max(1,Math.abs(value))/(span/4)))+2));
 return String(Number(value.toPrecision(digits)));
}
