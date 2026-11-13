// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useState } from "react";
import { setLocale } from "@motionharness/core/i18n";
import { defineComponent, defineComposition, discoverComposition, field, type TableRow } from "@motionharness/sdk";
import { createCompositionDocument } from "@motionharness/core/composition";
import { applyCompositionBatch } from "@motionharness/core/composition-commands";
import { TableEditor, serializeTable } from "../src/components/parameters/TableEditor.js";
import { StudioThemeProvider } from "../src/lib/theme.js";
afterEach(()=>{cleanup();setLocale("zh-CN");});
it("imports quoted data by stable identity and leaves the entire table unchanged on an invalid later row",async()=>{
 const Root=defineComponent({id:"root",parameters:{data:field.table({label:"数据",identity:"key",columns:{key:field.text({label:"标识",default:""}),value:field.number({label:"值",default:0,min:0})},initialRows:[{key:"a",value:1},{key:"b",value:2}]})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:"table",component:Root,width:100,height:100,fps:30,duration:2}));
 let saved=createCompositionDocument(schema);const id=saved.rootInstanceId,initial=saved.instances[id].values.data as TableRow[];
 function Harness(){const [document,setDocument]=useState(saved);return <TableEditor parameter={schema.components.root.parameters.data} rows={document.instances[id].values.data as TableRow[]} contextKey={String(document.revision)} locked={false} commit={async change=>{saved=applyCompositionBatch(document,schema,{expectedRevision:document.revision,operations:[{type:"table",instanceId:id,parameter:"data",...change}]});setDocument(saved);}}/>;}
 render(<Harness/>,{wrapper:StudioThemeProvider});
 fireEvent.change(screen.getByLabelText("数据导入文本"),{target:{value:'key\tvalue\nb\t4\n"new\nrow"\t8'}});
 fireEvent.click(screen.getByRole("button",{name:"应用表格"}));await waitFor(()=>expect(saved.revision).toBe(1));
 const result=saved.instances[id].values.data as TableRow[];expect(result[0].id).toBe(initial[1].id);expect(result[1].values.key).toBe("new\nrow");expect(result[1].id).not.toBe(initial[0].id);
 const snapshot=structuredClone(saved);
 fireEvent.change(screen.getByLabelText("数据导入文本"),{target:{value:'key\tvalue\nb\t99\nc\t-1'}});fireEvent.click(screen.getByRole("button",{name:"应用表格"}));
 await waitFor(()=>expect(screen.getByRole("alert").textContent).toContain("row 2"));expect(saved).toEqual(snapshot);
 expect((screen.getByLabelText("数据导入文本") as HTMLTextAreaElement).value).toContain("-1");
});
it("quotes separators and multiline values without interpreting formulas",()=>{
 expect(serializeTable([{id:"one",values:{name:'=SUM(A1)\n"x"',value:2}}],["name","value"],"\t")).toBe('name\tvalue\n"=SUM(A1)\n""x"""\t2');
});

it("keeps new rows local, rejects duplicate identity, and cancels without committing",async()=>{
 const parameter={kind:"table" as const,label:"Data",identity:"key",columns:{key:{kind:"text" as const,label:"Key",default:""},value:{kind:"number" as const,label:"Value",default:0}}};
 const commit=vi.fn(async()=>{});render(<TableEditor parameter={parameter} rows={[{id:"existing",values:{key:"a",value:1}}]} contextKey="1" locked={false} commit={commit}/>,{wrapper:StudioThemeProvider});
 fireEvent.click(screen.getByRole("button",{name:"新增行"}));fireEvent.change(screen.getByLabelText("新行 Key"),{target:{value:"a"}});fireEvent.click(screen.getByRole("button",{name:"添加此行"}));
 expect(screen.getByRole("alert").textContent).toContain("已存在");expect(commit).not.toHaveBeenCalled();
 fireEvent.change(screen.getByLabelText("新行 Key"),{target:{value:"b"}});fireEvent.change(screen.getByLabelText("新行 Value"),{target:{value:"12"}});fireEvent.click(screen.getByRole("button",{name:"添加此行"}));
 await waitFor(()=>expect(commit).toHaveBeenCalledWith({rows:[{key:"a",value:1},{key:"b",value:12}]}));
 await waitFor(()=>expect(screen.queryByRole("form",{name:"新增数据行"})).toBeNull());
 fireEvent.click(screen.getByRole("button",{name:"新增行"}));fireEvent.click(screen.getByRole("button",{name:"取消新增"}));expect(commit).toHaveBeenCalledOnce();
});

