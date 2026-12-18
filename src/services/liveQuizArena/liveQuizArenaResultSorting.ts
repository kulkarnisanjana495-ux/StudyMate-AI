import type { LiveQuizResultRow } from './liveQuizArenaService';

export type LiveQuizResultSort = 'rank' | 'usn' | 'marks';

export function sortLiveQuizResults(
  results: LiveQuizResultRow[],
  sort: LiveQuizResultSort,
): LiveQuizResultRow[] {
  return [...results].sort((left, right) => {
    if (sort === 'rank') {
      return (left.rank ?? Number.MAX_SAFE_INTEGER) - (right.rank ?? Number.MAX_SAFE_INTEGER) ||
        compareUsn(left.usn, right.usn);
    }
    if (sort === 'marks') {
      return (right.marks_obtained ?? -1) - (left.marks_obtained ?? -1) ||
        (left.rank ?? Number.MAX_SAFE_INTEGER) - (right.rank ?? Number.MAX_SAFE_INTEGER) ||
        compareUsn(left.usn, right.usn);
    }
    return compareUsn(left.usn, right.usn);
  });
}

function compareUsn(left: string, right: string): number {
  const leftValue = left.trim().toLowerCase();
  const rightValue = right.trim().toLowerCase();
  return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
}
