import {useRef,useState,type CSSProperties} from 'react';
import {Popover,PopoverContent,PopoverTrigger} from '@motionharness/ui/popover';
import {SwatchGroup} from '@motionharness/ui/swatch-group';
import {useStudioI18n} from '../../lib/i18n.js';
import {MarkerCard} from './MarkerCard.js';
import {MARKER_COLORS,markerTone} from './MarkerToken.js';

const stagger=(index:number):CSSProperties=>({'--stagger-i':index} as CSSProperties);

/** Marker tag colour picker:
 * - When `number` is provided (To Agent / sketch dock), the numbered tag itself (`01`) is
 *   the interactive trigger, opening a capsule of coloured `01` tags + custom colour wheel.
 * - Otherwise (canvas PointNote), folds to a single current-colour square SwatchGroup. */
export function MarkerTypePicker({color,types,disabled,onChange,telemetry,number}:{
 color:string;types:Record<string,string>;disabled?:boolean;onChange(color:string):void;telemetry:string;number?:number;
}){
 const {text}=useStudioI18n();
 const [open,setOpen]=useState(false);
 const [hovered,setHovered]=useState<string>();
 const customInput=useRef<HTMLInputElement>(null);
 const preset=(value:string)=>MARKER_COLORS.find(item=>item.value.toLowerCase()===value.toLowerCase());
 const name=(value:string)=>types[value]||text(preset(value)?.label??'自定义颜色');

 if(number===undefined){
  return <SwatchGroup
   className="studio-quick-types"
   label={text('类型')}
   size="xs"
   shape="square"
   ring="neutral"
   keepFocus
   collapsed
   value={color}
   options={MARKER_COLORS.map(item=>({value:item.value,label:name(item.value),display:markerTone(item.value)}))}
   onValueChange={onChange}
   disabled={disabled}
   telemetryId={telemetry}
   custom={{label:text('自定义标签颜色'),telemetryId:`${telemetry}.custom`}}
   collapse={{label:`${text('标记颜色')}：${name(color)}`,telemetryId:`${telemetry}.menu`,display:markerTone(color)}}
   name={name(color)}
  />;
 }

 const isCustom=!preset(color);
 const currentLabel=name(hovered??color);
 const hexValue=/^#[0-9a-f]{6}$/i.test(color)?color:'#3b82f6';

 return <Popover open={open&&!disabled} onOpenChange={next=>{setOpen(next);if(!next)setHovered(undefined);}}>
  <PopoverTrigger asChild>
   <button
    type="button"
    className="studio-tag-picker-trigger studio-tag-chip"
    data-telemetry-id={`${telemetry}.menu`}
    data-open={open||undefined}
    aria-label={`${text('标记颜色')}：${name(color)}`}
    title={text('标记颜色：{0}（点击切换）',[name(color)])}
    disabled={disabled}
    onMouseDown={event=>event.preventDefault()}
   >
    <MarkerCard size="lane" number={number} color={markerTone(color)}/>
   </button>
  </PopoverTrigger>
  <PopoverContent
   side="top"
   align="start"
   sideOffset={10}
   className="studio-sketch-popover studio-tag-picker-popover"
   data-swatch-popover=""
   data-mh-ui-glass="dense"
   onOpenAutoFocus={event=>event.preventDefault()}
   onCloseAutoFocus={event=>event.preventDefault()}
  >
   <div className="studio-tag-picker-row" role="radiogroup" aria-label={text('标记颜色')}>
    {MARKER_COLORS.map((item,index)=>{
     const selected=item.value.toLowerCase()===color.toLowerCase();
     return <button
      key={item.value}
      type="button"
      role="radio"
      aria-checked={selected}
      className="studio-tag-picker-option studio-tag-chip"
      style={stagger(index)}
      data-telemetry-id={telemetry}
      data-active={selected||undefined}
      aria-label={name(item.value)}
      title={name(item.value)}
      disabled={disabled}
      onMouseDown={event=>event.preventDefault()}
      onMouseEnter={()=>setHovered(item.value)}
      onMouseLeave={()=>setHovered(undefined)}
      onClick={()=>{onChange(item.value);setOpen(false);setHovered(undefined);}}
     >
      <MarkerCard size="lane" number={number} color={markerTone(item.value)}/>
     </button>;
    })}
    <span className="studio-sketch-divider" aria-hidden="true"/>
    <span className="studio-tag-picker-custom" style={stagger(MARKER_COLORS.length)} data-active={isCustom||undefined}>
     <button
      type="button"
      className="studio-tag-picker-wheel-btn"
      data-telemetry-id={`${telemetry}.custom`}
      aria-label={text('自定义标签颜色')}
      title={text('自定义标签颜色')}
      disabled={disabled}
      onMouseDown={event=>event.preventDefault()}
      onClick={()=>{if(!disabled)customInput.current?.click();}}
     >
      <span className="studio-tag-picker-wheel" aria-hidden="true">
       {isCustom&&<i style={{background:color}}/>}
      </span>
     </button>
     <input
      ref={customInput}
      type="color"
      tabIndex={-1}
      value={hexValue}
      disabled={disabled}
      aria-hidden="true"
      onChange={event=>onChange(event.target.value)}
     />
    </span>
   </div>
   <div className="studio-tag-picker-caption" aria-live="polite">{currentLabel}</div>
  </PopoverContent>
 </Popover>;
}
