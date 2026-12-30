import { describe, expect, it } from 'vitest';
import { extractStudyMaterialTopics } from './studyMaterialTopics';

describe('extractStudyMaterialTopics', () => {
  it('extracts and de-duplicates structured unit headings and list items', () => {
    const topics = extractStudyMaterialTopics([
      'SYLLABUS',
      'Unit I: Design and analysis of algorithms',
      '- Asymptotic notations',
      '- Divide and conquer',
      'UNIT I: Design and analysis of algorithms',
      'Course Outcomes',
    ].join('\n'));

    expect(topics).toEqual([
      'Design and analysis of algorithms',
      'Asymptotic notations',
      'Divide and conquer',
    ]);
  });

  it('uses meaningful document lines when headings are not explicitly marked', () => {
    expect(extractStudyMaterialTopics(
      'This guide covers computer networks and their layered architecture. It also explains routing protocols and congestion control.',
    )).toEqual([
      'This guide covers computer networks and their layered architecture',
      'It also explains routing protocols and congestion control',
    ]);
  });

  it('does not turn blank or generic-only documents into topics', () => {
    expect(extractStudyMaterialTopics('SYLLABUS\nContents\nPage 2')).toEqual([]);
  });
});
