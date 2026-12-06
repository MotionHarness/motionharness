import type {ComponentProps,ReactNode} from 'react';
import {DialogDescription,DialogTitle} from './dialog.js';

/** A dialog's opening row: an icon beside the title, an optional aside at the end,
 * and the description underneath. Renders the dialog's own title and description. */
export function DialogHeading({icon,title,description,aside,...props}:Omit<ComponentProps<'div'>,'title'|'children'>&{
 icon?:ReactNode;title:ReactNode;description?:ReactNode;aside?:ReactNode;
}){
 return <div {...props} data-slot="dialog-heading">
  {icon&&<span data-slot="dialog-heading-icon" aria-hidden="true">{icon}</span>}
  <div data-slot="dialog-heading-text">
   <DialogTitle>{title}</DialogTitle>
   {description&&<DialogDescription>{description}</DialogDescription>}
  </div>
  {aside&&<div data-slot="dialog-heading-aside">{aside}</div>}
 </div>;
}
