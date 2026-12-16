import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {nativeFixture, openBrowserPage, readPng, readPngPixel, sessionApi} from './native-harness.mjs';

const parameters = {
  title: {kind: 'text', label: '标题', default: '2026', group: '内容'},
  color: {kind: 'color', label: '主色', default: '#ff0000', group: '外观'},
  count: {kind: 'number', label: '数量', default: 10, min: 0, max: 100, step: 1, group: '外观'},
  visible: {kind: 'boolean', label: '显示', default: true},
  mode: {kind: 'select', default: 'a', options: [{label: '甲', value: 'a'}, {label: '乙', value: 'b'}]},
  data: {kind: 'table', label: '数据', identity: 'year', columns: {year: {kind: 'number', default: 2026}, amount: {kind: 'number', default: 0, min: 0}}, default: [{year: 2026, amount: 20}]},
};
const scene = `export default function ({root, values}) {
  root.dataset.initial = values.color;
  return {
    async prepareFrame(time, current) {
      await Promise.resolve();
      root.dataset.title = current.title;
      root.style.background = current.visible ? current.color : 'black';
      root.dataset.amount = String(current.data[0]?.amount);
      root.dataset.count = String(current.count);
    },
    dispose() {}
  };
}`;

test('Standard recovery reads legacy parameter defaults without rewriting offline edits or hiding the initial failure', {timeout: 90000}, async t => {
  const f = await nativeFixture(t, 'standard-legacy-recovery');
  const {directory} = await f.standardProject('legacy', {config: {parameters, width: 320, height: 180, duration: 2}, scene});
  await f.run('close', directory);
  const source = join(directory, 'src', 'scene.js');
  const documentPath = join(directory, 'document.json');
  const previewPath = join(directory, '.mh', 'preview.json');
  const preview = JSON.parse(await readFile(previewPath, 'utf8'));
  delete preview.document.values;
  delete preview.document.followDefaults;
  const legacy = JSON.stringify({...preview.document, title: 'Offline edit'});
  await writeFile(documentPath, legacy);
  await writeFile(previewPath, JSON.stringify(preview));
  await writeFile(source, `export default () => { throw new Error('first render failed'); };`);
  const recovered = await sessionApi(await f.run('open', directory)).state();
  assert.equal(recovered.recovered, true);
  assert.equal(recovered.document.title, 'Offline edit');
  assert.equal(recovered.document.values.color, parameters.color.default);
  assert.deepEqual(recovered.document.followDefaults, Object.keys(parameters));
  assert.equal(recovered.documentConflict, undefined);
  assert.match(recovered.error, /first render failed/);
  assert.equal(await readFile(documentPath, 'utf8'), legacy);
  await f.run('close', directory);

  await writeFile(documentPath, '{');
  const fallback = await sessionApi(await f.run('open', directory)).state();
  assert.equal(fallback.document.values.title, parameters.title.default);
  assert.ok(fallback.documentConflict);
  assert.equal(await readFile(documentPath, 'utf8'), '{');
  await f.run('close', directory);

  preview.document.values = {color: 'invalid'};
  await writeFile(previewPath, JSON.stringify(preview));
  const partial = JSON.stringify({...preview.document, values: {color: '#0000ff'}});
  await writeFile(documentPath, partial);
  await assert.rejects(f.run('open', directory), /first render failed.*Recovery preview also failed.*Standard document values do not match/s);
  assert.equal(await readFile(documentPath, 'utf8'), partial);

  await writeFile(documentPath, JSON.stringify({...preview.document, values: {...recovered.document.values, color: '#0000ff'}}));
  const state = await sessionApi(await f.run('open', directory)).state();
  assert.equal(state.document.values.color, '#0000ff');
  assert.equal(state.document.followDefaults, undefined);
});

