import type {ComponentProps,ReactNode} from 'react';

export function Spinner({size='md',label,...props}:Omit<ComponentProps<'span'>,'children'>&{size?:'sm'|'md'|'lg';label?:string}){
 return <span {...props} data-slot="spinner" data-size={size} {...(label?{role:'img','aria-label':label}:{'aria-hidden':true})}/>;
}

export function LoadingLine({children,size='md',...props}:ComponentProps<'div'>&{children:ReactNode;size?:'sm'|'md'}){
 return <div role="status" {...props} data-slot="loading-line" data-size={size}><Spinner size={size==='sm'?'sm':'md'}/><span>{children}</span></div>;
}
