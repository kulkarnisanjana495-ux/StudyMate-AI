import { NavLink, Outlet } from 'react-router-dom';

const tabClass = ({ isActive }: { isActive: boolean }) =>
  'rounded-lg px-3 py-2 text-sm font-semibold ' +
  (isActive ? 'bg-indigo-600 text-white' : 'text-indigo-700 dark:text-indigo-300 hover:underline');

export function PdfWorkspace() {
  return (
    <>
      <nav aria-label="PDF tools" className="mx-auto mb-5 flex max-w-5xl flex-wrap gap-2">
        <NavLink to="." end className={tabClass}>Documents and Q&amp;A</NavLink>
        <NavLink to="study" className={tabClass}>Study sessions and quizzes</NavLink>
      </nav>
      <Outlet />
    </>
  );
}
