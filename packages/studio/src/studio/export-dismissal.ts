/** A dismissed export result stays dismissed for this project in this tab.
 * Standard and Pro share one per-project key. */
export const exportDismissalKey=(project:string)=>`mh.export-dismissed:${project}`;

export function sessionExportDismissal(project:string):{read():string|null;write(id:string|null):void}{
 const key=exportDismissalKey(project);
 return {
  read:()=>{try{return sessionStorage.getItem(key);}catch{return null;}},
  write:id=>{try{if(id)sessionStorage.setItem(key,id);else sessionStorage.removeItem(key);}catch{/* Storage is optional. */}},
 };
}
