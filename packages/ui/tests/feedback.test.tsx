// @vitest-environment jsdom
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {afterEach,expect,it} from 'vitest';
import {cleanup,render,screen} from '@testing-library/react';
import {UiProvider} from '../src/provider.js';
import {Badge} from '../src/components/badge.js';
import {Dialog,DialogContent} from '../src/components/dialog.js';
import {DialogHeading} from '../src/components/dialog-heading.js';
import {EmptyState} from '../src/components/empty-state.js';
import {Kbd,KbdGroup} from '../src/components/kbd.js';
import {LoadingLine,Spinner} from '../src/components/spinner.js';
import {ProgressRail} from '../src/components/progress-rail.js';
import {Stepper} from '../src/components/stepper.js';

afterEach(cleanup);

it('keeps the spinner decorative unless labelled and announces what is loading',()=>{
 render(<UiProvider><Spinner data-testid="quiet"/><Spinner label="Saving"/><LoadingLine>正在加载模板…</LoadingLine></UiProvider>);
 expect(screen.getByTestId('quiet').getAttribute('aria-hidden')).toBe('true');
 expect(screen.getByRole('img',{name:'Saving'})).toBeTruthy();
 expect(screen.getByRole('status').textContent).toBe('正在加载模板…');
});

it('renders native keycaps in order with an optional separator',()=>{
 const view=render(<UiProvider><Kbd tone="accent">Esc</Kbd><KbdGroup size="sm" keys={['⌘','⇧','Z']} separator="+"/></UiProvider>);
 const keys=[...view.container.querySelectorAll('kbd')];
 expect(keys.map(key=>key.textContent)).toEqual(['Esc','⌘','⇧','Z']);
 expect(keys[0].dataset.tone).toBe('accent');expect(keys[1].dataset.size).toBe('sm');
 expect(view.container.querySelectorAll('[data-slot="kbd-separator"][aria-hidden="true"]')).toHaveLength(2);
});

it('frames an empty state with its title, hint and action',()=>{
 render(<UiProvider><EmptyState icon={<svg/>} title="还没有诊断" description="运行一次即可看到报告。" action={<button>运行</button>}/></UiProvider>);
 expect(screen.getByText('还没有诊断').getAttribute('data-slot')).toBe('empty-state-title');
 expect(screen.getByRole('button',{name:'运行'}).closest('[data-slot="empty-state"]')?.getAttribute('data-framed')).toBe('dashed');
});

it('reports real progress only, clamps it, and sweeps or stripes without a value',()=>{
 render(<UiProvider><ProgressRail label="known" value={1.4}/><ProgressRail label="unknown"/><ProgressRail label="packing" variant="striped"/></UiProvider>);
 const known=screen.getByRole('progressbar',{name:'known'});
 expect(known.getAttribute('aria-valuenow')).toBe('100');expect((known.firstElementChild as HTMLElement).style.width).toBe('100%');
 const unknown=screen.getByRole('progressbar',{name:'unknown'});
 expect(unknown.hasAttribute('aria-valuenow')).toBe(false);expect(unknown.hasAttribute('data-indeterminate')).toBe(true);
 expect(screen.getByRole('progressbar',{name:'packing'}).dataset.variant).toBe('striped');
});

it('marks done, current, failed and pending steps; a cancelled flow ticks nothing',()=>{
 const steps=['整理','编译','上传'];
 const view=render(<UiProvider><Stepper label="投稿流程" completedLabel="已完成" steps={steps} current={1} failed message="编译失败"/></UiProvider>);
 const items=screen.getAllByRole('listitem');
 expect(items.map(item=>item.dataset.stage)).toEqual(['done','failed','pending']);
 expect(items[1].getAttribute('aria-current')).toBe('step');
 expect(items[0].textContent).toContain('已完成');
 expect(screen.getByRole('status').textContent).toBe('编译失败');
 view.rerender(<UiProvider><Stepper label="投稿流程" completedLabel="已完成" steps={steps} current={2} cancelled columns={3}/></UiProvider>);
 expect(screen.getAllByRole('listitem').map(item=>item.dataset.stage)).toEqual(['pending','pending','current']);
 expect((view.container.querySelector('[data-slot="stepper"]') as HTMLElement).style.getPropertyValue('--mh-stepper-columns')).toBe('3');
});

it('names the dialog from its heading and offers a count badge',()=>{
 render(<UiProvider><Dialog open><DialogContent><DialogHeading icon={<svg/>} title="性能诊断" description="最近一次运行" aside={<Badge variant="count">3</Badge>}/></DialogContent></Dialog></UiProvider>);
 const dialog=screen.getByRole('dialog',{name:'性能诊断'});
 expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
 expect(screen.getByText('3').dataset.variant).toBe('count');
});

it('ships every new primitive in the scoped stylesheet with a reduced-motion fallback',()=>{
 const css=readFileSync(resolve(__dirname,'../dist/styles.css'),'utf8');
 for(const slot of ['spinner','loading-line','kbd','empty-state','progress-rail','stepper','dialog-heading'])expect(css).toContain(`[data-slot="${slot}"]`);
 const feedbackStart=css.indexOf('[data-slot="spinner"]');
 expect(feedbackStart).toBeGreaterThan(-1);
 const feedback=css.slice(feedbackStart);
 expect(feedback).toMatch(/prefers-reduced-motion/);
 expect(feedback).not.toMatch(/--studio-|--hub-/);
});
