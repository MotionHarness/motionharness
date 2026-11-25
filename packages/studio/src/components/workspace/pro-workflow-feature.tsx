import { memo, useState } from 'react';
import { lazyFeature } from '../../studio/lazy-feature.js';
import { ProWorkflowContext, useProWorkflow, type ProWorkflowProps, type Workflow } from './pro-workflow-context.js';

const Controller = memo(lazyFeature(async () => (await import('./ProWorkflow.js')).ProWorkflowController));
const Banner = lazyFeature(async () => (await import('./ProWorkflow.js')).ProWorkflowBanner);

export function ProWorkflowProvider({ disabled, children, ...props }: ProWorkflowProps & { disabled?: boolean }) {
  const [flow, setFlow] = useState<Workflow | null>(null);
  // Load the controller alongside the workspace. Its Suspense boundary must
  // not hide the canvas, timeline or the main element Standard mounts into.
  return <ProWorkflowContext.Provider value={disabled ? null : flow}>
    {!disabled && <Controller {...props} report={setFlow}/>}
    {children}
  </ProWorkflowContext.Provider>;
}

export function ProWorkflowBanner() {
  return useProWorkflow()?.visible ? <Banner/> : null;
}
