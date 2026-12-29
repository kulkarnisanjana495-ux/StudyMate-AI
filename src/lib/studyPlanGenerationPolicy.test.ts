import { describe, expect, it } from 'vitest';
import { getPlannerWindow, getPreparationWindowDays, isEmergencyPreparationWindow } from './studyPlanGenerationPolicy';

describe('preparation window', () => {
  it.each([[4, true], [5, false], [6, false]])('uses an inclusive %i-day preparation window', (days, emergency) => {
    const start = '2027-01-01';
    const last = new Date(Date.parse(`${start}T00:00:00Z`) + (days - 1) * 86400000).toISOString().slice(0, 10);
    const count = getPreparationWindowDays(start, last);
    expect(count).toBe(days);
    expect(isEmergencyPreparationWindow(count)).toBe(emergency);
  });

  it.each([0,1,2,3,4,5,6,9])('uses the original upload and first exam for %i days', days => {
    const date = new Date(2026,11,20+days);
    const exams = [{date:'2026-12-30'}, {date:'2026-12-'+date.getDate()}];
    const upload = new Date(2026,11,20,23,59).toISOString();
    expect(getPlannerWindow(upload,exams,'2026-12-20')).toMatchObject({days, remaining:days, emergency:days>0 && days<5});
    expect(getPlannerWindow(upload,exams,'2026-12-23')).toMatchObject({days, remaining:Math.max(0,days-3), emergency:days>3 && days<8});
  });
});

it.each(Array.from({length:11},(_,i)=>i))('keeps the first paper authoritative across year end, offset %i',i=>{
  const day=new Date(Date.UTC(2026,11,24+i)).toISOString().slice(0,10);
  const exams=['2027-01-02','2026-12-31','2027-01-01','2026-12-29','2026-12-30','2026-12-29'].map(date=>({date}));
  const status=i<5?'open':i===5?'today':i===10?'expired':'started';
  for(const upload of [day,'2026-12-24']){
    expect(getPlannerWindow(upload,exams,day)).toMatchObject({status,firstExam:'2026-12-29',lastExam:'2027-01-02',
      end:'2026-12-28',remaining:Math.max(5-i,0),mode:i===0?'normal':i<5?'emergency':'ended',emergency:i>=1 && i<=4});
  }
});
it('uses the actual leap day and rejects invalid dates',()=>{
  expect(getPlannerWindow('2028-02-26',[{date:'2028-03-01'}],'2028-02-27')).toMatchObject({end:'2028-02-29',remaining:3});
  expect(getPlannerWindow('2027-02-26',[{date:'2027-02-29'}],'2027-02-27')).toBeNull();
});
