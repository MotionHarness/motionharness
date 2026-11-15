import {defineComponent, field, Instance, useAsset, useTime} from '@motionharness/sdk';
import {ThreeCanvas,materialColor} from '@motionharness/sdk/three';
import {useFrame, useLoader} from '@react-three/fiber';
import {TextureLoader} from 'three';
import type {AssetReference} from '@motionharness/sdk';

function Surface({image}:{image:AssetReference<'image'>}){
  const time=useTime(),texture=useLoader(TextureLoader,useAsset(image));
  useFrame(({clock})=>{const seconds:number=clock.getElapsedTime();void seconds;});
  return <mesh rotation={[0,time,0]}><boxGeometry/><meshStandardMaterial map={texture}/></mesh>;
}
const Child=defineComponent({id:'child',parameters:{speed:field.number({label:'Speed',default:1})},component:({speed})=><group rotation={[0,useTime()*speed,0]}><mesh><boxGeometry/><meshBasicMaterial {...materialColor('#f008')}/></mesh></group>});
const Root=defineComponent({id:'root',parameters:{child:field.component({label:'Child',component:Child})},component:({child})=><ThreeCanvas camera={{position:[0,0,4]}} shadows><Instance value={child}/></ThreeCanvas>});
void Root;void Surface;
// Host-controlled settings cannot silently bypass the MotionHarness frame barrier.
// @ts-expect-error MotionHarness owns the frame loop
const loop=<ThreeCanvas frameloop="always"/>;
// @ts-expect-error MotionHarness owns the renderer/context
const renderer=<ThreeCanvas gl={{preserveDrawingBuffer:false}}/>;
// @ts-expect-error MotionHarness owns export resolution
const resolution=<ThreeCanvas dpr={2}/>;
void loop;void renderer;void resolution;
