import {PreferenceDialog, preferenceDraft} from './PreferenceDialog';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { allocateTriageDays, allocateEmergencyStudySessions, EmergencyModePanel, getEmergencyStudentNotice, sortEmergencySubjectsByPreparation, type EmergencyExamItem } from './EmergencyModePanel';
import { EMERGENCY_DAILY_STUDY_MINUTES, EMERGENCY_DAILY_SUBJECT_LIMIT } from '../lib/examPreparation';
import { getDailySubjectLimit } from '../lib/studyScheduler';

const exams: EmergencyExamItem[] = [
  { id: 'd-b', subject: 'Difficult Beginner', difficulty: 'Difficult', preparationLevel: 'Beginner' },
  { id: 'd-a', subject: 'Difficult Advanced', difficulty: 'Difficult', preparationLevel: 'Well Prepared' },
  { id: 'm-i', subject: 'Medium Intermediate', difficulty: 'Medium', preparationLevel: 'Intermediate' },
  { id: 'e-b', subject: 'Easy Beginner', difficulty: 'Easy', preparationLevel: 'Beginner' },
];

describe('emergency triage preparation allocation', () => {
  it('includes every supplied subject in its selected difficulty group and follows expertise priority', () => {
    const result = allocateEmergencyStudySessions(exams, 2);
    expect(result.groups.Difficult.map(({ id }) => id)).toEqual(['d-b', 'd-a']);
    expect(result.groups.Medium.map(({ id }) => id)).toEqual(['m-i']);
    expect(result.groups.Easy.map(({ id }) => id)).toEqual(['e-b']);
    expect(sortEmergencySubjectsByPreparation(result.groups.Difficult).map(({ id }) => id)).toEqual(['d-b', 'd-a']);
    expect([...result.groups.Difficult, ...result.groups.Medium, ...result.groups.Easy]).toHaveLength(exams.length);
  });

  it('reports zero allocation under capacity pressure rather than inventing session days', () => {
    const result = allocateEmergencyStudySessions(exams, 1, 1);
    expect([...result.allocation.values()].reduce((sum, days) => sum + days, 0)).toBe(1);
    expect([...result.allocation.values()].filter((days) => days === 0).length).toBe(3);
    expect(result.capacity).toBe(1);
  });

  it('uses available calendar days and daily subject capacity to expand allocations', () => {
    const short = allocateEmergencyStudySessions(exams, 1, 3);
    const longer = allocateEmergencyStudySessions(exams, 3, 3);
    expect([...short.allocation.values()].reduce((sum, days) => sum + days, 0)).toBe(3);
    expect([...longer.allocation.values()].reduce((sum, days) => sum + days, 0)).toBe(9);
    expect(longer.daysPerSubject.Difficult).toBeGreaterThanOrEqual(short.daysPerSubject.Difficult);
    expect(Object.values(longer.daysPerSubject).every(Number.isInteger)).toBe(true);
  });

  it('renders whole-day estimates, all priority subjects, and no session or technical timing details', () => {
    const markup = renderToStaticMarkup(<EmergencyModePanel
      items={[
        { id: 'd1', subject: 'Difficult Beginner', examDate: '2027-01-10', difficulty: 'Difficult', preparationLevel: 'Beginner' },
        { id: 'd2', subject: 'Difficult Well Prepared', examDate: '2027-01-10', difficulty: 'Difficult', preparationLevel: 'Well Prepared' },
        { id: 'm1', subject: 'Medium Intermediate', examDate: '2027-01-11', difficulty: 'Medium', preparationLevel: 'Intermediate' },
        { id: 'e1', subject: 'Easy Beginner', examDate: '2027-01-12', difficulty: 'Easy', preparationLevel: 'Beginner' },
      ]}
      firstStudyDate="2027-01-08" forceEmergency
      daysRemaining={3}
      preparationDays={2}
      notice="Daily duration limit is 180 minutes; startTime and endTime could not be validated."
    />);
    expect(markup).toContain('2 preparation days remaining.');
    expect(markup).toContain('Difficult Beginner');
    expect(markup).toContain('Difficult Well Prepared');
    expect(markup).toContain('Medium Intermediate');
    expect(markup).toContain('Easy Beginner');
    expect(markup).toContain('Suggested split across shared days');
    for (const number of [1,2,3]) expect(markup).toContain('PRIORITY ' + number);
    expect(markup).not.toMatch(/session allocated|no session allocated|study minutes|minutes per subject|task duration|start time|end time|\bminutes\b|\bstartTime\b|\bendTime\b/i);
    expect(markup).toContain('The emergency plan could not be updated within the available study limits.');
    expect(markup.indexOf('Difficult Beginner')).toBeLessThan(markup.indexOf('Difficult Well Prepared'));
  });

  it('preserves backend emergency subject and duration limits', () => {
    expect(EMERGENCY_DAILY_SUBJECT_LIMIT).toBe(3);
    expect(EMERGENCY_DAILY_STUDY_MINUTES).toBe(180);
    expect(getDailySubjectLimit([
      { date: '2027-01-06' },
    ], '2027-01-01')).toBe(2);
    expect(getDailySubjectLimit([
      { date: '2027-01-07' },
    ], '2027-01-01')).toBe(2);
  });

  it('hides technical duration and timing details from emergency notices', () => {
    expect(getEmergencyStudentNotice('Daily duration limit is 180 minutes.')).not.toMatch(/duration|minutes/i);
    expect(getEmergencyStudentNotice('Some subjects have limited study capacity.')).toContain('limited study capacity');
  });
});