it("navigates cells without committing or changing numeric values and keeps unfinished input focused",()=>{
 const parameter={kind:"table" as const,label:"Data",identity:"key",columns:{key:{kind:"text" as const,label:"Key",default:""},value:{kind:"number" as const,label:"Value",default:0}}};
 const commit=vi.fn(async()=>{});render(<TableEditor parameter={parameter} rows={[{id:"a",values:{key:"a",value:1}},{id:"b",values:{key:"b",value:2}}]} contextKey="1" locked={false} commit={commit}/>,{wrapper:StudioThemeProvider});
 const first=screen.getByRole("spinbutton",{name:"1 · Value"}),second=screen.getByRole("spinbutton",{name:"2 · Value"});
 act(()=>first.focus());fireEvent.keyDown(first,{key:"ArrowDown",altKey:true});expect(document.activeElement).toBe(second);expect(commit).not.toHaveBeenCalled();
 fireEvent.change(second,{target:{value:"8"}});fireEvent.keyDown(second,{key:"ArrowUp",altKey:true});expect(document.activeElement).toBe(second);expect(commit).not.toHaveBeenCalled();expect(screen.getByRole("status").textContent).toContain("先按 Enter");
});
it("reorders rows through the engine while preserving every row identity and value",async()=>{
 const Root=defineComponent({id:"root",parameters:{data:field.table({label:"Data",identity:"key",columns:{key:field.text({label:"Key",default:""}),value:field.number({label:"Value",default:0})},initialRows:[{key:"a",value:1},{key:"b",value:2},{key:"c",value:3}]})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:"order",component:Root,width:100,height:100,fps:30,duration:2}));
 let saved=createCompositionDocument(schema);const id=saved.rootInstanceId,initial=structuredClone(saved.instances[id].values.data as TableRow[]);
 function Harness(){const [document,setDocument]=useState(saved);return <TableEditor parameter={schema.components.root.parameters.data} rows={document.instances[id].values.data as TableRow[]} contextKey={String(document.revision)} locked={false} commit={async change=>{saved=applyCompositionBatch(document,schema,{expectedRevision:document.revision,operations:[{type:"table",instanceId:id,parameter:"data",...change}]});setDocument(saved);}}/>;}
 render(<Harness/>,{wrapper:StudioThemeProvider});
 const input=screen.getByRole('spinbutton',{name:'1 · Value'});act(()=>input.focus());fireEvent.change(input,{target:{value:'9'}});
 fireEvent.click(screen.getByRole('button',{name:'下移第 1 项'}));expect(saved.revision).toBe(0);expect(screen.getByRole('status').textContent).toContain('调整行顺序');
 fireEvent.keyDown(input,{key:'Escape'});fireEvent.click(screen.getByRole('button',{name:'下移第 1 项'}));
 await waitFor(()=>expect(saved.revision).toBe(1));expect(saved.instances[id].values.data).toEqual([initial[1],initial[0],initial[2]]);
 fireEvent.click(screen.getByRole('button',{name:'上移第 2 项'}));await waitFor(()=>expect(saved.revision).toBe(2));expect(saved.instances[id].values.data).toEqual(initial);
});

