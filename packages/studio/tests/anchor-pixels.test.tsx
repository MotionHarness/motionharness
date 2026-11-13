// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ParameterField } from '../src/components/parameters/ParameterField.js';
import { MultiParameterPanel } from '../src/components/parameters/MultiParameterPanel.js';
import { defineComponent, defineComposition, discoverComposition, field, type InstanceReference } from '@motionharness/sdk';
import { createCompositionDocument } from '@motionharness/core/composition';
import type { CompositionOperation } from '@motionharness/core/composition-commands';
afterEach(() => { cleanup(); document.querySelectorAll('[data-anchor-test]').forEach(node => node.remove()); });

it('stores the edited pixel distance directly, including points outside the layer', async () => {
  const commit = vi.fn(async () => {});
  render(<ParameterField parameter={{kind:'number',basicProperty:'anchorX',label:'锚点 X',default:0}} value={125}
    contextKey="a" testId="anchor" onCommit={commit}/>);
  const input=screen.getByRole('spinbutton',{name:'锚点 X'}) as HTMLInputElement;
  expect(input.value).toBe('125'); expect(input.parentElement?.textContent).toContain('px');
  act(()=>input.focus());fireEvent.change(input,{target:{value:'-25'}});act(()=>input.blur());
  await waitFor(()=>expect(commit).toHaveBeenCalledExactlyOnceWith(-25));
});

it('keeps hidden-layer anchor fields editable without a rendered layer or size measurement', () => {
  render(<ParameterField parameter={{kind:'number',basicProperty:'anchorY',label:'锚点 Y',default:0}}
    value={40} contextKey="a" testId="anchor" onCommit={async()=>{}}/>);
  expect((screen.getByRole('spinbutton',{name:'锚点 Y'}) as HTMLInputElement).value).toBe('40');
  expect(screen.getByRole('spinbutton').hasAttribute('disabled')).toBe(false);
});

it('writes the same pixel anchor to different sized layers', async () => {
  const Item=defineComponent({id:'item',parameters:{anchorX:field.number({label:'锚点 X',basicProperty:'anchorX',default:0})},component:()=>null});
  const Root=defineComponent({id:'root',parameters:{items:field.componentList({label:'Items',component:Item,initialItems:[{},{}]})},component:()=>null});
  const schema=discoverComposition(defineComposition({id:'test',component:Root,width:800,height:450,fps:30,duration:2}));
  const documentState=createCompositionDocument(schema),ids=(documentState.instances[documentState.rootInstanceId].values.items as InstanceReference[]).map(ref=>ref.$instance);
  ids.forEach((id,index)=>{documentState.instances[id].values.anchorX=50*(index+1);const element=document.createElement('div');element.dataset.anchorTest='';element.style.cssText=`width:${100*(index+1)}px;height:80px;box-sizing:border-box`;document.body.append(element);});
  const commit=vi.fn(async(_operations: CompositionOperation[])=>{});
  render(<MultiParameterPanel document={documentState} schema={schema} ids={ids} time={0} epoch="a" pause={()=>{}} preview={()=>{}} commit={commit}/>);
  const input=screen.getByRole('spinbutton',{name:'锚点 X'}) as HTMLInputElement;
  await waitFor(()=>expect(input.disabled).toBe(false));expect(input.value).toBe('');
  act(()=>input.focus());fireEvent.change(input,{target:{value:'25'}});act(()=>input.blur());
  await waitFor(()=>expect(commit).toHaveBeenCalledTimes(1));
  expect(commit.mock.calls[0][0]).toEqual([
    {type:'edit',instanceId:ids[0],parameter:'anchorX',value:25,time:0},
    {type:'edit',instanceId:ids[1],parameter:'anchorX',value:25,time:0},
  ]);
});
