import {createRoot} from 'react-dom/client';
import {lazy,Suspense} from 'react';
const App=lazy(()=>import('./App.tsx'));
const Shared=lazy(()=>import('./components/rag/StudyAnswer').then(m=>({default:m.SharedStudy})));
import './index.css';

const root=createRoot(document.getElementById('root')!);
function show(){
  const token=location.hash.match(/^#\/pdf-share\/([a-f0-9]{64})$/)?.[1];
  root.render(<Suspense fallback="Loading?">{token?<Shared key={token} token={token}/>:<App/>}</Suspense>);
}
show();
window.addEventListener('hashchange',show);
