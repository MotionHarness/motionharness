import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { defineComponent, defineComposition, discoverComposition, field } from '../dist/index.js';

const composition = component => defineComposition({ id: 'poster', component, width: 1280, height: 720, fps: 30, duration: 3 });
const title = () => defineComponent({ id: 'title', parameters: { text: field.text({ label: 'Text', default: 'Default' }) }, component: ({ text }) => createElement('h1', null, text) });

test('ordinary React invocation uses props, and discovery produces only serializable contracts', () => {
  const Title = title();
  assert.equal(renderToStaticMarkup(createElement(Title, { text: 'Explicit' })), '<h1>Explicit</h1>');
  const Poster = defineComponent({ id: 'poster', parameters: {
    main: field.component({ label: 'Main', component: Title, initialProps: { text: 'Launch' } }),
    sub: field.component({ label: 'Sub', component: Title }),
  }, component: () => null });
  const schema = discoverComposition(composition(Poster));
  assert.deepEqual(JSON.parse(JSON.stringify(schema)), schema);
  assert.equal(schema.components.poster.parameters.main.componentId, 'title');
  assert.equal(schema.components.title.parameters.text.default, 'Default');
  assert.deepEqual(Object.keys(schema.components).sort(), ["poster", "title", "mh.audio", "mh.text", schema.cameraComponentId].sort());
  assert.equal(schema.components[schema.cameraComponentId].parameters.zoom.default, 1);
  assert.equal(schema.components['mh.text'].parameters.font.optional, true);
  assert.equal(schema.components['mh.text'].parameters.font.default, null);
  assert.equal(schema.components['mh.text'].parameters.text.multiline, true);
});

test('duplicate identities and invalid initial values produce actionable failures', () => {
  const Title = title();
  const Other = title();
  const Poster = defineComponent({ id: 'poster', parameters: {
    a: field.component({ label: 'A', component: Title }),
    b: field.component({ label: 'B', component: Other }),
  }, component: () => null });
  assert.throws(() => discoverComposition(composition(Poster)), /Duplicate component/);
  const Invalid = defineComponent({ id: 'invalid', parameters: {
    a: field.component({ label: 'A', component: Title, initialProps: { text: 12 } }),
  }, component: () => null });
  assert.throws(() => discoverComposition(composition(Invalid)), /Invalid parameter value/);
});
test('Image does not allow an unchecked srcSet to replace its prepared original', async () => {
  const { Image, RuntimeProvider } = await import('../dist/authoring-runtime.js');
  const asset = { $asset: 'a'.repeat(64), kind: 'image', name: 'image.gif' };
  for (const animated of [false,true]) {
    const html = renderToStaticMarkup(createElement(RuntimeProvider, { value: { time: 0, renderInstance: () => null, frames: {signal:new AbortController().signal,track(){}}, resources: { url: () => 'blob:prepared', fontFamily: () => 'font', isAnimatedImage:()=>animated } } }, createElement(Image, { asset, srcSet: 'native-clock.gif 2x' })));
    assert(html.includes('blob:prepared')); assert(!html.includes('native-clock.gif'));
  }
});
test('visibility metadata accepts static selectors and rejects invalid or animated dependencies',()=>{
 const make=(dependency,condition)=>composition(defineComponent({id:'visible',parameters:{mode:dependency,value:field.number({label:'Value',default:1,visibleWhen:condition})},component:()=>null}));
 const choice=field.select({label:'Mode',default:'text',options:[{label:'Text',value:'text'},{label:'Shape',value:'shape'}]});
 assert.deepEqual(discoverComposition(make(choice,{mode:['text']})).components.visible.parameters.value.visibleWhen,{mode:['text']});
 assert.throws(()=>discoverComposition(make(choice,{mode:['missing']})),/visibility/);
 assert.throws(()=>discoverComposition(make(field.boolean({label:'Mode',default:true,animatable:true}),{mode:[true]})),/visibility/);
 assert.throws(()=>discoverComposition(make(choice,{absent:['text']})),/visibility/);
});

test('label translations survive discovery without changing labels or saved values', () => {
  const translations = { en: 'Direction', 'zh-CN': '方向' };
  const Component = defineComponent({id: 'localized', parameters: {
    direction: field.select({label: '方向', labelTranslations: translations, default: 'left', options: [
      {label: '左', labelTranslations: {en: 'Left'}, value: 'left'},
    ]}),
    custom: field.text({label: '素材起始时间', default: '作者内容'}),
    effects: field.effects({label: '效果', labelTranslations: {en: 'Effects'}}),
    table: field.table({label: '表格', labelTranslations: {en: 'Table'}, identity: 'id', columns: {
      id: field.text({label: '编号', labelTranslations: {en: 'ID'}, default: ''}),
    }}),
  }, component: () => null});
  const parameters = discoverComposition(composition(Component)).components.localized.parameters;
  assert.deepEqual(parameters.direction.labelTranslations, translations);
  assert.notEqual(parameters.direction.labelTranslations, translations);
  assert.equal(parameters.direction.label, '方向');
  assert.equal(parameters.direction.default, 'left');
  assert.deepEqual(parameters.direction.options, [{label: '左', labelTranslations: {en: 'Left'}, value: 'left'}]);
  assert.equal(parameters.custom.labelTranslations, undefined);
  assert.equal(parameters.custom.default, '作者内容');
  assert.deepEqual(parameters.effects.labelTranslations, {en: 'Effects'});
  assert.deepEqual(parameters.table.columns.id.labelTranslations, {en: 'ID'});
  assert.deepEqual(JSON.parse(JSON.stringify(parameters)), parameters);
});

test('discovery rejects malformed parameter and option label translations', () => {
  for (const labelTranslations of [null, [], 'English', {en: ''}, {en: ' '}, {en: 2}, {' ': 'Empty locale'}, new Date()]) {
    for (const option of [false, true]) {
      const parameter = option
        ? field.select({label: 'Direction', default: 'left', options: [{label: 'Left', value: 'left', labelTranslations}]})
        : field.text({label: 'Title', default: '', labelTranslations});
      const Component = defineComponent({id: 'invalidTranslations', parameters: {value: parameter}, component: () => null});
      assert.throws(() => discoverComposition(composition(Component)), /Invalid label translations: invalidTranslations.value/);
    }
  }
});

test('standard component parameters and options declare English labels', async () => {
  const {Graphic, defineTextComponent, defineMediaComponent, defineContainerComponent} = await import('../dist/index.js');
  const components = [Graphic,
    defineTextComponent({id: 'textLabels', font: {$asset: 'a'.repeat(64), kind: 'font', name: 'Font'}}),
    defineMediaComponent({id: 'imageLabels', asset: {$asset: 'a'.repeat(64), kind: 'image', name: 'Image'}}),
    defineMediaComponent({id: 'videoLabels', asset: {$asset: 'a'.repeat(64), kind: 'video', name: 'Video'}}),
    defineContainerComponent({id: 'containerLabels', component: Graphic, presets: {custom: {label: '作者预设', values: {kind: 'text'}}}}),
  ];
  for (const component of components) {
    const parameters = discoverComposition(composition(component)).components[component.definition.id].parameters;
    for (const parameter of Object.values(parameters)) {
      assert.ok(parameter.labelTranslations?.en, `${component.definition.id}: ${parameter.label}`);
      for (const option of parameter.options ?? []) assert.ok(option.labelTranslations?.en, option.label);
    }
    if (parameters.items) assert.equal(parameters.items.presets.custom.label, '作者预设');
  }
});
