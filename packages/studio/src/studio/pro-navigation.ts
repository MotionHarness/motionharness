export interface ProDestination { instanceId: string; parameter?: string; channel?: 'parameter' | 'time-remap'; effectId?: string; name?: string; focusText?: boolean }
/** Reveal existing editor DOM. No source, document, keyframe or history writes. */
export function revealProDestination(inspector: HTMLElement, target: ProDestination,focus=true) {
  const group=Array.from(inspector.querySelectorAll<HTMLElement>('[data-instance-id]')).find(el=>el.dataset.instanceId===target.instanceId);
  if(!group)return;
  const field=target.channel==='time-remap'?group.querySelector<HTMLElement>('.studio-time-controls'):
    target.effectId?Array.from(group.querySelectorAll<HTMLElement>('[data-testid]')).find(el=>el.dataset.testid===`effect-${target.effectId}-${target.name}`):
    target.parameter===undefined?undefined:Array.from(group.querySelectorAll<HTMLElement>('[data-testid],[data-pro-parameter]')).find(el=>
      el.dataset.testid===`field-${target.instanceId}-${target.parameter}`||el.dataset.proParameter===target.parameter);
  const destination=field??group;
  for(let element:HTMLElement|null=destination;element&&element!==inspector;element=element.parentElement)
    if(element instanceof HTMLDetailsElement)element.open=true;
  destination.scrollIntoView({block:'nearest',inline:'nearest'});
  if(focus){
    const input=target.focusText?destination.querySelector<HTMLTextAreaElement>('textarea'):null;
    if(input&&!input.disabled){input.focus({preventScroll:true});input.select();}
    else {destination.tabIndex=-1;destination.focus({preventScroll:true});}
  }
}