test('Standard edits stay live across Studio, CLI, reload, render and VMG', {timeout: 180000}, async t => {
  const f = await nativeFixture(t, 'standard-params');
  const session = await f.standardProject('图表', {config: {parameters, width: 320, height: 180, duration: 2}, scene});
  const run = (...args) => f.run(...args, '--project', session.directory);
  const state = sessionApi(session).state;
  const path = join(session.directory, 'mh.json');
  const config = JSON.parse(await readFile(path, 'utf8'));
  const {buildId, generation} = await state();
  const inspect = async key => (await run('inspect', '--view', 'parameters', '--parameter', key)).items[0];
  assert.equal((await inspect('color')).followsDefault, true);
  assert.equal((await run('describe', 'param set', 'count')).available, true);
  const {page, errors} = await openBrowserPage(t, {viewport: {width: 1360, height: 860}, locale: 'zh-CN', url: session.url});
  await page.locator('main[data-preview-current="true"]').waitFor();
  await page.locator('[data-telemetry-id="dock.parameters"]').click();
  await page.getByTestId('field-title').waitFor();
  if (process.env.MH_TEST_ARTIFACTS) await page.screenshot({path: join(process.env.MH_TEST_ARTIFACTS, 'standard-parameters.png')});
  const title = page.getByTestId('field-title').locator('input,textarea').first();
  await title.fill('年度销量');
  await title.press('Enter');
  await f.until(async () => (await state()).document.values.title === '年度销量', 'title commit');
  await run('history', 'undo');
  assert.equal((await inspect('title')).savedValue, '2026');
  await run('history', 'redo');
  assert.equal((await inspect('title')).savedValue, '年度销量');
  const preview = async file => {
    const output = join(f.root, file + '.png');
    await run('preview', '--time', '0.5', '--output', output);
    return readPngPixel(output);
  };
  assert.deepEqual(await preview('initial'), [255, 0, 0, 255]);
  await run('param', 'set', 'color', '--value', '"#0000ff"');
  await run('table', 'import', '--json', JSON.stringify({parameter: 'data', rows: [{year: 2026, amount: 79}]}));
  await assert.rejects(run('param', 'set', 'count', '--value', '150'));
  await run('history', 'undo');
  assert.equal((await inspect('title')).followsDefault, true);
  assert.equal((await inspect('color')).savedValue, '#0000ff');
  assert.equal((await inspect('data')).followsDefault, false);
  await run('history', 'redo');
  await f.until(async () => page.frames().some(frame => frame.url() === 'about:srcdoc') && (await Promise.all(page.frames().map(frame => frame.evaluate(() => {
    const root = document.getElementById('root');
    return root?.dataset.amount === '79' && root?.style.background === 'rgb(0, 0, 255)' && root?.dataset.title === '年度销量';
  }).catch(() => false)))).some(Boolean), 'live scene uses current chart data');
  assert.deepEqual(await preview('changed'), [0, 0, 255, 255]);
  assert.equal((await state()).generation, generation);
  assert.equal((await state()).buildId, buildId);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), config);
  config.parameters.color.default = '#00ff00';
  config.parameters.count.default = 42;
  await writeFile(path, JSON.stringify(config));
  assert.deepEqual(await preview('pinned'), [0, 0, 255, 255]);
  assert.equal((await inspect('count')).savedValue, 42);
  assert.equal((await inspect('color')).followsDefault, false);
  const vmg = join(f.root, 'chart.vmg'), reopened = join(f.root, 'reopened');
  await run('pack', vmg);
  await f.run('unpack', vmg, reopened);
  const png = join(f.root, 'final.png');
  const clip = join(f.root, 'chart.mp4');
  await f.run('render', clip, '--project', reopened, '--json', '{"start":0.5,"duration":0.4}');
  const sample = join(f.root, 'video.png');
  await f.run('preview', '--file', clip, '--time', '0.1', '--output', sample, '--project', reopened);
  const [red, green, blue] = await readPngPixel(sample);
  assert(blue > 240 && green < 12 && red < 12);
  await f.run('render', png, '--project', reopened, '--json', '{"start":0.5}');
  assert.deepEqual(await readPngPixel(png), [0, 0, 255, 255]);
  const saved = JSON.parse(await readFile(join(reopened, 'document.json'), 'utf8'));
  assert.deepEqual(saved.values.data, [{year: 2026, amount: 79}]);
  assert.equal(saved.values.title, '年度销量');
  const {checkpoint} = await run('checkpoint', 'create', 'Blue chart');
  await run('param', 'reset', '--json', '{"parameters":[{"parameter":"color"}]}');
  assert.equal((await inspect('color')).followsDefault, true);
  assert.deepEqual(await preview('reset'), [0, 255, 0, 255]);
  await run('checkpoint', 'restore', checkpoint.id);
  assert.equal((await inspect('color')).followsDefault, false);
  assert.deepEqual(await preview('restored'), [0, 0, 255, 255]);
  assert.deepEqual(errors, []);
});

