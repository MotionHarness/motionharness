import { createElement } from 'react';
import { mountStandardStudio } from '@motionharness/studio/standard';
import { SoftwareUpdateButton } from '../software-update.js';

export function mountStandardHost(options: Parameters<typeof mountStandardStudio>[0]) {
  return mountStandardStudio(options, props => createElement(SoftwareUpdateButton, props));
}
