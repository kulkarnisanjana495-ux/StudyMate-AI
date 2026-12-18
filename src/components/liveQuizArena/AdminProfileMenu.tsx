import React, { useEffect, useRef, useState } from 'react';
import { Building, Mail, User as UserIcon } from 'lucide-react';

export interface AdminProfileMenuProps {
  fullName?: string | null;
  email?: string | null;
  collegeLabel?: string | null;
  initialOpen?: boolean;
}

export const AdminProfileMenu: React.FC<AdminProfileMenuProps> = ({
  fullName,
  email,
  collegeLabel,
  initialOpen = false,
}) => {
  const [open, setOpen] = useState(initialOpen);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const cleanFullName = (fullName || '').trim();
  const cleanEmail = (email || '').trim();
  const cleanCollegeName = (collegeLabel || '').trim();

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="true"
        aria-label="Profile"
        title="Profile"
        className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-600 transition-colors hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-indigo-700 dark:hover:bg-indigo-950/50 dark:hover:text-indigo-300 cursor-pointer"
      >
        <UserIcon className="h-4 w-4" aria-hidden="true" />
      </button>

      {open && (
        <div
          role="region"
          aria-label="Profile details"
          className="absolute right-0 z-50 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-2xl border border-slate-200 bg-white p-4 shadow-xl dark:border-slate-800 dark:bg-slate-900"
        >
          <dl className="space-y-3 text-xs">
            <div className="flex items-start gap-2.5">
              <UserIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-500 dark:text-indigo-400" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <dt className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Full Name
                </dt>
                <dd className="mt-0.5 break-words font-semibold text-slate-900 dark:text-white">
                  {cleanFullName}
                </dd>
              </div>
            </div>

            <div className="flex items-start gap-2.5 border-t border-slate-100 pt-2.5 dark:border-slate-800">
              <Mail className="mt-0.5 h-3.5 w-3.5 shrink-0 text-violet-500 dark:text-violet-400" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <dt className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Email
                </dt>
                <dd className="mt-0.5 break-all font-medium text-slate-700 dark:text-slate-200">
                  {cleanEmail}
                </dd>
              </div>
            </div>

            <div className="flex items-start gap-2.5 border-t border-slate-100 pt-2.5 dark:border-slate-800">
              <Building className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500 dark:text-emerald-400" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <dt className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  College Name
                </dt>
                <dd className="mt-0.5 break-words font-medium text-slate-700 dark:text-slate-200">
                  {cleanCollegeName}
                </dd>
              </div>
            </div>
          </dl>
        </div>
      )}
    </div>
  );
};
