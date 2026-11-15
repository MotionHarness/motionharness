import {AiMarkerTarget} from '../timeline/AiMarkerTarget.js';
import { parameterPresentation } from "../../lib/parameter-labels.js";
import { ArrowUp, ArrowDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ParameterSchema, TableCell, TableRow } from "@motionharness/sdk";
import { Button } from "@motionharness/ui/button";
import { Input } from "@motionharness/ui/input";
import { Textarea } from "@motionharness/ui/textarea";
import { ParameterField } from "./ParameterField.js";
import { pasteTableCells } from "../../studio/table-paste.js";
import { useStudioI18n } from "../../lib/i18n.js";
export function serializeTable(rows:TableRow[],columns:string[],delimiter=",") {
  const cell=(value:unknown)=>{const text=String(value??"");return /["\r\n,\t]/.test(text)?`"${text.replaceAll('"','""')}"`:text;};
  return [columns,...rows.map(row=>columns.map(name=>row.values[name]))].map(row=>row.map(cell).join(delimiter)).join("\n");
}
export function TableEditor({parameter:sourceParameter,rows,contextKey,locked,commit,target}:{parameter:ParameterSchema;rows:TableRow[];contextKey:string;locked:boolean;target?:{instanceId:string;parameter:string};commit(change:{rows?:Record<string,TableCell>[];text?:string;delimiter?:","|"\t"}):Promise<void>}) {
  const {text:tr,locale}=useStudioI18n();
  const parameter=parameterPresentation(sourceParameter,locale);
  const [text,setText]=useState(""),[format,setFormat]=useState<","|"\t">("\t"),[error,setError]=useState(""),[busy,setBusy]=useState(false),[notice,setNotice]=useState("");
  const columns=Object.keys(parameter.columns??{});
  const grid=useRef<HTMLDivElement>(null);
  const writing=useRef(false);
  const [newRow,setNewRow]=useState<Record<string,string>|null>(null);
  useEffect(()=>{setText("");setError("");setNewRow(null);},[contextKey]);
  const write=async(change:Parameters<typeof commit>[0])=>{
    if(locked||writing.current)return;
    writing.current=true;setBusy(true);setError("");setNotice("");
    try{await commit(change);setText("");}catch(cause){setError(cause instanceof Error?cause.message:String(cause));throw cause;}finally{writing.current=false;setBusy(false);}
  };
  const moveRow = (index:number, delta:-1|1) => {
    if(locked||writing.current||index+delta<0||index+delta>=rows.length)return;
    const active=document.activeElement;
    const cell=active instanceof HTMLElement?active.closest<HTMLElement>('[data-table-cell]'):null;
    if(cell&&grid.current?.contains(cell)&&(active instanceof HTMLTextAreaElement||(active instanceof HTMLInputElement&&active.type!=="checkbox"))){
      const saved=rows[Number(cell.dataset.row)]?.values[columns[Number(cell.dataset.column)]];
      if(String(saved)!==active.value){setNotice("请先按 Enter 确认或 Escape 取消，再调整行顺序。");return;}
    }
    const reordered=[...rows];
    [reordered[index],reordered[index+delta]]=[reordered[index+delta],reordered[index]];
    void write({rows:reordered.map(row=>row.values)}).catch(()=>{});
  };
  return <AiMarkerTarget target={target?{kind:'parameter',...target}:undefined}><section className="studio-table-editor" aria-label={tr("{0}数据表",[parameter.label])}>
    <header><strong>{parameter.label}</strong><span>{tr("{0} 行",[rows.length])}</span></header>
    <Button data-telemetry-id="components.parameters.table-editor.button.001" variant="outline" size="sm" disabled={locked||busy||newRow!==null||rows.length>=(parameter.maxItems??Infinity)} onClick={()=>{
      setError("");setNewRow(Object.fromEntries(columns.map(name=>[name,name===parameter.identity?"":String(parameter.columns![name].default??"")])));
    }}>{tr("新增行")}</Button>
    {newRow&&<form className="studio-table-new-row" aria-label={tr("新增数据行")} onSubmit={event=>{
      event.preventDefault();if(locked||busy)return;
      try{
        const encoded=serializeTable([{id:"draft",values:newRow}],columns,"\t").split("\n").slice(1).join("\n");
        const [values]=pasteTableCells([{id:"draft",values:newRow}],parameter,0,0,encoded);
        if(rows.some(row=>row.values[parameter.identity!]===values[parameter.identity!]))throw new Error("行标识已存在，请填写新的标识。");
        void write({rows:[...rows.map(row=>row.values),values]}).then(()=>setNewRow(null)).catch(()=>{});
      }catch(cause){setError(cause instanceof Error?cause.message:String(cause));}
    }}>
      {columns.map(name=><label key={name}><span>{parameter.columns![name].label}{name===parameter.identity?tr("（标识）"):""}</span><Input data-telemetry-id="table.row.value" aria-label={tr("新行 {0}",[parameter.columns![name].label])} value={newRow[name]} disabled={locked||busy}
        onChange={event=>setNewRow({...newRow,[name]:event.target.value})}/></label>)}
      <div className="studio-table-actions"><Button data-telemetry-id="components.parameters.table-editor.button.002" type="submit" disabled={locked||busy}>{tr("添加此行")}</Button><Button data-telemetry-id="components.parameters.table-editor.button.003" type="button" variant="ghost" disabled={busy} onClick={()=>setNewRow(null)}>{tr("取消新增")}</Button></div>
    </form>}
    <p className="studio-field-description">{tr("Alt＋方向键切换单元格；Enter 确认，Escape 取消输入。")}</p>
    <div ref={grid} className="studio-table-scroll" onKeyDownCapture={event=>{
      if(event.nativeEvent.isComposing||!event.altKey||event.ctrlKey||event.metaKey||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;
      const cell=(event.target as HTMLElement).closest<HTMLElement>('[data-table-cell]');if(!cell)return;
      event.preventDefault();event.stopPropagation();if(locked||busy)return;
      // Do not blur a changed input: that would submit as a side effect of navigation.
      if(event.target instanceof HTMLTextAreaElement||(event.target instanceof HTMLInputElement&&event.target.type!=='checkbox')){
        const current=rows[Number(cell.dataset.row)]?.values[columns[Number(cell.dataset.column)]];
        if(String(current)!==event.target.value){setNotice("请先按 Enter 确认或 Escape 取消，再切换单元格。");return;}
      }
      const row=Number(cell.dataset.row)+(event.key==='ArrowDown'?1:event.key==='ArrowUp'?-1:0),column=Number(cell.dataset.column)+(event.key==='ArrowRight'?1:event.key==='ArrowLeft'?-1:0);
      const next=grid.current?.querySelector<HTMLElement>(`[data-row="${row}"][data-column="${column}"]`);
      next?.querySelector<HTMLElement>('input:not([type=hidden]),textarea,button[role=checkbox],button[role=combobox]')?.focus();
    }}><table><thead><tr><th scope="col">{tr("行")}</th>{columns.map(name=><th scope="col" key={name}>{parameter.columns![name].label}</th>)}<th scope="col">{tr("操作")}</th></tr></thead>
      <tbody>{rows.map((row,index)=><tr key={row.id}><th scope="row">{index+1}</th>{columns.map((name,columnIndex)=><td key={name} data-table-cell="" data-row={index} data-column={columnIndex} onPaste={event=>{
        const text=event.clipboardData.getData("text/plain");
        if(!/[\t\r\n]/.test(text))return;
        event.preventDefault();event.stopPropagation();
        if(locked||busy)return;
        try{void write({rows:pasteTableCells(rows,parameter,index,columnIndex,text)}).catch(()=>{});}catch(cause){setError(cause instanceof Error?cause.message:String(cause));}
      }}><ParameterField
        markerTarget={target?{kind:'parameter',...target,rowId:row.id,column:name}:undefined}
        parameter={{...parameter.columns![name],labelTranslations:undefined,label:`${index+1} · ${parameter.columns![name].label}`}} value={row.values[name]} contextKey={`${contextKey}:${row.id}:${name}`} testId={`cell-${row.id}-${name}`} disabled={locked||busy}
        onCommit={value=>write({rows:rows.map(item=>({...item.values,...(item.id===row.id?{[name]:value as TableCell}:{})}))})}/></td>)}
        <td><div className="studio-table-row-actions">
          <Button data-telemetry-id="components.parameters.table-editor.button.004" type="button" variant="ghost" size="icon-xs" disabled={locked||busy||index===0} aria-label={tr("上移第 {0} 项",[index+1])} onPointerDown={event=>event.preventDefault()} onClick={()=>moveRow(index,-1)}><ArrowUp size={12}/></Button>
          <Button data-telemetry-id="components.parameters.table-editor.button.005" type="button" variant="ghost" size="icon-xs" disabled={locked||busy||index===rows.length-1} aria-label={tr("下移第 {0} 项",[index+1])} onPointerDown={event=>event.preventDefault()} onClick={()=>moveRow(index,1)}><ArrowDown size={12}/></Button>
          <Button data-telemetry-id="components.parameters.table-editor.button.006" variant="ghost" size="xs" disabled={locked||busy||rows.length<=(parameter.minItems??0)} aria-label={tr("删除第{0}行",[index+1])} onClick={()=>void write({rows:rows.filter(item=>item.id!==row.id).map(item=>item.values)}).catch(()=>{})}>{tr("删除")}</Button></div></td></tr>)}</tbody></table></div>
    <div className="studio-table-actions"><Button data-telemetry-id="components.parameters.table-editor.button.007" variant="outline" size="sm" disabled={locked||busy} onClick={()=>{void navigator.clipboard.writeText(serializeTable(rows,columns,"\t")).then(()=>setNotice("已复制表格"),()=>setError("无法复制，请使用下方导出文本"));}}>{tr("复制表格")}</Button>
      <Button data-telemetry-id="components.parameters.table-editor.button.008" variant="outline" size="sm" onClick={()=>{setText(serializeTable(rows,columns,format));setError("");}}>{tr("导出为文本")}</Button>
      <Button data-telemetry-id="components.parameters.table-editor.button.009" variant="outline" size="sm" aria-pressed={format==="\t"} onClick={()=>setFormat("\t")}>TSV</Button><Button data-telemetry-id="components.parameters.table-editor.button.010" variant="outline" size="sm" aria-pressed={format===","} onClick={()=>setFormat(",")}>CSV</Button></div>
    <p className="studio-field-description">{tr("粘贴含列名的数据，按“{0}”匹配已有行。导入将替换表格内容。",[parameter.columns?.[parameter.identity??""]?.label??parameter.identity??""])}</p>
    <Textarea data-telemetry-id="table.import.data" aria-label={tr("{0}导入文本",[parameter.label])} value={text} disabled={locked||busy} onChange={event=>setText(event.target.value)} placeholder={columns.join(format)} />
    <Button data-telemetry-id="components.parameters.table-editor.button.011" disabled={locked||busy||!text.trim()} onClick={()=>void write({text,delimiter:format}).catch(()=>{})}>{tr(busy?"正在保存…":"应用表格")}</Button>
    {error&&<p role="alert" className="studio-field-error">{tr(error)}</p>}{notice&&<p role="status">{tr(notice)}</p>}
  </section></AiMarkerTarget>;
}
