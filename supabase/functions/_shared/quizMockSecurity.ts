export function shouldAutoSubmitQuizMock(violationCount: number, maxViolations: number): boolean {
  return violationCount >= maxViolations;
}
