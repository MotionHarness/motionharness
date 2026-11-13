import type { ParameterSchema, TableCell, TableRow } from "@motionharness/sdk";
import { parseDelimitedTable } from "@motionharness/core/composition-commands";

/** Produce a full candidate; the host still validates and commits it atomically. */
export function pasteTableCells(rows:readonly TableRow[],parameter:ParameterSchema,startRow:number,startColumn:number,text:string):Record<string,TableCell>[] {
  const columns=Object.keys(parameter.columns??{}),matrix=parseDelimitedTable(text,"\t");
  if(!Number.isSafeInteger(startRow)||!Number.isSafeInteger(startColumn)||startRow<0||startRow>=rows.length||startColumn<0||startColumn>=columns.length)throw new Error("粘贴起点已失效，请重新选择单元格。");
  if(!matrix.length)return rows.map(row=>({...row.values}));
  const width=matrix[0].length;
  if(matrix.some(row=>row.length!==width))throw new Error("粘贴数据每行的列数必须一致。");
  if(startRow+matrix.length>rows.length||startColumn+width>columns.length)throw new Error("粘贴区域超出表格范围；新增行请使用下方完整表格导入。");
  const candidate=rows.map(row=>({...row.values}));
  matrix.forEach((cells,y)=>cells.forEach((raw,x)=>{
    const name=columns[startColumn+x],field=parameter.columns![name];let value:TableCell=raw;
    if(field.kind==="number"){
      if(!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw.trim())||!Number.isFinite(Number(raw)))throw new Error(`第${startRow+y+1}行“${field.label}”需要有效数字。`);
      value=Number(raw);
    } else if(field.kind==="boolean"){
      if(!['true','false'].includes(raw.trim().toLowerCase()))throw new Error(`第${startRow+y+1}行“${field.label}”需要 true 或 false。`);
      value=raw.trim().toLowerCase()==="true";
    }
    candidate[startRow+y][name]=value;
  }));
  return candidate;
}
