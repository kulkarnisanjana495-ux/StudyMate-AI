const bands = [
  [1, 15, 35], [2, 30, 70], [5, 100, 180], [7, 150, 250],
  [10, 250, 400], [15, 400, 600],
] as const;

export function markedExplanation(question: string) {
  return !/\b(?:flash\s*cards?|mcqs?|multiple.choice questions?|practice quiz)\b/i.test(question);
}

export function academicDepth(marks: number, question: string) {
  if (!markedExplanation(question)) return 'Use the requested item format and count without an essay length target.';
  const high = bands.findIndex(([m]) => m >= marks);
  const guidance = marks <= 2 ? 'Give a direct definition or concise explanation.'
    : marks <= 5 ? 'Define, explain and identify key points.'
    : marks <= 7 ? 'Organize the explanation and develop each major point.'
    : marks <= 10 ? 'Develop mechanisms, relationships and relevant steps in exam detail.'
    : 'Give comprehensive, structured exam coverage of all requested aspects.';
  let target = 'Allocate depth proportionally across all parts.';
  if (high >= 0) {
    const upper = bands[high], lower = bands[Math.max(0, high - 1)];
    const ratio = (marks - lower[0]) / (upper[0] - lower[0] || 1);
    const interpolate = (i: 1 | 2) => Math.round(lower[i] + ratio * (upper[i] - lower[i]));
    target = 'For ordinary prose aim for roughly ' + interpolate(1) + '-' + interpolate(2) + ' words total, not a hard limit.';
  }
  return [marks + ' marks.', guidance, target,
    'Difficulty affects terminology and scaffolding, not coverage. Respect explicit subpart weights.',
    'Adapt for calculations, code, diagrams and available evidence. Finish every required step without filler or repetition.'].join(' ');
}

export function tutorOutputBudget(marks: number | null | undefined, question: string, pdf: boolean) {
  if (!marks || !markedExplanation(question)) return 5000;
  const minimum = /code|program|algorithm|deriv|calculat|proof|diagram/i.test(question) ? 4096 : 1536;
  return Math.min(8192, Math.max(minimum, 768 + marks * (pdf ? 360 : 240)));
}
