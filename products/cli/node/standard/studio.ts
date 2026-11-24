import { createElement, Fragment } from 'react';
import { mountStandardStudio } from '@motionharness/studio/standard';
import { SoftwareUpdateButton } from '../software-update.js';
import { ProjectHomeActions, createProjectPublisher, isDemo } from '../project-home-actions.js';

export async function mountStandardHost(options: Parameters<typeof mountStandardStudio>[0]) {
  if (document.getElementById('mh-publication-state')) {
    const { mountPublicationPlayer } = await import('../publication-player.js');
    await mountPublicationPlayer(options);
    return;
  }
  return mountStandardStudio(options, props => isDemo() ? null : createElement(Fragment,null,createElement(ProjectHomeActions,props),createElement(SoftwareUpdateButton,props)), createProjectPublisher);
}
