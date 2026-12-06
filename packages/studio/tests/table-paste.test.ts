import { expect, it } from "vitest";
import { pasteTableCells } from "../src/studio/table-paste.js";
import type { ParameterSchema } from "@motionharness/sdk";
const parameter:ParameterSchema={kind:"table",label:"表格",identity:"key",columns:{key:{kind:"text",label:"标识"},value:{kind:"number",label:"数值"},enabled:{kind:"boolean",label:"显示"}}};
const rows=[{id:"one",values:{key:"a",value:1,enabled:true}},{id:"two",values:{key:"b",value:2,enabled:false}}];
it("replaces a rectangle without touching identities, other columns or original input",()=>{
 expect(pasteTableCells(rows,parameter,0,1,"3\tfalse\r\n4\tTRUE")).toEqual([{key:"a",value:3,enabled:false},{key:"b",value:4,enabled:true}]);
 expect(rows[0].values.value).toBe(1);
 expect(pasteTableCells(rows,parameter,0,0,'"line1\nline2"')[0].key).toBe("line1\nline2");
});
it("rejects malformed, out-of-bounds and invalid typed rectangles before any write",()=>{
 for(const text of ["3\ttrue\n4","3\ttrue\n4\tfalse\n5\ttrue","3\ttrue\nNaN\tfalse","3\ttrue\n4\tmaybe"])expect(()=>pasteTableCells(rows,parameter,0,1,text)).toThrow();
 expect(rows.map(row=>row.values.value)).toEqual([1,2]);
});
