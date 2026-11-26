import { createElement, Fragment } from 'react';
import { mountStandardStudio } from '@motionharness/studio/standard';
import { SoftwareUpdateButton } from '../software-update.js';
import { ProjectHomeActions, createProjectPublisher, isDemo } from '../project-home-actions.js';
import { StudioProjectTopbar, publicationPreviewFeatures } from '../studio-project-topbar.js';

export async function mountStandardHost(options: Parameters<typeof mountStandardStudio>[0]) {
  const publication = Boolean(document.querySelector('meta[name="mh-studio-publication-preview"][content="true"]'));
  const demo = isDemo();
  return mountStandardStudio({ ...options,
    features: publication ? publicationPreviewFeatures : undefined,
    notice: publication ? '发布副本预览 · 只读' : undefined,
    topbarActions: publication ? undefined : ({ busy, publishProject }) => createElement(StudioProjectTopbar, { busy, templates: !demo, publishProject }),
  }, props => demo || publication ? null : createElement(Fragment,null,createElement(ProjectHomeActions,props),createElement(SoftwareUpdateButton,props)), createProjectPublisher);
}