it('shares one day across categories and excludes exams that have started', () => {
  const markup = renderToStaticMarkup(<EmergencyModePanel firstStudyDate="2027-01-01" daysRemaining={1}
    items={[...exams.map(e => ({...e, examDate:'2027-01-02'})), {...exams[0],subject:'Expired', examDate:'2027-01-01'}]}/>);
  expect(markup).not.toMatch(/Expired|\d+:\d+|minutes|sessions|\/12/);
  expect(markup).toMatch(/Difficult .* Day 1/);
  expect(markup.match(/Share Day 1<\/strong>/g)).toHaveLength(2);
  expect(markup).not.toMatch(/\d+\.\d+ days/);
  expect(renderToStaticMarkup(<EmergencyModePanel daysRemaining={0} items={exams}/>)).toContain('No preparation days remain');
  expect(renderToStaticMarkup(<EmergencyModePanel daysRemaining={5} items={exams}/>)).toBe('');
});

it.each([1,2,3,4])('allocates exactly %i calendar days with minimum coverage', days => {
  for (const items of [exams, exams.slice(0,3), exams.slice(0,2)]) {
    const tiers = allocateTriageDays(items,days);
    expect(tiers.reduce((sum,t) => sum + t.days,0)).toBe(days);
    expect(tiers.every(t => Number.isInteger(t.days))).toBe(true);
    expect(tiers.filter(t => t.days > 0)).toHaveLength(Math.min(tiers.length,days));
    expect(tiers.filter(t => !t.days).every(t => t.label === 'Share Day '+days)).toBe(true);
  }
  expect(allocateTriageDays(exams.slice(0,3),2).map(t => t.label)).toEqual(['1 day','1 day']);
  expect(allocateTriageDays(exams,4).map(t => t.label)).toEqual(['2 days','1 day','1 day']);
});

it('uses preparation and exam urgency to award the extra day', () => {
  const items = [
    {...exams[1],examDate:'2035-01-30'},
    {...exams[2],examDate:'2035-01-05',preparationLevel:'Beginner'},
  ];
  expect(allocateTriageDays(items,3).map(t=>t.days)).toEqual([1,2]);
  items[0].examDate='2035-01-05';
  items[0].preparationLevel='Beginner';
  expect(allocateTriageDays(items,3).map(t=>t.days)).toEqual([2,1]);
});

it('opens a normalized draft with exam details and discards unsaved edits on reopening', () => {
  const saved = [{id:'s',subject:'Software Engineering',date:'2035-01-10',venue:'',
    difficulty:'Hard' as const, preparationLevel:'Advanced' as const}];
  const draft = preferenceDraft(saved);
  draft[0].difficulty='Easy';
  draft[0].preparationLevel='Beginner';
  const markup = renderToStaticMarkup(<PreferenceDialog exams={saved} onCancel={()=>{}} onSave={async()=>{}}/>);
  expect(markup).toContain('Software Engineering');
  expect(markup).toContain('2035-01-10');
  expect(markup).toContain('Cancel');
  expect(markup).toContain('Save Changes');
  expect(markup).toContain('selected="">Difficult');
  expect(markup).toContain('selected="">Well Prepared');
  expect(preferenceDraft(saved)[0]).toMatchObject({difficulty:'Difficult',preparationLevel:'Well Prepared'});
});
