import assert from 'node:assert/strict';
import {test} from 'node:test';
import {connect} from 'node:net';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {nativeFixture} from './native-harness.mjs';

test('daemon shutdown cancels stalled management/export bodies and incomplete headers', {timeout:30000},async t=>{
  const f=await nativeFixture(t,'shutdown');const project=await f.project('project');
  const descriptor=JSON.parse(await readFile(join(f.env.MH_DAEMON_DIR,'daemon.json')));
  const address=new URL(descriptor.url),session=new URL(project.url);
  const sockets=[];t.after(()=>sockets.forEach(socket=>socket.destroy()));
  async function stalled(path,body,management=false){
    const socket=connect({host:address.hostname,port:Number(address.port)});sockets.push(socket);socket.on('error',()=>{});socket.resume();await once(socket,'connect');
    socket.write(`${body?'POST':'GET'} ${path} HTTP/1.1\r\nHost: ${address.host}\r\n${management?'Authorization: Bearer '+descriptor.token+'\r\n':''}${body?'Content-Length: 10000\r\nContent-Type: application/json\r\n\r\n{':''}`);
    return socket;
  }
  await stalled('/daemon/sessions/open',true,true);
  await stalled(session.pathname+'/api/exports/plan',true);
  await stalled(session.pathname+'/api/exports/unknown/finish',true);
  await stalled('/',false);
  // Ensure complete headers/body prefixes have reached request handlers.
  await f.run('daemon','status');await new Promise(resolve=>setTimeout(resolve,100));
  const started=Date.now();await f.run('daemon','stop');
  assert(Date.now()-started<12000,'stalled clients delayed cleanup');
  await f.until(()=>sockets.every(socket=>socket.destroyed),'connections closed',3000);
  assert.equal((await f.run('daemon','status')).running,false);
  const reopened=await f.run("open", project.directory);assert.notEqual(reopened.pid,descriptor.pid);
});
