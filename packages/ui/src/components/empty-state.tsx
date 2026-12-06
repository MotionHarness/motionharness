import type {ComponentProps,ReactNode} from 'react';

/** Nothing here yet: a framed mark, a title, then any hint and action. */
export function EmptyState({icon,title,description,action,framed='dashed',children,...props}:Omit<ComponentProps<'div'>,'title'>&{
 icon?:ReactNode;title:ReactNode;description?:ReactNode;action?:ReactNode;framed?:'dashed'|'none';
}){
 return <div {...props} data-slot="empty-state" data-framed={framed}>
  {icon&&<span data-slot="empty-state-icon" aria-hidden="true">{icon}</span>}
  <strong data-slot="empty-state-title">{title}</strong>
  {description&&<p data-slot="empty-state-description">{description}</p>}
  {children}
  {action&&<div data-slot="empty-state-action">{action}</div>}
 </div>;
}
