export const draw = `function paint(context,time,text,x,color,radius=12,transform={}){
 context.fillStyle='#172127';context.fillRect(0,0,640,360);
 context.fillStyle='#df783e';context.beginPath();context.arc(70+20*Math.sin(time*2),65,radius,0,Math.PI*2);context.fill();
 context.fillStyle='#768389';context.font='12px sans-serif';context.fillText('MOTION HARNESS  /  SELECTIVE EDITING',72,102);
 context.save();context.translate(x,transform.y??190);context.rotate((transform.rotation??0)*Math.PI/180);context.scale(transform.scaleX??1,transform.scaleY??1);context.globalAlpha=transform.opacity??1;context.fillStyle=color;context.font='bold 38px sans-serif';context.fillText(text,-(transform.anchorX??0),-(transform.anchorY??0));context.restore();
 context.fillStyle='#a5afb3';context.font='15px sans-serif';context.fillText('The scene stays. Your controls grow.',72,232);
}`;
export const standardSource = `${draw}
export default function({root}){const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;root.append(canvas);const context=canvas.getContext('2d');return {prepareFrame(time){paint(context,time,'OPEN TO EDIT',72,'#f6f0e9');},dispose(){canvas.remove();}};}`;
export const proSource = `import {Canvas,defineComponent,defineComposition,field,useInstance,useTime,basicTransformParameters} from '@motionharness/sdk';
${draw.replace('transform={}', 'transform:any={}')}
const Title=defineComponent({id:'handoff-title',parameters:{text:field.text({label:'标题文字',default:'OPEN TO EDIT'}),...basicTransformParameters({defaults:{x:72,y:190}}),color:field.color({label:'标题颜色',default:'#f6f0e9'})},component:()=>null});
const Scene=defineComponent({id:'handoff-scene',parameters:{title:field.component({label:'标题',component:Title})},component({title}){const time=useTime(),item=useInstance(title);return <Canvas width={640} height={360} draw={({context})=>paint(context,time,item.visible?item.values.text:'',item.values.x,item.values.color,12,item.values)}/>;}});
export default defineComposition({id:'handoff-example',component:Scene,width:640,height:360,duration:3,fps:30});`;

export const expandedProSource=proSource

 .replace("const Scene=", "const Badge=defineComponent({id:'handoff-badge',parameters:{radius:field.number({label:'圆点大小',default:12,min:1,max:40})},component:()=>null});\nconst Scene=")
 .replace("parameters:{title:field.component({label:'标题',component:Title})}", "parameters:{title:field.component({label:'标题',component:Title}),badge:field.component({label:'圆点',component:Badge})}")
 .replace('component({title})', 'component({title,badge})')
 .replace('item=useInstance(title);', 'item=useInstance(title),dot=useInstance(badge);')
 .replace('item.values.x,item.values.color,12,item.values)', 'item.values.x,item.values.color,dot.values.radius,item.values)');
