// Synchronize with the real Studio after CLI mutations before operating its UI.
// Completed export dialogs retain focus until explicitly dismissed by the user.
export async function selectGlobal(page, view = page) {
  await view.locator('[data-telemetry-id="topbar.project-menu"]').click();
  await view.locator('[data-project-menu-group="project"]').press('ArrowRight');
  await page.locator('[data-telemetry-id="project.settings"]').click();
}

export async function seekTime(page,session,time) {
  const response=await fetch(session.url+session.api+'/state');
  if(!response.ok)throw new Error('Cannot read current verification session');
  const state=await response.json();
  await page.waitForFunction(revision=>{
    const main=document.querySelector('main');
    return main?.getAttribute('data-preview-current')==='true'&&Number(main.getAttribute('data-document-revision'))===revision;
  },state.document.revision);
  const close=page.locator('[data-telemetry-id="studio.export-dialog.button.003"]');
  if(await close.isVisible()) {
    await close.click();
    await page.locator('.studio-export-dialog').waitFor({state:'hidden'});
  }
  const input=page.getByLabel('Time (seconds)',{exact:true});
  await input.fill(String(time));
  await page.waitForFunction(value=>Number(document.querySelector('[aria-label="Time (seconds)"]')?.getAttribute('aria-valuenow'))===value,Number(time));
  await input.press('Enter');
  await page.waitForFunction(value=>{
    const main=document.querySelector('main');
    return main?.getAttribute('data-preview-current')==='true'&&Math.abs(Number(main.getAttribute('data-preview-time'))-value)<1e-6;
  },Number(time));
}
