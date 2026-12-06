// @vitest-environment jsdom
import {afterEach,expect,it} from 'vitest';
import {cleanup,render} from '@testing-library/react';
import {PageBackground,Threads} from '../src/components/page-background.js';

afterEach(cleanup);

it('draws the same centred threads with a few accents on every render, and the grid without threads',()=>{
 const first=render(<PageBackground pattern="threads"/>).container;
 const layer=first.querySelector('[data-slot="page-background"]')!;
 expect(layer.getAttribute('aria-hidden')).toBe('true');
 expect(layer.getAttribute('data-pattern')).toBe('threads');
 const paths=[...layer.querySelectorAll('path')];
 expect(paths).toHaveLength(36);
 expect(paths.filter(path=>path.hasAttribute('data-accent'))).toHaveLength(4);
 const opacities=paths.map(path=>Number(path.getAttribute('opacity')));
 expect(Math.min(...opacities)).toBeGreaterThanOrEqual(.25);
 expect(Math.max(...opacities)-Math.min(...opacities)).toBeGreaterThan(.4);
 const again=render(<PageBackground pattern="threads"/>).container;
 expect([...again.querySelectorAll('path')].map(path=>path.getAttribute('d'))).toEqual(paths.map(path=>path.getAttribute('d')));
 cleanup();
 const grid=render(<PageBackground pattern="grid"/>).container.querySelector('[data-slot="page-background"]')!;
 expect(grid.getAttribute('data-pattern')).toBe('grid');
 expect(grid.querySelector('[data-slot="threads"]')).toBeNull();
});

it('gathers the threads on the requested focus',()=>{
 const middle=(focusX:number)=>{
  const {container}=render(<Threads focusX={focusX} focusY={.5} accents={0}/>);
  const xs=[...container.querySelectorAll('path')].map(path=>{
   const [c1x, , c2x]=path.getAttribute('d')!.split('C')[1]!.split(/\s+/).map(Number);
   return (c1x!+c2x!)/2;
  });
  cleanup();
  return xs.reduce((sum,x)=>sum+x,0)/xs.length/1600;
 };
 expect(middle(.5)).toBeCloseTo(.5,1);
 expect(middle(.7)).toBeGreaterThan(.6);
});
