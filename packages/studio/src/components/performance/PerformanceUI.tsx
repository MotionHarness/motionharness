import type { ReactNode } from 'react';
import { Activity } from 'lucide-react';
import { EmptyState } from '@motionharness/ui/empty-state';
export function MetricCard({label,value,unit,detail}:{label:string;value:ReactNode;unit?:string;detail?:ReactNode}) {
  return <div className="studio-perf-metric"><span>{label}</span><strong>{value}{unit&&<small> {unit}</small>}</strong>{detail&&<small>{detail}</small>}</div>;
}
export function PerformanceEmpty({title,children}:{title:string;children:ReactNode}) {
  return <EmptyState className="studio-perf-empty" icon={<Activity size={22}/>} title={title} description={children}/>;
}
