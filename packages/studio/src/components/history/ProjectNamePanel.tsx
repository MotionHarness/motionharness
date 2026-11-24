import { InspectorSection } from "../common/InspectorSection.js";
import { useRef, useState, type ReactNode } from "react";
import { useStudioI18n } from "../../lib/i18n.js";
import { Input } from "@motionharness/ui/input";
import { Button } from "@motionharness/ui/button";
export function ProjectNamePanel({title,locked,rename,compact=false,status}:{title:string;locked:boolean;rename(title:string):Promise<void>;compact?:boolean;status?:ReactNode}) {
  const {text}=useStudioI18n();
  const [value,setValue]=useState(title),[pending,setPending]=useState(false),[error,setError]=useState("");
  const [editing,setEditing]=useState(false);
  const gate=useRef(false),dirty=value.trim()!==title;
  const cancel=()=>{setValue(title);setError("");setEditing(false);};
  const form = <>

    <form onKeyDown={event=>{if(event.key==='Escape'&&!pending){event.preventDefault();event.stopPropagation();cancel();}}}
      onSubmit={event=>{event.preventDefault();if(locked||gate.current||!dirty)return;
        const name=value.trim();if(!name||name.length>200||/[\u0000-\u001f\u007f]/.test(name)){setError("工程名称须为1–200个字符，不能包含控制字符。");return;}
        gate.current=true;setPending(true);setError("");
        void rename(name).then(()=>setEditing(false)).catch(cause=>setError(cause instanceof Error?cause.message:String(cause))).finally(()=>{gate.current=false;setPending(false);});
      }}>
      <Input data-telemetry-id="project.name" autoFocus={compact} aria-label={text("工程名称")} value={value} disabled={locked||pending} onChange={event=>{setValue(event.target.value);setError("");}}/>
      <div className="studio-settings-actions">
        <Button data-telemetry-id="components.history.project-name-panel.button.001" disabled={locked||pending||!dirty}>{text(pending?"保存中…":"重命名")}</Button>
        <Button data-telemetry-id="components.history.project-name-panel.button.002" type="button" variant="outline" disabled={locked||pending||(!compact&&!dirty)} onClick={cancel}>{text("取消")}</Button>
      </div>
    </form>{error&&<p role="alert" className="studio-field-error">{text(error)}</p>}
  </>;
  if(compact)return <div className="studio-project-file-identity">
    <header>
      <div className="studio-project-file-name">
        <div className="studio-project-file-caption"><span>{text("当前工程")}</span>{status}</div>
        <strong title={title}>{title}</strong>
      </div>
      {!editing&&<Button data-telemetry-id="components.history.project-name-panel.button.003" variant="outline" size="sm" disabled={locked} onClick={()=>setEditing(true)}>{text("重命名")}</Button>}
    </header>
    {editing&&form}
  </div>;
  return <InspectorSection className="studio-project-settings" title={text("工程名称")}>{form}</InspectorSection>;
}
