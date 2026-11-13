import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createConnection} from 'node:net';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {nativeFixture} from './native-harness.mjs';

// Separate the headers and body to expose successful handlers that drop an
// unread request body. Closing such a connection can reset it on Windows.
async function delayedPost(address, headers={}) {
  const url=new URL(address),socket=createConnection({host:url.hostname,port:Number(url.port)});
  let sent=false,early=false,response='';
  const reply=new Promise((resolve,reject)=>{
    socket.on('data',bytes=>{early ||= !sent;response+=bytes;});
    socket.once('end',resolve);socket.once('error',reject);
    socket.setTimeout(10000,()=>socket.destroy(new Error('Delayed HTTP body timed out')));
  });
  reply.catch(()=>{});
  try {
    await new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('error',reject);});
    socket.write([`POST ${url.pathname} HTTP/1.1`,`Host: ${url.host}`,'Content-Type: application/json','Content-Length: 2','Connection: close',...Object.entries(headers).map(([key,value])=>`${key}: ${value}`),'',''].join('\r\n'));
    await new Promise(resolve=>setTimeout(resolve,250));
    sent=true;if(!socket.destroyed)socket.write('{}');
    await reply;
    assert.equal(early,false,'successful control requests must consume their body before responding');
    assert.match(response,/^HTTP\/1\.1 200 /);
    return response;
  } finally {socket.destroy();}
}

test('export preparation consumes a delayed control body before responding', {timeout:60000},async t=>{
  const f=await nativeFixture(t,'prepare-http-body'),directory=join(f.root,'source');
  await f.run('new',directory);const project=await f.run('open',directory);
  const address=project.url+project.api+'/exports/prepare';
  assert.equal((await fetch(address,{method:'POST',body:'{}'})).status,200);
  await delayedPost(address);
  assert.equal(await f.run('render','status','--project',directory),null,'preparation must not create an export job');
});

test('daemon stop consumes a delayed control body before acknowledging shutdown', {timeout:30000},async t=>{
  const f=await nativeFixture(t,'stop-http-body');await f.run('daemon','start');
  const descriptor=JSON.parse(await readFile(join(f.env.MH_DAEMON_DIR,'daemon.json'),'utf8'));
  assert.match(await delayedPost(descriptor.url+'/daemon/stop',{Authorization:`Bearer ${descriptor.token}`}),/"stopping":true/);
});