const poster = color => `import {defineComponent,defineComposition,field} from '@motionharness/sdk';
const Root=defineComponent({id:'poster',parameters:{color:field.color({label:'Color',default:'${color}'})},
component({color}){return <div style={{width:320,height:180,background:color}}/>;}});
export default defineComposition({id:'poster',component:Root,width:320,height:180,duration:2,fps:30});`;

test('Pro preserves pinned values through source changes, package reopening and legacy imports', {timeout: 180000}, async t => {
  const f = await nativeFixture(t, 'param-pro');
  const directory = join(f.root, 'poster');
  const sdk = process.env.MH_NATIVE_TEST_SDK || fileURLToPath(new URL('../../sdk', import.meta.url));
  await f.run('new', directory, '--type', 'pro', '--sdk', `file:${sdk}`);
  const path = join(directory, 'mh.json');
  const config = JSON.parse(await readFile(path, 'utf8'));
  await writeFile(join(directory, 'src/project.tsx'), poster('#ff0000'));
  await writeFile(path, JSON.stringify({...config, entry: 'src/project.tsx'}));
  const run = (...args) => f.run(...args, '--project', directory);
  const root = (await run('inspect', '--view', 'full')).document.rootInstanceId;
  const color = async () => (await run('inspect', '--view', 'parameters', '--instance', root, '--parameter', 'color')).items[0];
  const update = async (directory, name, value, expected) => {
    await writeFile(join(directory, 'src/project.tsx'), poster(value));
    const output = join(f.root, `${name}.png`);
    await f.run('preview', '--project', directory, '--time', '0.3', '--output', output);
    assert.deepEqual(await readPngPixel(output), expected);
  };
  const green = [0,255,0,255], blue = [0,0,255,255];
  await update(directory, 'follows', '#00ff00', green);
  assert.equal((await color()).followsDefault, true);
  await run('param', 'set', root, 'color', '--value', '"#00ff00"');
  assert.equal((await color()).followsDefault, false);
  await update(directory, 'pinned', '#0000ff', green);
  const pack = join(f.root, 'poster.vmg'), restored = join(f.root, 'restored');
  await run('pack', pack);
  await f.run('unpack', pack, restored);
  const output = join(f.root, 'reopened.png');
  await f.run('render', output, '--project', restored);
  assert.deepEqual(await readPngPixel(output), green);
  await run('param', 'reset', '--json', JSON.stringify({parameters:[{instanceId:root,parameter:'color'}]}));
  assert.equal((await color()).savedValue, '#0000ff');
  assert.equal((await color()).followsDefault, true);
  await update(directory, 'follows-again', '#00ff00', green);
  const untouched = join(f.root, 'untouched');
  const fresh = join(f.root, 'new-default.vmg');
  await run('pack', fresh);
  await f.run('unpack', fresh, untouched);
  await update(untouched, 'offline-change', '#0000ff', blue);
  const legacy = join(f.root, 'legacy');
  await f.run('unpack', pack, legacy);
  const file = join(legacy, 'document.json');
  const document = JSON.parse(await readFile(file, 'utf8'));
  delete document.instances[root].followDefaults;
  document.instances[root].values.color = '#0000ff';
  await writeFile(file, JSON.stringify(document));
  await update(legacy, 'old', '#ff0000', blue);
  await update(legacy, 'old-edited', '#00ff00', blue);
});

