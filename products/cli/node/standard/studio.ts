import { createElement, Fragment } from 'react';
import { mountStandardStudio } from '@motionharness/studio/standard';
import { createDavinciExport } from '../bridge-export.js';
import { StorageSettings } from '../storage.js';
import { SoftwareUpdateButton } from '../software-update.js';
import { ProjectHomeActions, createCloudReviewer, createProjectPublisher, isDemo } from '../project-home-actions.js';
import { StudioProjectTopbar, publicationPreviewFeatures } from '../studio-project-topbar.js';

export async function mountStandardHost(options: Parameters<typeof mountStandardStudio>[0]) {
  const publication = Boolean(document.querySelector('meta[name="mh-studio-publication-preview"][content="true"]'));
  const demo = isDemo();
  return mountStandardStudio({ ...options,
    createExportIntegration: demo || publication ? undefined : createDavinciExport,
    features: publication ? publicationPreviewFeatures : undefined,
    notice: publication ? '发布副本预览 · 只读' : undefined,
    topbarActions: publication ? undefined : ({ busy, publishProject, cloudReviewProject }) => createElement(StudioProjectTopbar, { busy, templates: !demo, publishProject, cloudReview: cloudReviewProject }),
  }, props => demo || publication ? null : createElement(Fragment,null,createElement(ProjectHomeActions,props),createElement(StorageSettings,props),createElement(SoftwareUpdateButton,props)), createProjectPublisher, createCloudReviewer);
}
