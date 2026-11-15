import type { ReactNode } from 'react';
import { Activity } from 'lucide-react';
export function MetricCard({label,value,unit,detail}:{label:string;value:ReactNode;unit?:string;detail?:ReactNode}) {
  return <div className="studio-perf-metric"><span>{label}</span><strong>{value}{unit&&<small> {unit}</small>}</strong>{detail&&<small>{detail}</small>}</div>;
}
export function PerformanceEmpty({title,children}:{title:string;children:ReactNode}) {
  return <div className="studio-perf-empty"><span className="studio-perf-empty-icon"><Activity size={22}/></span><strong>{title}</strong><p>{children}</p></div>;
}
