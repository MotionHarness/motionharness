import { expect,it,vi } from "vitest";
import { requestProjectDownload } from "../src/studio/project-download.js";
it("returns the exact downloaded bytes and makes one request",async()=>{
 const bytes=new Uint8Array([80,75,3,4,9,8]),fetcher=vi.fn(async()=>new Response(bytes));
 const blob=await requestProjectDownload('/api/project/download',fetcher as typeof fetch);
 expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);expect(fetcher).toHaveBeenCalledOnce();
});
it("does not convert server errors or empty responses into project downloads",async()=>{
 await expect(requestProjectDownload('/api/project/download',(async()=>new Response(JSON.stringify({error:'Work changed'}),{status:409})) as typeof fetch)).rejects.toThrow('Work changed');
 await expect(requestProjectDownload('/api/project/download',(async()=>new Response('<html>error</html>',{status:500})) as typeof fetch)).rejects.toThrow('工程导出失败');
 await expect(requestProjectDownload('/api/project/download',(async()=>new Response('')) as typeof fetch)).rejects.toThrow('为空');
});
