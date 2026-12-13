// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import {ComponentCatalog,componentDestinations} from '../src/components/components/ComponentCatalog.js';
afterEach(cleanup);
it('offers canvas text without a source component list and guards repeated clicks',async()=>{
 const Root=defineComponent({id:'empty',parameters:{},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'empty',component:Root,width:100,height:100,fps:30,duration:2}));
 let finish!:()=>void;const createText=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve;}));
 render(<ComponentCatalog schema={schema} document={createCompositionDocument(schema)} locked={false} create={async()=>{}} createText={createText}/>);
 const button=screen.getByRole('button',{name:/添加文本/});fireEvent.click(button);fireEvent.click(button);
 expect(createText).toHaveBeenCalledTimes(1);expect(button.hasAttribute('disabled')).toBe(true);
 finish();await waitFor(()=>expect(button.hasAttribute('disabled')).toBe(false));
});
function fixture(){
 const Item=defineComponent({id:'item',parameters:{},component:()=>null});
 const Root=defineComponent({id:'root',parameters:{cards:field.componentList({label:'Cards',component:Item,maxItems:2,initialItems:[{}]})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'catalog',component:Root,width:100,height:100,fps:30,duration:2}));return {schema,document:createCompositionDocument(schema)};
}
it('finds declared destinations, filters by label and submits stable owner/parameter identifiers',async()=>{
 const {schema,document}=fixture(),create=vi.fn(async()=>{});
 expect(componentDestinations(document,schema)).toEqual([{ownerId:document.rootInstanceId,parameter:'cards',label:'Cards',path:'catalog',count:1,max:2}]);
 render(<ComponentCatalog schema={schema} document={document} locked={false} create={create}/>);
 fireEvent.change(screen.getByRole('searchbox'),{target:{value:'missing'}});expect(screen.queryByRole('button',{name:'向Cards添加组件'})).toBeNull();
 fireEvent.change(screen.getByRole('searchbox'),{target:{value:'cards'}});fireEvent.click(screen.getByRole('button',{name:'向Cards添加组件'}));
 await waitFor(()=>expect(create).toHaveBeenCalledExactlyOnceWith(document.rootInstanceId,'cards',undefined));
});
it('disables full destinations and keeps rejected operations visible',async()=>{
 const {schema,document}=fixture();schema.components.root.parameters.cards.maxItems=1;
 const create=vi.fn(async()=>{throw new Error('Version changed');});const view=render(<ComponentCatalog schema={schema} document={document} locked={false} create={create}/>);
 expect(screen.getByRole('button',{name:'向Cards添加组件'}).hasAttribute('disabled')).toBe(true);
 schema.components.root.parameters.cards.maxItems=2;view.rerender(<ComponentCatalog schema={schema} document={document} locked={false} create={create}/>);
 fireEvent.click(screen.getByRole('button',{name:'向Cards添加组件'}));await waitFor(()=>expect(screen.getByRole('alert').textContent).toBe('版本已变化'));
});
it('shows named presets and sends their identity separately from the target list',async()=>{
 const {schema,document}=fixture();schema.components.root.parameters.cards.presets={featured:{label:'Featured card',values:{}}};const create=vi.fn(async()=>{});
 render(<ComponentCatalog schema={schema} document={document} locked={false} create={create}/>);
 fireEvent.change(screen.getByRole('searchbox'),{target:{value:'featured'}});
 fireEvent.click(screen.getByRole('button',{name:'向Featured card添加组件'}));
 await waitFor(()=>expect(create).toHaveBeenCalledExactlyOnceWith(document.rootInstanceId,'cards','featured'));
});
it('renders an external template library jump link only when configured',()=>{
 const {schema,document}=fixture();
 const view=render(<ComponentCatalog schema={schema} document={document} locked={false} create={async()=>{}}/>);
 expect(screen.queryByRole('link',{name:/前往 Motion Hub 模板库/})).toBeNull();
 view.rerender(<ComponentCatalog schema={schema} document={document} locked={false} create={async()=>{}} browseTemplatesUrl="https://motionharness.top/templates/"/>);
 const link=screen.getByRole('link',{name:/前往 Motion Hub 模板库/});
 expect(link.getAttribute('href')).toBe('https://motionharness.top/templates/');
 expect(link.getAttribute('target')).toBe('_blank');
 expect(link.getAttribute('rel')).toContain('noopener');
});
