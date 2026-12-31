import assert from 'node:assert/strict';
import { test } from 'node:test';
import { access, mkdir, readFile, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { nativeFixture, openBrowserPage, sessionApi } from './native-harness.mjs';

async function storage(t) {
  const f = await nativeFixture(t,'storage');
  Object.assign(f.env, { MH_CACHE_DIR:join(f.root,'custom cache'), MH_SOFTWARE_UPDATE_DIR:join(f.root,'updates'), MH_NO_UPDATE_NOTIFIER:'1' });
  return f;
}

test('cache commands protect projects, links, recent resources and the staged update', async t => {
  const f = await storage(t);
  const {cacheDirectory:base, updateDirectory:updates} = await f.run('cache','status');
  const keep = join(base,'my project');
  await mkdir(keep);
  await writeFile(join(keep,'mh.json'),'{}');
  const runtime = async (id,time) => {
    const path = join(base,'runtime',id.repeat(64));
    await mkdir(path,{recursive:true});
    await writeFile(join(path,'release-manifest.json'),JSON.stringify({format:'mh-cli-resources',cliVersion:'0.1.0',files:[]}));
    await utimes(path,time,time);
    return path;
  };
  const older = await runtime('a',100), latest = await runtime('b',200);
  const nested = await runtime('d',50);
  await writeFile(join(nested,'mh.json'),'{}');
  const modified = await runtime('e',30);
  await writeFile(join(modified,'export.mov'),'personal');
  await utimes(modified,30,30);
  const link = join(base,'runtime','c'.repeat(64));
  await symlink(keep,link,process.platform==='win32'?'junction':'dir');
  const stage = join(updates,'stage-836b1b76-5b23-4ec2-bbed-3b87eed884d0');
  await mkdir(stage);
  await writeFile(join(stage,'download'),'pending');
  await writeFile(join(updates,'prepared.json'),JSON.stringify({entry:join(stage,'entry'),version:'9.0.0'}));
  const usage = await f.run('cache','status');
  assert.ok(usage.reclaimableBytes > 0);
  await access(older);
  const result = await f.run('cache','clean');
  assert.equal(result.removedBytes,usage.reclaimableBytes);
  assert.equal((await f.run('cache','clean')).removedBytes,0);
  await assert.rejects(access(older));
  await access(latest);
  await access(stage);
  await assert.rejects(f.run('cache','clean','--all'), /--yes/);
  await f.run('cache','clean','--all','--yes');
  await assert.rejects(access(latest));
  await assert.rejects(access(stage));
  assert.equal(await readFile(join(link,'mh.json'),'utf8'),'{}');
  await access(join(nested,'mh.json'));
  assert.equal(await readFile(join(modified,'export.mov'),'utf8'),'personal');
});

test('Studio and CLI share storage totals and refuse full cleanup during editing', {timeout:120000}, async t => {
  const f = await storage(t);
  const {cacheDirectory:base} = await f.run('cache','status');
  const tools = join(base,'browser');
  const entry = 'cef-0.0.1-darwin-arm64';
  await mkdir(join(tools,entry),{recursive:true,mode:0o700});
  await writeFile(join(tools,entry,'.mh-asset-receipt.json'), JSON.stringify({version:1,entryName:entry,files:[]}));
  const session = await f.standardProject('storage-test');
  await f.until(async () => access(join(tools,entry)).then(() => false, () => true),'startup removed old CEF');
  const api = sessionApi(session);
  const cli = await f.run('cache','status');
  await mkdir(join(cli.updateDirectory,'npm-cache'),{recursive:true});
  await writeFile(join(cli.updateDirectory,'npm-cache','index'),'unused');
  assert.equal((await api.get('/storage/status')).totalBytes,(await f.run('cache','status')).totalBytes);
  await assert.rejects(f.run('cache','clean','--all','--yes'), /active|session/i);
  for (const project of [session,await f.project('pro-storage')]) {
    const {page,errors} = await openBrowserPage(t,{url:project.url,locale:'zh-CN',timeout:15000});
    await page.locator('[data-telemetry-id="topbar.project-menu"]').click();
    await page.locator('[data-telemetry-id="project.group.settings"]').press('ArrowRight');
    await page.locator('[data-telemetry-id="topbar.storage"]').click();
    const button = page.getByRole('button',{name:'清理无用缓存'});
    await button.waitFor();
    if (project === session) {
      await button.click();
      await page.getByText('已清理 6 B').waitFor();
    }
    assert.equal(await button.isDisabled(),true);
    assert.deepEqual(errors,[]);
    await page.close();
  }
  await access(join(session.directory,'mh.json'));
  await f.run('preview','--project',session.directory,'--time','0','--output',join(f.root,'after-clean.png'));
  await access(join(f.root,'after-clean.png'));
  const output = join(f.root,'after-clean.zip');
  await f.run('render',output,'--json',JSON.stringify({duration:0.1,fps:10}),'--project',session.directory);
  assert.equal((await readFile(output)).subarray(0,2).toString(),'PK');
});
