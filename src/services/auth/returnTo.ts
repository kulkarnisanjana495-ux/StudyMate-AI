type Portal = 'student' | 'admin';
const student = /^\/(?:dashboard|profile|profiles\/[\w-]+|question-papers|modules\/(?:ai-tutor|pdf-learning(?:\/study)?|aptitude|quiz|mock-test|exam-prep|analytics)|live-quiz-arena(?:\/(?:results(?:\/[\w-]+)?|attempt\/[\w-]+|quizzes\/[\w-]+\/(?:attempt|waiting-room)))?)\/?$/;
const admin = /^\/live-quiz-arena\/admin(?:\/(?:quizzes(?:\/(?:new|[\w-]+\/(?:edit|questions|host|results)))?|host|participants|results|reports|archived|alerts|security-alerts|students|profile(?:\/edit)?))?\/?$/;

export function validDestination(value: unknown, portal: Portal): value is string {
  if (typeof value !== 'string' || /[\\\x00-\x1f]/.test(value) || /#\/pdf-share\//i.test(value)) return false;
  return (portal === 'admin' ? admin : student).test(value.split(/[?#]/, 1)[0]);
}

// Tab-scoped across full-page OAuth navigation. Never use an incoming redirect URL.
const key = (portal: Portal) => 'studymate.return.' + portal;
export function rememberDestination(portal: Portal, destination: string) {
  if (!validDestination(destination, portal)) return;
  try { sessionStorage.setItem(key(portal), destination); } catch { /* storage disabled */ }
}

export function returnTo(portal: Portal) {
  try {
    const value = sessionStorage.getItem(key(portal));
    if (validDestination(value, portal)) return value;
  } catch { /* storage disabled */ }
  return portal === 'admin' ? '/live-quiz-arena/admin' : '/dashboard';
}

export function clearDestination(portal: Portal) {
  try { sessionStorage.removeItem(key(portal)); } catch { /* storage disabled */ }
}

// A share is a capability. Only keep the validated fragment in this tab
// across authentication, never in callback queries or an external redirect.
const pendingShare = 'studymate.pendingPdfShare';
export function signInForShare(token: string) {
  if (!/^[a-f0-9]{64}$/.test(token)) return;
  try {
    sessionStorage.setItem(pendingShare, JSON.stringify({token, expires:Date.now()+15*60_000}));
  } catch { return; }
  window.location.replace('/login');
}

export function resumeStudent(navigate: (path:string, options:{replace:boolean})=>void) {
  try {
    const entry = JSON.parse(sessionStorage.getItem(pendingShare) || 'null');
    sessionStorage.removeItem(pendingShare);
    if (typeof entry?.token === 'string' && /^[a-f0-9]{64}$/.test(entry.token) && entry.expires > Date.now()) {
      clearDestination('student');
      // SharedStudy is mounted outside BrowserRouter by main.tsx.
      window.location.replace('/#/pdf-share/' + entry.token);
      return;
    }
  } catch { /* normal student return when tab storage is unavailable */ }
  navigate(returnTo('student'), {replace:true});
}
