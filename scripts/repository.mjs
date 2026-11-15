import manifest from '../package.json' with { type: 'json' };

export const repositoryUrl = manifest.repository.url;
export const repository = repositoryUrl.match(/^git\+https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\.git$/)?.[1];
if (!repository) throw new Error(`Root package.json repository.url must be git+https://github.com/<owner>/<name>.git, got ${repositoryUrl}`);
