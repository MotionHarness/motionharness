import {useEffect, useState} from 'react';
import type {CompositionSchema} from '@motionharness/sdk';
import {canAdjustTimeSpeed} from './time-speed.js';
import type {CompositionDocument} from '@motionharness/core/composition';
import type {ValueGraphFocus} from '../components/timeline/ValueGraphEditor.js';

type Options = {
  document:CompositionDocument; schema:CompositionSchema;
  selection:{instances:readonly string[]; keys:readonly {instanceId:string}[]};
  time:number;
  pause():void;
  openPro(target:{instanceId:string}):Promise<void>;
  select(instanceId:string):void;
  reveal(instanceId:string):void;
  activateCurve():void;
};
export function useRetimeControls({document, schema, selection, time, pause, openPro, select, reveal, activateCurve}:Options) {
  const [retimeInstances, setRetimeInstances] = useState<Set<string>>(new Set());
  const [graphFocus, setGraphFocus] = useState<ValueGraphFocus>();
  useEffect(() => {
    setRetimeInstances(previous => {
      const next = new Set([...previous].filter(id => id !== document.rootInstanceId && Boolean(document.instances[id])));
      return next.size === previous.size ? previous : next;
    });
  }, [document]);
  const candidate = selection.instances.find(id => retimeInstances.has(id))
    ?? selection.keys.find(key => retimeInstances.has(key.instanceId))?.instanceId
    ?? (retimeInstances.size === 1 ? [...retimeInstances][0] : undefined);
  const retimeTarget=candidate&&canAdjustTimeSpeed(document,schema,candidate)?candidate:undefined;
  const closeRetime = (id:string) => setRetimeInstances(previous => {
    const next = new Set(previous); next.delete(id); return next;
  });
  const openRetime = async (instanceId:string) => {
    if (retimeInstances.has(instanceId)) { closeRetime(instanceId); return; }
    if (instanceId === document.rootInstanceId || !canAdjustTimeSpeed(document,schema,instanceId)) return;
    pause();
    await openPro({instanceId});
    setRetimeInstances(previous => new Set(previous).add(instanceId));
  };
  const openRetimeCurve = (instanceId:string, keyframeId?:string, at=time) => {
    pause(); select(instanceId); reveal(instanceId);
    setGraphFocus({instanceId, channel:'time-remap', keyframeId, occurrenceTime:at});
    activateCurve();
  };
  return {retimeInstances, retimeTarget, graphFocus, setGraphFocus, openRetime, openRetimeCurve,
    closeRetime, closeAllRetime:() => setRetimeInstances(new Set())};
}