it("keeps multiline cell drafts focused until explicitly cancelled before Alt navigation",()=>{
 const parameter={kind:"table" as const,label:"Data",identity:"key",columns:{key:{kind:"text" as const,label:"Key",default:""},note:{kind:"text" as const,label:"Note",default:""}}};
 const commit=vi.fn(async()=>{});
 render(<TableEditor parameter={parameter} rows={[{id:"a",values:{key:"a",note:"first\nline"}},{id:"b",values:{key:"b",note:"second\nline"}}]} contextKey="1" locked={false} commit={commit}/>,{wrapper:StudioThemeProvider});
 const first=screen.getByRole("textbox",{name:"1 · Note"}),second=screen.getByRole("textbox",{name:"2 · Note"});
 expect(first.tagName).toBe("TEXTAREA");act(()=>first.focus());
 fireEvent.change(first,{target:{value:"unfinished\nchange"}});
 fireEvent.keyDown(first,{key:"ArrowDown",altKey:true});
 expect(document.activeElement).toBe(first);expect(commit).not.toHaveBeenCalled();
 expect(screen.getByRole("status").textContent).toContain("先按 Enter");
 fireEvent.keyDown(first,{key:"Escape"});act(()=>first.focus());
 fireEvent.keyDown(first,{key:"ArrowDown",altKey:true});
 expect(document.activeElement).toBe(second);expect(commit).not.toHaveBeenCalled();
});

it("blocks sorting while a multiline cell has an unfinished draft",async()=>{
 const parameter={kind:"table" as const,label:"Data",identity:"key",columns:{key:{kind:"text" as const,label:"Key"},note:{kind:"text" as const,label:"Note"}}};
 const rows=[{id:"a",values:{key:"a",note:"first\nline"}},{id:"b",values:{key:"b",note:"second\nline"}}];
 const commit=vi.fn(async()=>{});
 render(<TableEditor parameter={parameter} rows={rows} contextKey="1" locked={false} commit={commit}/>,{wrapper:StudioThemeProvider});
 const input=screen.getByRole("textbox",{name:"1 · Note"});act(()=>input.focus());
 fireEvent.change(input,{target:{value:"unfinished\nchange"}});
 fireEvent.click(screen.getByRole("button",{name:"下移第 1 项"}));
 expect(commit).not.toHaveBeenCalled();expect(screen.getByRole("status").textContent).toContain("调整行顺序");
 expect((input as HTMLTextAreaElement).value).toBe("unfinished\nchange");
 fireEvent.keyDown(input,{key:"Escape"});fireEvent.click(screen.getByRole("button",{name:"下移第 1 项"}));
 await waitFor(()=>expect(commit).toHaveBeenCalledWith({rows:[rows[1].values,rows[0].values]}));
});
it("localizes table declarations while keeping row prefixes and authored values unchanged",()=>{
 const parameter={kind:"table" as const,label:"数据",labelTranslations:{en:"Data"},identity:"key",columns:{key:{kind:"text" as const,label:"标识",labelTranslations:{en:"Key"}},note:{kind:"text" as const,label:"备注",labelTranslations:{en:"Note"}}}};
 const rows=[{id:"a",values:{key:"a",note:"中文内容"}},{id:"b",values:{key:"b",note:"第二行"}}];
 const before=structuredClone({parameter,rows});const commit=vi.fn(async()=>{});
 setLocale("en");render(<TableEditor parameter={parameter} rows={rows} contextKey="1" locked={false} commit={commit}/>,{wrapper:StudioThemeProvider});
 expect(screen.getByRole("columnheader",{name:"Note"})).toBeTruthy();
 expect((screen.getByRole("textbox",{name:"1 · Note"}) as HTMLInputElement).value).toBe("中文内容");
 expect((screen.getByRole("textbox",{name:"2 · Note"}) as HTMLInputElement).value).toBe("第二行");
 act(()=>setLocale("zh-CN"));expect(screen.getByRole("textbox",{name:"1 · 备注"})).toBeTruthy();
 expect({parameter,rows}).toEqual(before);expect(commit).not.toHaveBeenCalled();
});
