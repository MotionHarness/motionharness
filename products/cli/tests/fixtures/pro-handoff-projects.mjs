const draw = `function paint(context,time,radius,drawTitle){
 context.fillStyle='#172127';context.fillRect(0,0,640,360);
 context.fillStyle='#df783e';context.beginPath();context.arc(70+20*Math.sin(time*2),65,radius,0,Math.PI*2);context.fill();
 context.fillStyle='#768389';context.font='12px sans-serif';context.fillText('MOTION HARNESS  /  SELECTIVE EDITING',72,102);
 context.save();context.font='bold 38px sans-serif';drawTitle();context.restore();
 context.fillStyle='#a5afb3';context.font='15px sans-serif';context.fillText('The scene stays. Your controls grow.',72,232);
}`;
export const standardSource = `${draw}
export default function({root}){const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;root.append(canvas);const context=canvas.getContext('2d');return {prepareFrame(time){paint(context,time,12,()=>{context.fillStyle='#f6f0e9';context.fillText('OPEN TO EDIT',72,190);});},dispose(){canvas.remove();}};}`;
export const proSource = `import {Canvas,Instance,Layer,defineComponent,defineComposition,field,useInstance,useTime,basicTransformParameters,basicTransformMatrix,basicTransformValue} from '@motionharness/sdk';
${draw}
const baseline=38;
const Title=defineComponent({id:'handoff-title',parameters:{text:field.text({label:'标题文字',default:'OPEN TO EDIT'}),...basicTransformParameters({defaults:{x:72,y:190-baseline}}),color:field.color({label:'标题颜色',default:'#f6f0e9'})},component:values=><Layer data-handoff-title value={basicTransformValue(values)} bindings="parameters" style={{position:'absolute',left:0,top:0,width:320,height:46}}/>});
const Scene=defineComponent({id:'handoff-scene',parameters:{title:field.component({label:'标题',component:Title})},component({title}){
 const time=useTime(),item=useInstance(title);
 return <div style={{position:'relative',width:640,height:360}}><Instance value={title}/><Canvas renderOnly width={640} height={360} style={{position:'absolute',inset:0,zIndex:1}} draw={({context})=>paint(context,time,12,()=>{
  if(!item.visible)return;
  const values=item.values,{x,y,anchorX,anchorY}=values;
  const {a,b,c,d}=basicTransformMatrix(values);
  context.translate(x+anchorX,y+anchorY);context.transform(a,b,c,d,0,0);context.translate(-anchorX,-anchorY);
  context.globalAlpha=values.opacity;context.fillStyle=values.color;context.fillText(values.text,0,baseline);
 })}/></div>;
}});
export default defineComposition({id:'handoff-example',component:Scene,width:640,height:360,duration:3,fps:30});`;

export const expandedProSource=proSource

 .replace("const Scene=", "const Badge=defineComponent({id:'handoff-badge',parameters:{radius:field.number({label:'圆点大小',default:12,min:1,max:40})},component:()=>null});\nconst Scene=")
 .replace("parameters:{title:field.component({label:'标题',component:Title})}", "parameters:{title:field.component({label:'标题',component:Title}),badge:field.component({label:'圆点',component:Badge})}")
 .replace('component({title})', 'component({title,badge})')
 .replace('item=useInstance(title);', 'item=useInstance(title),dot=useInstance(badge);')
 .replace('paint(context,time,12,', 'paint(context,time,dot.values.radius,');
