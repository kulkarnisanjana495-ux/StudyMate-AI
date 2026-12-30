// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, test, vi } from 'vitest';
import katex from 'katex';
import { quantitativeSheets } from '../src/data/aptitudeGuides/formulaSheets';
import { APTITUDE_CATEGORIES } from '../src/data/aptitudeSyllabus';
import { AptitudePracticePage } from '../src/pages/AptitudePracticePageV2';

vi.mock('../src/services/aptitude/aptitudeService', () => ({
  listAptitudeAttempts: async () => [], listAptitudeMistakes: async () => [],
  listAptitudeBookmarks: async () => [], getDailyAptitudeChallenge: async () => null,
  startAptitudeAttempt: vi.fn(),
}));

test('Learn switches all 22 local sheets without generation and retains other guides', async () => {
  const fetchSpy = vi.fn();
  vi.stubGlobal('fetch', fetchSpy);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  const click = async (label: string) => {
    const button = Array.from(document.querySelectorAll('button')).find(b =>
      b.textContent?.trim() === label || b.querySelector('strong')?.textContent === label);
    expect(button, label).toBeDefined();
    await act(async () => button!.click());
  };
  try {
    await act(async () => root.render(<MemoryRouter><AptitudePracticePage /></MemoryRouter>));
    await click('Learn');
    const topics = APTITUDE_CATEGORIES[0].topics;
    expect(topics).toHaveLength(22);
    expect(Object.keys(quantitativeSheets).sort()).toEqual(topics.map(t => t.id).sort());
    for (const topic of topics) {
      await click(topic.name);
      const sheet = document.querySelector('[aria-label="Formula Sheet"]')!;
      const groups = quantitativeSheets[topic.id];
      expect(groups.length).toBeGreaterThan(1);
      expect(sheet.querySelector('h4')?.textContent).toBe('1'+groups[0].title);
      expect(document.querySelector('article')?.textContent).not.toContain('Core concepts');
      const formulas = groups.flatMap(g => g.formulas);
      expect(sheet.querySelectorAll('.katex')).toHaveLength(formulas.length + 2 * groups.length);
      expect(sheet.querySelectorAll('strong')).toHaveLength(groups.length);
      expect(sheet.querySelector('[data-revision-columns]')?.className).toMatch(/columns-1.*md:columns-2/);
      for (const g of groups) {
        expect(g.shortcut.length).toBeGreaterThan(10);
        expect(g.example.calculation + g.example.answer).not.toContain('?');
      }
      for (const f of formulas) {
        expect(f.tex).not.toContain('?');
        expect(katex.renderToString(f.tex, { strict: 'error', displayMode: true })).toContain('<math');
      }
    }
    for (const category of APTITUDE_CATEGORIES.slice(1)) {
      await click(category.name);
      expect(document.querySelector('[aria-label="Formula Sheet"]')).toBeNull();
      expect(document.body.textContent).toContain('Core concepts');
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await import('../src/services/aptitude/aptitudeService')).startAptitudeAttempt).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
}, 20000);

test('revision examples agree with independent calculations in sheet order', () => {
  const examples=Object.values(quantitativeSheets).flatMap(groups=>groups.map(g=>g.example.answer));
  const divisors=(n:number)=>Array.from({length:n},(_,i)=>i+1).filter(d=>n%d===0);
  const sum=(n:number)=>Array.from({length:n},(_,i)=>i+1).reduce((a,b)=>a+b);
  const expected=[
    4851/441,divisors(72).length,sum(50),14*3/(9*7),Math.sqrt(72),
    Array.from({length:216},(_,i)=>i+1).find(n=>n%12===0&&n%18===0)!,
    Math.max(...divisors(18).filter(n=>12%n===0))/10,
    150/1.25,100-120*0.8,300/240*100-100,150-150/5,
    (84*3/7)/(84*4/7),6*8/4,4*6/(3*12),900*2/5,(120+240)/5,(27-12)/5,
    30-18,8/(5-3)*5,2000*6*9/1200,300/75,1000+50+52.5,450*0.9,
    3/12,1/(1/12+1/18),1/(1/6-1/18-1/36),(1-3/10-3/15)*10,8*15/12,
    4*1.5+5,6*8*5/60,12/1.5,4+(1-2/4-2/6)*4,900/3,
    1/(1/4-1/12),1/(1/5-1/6),72000/3600,240/(120/40+120/60),
    300/15,(100+140)/(12+18),(18-10)/2,24/12+24/8,20/10,80*0.8,
    120/(2*2),10*9/2,1-0.5**3,3/5*2/4,7+9*3,2+6+18+54,2*4*12/(4+12),
    97*103,(5-Math.sqrt(25-24))/2,Math.log2(32),6*8/2,7**2,3**2*5
  ];
  expect(examples).toHaveLength(expected.length);
  // Compare the principal answer in the displayed units (coefficients for pi).
  examples.forEach((tex,i)=>{
    const answer=tex.split('=').at(-1)!.replace(/\\text\{.*$/, '').replace(/\\%.*/, '')
      .replace(/\\mid.*/, '').replace(/\\pi.*/, '').split(',')[0];
    const value=answer.split('+').reduce((total,term)=>{
      const parts=term.replace(/\\frac(\d)(\d)/,'$1/$2').replace(/\\sqrt(\d)/,(_,n)=>'*'+Math.sqrt(Number(n))).split(/[/:]/);
      const [factor,radical]=parts[0].split('*');
      return total+Number(factor)*Number(radical??1)/Number(parts[1]??1);
    },0);
    expect(value,tex).toBeCloseTo(expected[i],7);
  });
  expect(quantitativeSheets['time-work']).toHaveLength(10);
  expect(quantitativeSheets['time-work'][4].formulas[0].tex).toBe('M_1D_1=M_2D_2');
  expect(quantitativeSheets['time-work'][1].formulas[1].tex).toContain('xy/(x+y)');
});