test('chart handoff preserves Standard edits and independent Pro defaults', {timeout: 120000}, async t => {
  const f = await nativeFixture(t, 'chart-handoff');
  const config = {width: 320, height: 180, duration: 2, fps: 30, parameters: {color: parameters.color, data: parameters.data}};
  const standard = await f.standardProject('standard', {config, scene: `export default ({root}) => {
    root.style.background = '#141414';
    const bar = document.createElement('div');
    root.append(bar);
    return {prepareFrame(time, {color, data}) {
      bar.style.cssText = 'height: 60px; background:' + color + ';width:' + Math.round((data[0]?.amount ?? 0) * time * 3) + 'px';
    }, dispose() {bar.remove();}};
  }`});
  const source = (...args) => f.run(...args, '--project', standard.directory);
  await source('param', 'set', 'color', '--value', '"#0000ff"');
  await source('table', 'import', '--json', JSON.stringify({parameter:'data', rows:[{year:2026,amount:75}]}));
  const saved = (await source('inspect', '--view', 'parameters')).items;
  const pro = await f.project('pro', `import {defineComponent,defineComposition,field,useTime} from '@motionharness/sdk';
    const Chart=defineComponent({id:'chart', parameters:{
      color:field.color({label:'Color',default:'${config.parameters.color.default}'}),
      data:field.table({label:'Data',identity:'year',columns:{year:field.number({label:'Year',default:2026}),amount:field.number({label:'Amount',default:0,min:0})},initialRows:${JSON.stringify(config.parameters.data.default)}})
    }, component({color,data}) {
      const time=useTime();
      return <div style={{width:320,height:180,background:'#141414'}}><div style={{height:60,background:color,width:Math.round((data[0]?.values.amount ?? 0)*time*3)}}/></div>;
    }});
    export default defineComposition({id:'chart',component:Chart,width:320,height:180,duration:2,fps:30});`);
  const target = (...args) => f.run(...args, '--project', pro.directory);
  const root = (await target('inspect', '--view', 'full')).document.rootInstanceId;
  for (const {parameter, savedValue, followsDefault, contract} of saved) {
    if (followsDefault) continue;
    if (contract.kind === 'table') await target('table', 'import', '--json', JSON.stringify({instanceId:root, parameter, rows:savedValue}));
    else await target('param', 'set', root, parameter, '--value', JSON.stringify(savedValue));
  }
  const render = async (run, time, name) => {
    const file = join(f.root, name + '.png');
    await run('render', file, '--json', JSON.stringify({start:time}));
    return readPng(file);
  };
  for (const time of [0.4, 1]) {
    const a = await render(source, time, `source-${time}`), b = await render(target, time, `target-${time}`);
    assert.deepEqual(a.pixel(40,30), [0,0,255,255]);
    assert(a.data.equals(b.data), `Chart pixels at ${time}`);
  }
  await source('marker', 'edit', '--json', JSON.stringify({operation:'upsert', markers:[{id:'bars',label:'Chart',start:1,intent:{kind:'pro-edit',controls:['content']},onResolve:'delete',origin:'user'}]}));
  const {requestVersion} = (await sessionApi(standard).state()).document.timeMarkers.bars;
  await source('marker', 'complete', '--json', JSON.stringify({completions:[{id:'bars',requestVersion}],handoff:{project:pro.directory,instanceIds:[root],time:1}}));
  assert((await sessionApi(standard).state()).proHandoff);
  await target('param', 'reset', '--json', JSON.stringify({parameters:['color','data'].map(parameter=>({instanceId:root,parameter}))}));
  const reset = await render(target, 1, 'reset');
  assert.deepEqual(reset.pixel(40,30), [255,0,0,255]);
  assert.deepEqual(reset.pixel(90,30), [20,20,20,255]);
  assert.deepEqual((await source('inspect','--view','parameters')).items, saved);
});
