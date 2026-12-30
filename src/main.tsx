import {ThemeProvider} from './hooks/useTheme';
import {createRoot} from 'react-dom/client';
import {lazy,Suspense} from 'react';
const App=lazy(()=>import('./App.tsx'));
const Shared=lazy(()=>import('./components/rag/StudyAnswer').then(m=>({default:m.SharedStudy})));
import './index.css';

const root=createRoot(document.getElementById('root')!);
function show(){
  const token=location.hash.match(/^#\/pdf-share\/([a-f0-9]{64})$/)?.[1];
  root.render(<Suspense fallback={
  <div className="fixed inset-0 flex flex-col items-center justify-center bg-slate-50 dark:bg-slate-950">
    <div className="mb-5 flex h-16 w-16 items-center justify-center rounded-2xl bg-indigo-600 text-3xl text-white shadow-lg">
      <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M22 10L12 5 2 10l10 5 10-5Z" />
        <path d="M6 12v5c3 3 9 3 12 0v-5M22 10v6" />
      </svg>
    </div>
    <h1 className="text-3xl font-extrabold text-indigo-600 dark:text-indigo-400">
      StudyMate AI
    </h1>
    <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
      Your intelligent learning companion
    </p>
    <div role="status" aria-label="Loading" className="mt-7 h-8 w-8 animate-spin rounded-full border-[3px] border-indigo-200 border-t-indigo-600" />
    <p className="mt-4 text-sm text-slate-500 dark:text-slate-400">
      Preparing your learning experience...
    </p>
  </div>
}>{token?<ThemeProvider><Shared key={token} token={token}/></ThemeProvider>:<App/>}</Suspense>);
}
show();
window.addEventListener('hashchange',show);
