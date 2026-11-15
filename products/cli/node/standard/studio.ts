import { createElement, Fragment } from 'react';
import { mountStandardStudio } from '@motionharness/studio/standard';
import { SoftwareUpdateButton } from '../software-update.js';
import { ProjectHomeActions, isDemo } from '../project-home-actions.js';

export function mountStandardHost(options: Parameters<typeof mountStandardStudio>[0]) {
  return mountStandardStudio(options, props => isDemo() ? null : createElement(Fragment,null,createElement(ProjectHomeActions,props),createElement(SoftwareUpdateButton,props)));
}
