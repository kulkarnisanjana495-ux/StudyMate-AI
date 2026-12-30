export type SecurityViolationType = 'tab_switch' | 'fullscreen_exit';
export type SecurityIncident = {
  eventId: string;
  type: SecurityViolationType;
  questionNumber: number;
  recorded: boolean;
  timer?: number;
};

export function getOrCreateSecurityIncident(
  current: SecurityIncident | null,
  type: SecurityViolationType,
  questionNumber: number,
  createEventId: () => string,
): SecurityIncident {
  if (current) {
    if (type === 'tab_switch' && !current.recorded) current.type = type;
    return current;
  }
  return { eventId: createEventId(), type, questionNumber, recorded: false };
}

export function isRestrictedExamShortcut(event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): boolean {
  const key = event.key.toLowerCase();
  if (event.key === 'F12') return true;

  const command = event.ctrlKey || event.metaKey;
  if (command && ['c', 'v', 'x', 'p'].includes(key)) return true;
  if (command && event.shiftKey && ['i', 'j', 'c'].includes(key)) return true;
  return event.metaKey && event.altKey && ['i', 'j', 'c'].includes(key);
}
